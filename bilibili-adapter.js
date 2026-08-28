(function exposeBilibiliAdapter(globalScope) {
  "use strict";

  const BILIBILI_VIDEO_ORIGIN = "https://www.bilibili.com";
  const BV_VIDEO_PATH = /^\/video\/(BV[A-Za-z0-9]+)\/?$/;

  function nonEmptyString(value) {
    return typeof value === "string" && value.trim() ? value.trim() : null;
  }

  function positiveInteger(value) {
    const normalized = typeof value === "number" ? String(value) : nonEmptyString(value);
    if (!normalized || !/^[1-9]\d*$/.test(normalized)) return null;
    const integer = Number(normalized);
    return Number.isSafeInteger(integer) ? integer : null;
  }

  function canonicalVideoUrl(bvid, part) {
    const base = `${BILIBILI_VIDEO_ORIGIN}/video/${bvid}`;
    return part ? `${base}?p=${part}` : base;
  }

  function parseVideoUrl(value) {
    if (typeof value !== "string") return null;

    let url;
    try {
      url = new URL(value);
    } catch {
      return null;
    }
    const isBilibiliVideoHost =
      url.hostname === "www.bilibili.com" || url.hostname === "bilibili.com";
    if (url.protocol !== "https:" || !isBilibiliVideoHost) return null;

    const match = url.pathname.match(BV_VIDEO_PATH);
    if (!match) return null;

    const bvid = match[1];
    const requestedPart = positiveInteger(url.searchParams.get("p"));
    return {
      bvid,
      requestedPart,
      canonicalUrl: canonicalVideoUrl(bvid, requestedPart),
    };
  }

  function createVideoKey({ bvid, cid } = {}) {
    const normalizedBvid = nonEmptyString(bvid);
    const normalizedCid = positiveInteger(cid);
    if (!normalizedBvid) throw new TypeError("Bilibili video key requires bvid");
    if (!normalizedCid) throw new TypeError("Bilibili video key requires cid");
    return `bilibili:${normalizedBvid}:${normalizedCid}`;
  }

  function normalizeVideoContext(raw) {
    if (!raw || typeof raw !== "object") {
      throw new TypeError("Bilibili video context must be an object");
    }

    const bvid = nonEmptyString(raw.bvid);
    const cid = positiveInteger(raw.cid);
    if (!bvid) throw new TypeError("Bilibili video context requires bvid");
    if (!cid) throw new TypeError("Bilibili video context requires cid");

    const parsedUrl = parseVideoUrl(raw.url || raw.canonicalUrl || "");
    const part = positiveInteger(raw.part) || parsedUrl?.requestedPart || 1;
    const duration = Number(raw.duration);

    return {
      provider: "bilibili",
      bvid,
      cid,
      part,
      canonicalUrl: canonicalVideoUrl(bvid, part),
      title: nonEmptyString(raw.title) || "",
      channelName: nonEmptyString(raw.channelName || raw.ownerName) || "",
      description: nonEmptyString(raw.description) || "",
      duration: Number.isFinite(duration) && duration >= 0 ? duration : 0,
    };
  }

  function primaryLanguage(value) {
    const language = nonEmptyString(value);
    return language ? language.toLowerCase().split("-")[0] : null;
  }

  function validTracks(tracks) {
    return Array.isArray(tracks)
      ? tracks.filter((track) => track && typeof track === "object" && nonEmptyString(track.lan))
      : [];
  }

  function isAiGeneratedTrack(track) {
    const language = nonEmptyString(track?.lan)?.toLowerCase() || "";
    return language === "ai" || language.startsWith("ai-");
  }

  function subtitleTrackLanguage(track) {
    const language = nonEmptyString(track?.lan)?.toLowerCase() || "";
    const effectiveLanguage = language.startsWith("ai-") ? language.slice(3) : language;
    return primaryLanguage(effectiveLanguage || track?.lan_doc || "");
  }

  function verifiedNativeTracks(tracks) {
    return validTracks(tracks).filter((track) => !isAiGeneratedTrack(track));
  }

  function chooseTrack(candidates, pageLanguage) {
    if (!candidates.length) return null;

    const preferredLanguage = primaryLanguage(pageLanguage);
    if (preferredLanguage) {
      const pageMatch = candidates.find(
        (track) => subtitleTrackLanguage(track) === preferredLanguage,
      );
      if (pageMatch) return pageMatch;
    }

    const chinese = candidates.find((track) => subtitleTrackLanguage(track) === "zh");
    if (chinese) return chinese;

    const english = candidates.find((track) => subtitleTrackLanguage(track) === "en");
    return english || candidates[0];
  }

  function chooseNativeTrack(tracks, pageLanguage) {
    return chooseTrack(verifiedNativeTracks(tracks), pageLanguage);
  }

  function chooseOfficialTrack(tracks, pageLanguage) {
    return chooseTrack(validTracks(tracks), pageLanguage);
  }

  function normalizedSubtitleLanguage(track) {
    const language = subtitleTrackLanguage(track);
    return language || "und";
  }

  function normalizeNativeSubtitle(payload, track) {
    if (!payload || !Array.isArray(payload.body)) {
      throw new TypeError("Bilibili subtitle payload requires a body array");
    }
    const trackId = nonEmptyString(String(track?.id ?? "")) || "unknown";
    const entries = [];

    for (const entry of payload.body) {
      const start = Number(entry?.from);
      const end = Number(entry?.to);
      const text = String(entry?.content ?? "").replace(/\s+/g, " ").trim();
      if (!text || !Number.isFinite(start) || !Number.isFinite(end)) continue;

      entries.push({
        id: `native-${trackId}-${Math.round(start * 1000)}`,
        start,
        end,
        duration: Math.max(0, end - start),
        text,
      });
    }

    return {
      source: isAiGeneratedTrack(track) ? "bilibili-ai" : "native",
      language: normalizedSubtitleLanguage(track),
      entries,
    };
  }

  const BilibiliAdapter = {
    parseVideoUrl,
    createVideoKey,
    normalizeVideoContext,
    isAiGeneratedTrack,
    verifiedNativeTracks,
    chooseNativeTrack,
    chooseOfficialTrack,
    normalizeNativeSubtitle,
  };

  if (globalScope) globalScope.BilibiliAdapter = BilibiliAdapter;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = BilibiliAdapter;
  }
})(typeof globalThis === "undefined" ? null : globalThis);
