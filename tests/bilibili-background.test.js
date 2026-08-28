const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const Adapter = require("../bilibili-adapter.js");
const root = path.resolve(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");

function loadBackground({
  fetchImpl,
  scriptingExecute,
  tab,
  sendMessageImpl,
  tabsQuery,
  storageData = {},
  consoleError = () => {},
}) {
  const listeners = { addListener() {} };
  let messageListener = null;
  const settings = {
    provider: "deepseek",
    aiApiKey: "test-key",
    aiBaseUrl: "https://api.deepseek.com",
    aiModel: "deepseek-v4-flash",
    ...(storageData.bd_settings || {}),
  };
  storageData.bd_settings = settings;
  const defaultTab = tab || {
    id: 7,
    url: "https://bilibili.com/video/BV1xx411c7mD?p=2",
  };
  const sandbox = {
    console: { error: consoleError, log() {}, warn() {} },
    URL,
    TextDecoder,
    TextEncoder,
    AbortController,
    fetch: fetchImpl,
    setTimeout() { return 1; },
    clearTimeout() {},
    importScripts() {},
    BilibiliAdapter: Adapter,
    BD_SETTINGS: {
      STORAGE_KEY: "bd_settings",
      normalize: (value) => value,
      chatCompletionsUrl: () => "https://api.deepseek.com/chat/completions",
      canonicalVideoUrl: (context) => context.canonicalUrl,
    },
    YTD_SETTINGS: {
      STORAGE_KEY: "ytd_settings",
      normalize: (value) => value,
      chatCompletionsUrl: () => "https://api.deepseek.com/chat/completions",
    },
    chrome: {
      storage: {
        local: {
          setAccessLevel: () => Promise.resolve(),
          get: async (keys) => {
            if (keys === null || typeof keys === "undefined") return { ...storageData };
            if (typeof keys === "string") return { [keys]: storageData[keys] };
            const requested = Array.isArray(keys) ? keys : Object.keys(keys);
            return Object.fromEntries(requested.map((key) => [key, storageData[key]]));
          },
          set: async (values) => Object.assign(storageData, values),
        },
      },
      action: { onClicked: listeners },
      sidePanel: { setPanelBehavior() {}, setOptions: () => Promise.resolve() },
      runtime: {
        onInstalled: listeners,
        onMessage: {
          addListener(listener) {
            messageListener = listener;
          },
        },
        sendMessage: async () => ({}),
        openOptionsPage() {},
        getURL: (resourcePath) => `chrome-extension://test/${resourcePath}`,
      },
      tabs: {
        onUpdated: listeners,
        onActivated: listeners,
        query: tabsQuery || (async () => [defaultTab]),
        get: async () => defaultTab,
        sendMessage: sendMessageImpl || (async () => ({ success: true, receiver: "bilibili-digest" })),
      },
      scripting: {
        executeScript: scriptingExecute || (async () => {}),
      },
    },
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(read("background.js"), sandbox);
  return {
    ...sandbox.__BD_TRANSCRIPT_TESTING__,
    dispatchMessage(message, sender = {}) {
      return new Promise((resolve) => {
        const keepOpen = messageListener(message, sender, resolve);
        if (keepOpen !== true) resolve(undefined);
      });
    },
  };
}

const video = {
  provider: "bilibili",
  bvid: "BV1xx411c7mD",
  cid: 1002,
  part: 2,
  canonicalUrl: "https://www.bilibili.com/video/BV1xx411c7mD?p=2",
};

function officialSubtitleResponse({ tracks, cid = 1002, bvid = "BV1xx411c7mD", needLoginSubtitle = false }) {
  return {
    ok: true,
    status: 200,
    json: async () => ({
      code: 0,
      data: {
        bvid,
        cid,
        accept_language: "zh-CN",
        need_login_subtitle: needLoginSubtitle,
        subtitle: { subtitles: tracks },
      },
    }),
  };
}

test("loads the current part through the extension Bilibili API request", async () => {
  const requestedUrls = [];
  const helpers = loadBackground({
    fetchImpl: async (url, options) => {
      requestedUrls.push({ url: String(url), options });
      if (String(url).includes("/x/player/wbi/v2?")) {
        return officialSubtitleResponse({
          tracks: [{ id: 9, lan: "zh-CN", subtitle_url: "//i0.hdslb.com/zh.json" }],
        });
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ body: [{ from: 0, to: 2, content: "Current video subtitle" }] }),
      };
    },
    scriptingExecute: async (request) => {
      if (request.world === "MAIN") throw new Error("Subtitle API must not depend on page injection.");
      return [];
    },
  });

  const result = await helpers.handleFetchTranscript(video, 7);

  assert.equal(result.success, true);
  assert.equal(result.transcript[0].text, "Current video subtitle");
  assert.deepEqual(JSON.parse(JSON.stringify(requestedUrls)), [
    {
      url: "https://api.bilibili.com/x/player/wbi/v2?bvid=BV1xx411c7mD&cid=1002",
      options: {
        credentials: "include",
        headers: { Referer: "https://www.bilibili.com/" },
      },
    },
    {
      url: "https://i0.hdslb.com/zh.json",
      options: {
        credentials: "include",
        headers: { Referer: "https://www.bilibili.com/", Origin: "https://www.bilibili.com" },
      },
    },
  ]);
});

test("normalizes the selected Chinese Bilibili subtitle", async () => {
  const helpers = loadBackground({
    fetchImpl: async (url) => {
      if (String(url).includes("/x/player/wbi/v2?")) {
        return officialSubtitleResponse({
          tracks: [
            { id: 4, lan: "en", subtitle_url: "//i0.hdslb.com/en.json" },
            { id: 9, lan: "zh-CN", subtitle_url: "//i0.hdslb.com/zh.json" },
          ],
        });
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ body: [{ from: 1.2, to: 3.5, content: "  Hello   world " }] }),
      };
    },
  });

  const result = await helpers.handleFetchTranscript(video, 7);

  assert.equal(result.success, true);
  assert.equal(result.source, "native");
  assert.equal(result.language, "zh");
  assert.deepEqual(JSON.parse(JSON.stringify(result.transcript)), [
    { id: "native-9-1200", start: 1.2, end: 3.5, duration: 2.3, text: "Hello world" },
  ]);
  assert.equal(result.transcriptTextTimestamped, "[0:01] Hello world");
});

test("reads a matching official AI subtitle through the extension request", async () => {
  const helpers = loadBackground({
    fetchImpl: async (url) => {
      if (String(url).includes("/x/player/wbi/v2?")) {
        return officialSubtitleResponse({
          tracks: [{
            id: 88,
            lan: "ai-zh",
            lan_doc: "AI automatic subtitle",
            subtitle_url: "//aisubtitle.hdslb.com/current-part.json",
          }],
        });
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ body: [{ from: 0, to: 1.5, content: "Current part subtitle" }] }),
      };
    },
  });

  const result = await helpers.handleFetchTranscript(video, 7);

  assert.equal(result.success, true);
  assert.equal(result.transcript[0].text, "Current part subtitle");
});

test("rejects Bilibili subtitle metadata that belongs to another video part", async () => {
  const helpers = loadBackground({
    fetchImpl: async () => officialSubtitleResponse({
      cid: 1001,
      tracks: [{ id: 88, lan: "ai-zh", subtitle_url: "//aisubtitle.hdslb.com/other-part.json" }],
    }),
  });

  const result = await helpers.handleFetchTranscript(video, 7);

  assert.equal(result.success, false);
  assert.equal(result.error, "VIDEO_CONTEXT_CHANGED");
});

test("reports when the current part has no accessible subtitle", async () => {
  const helpers = loadBackground({
    fetchImpl: async () => officialSubtitleResponse({ tracks: [] }),
  });

  const result = await helpers.handleFetchTranscript(video, 7);

  assert.deepEqual(JSON.parse(JSON.stringify(result)), {
    success: false,
    error: "NO_TRANSCRIPT",
    message: "此分 P 没有可访问的原生字幕。",
  });
});

test("maps protected Bilibili subtitle tracks to a permission message", async () => {
  const helpers = loadBackground({
    fetchImpl: async (url) => {
      if (String(url).includes("/x/player/wbi/v2?")) {
        return officialSubtitleResponse({
          tracks: [{ id: 9, lan: "zh-CN", subtitle_url: "//i0.hdslb.com/zh.json" }],
        });
      }
      return { ok: false, status: 403 };
    },
  });

  const result = await helpers.handleFetchTranscript(video, 7);

  assert.deepEqual(JSON.parse(JSON.stringify(result)), {
    success: false,
    error: "NO_TRANSCRIPT",
    message: "字幕需要登录或没有访问权限。",
  });
});

test("explains when the extension cannot reach Bilibili's official subtitle API", async () => {
  const helpers = loadBackground({
    fetchImpl: async () => { throw new Error("Failed to fetch"); },
  });

  const result = await helpers.handleFetchTranscript(video, 7);

  assert.deepEqual(JSON.parse(JSON.stringify(result)), {
    success: false,
    error: "NATIVE_SUBTITLE_UNAVAILABLE",
    message: "无法连接 B 站官方字幕接口。请检查网络或浏览器扩展拦截设置后重试。",
  });
});

test("explains when Bilibili requires login but returns no subtitle to the extension", async () => {
  const helpers = loadBackground({
    fetchImpl: async () => officialSubtitleResponse({ tracks: [], needLoginSubtitle: true }),
  });

  const result = await helpers.handleFetchTranscript(video, 7);

  assert.deepEqual(JSON.parse(JSON.stringify(result)), {
    success: false,
    error: "NO_TRANSCRIPT",
    message: "B 站未向扩展返回字幕（该视频要求登录访问）。请确认 Chrome 未阻止 bilibili.com Cookie 后重试。",
  });
});

test("explains when Bilibili returns a track but its subtitle file cannot be reached", async () => {
  const helpers = loadBackground({
    fetchImpl: async (url) => {
      if (String(url).includes("/x/player/wbi/v2?")) {
        return officialSubtitleResponse({
          tracks: [{ id: 9, lan: "zh-CN", subtitle_url: "//i0.hdslb.com/zh.json" }],
        });
      }
      throw new Error("Failed to fetch subtitle file");
    },
  });

  const result = await helpers.handleFetchTranscript(video, 7);

  assert.deepEqual(JSON.parse(JSON.stringify(result)), {
    success: false,
    error: "NATIVE_SUBTITLE_UNAVAILABLE",
    message: "B 站官方字幕文件无法访问。请稍后重试。",
  });
});

test("injects Bilibili page scripts when a side panel opens on an already loaded video", async () => {
  let injected;
  const helpers = loadBackground({
    fetchImpl: async () => ({ ok: true, json: async () => ({}) }),
    sendMessageImpl: async () => { throw new Error("No receiver"); },
    scriptingExecute: async (request) => { injected = request; },
  });

  const result = await helpers.ensureBilibiliContentScript(7);

  assert.deepEqual(JSON.parse(JSON.stringify(injected)), {
    target: { tabId: 7 },
    files: ["bilibili-adapter.js", "content.js"],
  });
  assert.deepEqual(JSON.parse(JSON.stringify(result)), { success: true });
});

test("reinjects an already open Bilibili tab when the extension starts", async () => {
  const injected = [];
  loadBackground({
    fetchImpl: async () => ({ ok: true, json: async () => ({}) }),
    tabsQuery: async (query) => query.url
      ? [{ id: 9, url: "https://www.bilibili.com/video/BV1xx411c7mD?p=2" }]
      : [],
    scriptingExecute: async (request) => injected.push(request),
  });

  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(JSON.parse(JSON.stringify(injected)), [{
    target: { tabId: 9 },
    files: ["bilibili-adapter.js", "content.js"],
  }]);
});

test("retries a relay after injecting the Bilibili content receiver", async () => {
  const injected = [];
  let attempts = 0;
  const helpers = loadBackground({
    fetchImpl: async () => ({ ok: true, json: async () => ({}) }),
    scriptingExecute: async (request) => injected.push(request),
    sendMessageImpl: async () => {
      attempts += 1;
      if (attempts <= 2) throw new Error("Could not establish connection. Receiving end does not exist.");
      return { currentTime: 42, paused: false };
    },
    tabsQuery: async (query) => query.url
      ? []
      : [{ id: 7, url: "https://bilibili.com/video/BV1xx411c7mD?p=2" }],
  });

  const result = await helpers.dispatchMessage({
    action: "relayToContent",
    payload: { action: "getCurrentTime" },
  });

  assert.deepEqual(JSON.parse(JSON.stringify(result)), {
    success: true,
    response: { currentTime: 42, paused: false },
  });
  assert.equal(attempts, 3);
  assert.deepEqual(JSON.parse(JSON.stringify(injected)), [{
    target: { tabId: 7 },
    files: ["bilibili-adapter.js", "content.js"],
  }]);
});

test("relays to the originating Bilibili tab after the user switches to chrome extensions", async () => {
  const sentTabIds = [];
  const helpers = loadBackground({
    fetchImpl: async () => ({ ok: true, json: async () => ({}) }),
    sendMessageImpl: async (tabId) => {
      sentTabIds.push(tabId);
      return { currentTime: 42, paused: false };
    },
    tabsQuery: async () => [{ id: 99, url: "chrome://extensions/" }],
  });

  const result = await helpers.dispatchMessage({
    action: "relayToContent",
    tabId: 7,
    payload: { action: "getCurrentTime" },
  });

  assert.deepEqual(JSON.parse(JSON.stringify(result)), {
    success: true,
    response: { currentTime: 42, paused: false },
  });
  assert.deepEqual(sentTabIds, [7]);
});

test("does not record an extension error when the originating tab loses page access", async () => {
  const errors = [];
  const helpers = loadBackground({
    fetchImpl: async () => ({ ok: true, json: async () => ({}) }),
    sendMessageImpl: async () => {
      throw new Error(
        "Cannot access contents of the page. Extension manifest must request permission to access the respective host.",
      );
    },
    consoleError: (...args) => errors.push(args),
  });

  const result = await helpers.dispatchMessage({
    action: "relayToContent",
    tabId: 7,
    payload: { action: "getCurrentTime" },
  });

  assert.deepEqual(JSON.parse(JSON.stringify(result)), {
    success: false,
    error: "The Bilibili tab is no longer available for playback tracking.",
  });
  assert.deepEqual(errors, []);
});

test("retries a relay against the replacement Bilibili tab when the first tab closes", async () => {
  const sentTabIds = [];
  let activeQueryCount = 0;
  const helpers = loadBackground({
    fetchImpl: async () => ({ ok: true, json: async () => ({}) }),
    sendMessageImpl: async (tabId) => {
      sentTabIds.push(tabId);
      if (tabId === 7) throw new Error("No tab with id: 7.");
      return { currentTime: 42, paused: false };
    },
    tabsQuery: async (query) => {
      if (!query.active) return [];
      activeQueryCount += 1;
      return activeQueryCount === 1
        ? [{ id: 7, url: "https://bilibili.com/video/BV1xx411c7mD?p=2" }]
        : [{ id: 8, url: "https://bilibili.com/video/BV1xx411c7mD?p=2" }];
    },
  });

  const result = await helpers.dispatchMessage({
    action: "relayToContent",
    payload: { action: "getCurrentTime" },
  });

  assert.deepEqual(JSON.parse(JSON.stringify(result)), {
    success: true,
    response: { currentTime: 42, paused: false },
  });
  assert.deepEqual(sentTabIds, [7, 8]);
});

test("resolves a video part from Bilibili public metadata when page state has no cid", async () => {
  let requestedUrl = "";
  const helpers = loadBackground({
    fetchImpl: async (url) => {
      requestedUrl = String(url);
      return {
        ok: true,
        json: async () => ({
          code: 0,
          data: {
            bvid: "BV1Kk9kBAEJv",
            title: "Codex tutorial",
            desc: "A public Bilibili video",
            owner: { name: "Technical UP" },
            pages: [{ page: 1, cid: 37912839956, part: "Main part", duration: 2293 }],
          },
        }),
      };
    },
  });

  const result = await helpers.getBilibiliVideoContext(
    "https://bilibili.com/video/BV1Kk9kBAEJv/?spm_id_from=333",
  );

  assert.equal(requestedUrl, "https://api.bilibili.com/x/web-interface/view?bvid=BV1Kk9kBAEJv");
  assert.deepEqual(JSON.parse(JSON.stringify(result)), {
    success: true,
    video: {
      provider: "bilibili",
      bvid: "BV1Kk9kBAEJv",
      cid: 37912839956,
      part: 1,
      canonicalUrl: "https://www.bilibili.com/video/BV1Kk9kBAEJv?p=1",
      title: "Codex tutorial",
      channelName: "Technical UP",
      description: "A public Bilibili video",
      duration: 2293,
    },
  });
});

test("uses the supplied Bilibili context when page state is incomplete", async () => {
  const helpers = loadBackground({
    fetchImpl: async (url) => {
      if (String(url).includes("/x/player/wbi/v2?")) {
        return officialSubtitleResponse({
          tracks: [{ id: 9, lan: "zh-CN", subtitle_url: "//i0.hdslb.com/zh.json" }],
        });
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ body: [{ from: 0, to: 2, content: "Current subtitle" }] }),
      };
    },
  });

  const result = await helpers.handleFetchTranscript(video, 7);

  assert.equal(result.success, true);
  assert.equal(result.transcript[0].text, "Current subtitle");
});

test("saves the current Bilibili subtitle when the note cache is empty", async () => {
  const storageData = { bd_settings: { aiApiKey: "" } };
  const helpers = loadBackground({
    storageData,
    fetchImpl: async (url) => {
      if (String(url).includes("/x/player/wbi/v2?")) {
        return officialSubtitleResponse({
          tracks: [{ id: 9, lan: "zh-CN", subtitle_url: "//i0.hdslb.com/zh.json" }],
        });
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          body: [
            { from: 0, to: 1, content: "第一句字幕。" },
            { from: 1, to: 4, content: "当前正在讲的一整段字幕。" },
            { from: 4, to: 6, content: "下一句字幕。" },
          ],
        }),
      };
    },
  });

  const result = await helpers.dispatchMessage(
    {
      action: "saveNote",
      videoId: "bilibili:BV1xx411c7mD:1002",
      video,
      timestamp: 3,
      videoTitle: "Current Bilibili video",
      channelName: "Current creator",
    },
    { tab: { id: 7 } },
  );

  assert.equal(result.success, true);
  assert.equal(result.note.rawText, "当前正在讲的一整段字幕。");
  assert.equal(result.note.text, "第一句字幕。 当前正在讲的一整段字幕。 下一句字幕。");
  assert.equal(
    result.note.timestampedUrl,
    "https://www.bilibili.com/video/BV1xx411c7mD?p=2&t=3",
  );
  assert.equal(storageData.ytd_notes.length, 1);
});

test("saves a note after resolving the current part when the page exposes no cid", async () => {
  const storageData = { bd_settings: { aiApiKey: "" } };
  const helpers = loadBackground({
    storageData,
    fetchImpl: async (url) => {
      const requestedUrl = String(url);
      if (requestedUrl.includes("/x/web-interface/view?bvid=")) {
        return {
          ok: true,
          json: async () => ({
            code: 0,
            data: {
              bvid: "BV1xx411c7mD",
              title: "Resolved Bilibili video",
              desc: "Resolved description",
              owner: { name: "Resolved creator" },
              pages: [{ page: 1, cid: 3001, duration: 480 }],
            },
          }),
        };
      }
      if (requestedUrl.includes("/x/player/wbi/v2?")) {
        return officialSubtitleResponse({
          cid: 3001,
          tracks: [{ id: 9, lan: "zh-CN", subtitle_url: "//i0.hdslb.com/resolved.json" }],
        });
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          body: [{ from: 0, to: 8, content: "从公开元数据恢复的当前字幕。" }],
        }),
      };
    },
  });

  const result = await helpers.dispatchMessage(
    {
      action: "saveNote",
      video: {
        bvid: "BV1xx411c7mD",
        url: "https://www.bilibili.com/video/BV1xx411c7mD",
        title: "Page title only",
        channelName: "Page creator only",
      },
      videoUrl: "https://www.bilibili.com/video/BV1xx411c7mD",
      timestamp: 5,
      videoTitle: "Page title only",
      channelName: "Page creator only",
    },
    { tab: { id: 7 } },
  );

  assert.equal(result.success, true);
  assert.equal(result.note.videoId, "bilibili:BV1xx411c7mD:3001");
  assert.equal(result.note.rawText, "从公开元数据恢复的当前字幕。");
  assert.equal(storageData.ytd_notes.length, 1);
});
