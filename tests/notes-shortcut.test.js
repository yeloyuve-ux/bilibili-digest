const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.resolve(__dirname, "..", "content.js"), "utf8");

function createShortcutSandbox({ activeElement, pageCid = 1002 }) {
  const listeners = new Map();
  const sentMessages = [];
  const player = { currentTime: 18, paused: true };
  const document = {
    readyState: "loading",
    documentElement: { lang: "zh-CN" },
    title: "当前视频_哔哩哔哩_bilibili",
    activeElement,
    addEventListener(type, listener) {
      listeners.set(type, listener);
    },
    querySelector(selector) {
      return selector === "video" ? player : null;
    },
    querySelectorAll() {
      return [];
    },
  };
  const sandbox = {
    document,
    window: {
      location: { href: "https://www.bilibili.com/video/BV1xx411c7mD?p=2" },
      __INITIAL_STATE__: {
        videoData: {
          bvid: "BV1xx411c7mD",
          cid: pageCid,
          pages: pageCid ? [{ page: 2, cid: pageCid }] : [],
          title: "当前视频",
          owner: { name: "当前作者" },
        },
      },
    },
    navigator: { language: "zh-CN" },
    chrome: {
      runtime: {
        sendMessage: async (message) => {
          sentMessages.push(message);
          return { success: false, error: "test response" };
        },
        onMessage: { addListener() {} },
      },
    },
    BilibiliAdapter: {
      parseVideoUrl: () => ({ bvid: "BV1xx411c7mD", requestedPart: 2 }),
      normalizeVideoContext: (value) => {
        if (!value.cid) throw new TypeError("Bilibili video context requires cid");
        return value;
      },
      createVideoKey: () => "bilibili:BV1xx411c7mD:1002",
    },
    MutationObserver: class {
      observe() {}
    },
    setInterval() {},
    setTimeout() { return 1; },
    clearTimeout() {},
    console: { error() {}, log() {}, warn() {} },
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(source, sandbox);
  return { listeners, sentMessages };
}

function shortcutEvent() {
  return {
    key: "n",
    preventDefaultCalled: false,
    stopPropagationCalled: false,
    preventDefault() {
      this.preventDefaultCalled = true;
    },
    stopPropagation() {
      this.stopPropagationCalled = true;
    },
  };
}

test("pressing N on a Bilibili player saves the subtitle from three seconds earlier", async () => {
  const { listeners, sentMessages } = createShortcutSandbox({
    activeElement: { tagName: "DIV", isContentEditable: false },
  });
  const event = shortcutEvent();

  const handler = listeners.get("keydown");
  assert.equal(typeof handler, "function");
  handler(event);
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(event.preventDefaultCalled, true);
  assert.deepEqual(JSON.parse(JSON.stringify(sentMessages)), [
    {
      action: "saveNote",
      videoId: "bilibili:BV1xx411c7mD:1002",
      video: {
        bvid: "BV1xx411c7mD",
        cid: 1002,
        part: 2,
        url: "https://www.bilibili.com/video/BV1xx411c7mD?p=2",
        title: "当前视频",
        channelName: "当前作者",
        description: "",
        duration: 0,
        subtitleTracks: [],
        pageLanguage: "zh-CN",
      },
      videoUrl: "https://www.bilibili.com/video/BV1xx411c7mD?p=2",
      timestamp: 15,
      videoTitle: "当前视频",
      channelName: "当前作者",
    },
  ]);
});

test("pressing N in an input does not save a Bilibili note", async () => {
  const { listeners, sentMessages } = createShortcutSandbox({
    activeElement: { tagName: "INPUT", isContentEditable: false },
  });
  const event = shortcutEvent();

  const handler = listeners.get("keydown");
  assert.equal(typeof handler, "function");
  handler(event);
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(event.preventDefaultCalled, false);
  assert.deepEqual(sentMessages, []);
});

test("pressing N forwards the Bilibili URL when the page context has no cid", async () => {
  const { listeners, sentMessages } = createShortcutSandbox({
    activeElement: { tagName: "DIV", isContentEditable: false },
    pageCid: null,
  });

  listeners.get("keydown")(shortcutEvent());
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(JSON.parse(JSON.stringify(sentMessages)), [
    {
      action: "saveNote",
      video: {
        bvid: "BV1xx411c7mD",
        part: 2,
        url: "https://www.bilibili.com/video/BV1xx411c7mD?p=2",
        title: "当前视频",
        channelName: "当前作者",
        description: "",
        duration: 0,
        subtitleTracks: [],
        pageLanguage: "zh-CN",
      },
      videoUrl: "https://www.bilibili.com/video/BV1xx411c7mD?p=2",
      timestamp: 15,
      videoTitle: "当前视频",
      channelName: "当前作者",
    },
  ]);
});
