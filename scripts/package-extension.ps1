$ErrorActionPreference = 'Stop'

$scriptDir = Split-Path -Parent $PSCommandPath
$repoRoot = Split-Path -Parent $scriptDir
$distDir = Join-Path $repoRoot 'dist'
$manifestPath = Join-Path $repoRoot 'manifest.json'
$checkRunner = Join-Path $scriptDir 'run-bash.js'
$checkScript = Join-Path $scriptDir 'check-release.sh'

function Get-Sha256([string]$path) {
  $sha256 = [Security.Cryptography.SHA256]::Create()
  try {
    return -join ($sha256.ComputeHash([IO.File]::ReadAllBytes($path)) |
      ForEach-Object { $_.ToString('x2') })
  } finally {
    $sha256.Dispose()
  }
}

$releaseFiles = @(& node $checkRunner $checkScript '--print-files')
if ($LASTEXITCODE -ne 0) {
  throw 'Packaging failed: release checks did not pass.'
}
if ($releaseFiles.Count -eq 0) {
  throw 'Packaging failed: release allowlist is empty.'
}

$manifest = Get-Content -Raw -Encoding UTF8 -LiteralPath $manifestPath | ConvertFrom-Json
if ($manifest.version -notmatch '^\d+\.\d+\.\d+(?:\.\d+)?$') {
  throw "Packaging failed: unsafe manifest version: $($manifest.version)"
}

New-Item -ItemType Directory -Path $distDir -Force | Out-Null
$stagingRoot = Join-Path $distDir ('.bilibili-digest-package-' + [guid]::NewGuid().ToString('N'))
$payloadRoot = Join-Path $stagingRoot 'payload'
$temporaryZip = Join-Path $stagingRoot 'bilibili-digest.zip'
$outputZip = Join-Path $distDir ("bilibili-digest-v$($manifest.version).zip")

try {
  New-Item -ItemType Directory -Path $payloadRoot -Force | Out-Null

  foreach ($relativePath in $releaseFiles) {
    if ([IO.Path]::IsPathRooted($relativePath) -or $relativePath -match '(^|[\\/])\.\.([\\/]|$)') {
      throw "Packaging failed: unsafe release path: $relativePath"
    }
    $source = Join-Path $repoRoot $relativePath
    if (-not (Test-Path -LiteralPath $source -PathType Leaf)) {
      throw "Packaging failed: release file is missing: $relativePath"
    }
    $destination = Join-Path $payloadRoot $relativePath
    $destinationDirectory = Split-Path -Parent $destination
    New-Item -ItemType Directory -Path $destinationDirectory -Force | Out-Null
    Copy-Item -LiteralPath $source -Destination $destination -Force
  }

  Compress-Archive -Path (Join-Path $payloadRoot '*') -DestinationPath $temporaryZip -Force
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $archive = [IO.Compression.ZipFile]::OpenRead($temporaryZip)
  try {
    $forbidden = $archive.Entries.FullName |
      Where-Object { $_ -match '(^|/)(config\.js|\.DS_Store|\.git)(/|$)' }
  } finally {
    $archive.Dispose()
  }
  if ($forbidden) {
    throw "Packaging failed: a forbidden private path entered the ZIP: $($forbidden -join ', ')"
  }

  Move-Item -LiteralPath $temporaryZip -Destination $outputZip -Force
  $hash = Get-Sha256 $outputZip
  Write-Output "Created $outputZip"
  Write-Output "SHA-256: $hash"
} finally {
  if (Test-Path -LiteralPath $stagingRoot) {
    Remove-Item -LiteralPath $stagingRoot -Recurse -Force
  }
}
