const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const source = fs.readFileSync(
  path.resolve(__dirname, "..", "sidepanel.js"),
  "utf8",
);

test("playback relays keep the originating Bilibili tab id", () => {
  const relays = source.match(/action: "relayToContent",[\s\S]{0,220}?tabId: bilibiliTabId/g) || [];
  assert.equal(relays.length, 3);
});
