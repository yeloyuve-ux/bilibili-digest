const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const root = path.resolve(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");

test("manifest and package describe the Bilibili release", () => {
  const manifest = JSON.parse(read("manifest.json"));
  const pkg = JSON.parse(read("package.json"));
  assert.equal(manifest.name, "Bilibili Digest");
  assert.equal(pkg.name, "bilibili-digest");
  assert.equal(pkg.version, manifest.version);
  assert.match(read("scripts/package-extension.sh"), /bilibili-digest-v\$version\.zip/);
  assert.match(read("sidepanel.html"), /<script src="digest-request-gate\.js"><\/script>/);
  assert.match(read("sidepanel.html"), /<script src="digest-cache-policy\.js"><\/script>/);
});

test("release documentation explains native subtitles and local Whisper only", () => {
  const chinese = read("README.zh-CN.md");
  const allDocs = [chinese, read("README.md"), read("PRIVACY.md"), read("SECURITY.md")].join("\n");
  assert.match(chinese, /原生字幕优先/);
  assert.match(chinese, /BVID \+ CID/);
  assert.match(chinese, /本地 Whisper/);
  assert.match(chinese, /install-local-transcriber\.ps1/);
  assert.match(chinese, /start-local-transcriber\.cmd/);
  assert.doesNotMatch(allDocs, /Supadata|OpenAI Key|Kimi Key/i);
  assert.match(read("PRIVACY.md"), /登录会话/);
});

test("local transcription assets are never tracked", () => {
  const ignore = read(".gitignore");
  for (const directory of [".venv", "models", "runtime", "tmp"]) {
    assert.match(ignore, new RegExp(`^local-transcriber/${directory.replace(".", "\\.")}/$`, "m"));
  }
});

test("manifest is Bilibili-only and has no cloud transcript service", () => {
  const manifest = JSON.parse(read("manifest.json"));
  assert.deepEqual(manifest.host_permissions.sort(), ["http://127.0.0.1/*", "https://api.deepseek.com/*", "https://bilibili.com/*", "https://*.bilibili.com/*", "https://*.hdslb.com/*"].sort());
  assert.ok(manifest.permissions.includes("tabCapture"));
  assert.ok(manifest.permissions.includes("offscreen"));
  assert.ok(!JSON.stringify(manifest).toLowerCase().includes("supadata"));
  assert.deepEqual(manifest.content_scripts[0].matches.sort(), ["https://bilibili.com/video/*", "https://www.bilibili.com/video/*"]);
});
