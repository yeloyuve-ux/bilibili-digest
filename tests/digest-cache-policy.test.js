const test = require("node:test");
const assert = require("node:assert/strict");

const CachePolicy = require("../digest-cache-policy.js");

test("rejects transcript caches written before the Bilibili video identity fix", () => {
  assert.equal(CachePolicy.isUsable({ timestamp: Date.now() }), false);
  assert.equal(
    CachePolicy.isUsable({
      schemaVersion: CachePolicy.SCHEMA_VERSION,
      timestamp: Date.now(),
    }),
    true,
  );
});

test("rejects caches from before automatic captions were excluded", () => {
  assert.equal(
    CachePolicy.isUsable({ schemaVersion: 2, timestamp: Date.now() }),
    false,
  );
});

test("rejects caches from before verified official Bilibili AI captions", () => {
  assert.equal(
    CachePolicy.isUsable({ schemaVersion: 3, timestamp: Date.now() }),
    false,
  );
});

test("rejects caches from before overview language was saved", () => {
  assert.equal(
    CachePolicy.isUsable({ schemaVersion: 4, timestamp: Date.now() }),
    false,
  );
});
