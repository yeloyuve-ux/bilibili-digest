const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const { resolveBash } = require("../scripts/run-bash.js");
const root = path.resolve(__dirname, "..");

test("uses Bash already available on PATH", () => {
  assert.equal(
    resolveBash({
      platform: "win32",
      env: {},
      findOnPath: () => "C:\\Tools\\bash.exe",
      exists: () => false,
    }),
    "C:\\Tools\\bash.exe",
  );
});

test("falls back to the standard Git for Windows Bash location", () => {
  assert.equal(
    resolveBash({
      platform: "win32",
      env: { ProgramFiles: "C:\\Program Files" },
      findOnPath: () => null,
      exists: (candidate) => candidate === "C:\\Program Files\\Git\\bin\\bash.exe",
    }),
    "C:\\Program Files\\Git\\bin\\bash.exe",
  );
});

test("uses the Bash command unchanged on non-Windows platforms", () => {
  assert.equal(
    resolveBash({
      platform: "linux",
      env: {},
      findOnPath: () => {
        throw new Error("not called");
      },
      exists: () => false,
    }),
    "bash",
  );
});

test("npm release scripts use the portable Bash runner", () => {
  const packageJson = JSON.parse(
    fs.readFileSync(path.join(root, "package.json"), "utf8"),
  );
  assert.equal(packageJson.scripts.check, "node scripts/run-bash.js scripts/check-release.sh");
  assert.equal(packageJson.scripts.package, "node scripts/run-bash.js scripts/package-extension.sh");
});

test("release file-list mode keeps test output on stderr", () => {
  const source = fs.readFileSync(
    path.join(root, "scripts", "check-release.sh"),
    "utf8",
  );
  assert.match(source, /node --test tests\/\*\.test\.js >&2/);
});

test("Windows packaging falls back to the built-in archive command", () => {
  const bashPackager = fs.readFileSync(
    path.join(root, "scripts", "package-extension.sh"),
    "utf8",
  );
  const windowsPackager = fs.readFileSync(
    path.join(root, "scripts", "package-extension.ps1"),
    "utf8",
  );
  assert.match(bashPackager, /powershell\.exe/);
  assert.match(windowsPackager, /Compress-Archive/);
  assert.match(windowsPackager, /\[Security\.Cryptography\.SHA256\]::Create\(\)/);
  assert.doesNotMatch(windowsPackager, /Get-FileHash/);
});

test("Windows packager reads the UTF-8 manifest explicitly", () => {
  const windowsPackager = fs.readFileSync(
    path.join(root, "scripts", "package-extension.ps1"),
    "utf8",
  );

  assert.match(
    windowsPackager,
    /Get-Content -Raw -Encoding UTF8 -LiteralPath \$manifestPath/,
  );
});

test("Windows packager closes ZIP validation handle before moving its output", () => {
  const windowsPackager = fs.readFileSync(
    path.join(root, "scripts", "package-extension.ps1"),
    "utf8",
  );
  const openIndex = windowsPackager.indexOf("[IO.Compression.ZipFile]::OpenRead($temporaryZip)");
  const disposeIndex = windowsPackager.indexOf("$archive.Dispose()");
  const moveIndex = windowsPackager.indexOf("Move-Item -LiteralPath $temporaryZip");

  assert.ok(openIndex >= 0, "the ZIP validation archive should be opened explicitly");
  assert.ok(disposeIndex > openIndex, "the ZIP validation archive should be disposed");
  assert.ok(moveIndex > disposeIndex, "the archive must close before Windows moves the ZIP");
});
