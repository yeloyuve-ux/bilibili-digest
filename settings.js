/**
 * Shared, non-secret configuration helpers.
 *
 * API keys are stored in chrome.storage.local by options.js. This file contains
 * defaults and validation only, so it is safe to publish.
 */
var BD_SETTINGS = (() => {
  const STORAGE_KEY = "bd_settings";
  const DEFAULTS = Object.freeze({
    provider: "deepseek",
    aiApiKey: "",
    aiBaseUrl: "https://api.deepseek.com",
    aiModel: "deepseek-v4-flash",
  });

  function isLegacyCustom(input) {
    return !!input && input.provider === "custom";
  }

  function normalize(input = {}) {
    return {
      provider: DEFAULTS.provider,
      aiApiKey: isLegacyCustom(input)
        ? ""
        : typeof input.aiApiKey === "string"
          ? input.aiApiKey.trim()
          : "",
      aiBaseUrl: DEFAULTS.aiBaseUrl,
      aiModel: DEFAULTS.aiModel,
    };
  }

  function migrateLegacyCustom(input = {}) {
    return {
      settings: normalize(input),
      migrated: isLegacyCustom(input),
    };
  }

  function chatCompletionsUrl() {
    return `${DEFAULTS.aiBaseUrl}/chat/completions`;
  }

  function canonicalVideoUrl(video) {
    const canonicalUrl = String(video?.canonicalUrl || "").trim();
    try {
      const url = new URL(canonicalUrl);
      if (
        video?.provider !== "bilibili" ||
        url.protocol !== "https:" ||
        url.hostname !== "www.bilibili.com" ||
        !/^\/video\/BV[A-Za-z0-9]+\/?$/.test(url.pathname)
      ) {
        throw new Error("invalid");
      }
    } catch {
      throw new Error("Invalid Bilibili canonical URL.");
    }
    return canonicalUrl;
  }

  return {
    STORAGE_KEY,
    DEFAULTS,
    isLegacyCustom,
    normalize,
    migrateLegacyCustom,
    chatCompletionsUrl,
    canonicalVideoUrl,
  };
})();

if (typeof module !== "undefined" && module.exports) {
  module.exports = BD_SETTINGS;
}
