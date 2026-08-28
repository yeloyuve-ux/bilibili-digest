const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");

test("local installer is project-scoped and keyless", () => {
  const installer = read("install-local-transcriber.ps1");
  assert.match(installer, /Join-Path \$Root "local-transcriber"/);
  assert.match(installer, /Join-Path \$TranscriberRoot "\.venv"/);
  assert.match(installer, /faster_whisper/);
  assert.match(installer, /small/);
  assert.match(installer, /\$env:HF_HUB_DISABLE_XET = "1"/);
  assert.doesNotMatch(installer, /OPENAI|MOONSHOT|SUPADATA|API_KEY/i);
  const starter = read("start-local-transcriber.cmd");
  assert.match(starter, /bilibili_transcriber\.server/);
  assert.match(starter, /HF_HUB_OFFLINE=1/);
});

test("installer stops when Python dependency or model download fails", () => {
  const installer = read("install-local-transcriber.ps1");
  assert.match(installer, /if \(\$LASTEXITCODE -ne 0\) \{ throw/);
});

test("local service is loopback-only and requires an extension pairing token", () => {
  const source = read("local-transcriber/bilibili_transcriber/server.py");
  assert.match(source, /host="127\.0\.0\.1", port=8765/);
  assert.match(source, /X-BD-Local-Token/);
  assert.match(source, /chrome-extension:\/\//);
  assert.match(source, /local_files_only=True/);
  assert.doesNotMatch(source, /0\.0\.0\.0/);
});

test("capture is declared only for user-confirmed local transcription", () => {
  const manifest = JSON.parse(read("manifest.json"));
  const background = read("background.js");
  const offscreen = read("offscreen.js");
  assert.ok(manifest.permissions.includes("offscreen"));
  assert.ok(manifest.permissions.includes("tabCapture"));
  assert.match(background, /action === "startLocalTranscription"/);
  assert.match(background, /chrome\.offscreen\.createDocument/);
  assert.match(background, /chrome\.tabCapture\.getMediaStreamId/);
  assert.match(offscreen, /new MediaRecorder/);
  assert.match(offscreen, /action === "cancelCapture"/);
  assert.doesNotMatch(background, /startLocalTranscription[\s\S]{0,400}chrome\.action\.onClicked/);
});

test("side panel receives local-transcription progress and lets the user cancel", () => {
  const panel = read("sidepanel.js");
  const markup = read("sidepanel.html");
  assert.match(panel, /message\.action === "localTranscriptProgress"/);
  assert.match(panel, /message\.action === "localTranscriptReady"/);
  assert.match(panel, /action: "cancelLocalTranscription"/);
  assert.match(markup, /id="cancelLocalTranscriptionBtn"/);
});
