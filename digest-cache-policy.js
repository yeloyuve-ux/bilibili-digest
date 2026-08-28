(function exposeBilibiliDigestCachePolicy(globalScope) {
  "use strict";

  const SCHEMA_VERSION = 5;
  const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

  function isUsable(cache, now = Date.now()) {
    return Boolean(
      cache &&
        cache.schemaVersion === SCHEMA_VERSION &&
        Number.isFinite(Number(cache.timestamp)) &&
        now - Number(cache.timestamp) <= MAX_AGE_MS,
    );
  }

  const api = Object.freeze({ SCHEMA_VERSION, MAX_AGE_MS, isUsable });
  if (typeof module === "object" && module.exports) module.exports = api;
  globalScope.BilibiliDigestCachePolicy = api;
})(globalThis);
