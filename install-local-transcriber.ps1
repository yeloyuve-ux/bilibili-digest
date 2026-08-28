param([switch]$WhatIf)

$ErrorActionPreference = "Stop"
$Root = $PSScriptRoot
$TranscriberRoot = Join-Path $Root "local-transcriber"
$Venv = Join-Path $TranscriberRoot ".venv"
$Python = Join-Path $Venv "Scripts\python.exe"
$Requirements = Join-Path $TranscriberRoot "requirements.txt"
$Models = Join-Path $TranscriberRoot "models"

function Invoke-Checked {
  param(
    [string]$Command,
    [string[]]$Arguments
  )

  & $Command @Arguments
  if ($LASTEXITCODE -ne 0) { throw "Command failed ($LASTEXITCODE): $Command $($Arguments -join ' ')" }
}

Write-Host "Bilibili Digest will install a project-local Python environment, audio tools, and the Whisper small model."
Write-Host "The model needs several hundred MB. Audio remains on this computer and no transcription API key is used."
if ($WhatIf) {
  Write-Host "WhatIf: would create $Venv, install $Requirements, and download faster_whisper small into $Models."
  exit 0
}

if ((Read-Host "Type Y to continue") -ne "Y") {
  Write-Host "Installation cancelled."
  exit 0
}

if (-not (Get-Command py -ErrorAction SilentlyContinue)) {
  Write-Host "Python 3.9 or newer is required. Install it, then run this script again:"
  Write-Host "winget install Python.Python.3.12"
  exit 1
}

$version = & py -3 -c "import sys; print(f'{sys.version_info.major}.{sys.version_info.minor}')"
if ([version]$version -lt [version]"3.9") {
  throw "Python 3.9 or newer is required; found $version."
}

Invoke-Checked "py" @("-3", "-m", "venv", $Venv)
Invoke-Checked $Python @("-m", "pip", "install", "--upgrade", "pip")
Invoke-Checked $Python @("-m", "pip", "install", "-r", $Requirements)
New-Item -ItemType Directory -Path $Models -Force | Out-Null
$env:HF_HUB_DISABLE_XET = "1"
Invoke-Checked $Python @("-c", "from faster_whisper import WhisperModel; WhisperModel('small', device='cpu', compute_type='int8', download_root=r'$Models')")

Write-Host "Installed. Double-click start-local-transcriber.cmd before using local transcription."
