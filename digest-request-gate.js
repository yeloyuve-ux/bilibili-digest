(function exposeBilibiliDigestRequestGate(globalScope) {
  "use strict";

  function create() {
    let generation = 0;

    return Object.freeze({
      begin(videoId) {
        generation += 1;
        return Object.freeze({ generation, videoId });
      },
      isCurrent(request) {
        return Boolean(request) && request.generation === generation;
      },
    });
  }

  const api = Object.freeze({ create });
  if (typeof module === "object" && module.exports) module.exports = api;
  globalScope.BilibiliDigestRequestGate = api;
})(globalThis);
