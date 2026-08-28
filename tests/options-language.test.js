const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const options = require("../options.js");
const root = path.resolve(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");

test("settings describe Bilibili Digest and DeepSeek-only text features", () => {
  const html = read("options.html");
  assert.equal(options.translate("en", "pageTitle"), "Bilibili Digest Settings");
  assert.equal(options.translate("zh-CN", "pageTitle"), "Bilibili Digest 设置");
  assert.match(html, /id="aiApiKey"/);
  assert.doesNotMatch(html, /supadataApiKey|Supadata/i);
  assert.doesNotMatch(read("options.js"), /Supadata/i);
});

test("language buttons retain an accessible pressed state", () => {
  const buttons = ["en", "zh-CN"].map((language) => ({ dataset: { language }, setAttribute(name, value) { this[name] = value; } }));
  options.updateLanguageButtonState(buttons, "zh-CN");
  assert.equal(buttons[0]["aria-pressed"], "false");
  assert.equal(buttons[1]["aria-pressed"], "true");
});

test("fresh settings default to Chinese while an explicit English choice persists", async () => {
  const storage = options.createStorageAdapter(null, null);
  const html = read("options.html");

  assert.equal(await options.readPreferredLanguage(storage), "zh-CN");
  assert.match(html, /<html lang="zh-CN">/);
  assert.match(html, /data-language="zh-CN"[\s\S]*?>\s*中文界面/);

  await options.persistPreferredLanguage(storage, "en");
  assert.equal(await options.readPreferredLanguage(storage), "en");
});
