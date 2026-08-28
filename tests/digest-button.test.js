const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const source = fs.readFileSync(
  path.resolve(__dirname, "..", "content.js"),
  "utf8",
);
const backgroundSource = fs.readFileSync(
  path.resolve(__dirname, "..", "background.js"),
  "utf8",
);
const sidepanelSource = fs.readFileSync(
  path.resolve(__dirname, "..", "sidepanel.js"),
  "utf8",
);
const sidepanelHtml = fs.readFileSync(
  path.resolve(__dirname, "..", "sidepanel.html"),
  "utf8",
);

test("content script exposes the current Bilibili part and player controls", () => {
  assert.match(
    source,
    /function currentBilibiliContext\(\)[\s\S]*?BilibiliAdapter\.normalizeVideoContext/,
  );
  assert.match(source, /function currentPlayer\(\)\s*\{\s*return document\.querySelector\("video"\);/);
  assert.match(source, /message\.action === "getBilibiliContext"/);
  assert.match(source, /message\.action === "playFromStartAtNormalSpeed"/);
  assert.match(source, /message\.action === "restorePlaybackRate"/);
  assert.match(source, /action: "bilibiliPlaybackEnded"/);
});

test("Bilibili Digest button opens the side panel from a visible Bilibili toolbar", () => {
  assert.match(source, /function findDigestButtonHost\(\)/);
  assert.match(source, /\.video-toolbar-left/);
  assert.match(source, /id = "bd-digest-button"/);
  assert.match(source, /action: "openSidePanel"/);
  assert.doesNotMatch(source, /youtube\.com|api\.supadata\.ai/i);
});

test("each injected content-script instance replaces a surviving button from an invalidated extension context", () => {
  assert.match(source, /function replaceDigestButton\(button\)/);
  assert.match(source, /const DIGEST_BUTTON_INSTANCE =/);
  assert.match(source, /dataset\.bdDigestInstance = DIGEST_BUTTON_INSTANCE/);
  assert.match(source, /existing\.dataset\.bdDigestInstance === DIGEST_BUTTON_INSTANCE/);
  assert.match(source, /replaceDigestButton\(existing\)/);
});

test("a late transcript request cannot overwrite the current Bilibili video's transcript", () => {
  assert.match(sidepanelSource, /const tabCheckGate = BilibiliDigestRequestGate\.create\(\)/);
  assert.match(sidepanelSource, /const tabCheckRequest = tabCheckGate\.begin\(\)/);
  assert.match(sidepanelSource, /if \(!tabCheckGate\.isCurrent\(tabCheckRequest\)\) return;/);
  assert.match(sidepanelSource, /const digestRequestGate = BilibiliDigestRequestGate\.create\(\)/);
  assert.match(sidepanelSource, /const request = digestRequestGate\.begin\(videoId\)/);
  assert.match(sidepanelSource, /if \(!digestRequestGate\.isCurrent\(request\)\) return;/);
});

test("video-analysis button sends its tab URL and side panel reloads that exact tab", () => {
  assert.match(
    source,
    /action: "openSidePanel",\s*url: window\.location\.href/,
  );
  assert.match(
    backgroundSource,
    /action: "startDigestFromButton",\s*tabId,\s*url/,
  );
  assert.match(sidepanelSource, /checkCurrentTab\(message\.tabId\)/);
  assert.match(sidepanelSource, /async function checkCurrentTab\(preferredTabId\)/);
  assert.match(sidepanelSource, /chrome\.tabs\.get\(preferredTabId\)/);
});

test("video-analysis start shows the current title, creator, part, and duration", () => {
  assert.match(sidepanelHtml, /id="videoMeta"/);
  assert.match(sidepanelSource, /function renderVideoInfo\(video\)/);
  assert.match(sidepanelSource, /formatVideoDuration\(video\.duration\)/);
  assert.match(sidepanelSource, /renderVideoInfo\(video\);/);
});
