const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.resolve(__dirname, "..", "content.js"), "utf8");

function createContentScriptSandbox() {
  const document = {
    readyState: "loading",
    documentElement: {},
    addEventListener() {},
    querySelector() {
      return null;
    },
    querySelectorAll() {
      return [];
    },
  };
  const sandbox = {
    document,
    window: { location: { href: "https://www.bilibili.com/video/BV1xx411c7mD" } },
    navigator: { language: "zh-CN" },
    chrome: {
      runtime: {
        sendMessage: async () => ({}),
        onMessage: { addListener() {} },
      },
    },
    BilibiliAdapter: {
      parseVideoUrl: () => null,
      normalizeVideoContext: (value) => value,
      createVideoKey: () => "test-key",
    },
    MutationObserver: class {
      observe() {}
    },
    setInterval() {},
    setTimeout() {},
    console,
  };
  sandbox.globalThis = sandbox;
  return sandbox;
}

test("can inject the Bilibili page script twice after an extension reload", () => {
  const sandbox = createContentScriptSandbox();

  vm.runInNewContext(source, sandbox);
  assert.doesNotThrow(() => vm.runInNewContext(source, sandbox));
});
