const test = require("node:test");
const assert = require("node:assert/strict");

const Adapter = require("../bilibili-adapter.js");
const fs = require("node:fs");
const path = require("node:path");
const sidepanelSource = fs.readFileSync(path.resolve(__dirname, "..", "sidepanel.js"), "utf8");

test("parses a BV URL and canonicalizes the requested part", () => {
  assert.deepEqual(
    Adapter.parseVideoUrl("https://www.bilibili.com/video/BV1xx411c7mD/?p=2&t=10"),
    {
      bvid: "BV1xx411c7mD",
      requestedPart: 2,
      canonicalUrl: "https://www.bilibili.com/video/BV1xx411c7mD?p=2",
    },
  );
});

test("parses the Bilibili root-domain BV URL used by redirected video pages", () => {
  assert.deepEqual(
    Adapter.parseVideoUrl("https://bilibili.com/video/BV1Kk9kBAEJv/?spm_id_from=333"),
    {
      bvid: "BV1Kk9kBAEJv",
      requestedPart: null,
      canonicalUrl: "https://www.bilibili.com/video/BV1Kk9kBAEJv",
    },
  );
});

test("rejects unsupported Bilibili URLs and invalid parts", () => {
  assert.equal(Adapter.parseVideoUrl("https://www.bilibili.com/bangumi/play/ep1"), null);
  assert.equal(Adapter.parseVideoUrl("https://example.com/video/BV1xx411c7mD"), null);
  assert.deepEqual(
    Adapter.parseVideoUrl("https://www.bilibili.com/video/BV1xx411c7mD?p=0"),
    {
      bvid: "BV1xx411c7mD",
      requestedPart: null,
      canonicalUrl: "https://www.bilibili.com/video/BV1xx411c7mD",
    },
  );
});

test("keeps cid in the cache identity", () => {
  assert.equal(
    Adapter.createVideoKey({ bvid: "BV1xx411c7mD", cid: 1002 }),
    "bilibili:BV1xx411c7mD:1002",
  );
});

test("normalizes Bilibili subtitle body entries", () => {
  const transcript = Adapter.normalizeNativeSubtitle(
    { body: [{ from: 1.2, to: 3.5, content: "  你好   世界 " }] },
    { id: 9, lan: "zh-CN", subtitle_url: "https://example.invalid/subtitle.json" },
  );

  assert.deepEqual(transcript, {
    source: "native",
    language: "zh",
    entries: [
      { id: "native-9-1200", start: 1.2, end: 3.5, duration: 2.3, text: "你好 世界" },
    ],
  });
});

test("prefers the page language then Chinese then English", () => {
  const tracks = [{ lan: "en" }, { lan: "zh-CN" }, { lan: "ja" }];
  assert.equal(Adapter.chooseNativeTrack(tracks, "ja").lan, "ja");
  assert.equal(Adapter.chooseNativeTrack(tracks, "fr").lan, "zh-CN");
  assert.equal(Adapter.chooseNativeTrack([{ lan: "en" }], "fr").lan, "en");
});

test("labels a matching official Bilibili AI subtitle and ranks it as Chinese", () => {
  const transcript = Adapter.normalizeNativeSubtitle(
    { body: [{ from: 0, to: 1, content: "自动字幕" }] },
    { id: 88, lan: "ai-zh", lan_doc: "AI 自动字幕" },
  );

  assert.equal(Adapter.chooseOfficialTrack([{ lan: "en" }, { lan: "ai-zh" }], "zh-CN").lan, "ai-zh");
  assert.equal(transcript.source, "bilibili-ai");
  assert.equal(transcript.language, "zh");
});

test("shows an official Bilibili AI subtitle label in the side panel", () => {
  assert.match(
    sidepanelSource,
    /currentTranscriptSource === "bilibili-ai"\s*\?\s*"B 站 AI 自动字幕"/,
  );
});

test("rejects malformed subtitle payloads and video context", () => {
  assert.throws(
    () => Adapter.normalizeNativeSubtitle({ body: null }, { id: 1, lan: "zh-CN" }),
    /body/,
  );
  assert.throws(() => Adapter.normalizeVideoContext({ bvid: "BV1xx411c7mD" }), /cid/);
});

test("uses the tab URL's public Bilibili metadata instead of stale page state", () => {
  const contextHelper = sidepanelSource.match(
    /async function getBilibiliVideoContext\(tab\) \{([\s\S]*?)\n\}/,
  );
  assert.ok(contextHelper, "Expected the side panel video-context helper");
  assert.match(contextHelper[1], /action: "getBilibiliVideoContext"/);
  assert.doesNotMatch(contextHelper[1], /getBilibiliPageContext/);
});
