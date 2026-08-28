(function initializeBilibiliDigestContentScript() {
const DEBUG = false;
// This is intentionally generated per script evaluation, not per extension
// version. Reloading the same unpacked extension invalidates old click
// listeners, so a newly injected script must replace even a same-version button.
const DIGEST_BUTTON_INSTANCE = `${Date.now()}-${Math.random()}`;
const NOTE_BUTTON_INSTANCE = `${Date.now()}-${Math.random()}`;
const debugLog = (...args) => {
  if (DEBUG) console.log(...args);
};

let digestButton = null;
let noteButton = null;
let noteButtonTimer = null;
let noteKeyboardListenerAdded = false;
let lastVideoUrl = "";
let previousPlaybackRate = null;
let observedPlayer = null;
let observedPlayerEnded = null;

function currentPlayer() {
  return document.querySelector("video");
}

function readEmbeddedState(name) {
  const direct = window[name];
  if (direct && typeof direct === "object") return direct;

  const marker = `window.${name}=`;
  for (const script of document.querySelectorAll("script")) {
    const source = script.textContent || "";
    const markerIndex = source.indexOf(marker);
    if (markerIndex === -1) continue;
    const jsonStart = source.indexOf("{", markerIndex + marker.length);
    if (jsonStart === -1) continue;

    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let index = jsonStart; index < source.length; index += 1) {
      const character = source[index];
      if (inString) {
        if (escaped) escaped = false;
        else if (character === "\\") escaped = true;
        else if (character === '"') inString = false;
        continue;
      }
      if (character === '"') inString = true;
      else if (character === "{") depth += 1;
      else if (character === "}") {
        depth -= 1;
        if (depth === 0) {
          try {
            return JSON.parse(source.slice(jsonStart, index + 1));
          } catch {
            break;
          }
        }
      }
    }
  }
  return null;
}

function subtitleTracksFrom(state, playInfo) {
  const candidates = [
    state?.videoData?.subtitle?.list,
    state?.subtitle?.list,
    playInfo?.data?.subtitle?.subtitles,
    playInfo?.subtitle?.subtitles,
  ];
  const tracks = candidates.find(Array.isArray) || [];
  return tracks
    .filter((track) => track && typeof track === "object")
    .map((track) => ({
      ...track,
      id: track.id ?? track.id_str ?? track.lan,
      subtitle_url: track.subtitle_url || track.url || "",
    }));
}

function readBilibiliPageStateAndDom() {
  const state = readEmbeddedState("__INITIAL_STATE__") || {};
  const playInfo = readEmbeddedState("__playinfo__") || {};
  const parsedUrl = BilibiliAdapter.parseVideoUrl(window.location.href);
  const videoData = state.videoData || state.video_info || {};
  const pages = Array.isArray(videoData.pages) ? videoData.pages : [];
  const currentPart = parsedUrl?.requestedPart || 1;
  const selectedPage = pages[currentPart - 1] || pages.find((page) => page?.cid === videoData.cid);
  const player = currentPlayer();

  return {
    bvid: videoData.bvid || state.bvid || parsedUrl?.bvid,
    cid:
      selectedPage?.cid ||
      videoData.cid ||
      state.cid ||
      playInfo?.data?.cid ||
      playInfo?.cid,
    part: selectedPage?.page || currentPart,
    url: window.location.href,
    title:
      videoData.title ||
      document.querySelector(".video-title")?.textContent ||
      document.title.replace(/_哔哩哔哩_bilibili$/i, "").trim(),
    channelName:
      videoData.owner?.name ||
      state.upData?.name ||
      document.querySelector(".up-name")?.textContent ||
      "",
    description:
      videoData.desc || document.querySelector(".desc-info-text")?.textContent || "",
    duration: Number(videoData.duration) || Number(player?.duration) || 0,
    subtitleTracks: subtitleTracksFrom(state, playInfo),
    pageLanguage: document.documentElement.lang || navigator.language || "",
  };
}

function currentBilibiliContext() {
  return BilibiliAdapter.normalizeVideoContext(readBilibiliPageStateAndDom());
}

function isBilibiliVideoPage() {
  return BilibiliAdapter.parseVideoUrl(window.location.href) !== null;
}

function isVisible(element) {
  if (!element || !element.isConnected) return false;
  const rect = element.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return false;
  const style = window.getComputedStyle(element);
  return style.display !== "none" && style.visibility !== "hidden";
}

function findDigestButtonHost() {
  const selectors = [
    "#arc_toolbar_report .video-toolbar-left",
    ".video-toolbar-left",
    "#arc_toolbar_report",
    ".video-toolbar",
  ];
  for (const selector of selectors) {
    const host = Array.from(document.querySelectorAll(selector)).find(isVisible);
    if (host) return host;
  }
  return null;
}

function removeDigestButtonsExcept(host) {
  for (const button of document.querySelectorAll("#bd-digest-button")) {
    if (button.parentElement !== host) button.remove();
  }
}

function createDigestButton() {
  const button = document.createElement("button");
  button.id = "bd-digest-button";
  button.dataset.bdDigestInstance = DIGEST_BUTTON_INSTANCE;
  button.type = "button";
  button.textContent = "视频分析";
  button.setAttribute("aria-label", "打开视频分析面板");
  button.style.cssText = [
    "margin-left: 12px",
    "padding: 0 12px",
    "height: 30px",
    "border: 0",
    "border-radius: 15px",
    "background: #00aeec",
    "color: #fff",
    "font-size: 13px",
    "font-weight: 600",
    "cursor: pointer",
  ].join(";");
  button.addEventListener("click", async (event) => {
    event.preventDefault();
    event.stopPropagation();
    try {
      await chrome.runtime.sendMessage({
        action: "openSidePanel",
        url: window.location.href,
      });
    } catch (error) {
      console.error("[Bilibili Digest] Failed to open side panel:", error);
    }
  });
  return button;
}

function replaceDigestButton(button) {
  const replacement = createDigestButton();
  button.replaceWith(replacement);
  return replacement;
}

function injectDigestButton() {
  const host = findDigestButtonHost();
  if (!host) return false;
  removeDigestButtonsExcept(host);
  const existing = host.querySelector("#bd-digest-button");
  if (existing) {
    digestButton =
      existing.dataset.bdDigestInstance === DIGEST_BUTTON_INSTANCE
        ? existing
        : replaceDigestButton(existing);
    return true;
  }
  digestButton = createDigestButton();
  host.appendChild(digestButton);
  return true;
}

function noteButtonHost() {
  const player = currentPlayer();
  if (!player) return null;
  return (
    player.closest?.(
      ".bpx-player-container, .bpx-player-video-wrap, .bpx-player-primary-area, #bilibiliPlayer",
    ) || player.parentElement
  );
}

function showNoteButton() {
  if (!noteButton) return;
  noteButton.style.opacity = "1";
  noteButton.style.pointerEvents = "auto";
}

function hideNoteButton() {
  if (!noteButton) return;
  noteButton.style.opacity = "0";
  noteButton.style.pointerEvents = "none";
}

function resetNoteButtonTimer() {
  clearTimeout(noteButtonTimer);
  noteButtonTimer = setTimeout(hideNoteButton, 2000);
}

function showNoteToast(message, isError = false) {
  if (!document.body || typeof document.createElement !== "function") return;
  document.getElementById("bd-note-toast")?.remove();
  const toast = document.createElement("div");
  toast.id = "bd-note-toast";
  toast.textContent = message;
  toast.style.cssText = [
    "position:fixed",
    "right:20px",
    "bottom:20px",
    "z-index:2147483647",
    `background:${isError ? "#f56c6c" : "#00aeec"}`,
    "color:#fff",
    "padding:10px 14px",
    "border-radius:8px",
    "font-size:13px",
    "font-weight:600",
    "box-shadow:0 4px 14px rgba(0,0,0,.2)",
  ].join(";");
  document.body.appendChild(toast);
  setTimeout(() => toast.remove(), 3000);
}

async function saveCurrentNote() {
  const player = currentPlayer();
  if (!player) {
    showNoteToast("未找到 B 站播放器，无法保存笔记。", true);
    return;
  }

  const pageVideo = readBilibiliPageStateAndDom();
  let video = pageVideo;
  let videoId;
  try {
    video = BilibiliAdapter.normalizeVideoContext(pageVideo);
    videoId = BilibiliAdapter.createVideoKey(video);
  } catch {
    // Newer Bilibili pages can defer their page-state payload, leaving the
    // content script with a BVID but no CID. Let the background resolve the
    // current part through Bilibili's public metadata instead of rejecting a
    // valid player interaction here.
  }

  const originalText = noteButton?.innerHTML || "";
  if (noteButton) {
    noteButton.textContent = "保存中…";
    noteButton.style.pointerEvents = "none";
  }

  try {
    const result = await chrome.runtime.sendMessage({
      action: "saveNote",
      videoId,
      video,
      videoUrl: window.location.href,
      timestamp: Math.max(0, Math.floor(Number(player.currentTime) || 0) - 3),
      videoTitle: video.title,
      channelName: video.channelName,
    });
    if (!result?.success) {
      showNoteToast(result?.error || "保存笔记失败。", true);
      return;
    }
    showNoteToast(`已保存 ${result.note?.timestamp || "当前"} 的笔记`);
  } catch {
    showNoteToast("保存笔记失败。", true);
  } finally {
    setTimeout(() => {
      if (!noteButton) return;
      noteButton.innerHTML = originalText;
      noteButton.style.pointerEvents = "auto";
      showNoteButton();
      resetNoteButtonTimer();
    }, 1200);
  }
}

function createNoteButton() {
  const button = document.createElement("button");
  button.id = "bd-note-button";
  button.dataset.bdNoteInstance = NOTE_BUTTON_INSTANCE;
  button.type = "button";
  button.setAttribute("aria-label", "保存当前字幕笔记");
  button.innerHTML = "<span>📝</span><span>笔记</span>";
  button.style.cssText = [
    "position:absolute",
    "top:16px",
    "right:16px",
    "z-index:10000",
    "display:flex",
    "align-items:center",
    "gap:6px",
    "padding:8px 13px",
    "border:0",
    "border-radius:999px",
    "background:#00aeec",
    "color:#fff",
    "font-size:13px",
    "font-weight:600",
    "cursor:pointer",
    "box-shadow:0 4px 14px rgba(0,0,0,.3)",
    "transition:opacity .18s ease,transform .18s ease,background .18s ease",
    "opacity:0",
    "pointer-events:none",
  ].join(";");
  button.addEventListener("mouseenter", () => {
    button.style.background = "#0096d6";
    button.style.transform = "translateY(-1px)";
  });
  button.addEventListener("mouseleave", () => {
    button.style.background = "#00aeec";
    button.style.transform = "translateY(0)";
  });
  button.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    saveCurrentNote();
  });
  return button;
}

function injectNoteButton() {
  if (!isBilibiliVideoPage()) return false;
  const host = noteButtonHost();
  if (!host) return false;

  for (const button of document.querySelectorAll("#bd-note-button")) {
    if (button.parentElement !== host) button.remove();
  }

  const existing = host.querySelector?.("#bd-note-button");
  if (existing?.dataset.bdNoteInstance === NOTE_BUTTON_INSTANCE) {
    noteButton = existing;
    return true;
  }
  existing?.remove();

  if (window.getComputedStyle(host).position === "static") {
    host.style.position = "relative";
  }
  noteButton = createNoteButton();
  host.addEventListener("mouseenter", () => {
    showNoteButton();
    resetNoteButtonTimer();
  });
  host.addEventListener("mousemove", () => {
    showNoteButton();
    resetNoteButtonTimer();
  });
  host.addEventListener("mouseleave", () => {
    clearTimeout(noteButtonTimer);
    hideNoteButton();
  });
  host.appendChild(noteButton);
  return true;
}

function isTypingInEditableElement() {
  const active = document.activeElement;
  return !!(
    active &&
    (active.tagName === "INPUT" || active.tagName === "TEXTAREA" || active.isContentEditable)
  );
}

function handleNoteKeyboardShortcut(event) {
  if (!isBilibiliVideoPage()) return;
  if (event.key !== "n" && event.key !== "N") return;
  if (event.ctrlKey || event.altKey || event.metaKey || isTypingInEditableElement()) return;
  event.preventDefault();
  event.stopPropagation();
  showNoteButton();
  resetNoteButtonTimer();
  saveCurrentNote();
}

function ensureNoteKeyboardListener() {
  if (noteKeyboardListenerAdded) return;
  document.addEventListener("keydown", handleNoteKeyboardShortcut);
  noteKeyboardListenerAdded = true;
}

function notifyPlaybackEnded() {
  let context;
  try {
    context = currentBilibiliContext();
  } catch {
    return;
  }
  chrome.runtime
    .sendMessage({
      action: "bilibiliPlaybackEnded",
      videoKey: BilibiliAdapter.createVideoKey(context),
    })
    .catch(() => {});
}

function observePlayerEnded() {
  const player = currentPlayer();
  if (!player || player === observedPlayer) return;
  if (observedPlayer && observedPlayerEnded) {
    observedPlayer.removeEventListener("ended", observedPlayerEnded);
  }
  observedPlayer = player;
  observedPlayerEnded = notifyPlaybackEnded;
  observedPlayer.addEventListener("ended", observedPlayerEnded);
}

function handleNavigation() {
  if (window.location.href === lastVideoUrl) return;
  lastVideoUrl = window.location.href;
  digestButton?.remove();
  digestButton = null;
  noteButton?.remove();
  noteButton = null;
  clearTimeout(noteButtonTimer);
  noteButtonTimer = null;
  setTimeout(() => {
    injectDigestButton();
    injectNoteButton();
    observePlayerEnded();
  }, 300);
}

function seekToTimestamp(seconds) {
  const player = currentPlayer();
  if (!player) return { success: false, error: "Bilibili player was not found." };
  player.currentTime = Math.max(0, Number(seconds) || 0);
  if (player.paused) player.play().catch(() => {});
  return { success: true };
}

async function playFromStartAtNormalSpeed() {
  const player = currentPlayer();
  if (!player) return { success: false, error: "Bilibili player was not found." };
  previousPlaybackRate = player.playbackRate;
  player.currentTime = 0;
  player.playbackRate = 1;
  try {
    await player.play();
    return { success: true, previousPlaybackRate };
  } catch (error) {
    player.playbackRate = previousPlaybackRate;
    return { success: false, error: error.message || "Could not start playback." };
  }
}

function restorePlaybackRate() {
  const player = currentPlayer();
  if (player && Number.isFinite(previousPlaybackRate)) {
    player.playbackRate = previousPlaybackRate;
  }
  previousPlaybackRate = null;
  return { success: true };
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message.action === "pingBilibiliDigest") {
    sendResponse({ success: true, receiver: "bilibili-digest" });
    return false;
  }
  if (message.action === "getBilibiliContext") {
    try {
      const context = currentBilibiliContext();
      sendResponse({
        ...context,
        subtitleTracks: readBilibiliPageStateAndDom().subtitleTracks,
        pageLanguage: readBilibiliPageStateAndDom().pageLanguage,
      });
    } catch (error) {
      sendResponse({ error: error.message || "Could not read this Bilibili part." });
    }
    return false;
  }
  if (message.action === "getCurrentTime") {
    const player = currentPlayer();
    sendResponse({ currentTime: Number(player?.currentTime) || 0, paused: player?.paused !== false });
    return false;
  }
  if (message.action === "seekTo") {
    sendResponse(seekToTimestamp(message.seconds));
    return false;
  }
  if (message.action === "playFromStartAtNormalSpeed") {
    playFromStartAtNormalSpeed().then(sendResponse);
    return true;
  }
  if (message.action === "restorePlaybackRate") {
    sendResponse(restorePlaybackRate());
    return false;
  }
  if (message.action === "highlightMoments" || message.action === "showNoteSavedFeedback") {
    sendResponse({ success: true });
    return false;
  }
  sendResponse({ success: false, error: "Unknown action" });
  return false;
});

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", handleNavigation, { once: true });
} else {
  handleNavigation();
}

ensureNoteKeyboardListener();

new MutationObserver(() => {
  injectDigestButton();
  injectNoteButton();
  observePlayerEnded();
}).observe(document.documentElement, { childList: true, subtree: true });

setInterval(handleNavigation, 500);
})();
