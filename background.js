/**
 * BACKGROUND SERVICE WORKER
 *
 * This is the "brain" of the extension. It runs in the background and handles:
 * 1. Opening the side panel when the user clicks the extension icon
 * 2. Reading Bilibili native subtitles or coordinating local transcription
 * 3. Calling DeepSeek to analyze the transcript
 * 4. Sending results back to the side panel
 *
 * Think of it like a backend server — it does the heavy lifting
 * so the UI (side panel) can stay fast and responsive.
 */

// Import safe defaults and validation helpers. Secret keys live in
// chrome.storage.local and are never part of the extension source.
importScripts("settings.js", "bilibili-adapter.js");

const DEBUG = false;
const AI_PROVIDER_IDLE_TIMEOUT_MS = 50_000;
const AI_PROVIDER_HARD_TIMEOUT_MS = 120_000;
const AI_PROVIDER_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const LOCAL_TRANSCRIBER_URL = "http://127.0.0.1:8765";
const LOCAL_TRANSCRIBER_TOKEN_KEY = "bd_local_transcriber_token";
const localTranscriptionJobs = new Map();
const debugLog = (...args) => {
  if (DEBUG) console.log(...args);
};

// Prevent the Bilibili content script from reading API keys or cached data.
// Side panel, options, and service-worker contexts remain trusted.
chrome.storage.local
  .setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" })
  .catch((error) =>
    console.warn("[Bilibili Digest] Could not restrict storage access:", error),
  );

async function getSettings() {
  const stored = await chrome.storage.local.get(BD_SETTINGS.STORAGE_KEY);
  return BD_SETTINGS.normalize(stored[BD_SETTINGS.STORAGE_KEY]);
}

const promptFileCache = new Map();

async function loadPromptSection(fileName, heading, variables = {}) {
  let markdown = promptFileCache.get(fileName);
  if (!markdown) {
    const response = await fetch(chrome.runtime.getURL(`prompts/${fileName}`));
    if (!response.ok) {
      throw new Error(`无法加载提示词文件：${fileName}`);
    }
    markdown = await response.text();
    promptFileCache.set(fileName, markdown);
  }

  const marker = `## ${heading}`;
  const markerIndex = markdown.indexOf(marker);
  if (markerIndex === -1) {
    throw new Error(`未找到提示词区段：${fileName}#${heading}`);
  }
  const sectionStart = markerIndex + marker.length;
  const nextSection = markdown.indexOf("\n## ", sectionStart);
  const section = markdown.slice(
    sectionStart,
    nextSection === -1 ? markdown.length : nextSection,
  );
  const fenceMatch = section.match(/```(?:[A-Za-z0-9_-]+)?\r?\n([\s\S]*?)\r?\n```/);
  if (!fenceMatch) {
    throw new Error(`未找到提示词区段：${fileName}#${heading}`);
  }

  let prompt = fenceMatch[1];
  for (const [key, value] of Object.entries(variables)) {
    prompt = prompt.split(`{${key}}`).join(String(value ?? ""));
  }
  return prompt;
}

async function requestAiCompletion({
  messages,
  maxTokens,
  temperature,
  responseFormat,
}) {
  const settings = await getSettings();
  if (!settings.aiApiKey) {
    const error = new Error(
      "未配置 DeepSeek API 密钥，请打开 Bilibili Digest 设置。",
    );
    error.code = "NO_AI_KEY";
    throw error;
  }
  const body = {
    model: settings.aiModel,
    max_tokens: maxTokens,
    messages,
  };
  if (typeof temperature === "number") body.temperature = temperature;
  if (responseFormat) {
    body.response_format = responseFormat;
  }
  // Product features need bounded, predictable latency rather than reasoning traces.
  body.thinking = { type: "disabled" };

  const controller = new AbortController();
  let timeoutKind = "";
  let idleTimeoutId;
  let hardTimeoutId;
  const abortForTimeout = (kind) => {
    if (controller.signal.aborted) return;
    timeoutKind = kind;
    controller.abort();
  };
  const resetIdleTimeout = () => {
    clearTimeout(idleTimeoutId);
    idleTimeoutId = setTimeout(
      () => abortForTimeout("idle"),
      AI_PROVIDER_IDLE_TIMEOUT_MS,
    );
  };

  hardTimeoutId = setTimeout(
    () => abortForTimeout("hard"),
    AI_PROVIDER_HARD_TIMEOUT_MS,
  );
  resetIdleTimeout();
  try {
    const response = await fetch(
      BD_SETTINGS.chatCompletionsUrl(),
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${settings.aiApiKey}`,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      },
    );
    // Receiving headers proves DeepSeek is still making progress. DeepSeek
    // may then send blank-line body chunks while a non-streaming request queues.
    resetIdleTimeout();

    const data = await readBoundedAiResponse(response, resetIdleTimeout);
    if (!response.ok) {
      const errorData = data && typeof data === "object" ? data : {};
      const error = new Error(
        errorData.error?.message ||
          errorData.message ||
          `DeepSeek 请求失败（状态码 ${response.status}）。`,
      );
      error.status = response.status;
      throw error;
    }

    const text = data.choices?.[0]?.message?.content;
    if (typeof text !== "string" || !text.trim()) {
      const error = new Error("DeepSeek 未返回有效内容。");
      error.code = "EMPTY_AI_RESPONSE";
      throw error;
    }

    return { text, settings };
  } catch (error) {
    if (timeoutKind === "idle") {
      const timeoutError = new Error(
        "DeepSeek 请求 50 秒无响应，请重试。",
      );
      timeoutError.code = "AI_IDLE_TIMEOUT";
      throw timeoutError;
    }
    if (timeoutKind === "hard") {
      const timeoutError = new Error(
        "DeepSeek 请求超过 120 秒限制，请重试。",
      );
      timeoutError.code = "AI_HARD_TIMEOUT";
      throw timeoutError;
    }
    throw error;
  } finally {
    clearTimeout(idleTimeoutId);
    clearTimeout(hardTimeoutId);
  }
}

async function readBoundedAiResponse(response, onActivity) {
  const reader = response.body?.getReader?.();
  if (reader) {
    const decoder = new TextDecoder();
    let responseText = "";
    let responseBytes = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      // Every received chunk is activity, including DeepSeek's blank lines.
      onActivity();
      const byteLength = value?.byteLength ?? 0;
      responseBytes += byteLength;
      if (responseBytes > AI_PROVIDER_MAX_RESPONSE_BYTES) {
        await reader.cancel?.().catch(() => {});
        const error = new Error("DeepSeek 响应超过 2 MiB 限制。");
        error.code = "AI_RESPONSE_TOO_LARGE";
        throw error;
      }
      responseText += decoder.decode(value, { stream: true });
    }
    responseText += decoder.decode();
    return JSON.parse(responseText.trimStart());
  }

  // Some fetch implementations do not expose a readable stream. Preserve a
  // bounded body read for that case.
  if (typeof response.text === "function") {
    const responseText = await response.text();
    onActivity();
    const byteLength = new TextEncoder().encode(responseText).byteLength;
    if (byteLength > AI_PROVIDER_MAX_RESPONSE_BYTES) {
      const error = new Error("DeepSeek 响应超过 2 MiB 限制。");
      error.code = "AI_RESPONSE_TOO_LARGE";
      throw error;
    }
    return JSON.parse(responseText.trimStart());
  }

  // Legacy/test fetch shims may expose only json(). The hard and idle timers
  // still bound this fallback even though chunk-level activity is unavailable.
  const data = await response.json();
  onActivity();
  return data;
}

// ============================================================
// SIDE PANEL SETUP
// ============================================================

/**
 * When the user clicks the extension icon, open the side panel.
 * Chrome's Side Panel API lets us show a persistent panel alongside the page.
 */
chrome.action.onClicked.addListener((tab) => {
  // Re-enable + open without awaiting — preserves user gesture context
  chrome.sidePanel.setOptions({
    tabId: tab.id,
    path: "sidepanel.html",
    enabled: true,
  });
  chrome.sidePanel.open({ tabId: tab.id });
});

/**
 * Allow the side panel to open on any page, but it is designed for Bilibili.
 */
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });

chrome.runtime.onInstalled.addListener(({ reason }) => {
  if (reason === "install") chrome.runtime.openOptionsPage();
});

/**
 * Keep the side panel scoped to Bilibili video tabs only.
 *
 * Chrome side panels are "global" by default: once opened, the panel follows
 * you to every tab. To make Bilibili Digest behave as a Bilibili-video tool, we
 * enable the panel on Bilibili video tabs and disable it everywhere else. Disabling
 * on a tab makes Chrome hide/close the panel for that tab, so it never lingers
 * on a new tab or some other website.
 *
 * We have to react to BOTH things that can change "what tab you're looking at":
 *   - onUpdated: the current tab navigates to a new URL
 *   - onActivated: you switch to (or open) a different tab
 * The original code only handled onUpdated, which is why the panel stayed
 * visible when switching to an already-loaded non-Bilibili tab.
 */
function updatePanelForTab(tabId, url) {
  const isBilibili = BilibiliAdapter.parseVideoUrl(url || "") !== null;
  // setOptions can reject if the tab just closed — ignore that harmlessly.
  chrome.sidePanel
    .setOptions({ tabId, path: "sidepanel.html", enabled: isBilibili })
    .catch(() => {});
}

function isClosedTabError(error) {
  return /No tab with id/i.test(String(error?.message || error));
}

function isUnavailableBilibiliTabError(error) {
  return /Cannot access contents of the page|Extension manifest must request permission/i.test(
    String(error?.message || error),
  );
}

async function ensureBilibiliContentScript(tabId, { force = false } = {}) {
  if (!Number.isInteger(tabId)) {
    throw new Error("需要有效的 Bilibili 视频标签页。");
  }

  const tab = await chrome.tabs.get(tabId);
  if (!BilibiliAdapter.parseVideoUrl(tab.url || "")) {
    throw new Error("当前标签页不是 Bilibili 视频。");
  }

  if (!force) {
    try {
      const receiver = await chrome.tabs.sendMessage(tabId, {
        action: "pingBilibiliDigest",
      });
      if (receiver?.success && receiver.receiver === "bilibili-digest") {
        return { success: true };
      }
    } catch {
      // A page that was already open when the extension reloaded has no valid
      // receiver. Inject the current script below to replace its stale button.
    }
  }

  await chrome.scripting.executeScript({
    target: { tabId },
    files: ["bilibili-adapter.js", "content.js"],
  });
  return { success: true };
}

async function refreshExistingBilibiliContentScripts() {
  try {
    const tabs = await chrome.tabs.query({
      url: ["https://bilibili.com/video/*", "https://www.bilibili.com/video/*"],
    });
    await Promise.all(
      tabs
        .filter((tab) => Number.isInteger(tab.id))
        .map((tab) => ensureBilibiliContentScript(tab.id, { force: true }).catch(() => {})),
    );
  } catch {
    // Browser startup and tab shutdown can race this best-effort refresh.
  }
}

// A Chrome extension reload invalidates old content-script contexts but does
// not reload Bilibili's single-page app. Refresh existing video tabs so their
// toolbar button is owned by the current extension context.
refreshExistingBilibiliContentScripts();

async function getBilibiliVideoContext(url) {
  try {
    const parsed = BilibiliAdapter.parseVideoUrl(url);
    if (!parsed) throw new Error("当前标签页不是 Bilibili 视频。");

    const response = await fetch(
      `https://api.bilibili.com/x/web-interface/view?bvid=${encodeURIComponent(parsed.bvid)}`,
    );
    if (!response.ok) throw new Error("无法读取 Bilibili 视频信息。");

    const payload = await response.json();
    const data = payload?.data;
    if (payload?.code !== 0 || !data) {
      throw new Error(payload?.message || "无法读取 Bilibili 视频信息。");
    }

    const requestedPart = parsed.requestedPart || 1;
    const pages = Array.isArray(data.pages) ? data.pages : [];
    const page = pages.find((candidate) => Number(candidate?.page) === requestedPart);
    if (!page?.cid) throw new Error("找不到指定的 Bilibili 分 P。");

    return {
      success: true,
      video: BilibiliAdapter.normalizeVideoContext({
        bvid: data.bvid || parsed.bvid,
        cid: page.cid,
        part: page.page || requestedPart,
        title: data.title,
        channelName: data.owner?.name,
        description: data.desc,
        duration: page.duration,
        canonicalUrl: parsed.canonicalUrl,
      }),
    };
  } catch (error) {
    return { success: false, error: error.message || "无法读取当前 Bilibili 视频。" };
  }
}

async function getBilibiliNativeSubtitleMetadata(context) {
  const url = new URL("https://api.bilibili.com/x/player/wbi/v2");
  url.searchParams.set("bvid", context.bvid);
  url.searchParams.set("cid", String(context.cid));
  let response;
  try {
    response = await fetch(url.toString(), {
      credentials: "include",
      headers: { Referer: "https://www.bilibili.com/" },
    });
  } catch {
    const error = new Error("无法连接 B 站官方字幕接口。");
    error.code = "BILIBILI_SUBTITLE_API_UNREACHABLE";
    throw error;
  }
  const payload = await response.json().catch(() => null);
  if (!response.ok || payload?.code !== 0) {
    const error = new Error(payload?.message || "无法读取 B 站字幕详情。");
    error.status = response.status;
    throw error;
  }
  const page = payload.data || {};
  if (page.bvid !== context.bvid || Number(page.cid) !== context.cid) {
    const error = new Error("B 站字幕信息与当前分 P 不匹配。");
    error.code = "VIDEO_CONTEXT_CHANGED";
    throw error;
  }
  return {
    pageLanguage: page.accept_language || "",
    subtitleTracks: Array.isArray(page.subtitle?.subtitles) ? page.subtitle.subtitles : [],
    needLoginSubtitle: page.need_login_subtitle === true,
  };
}

async function getBilibiliSubtitleBody(subtitleUrl) {
  const url = normalizeSubtitleUrl(subtitleUrl);
  let response;
  try {
    response = await fetch(url, {
      credentials: "include",
      headers: {
        Referer: "https://www.bilibili.com/",
        Origin: "https://www.bilibili.com",
      },
    });
  } catch {
    const error = new Error("无法读取 B 站字幕文件。");
    error.code = "BILIBILI_SUBTITLE_FILE_UNREACHABLE";
    throw error;
  }
  if (!response.ok) return { status: response.status };
  return response.json();
}

// A tab navigated to a new URL.
chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (!changeInfo.url) return; // ignore title/favicon-only updates
  updatePanelForTab(tabId, changeInfo.url);
});

// The user switched to a different tab (or opened a new one).
chrome.tabs.onActivated.addListener(async ({ tabId }) => {
  try {
    const tab = await chrome.tabs.get(tabId);
    updatePanelForTab(tabId, tab.url);
  } catch (e) {
    // Tab vanished before we could read it — nothing to do.
  }
});

// ============================================================
// MESSAGE HANDLING
// ============================================================

/**
 * Listen for messages from the side panel and content script.
 * This is like a switchboard — different "actions" trigger different handlers.
 */
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  // We need to return true to indicate we'll respond asynchronously
  if (message.action === "ensureBilibiliContentScript") {
    ensureBilibiliContentScript(message.tabId)
      .then(sendResponse)
      .catch((error) => sendResponse({ success: false, error: error.message }));
    return true;
  }

  if (message.action === "getBilibiliVideoContext") {
    getBilibiliVideoContext(message.url)
      .then(sendResponse)
      .catch((error) => sendResponse({ success: false, error: error.message }));
    return true;
  }

  if (message.action === "fetchTranscript") {
    handleFetchTranscript(message.video, message.tabId)
      .then(sendResponse)
      .catch((err) => sendResponse({ error: err.message }));
    return true; // Keep the message channel open for async response
  }

  if (message.action === "analyzeTranscript") {
    // Pass video duration to help the AI validate timestamps
    handleAnalyzeTranscript(
      message.transcriptText,
      message.videoTitle,
      message.channelName,
      message.videoDescription,
      message.videoDuration,
      message.outputLanguage,
    )
      .then(sendResponse)
      .catch((err) => sendResponse({ error: err.message }));
    return true;
  }

  if (message.action === "explainSelection") {
    // Explain selected text using DeepSeek.
    handleExplainSelection(
      message.selectedText,
      message.transcriptContext,
      message.videoTitle,
    )
      .then(sendResponse)
      .catch((err) => sendResponse({ error: err.message }));
    return true;
  }

  if (message.action === "saveNote") {
    // Save a note at the current timestamp
    handleSaveNote(
      message.videoId,
      message.video,
      message.timestamp,
      message.videoTitle,
      message.channelName,
      message.tabId || sender.tab?.id,
      message.videoUrl,
    )
      .then(sendResponse)
      .catch((err) => sendResponse({ success: false, error: err.message }));
    return true;
  }

  if (message.action === "getNotes") {
    // Get all saved notes
    handleGetNotes(message.videoId)
      .then(sendResponse)
      .catch((err) => sendResponse({ success: false, error: err.message }));
    return true;
  }

  if (message.action === "deleteNote") {
    // Delete a specific note
    handleDeleteNote(message.noteId)
      .then(sendResponse)
      .catch((err) => sendResponse({ success: false, error: err.message }));
    return true;
  }

  // Translation: send content to DeepSeek.
  if (message.action === "translateContent") {
    handleTranslateContent(
      message.content,
      message.contentType,
      message.targetLanguage,
      message.videoTitle,
    )
      .then(sendResponse)
      .catch((err) => sendResponse({ success: false, error: err.message }));
    return true;
  }

  if (message.action === "checkConfig") {
    getSettings()
      .then((settings) =>
        sendResponse({
          hasAiKey: !!settings.aiApiKey,
        }),
      )
      .catch((error) => sendResponse({ error: error.message }));
    return true;
  }

  if (message.action === "checkLocalTranscriber") {
    checkLocalTranscriber()
      .then(sendResponse)
      .catch(() => sendResponse({ status: "not-running" }));
    return true;
  }

  if (message.action === "startLocalTranscription") {
    startLocalTranscription(message)
      .then(sendResponse)
      .catch((error) => sendResponse({ success: false, message: error.message }));
    return true;
  }

  if (message.action === "cancelLocalTranscription") {
    cancelLocalTranscription(message.jobId, message.reason || "cancelled")
      .then(() => sendResponse({ success: true }))
      .catch((error) => sendResponse({ success: false, error: error.message }));
    return true;
  }

  if (message.action === "bilibiliPlaybackEnded") {
    const job = [...localTranscriptionJobs.values()].find(
      (candidate) => candidate.videoKey === message.videoKey,
    );
    if (job) chrome.runtime.sendMessage({ action: "completeCapture", jobId: job.jobId }).catch(() => {});
    sendResponse({ success: true });
    return false;
  }

  if (message.action === "offscreenTranscriptProgress") {
    chrome.runtime.sendMessage({ ...message, action: "localTranscriptProgress" }).catch(() => {});
    sendResponse({ success: true });
    return false;
  }

  if (message.action === "offscreenTranscriptReady") {
    const job = localTranscriptionJobs.get(message.jobId);
    localTranscriptionJobs.delete(message.jobId);
    if (job?.tabId) {
      chrome.tabs
        .sendMessage(job.tabId, { action: "restorePlaybackRate" })
        .catch(() => {});
    }
    chrome.runtime.sendMessage({
      action: "localTranscriptReady",
      jobId: message.jobId,
      transcript: buildTranscriptSuccess(message.transcript),
    }).catch(() => {});
    sendResponse({ success: true });
    return false;
  }

  if (message.action === "openOptions") {
    chrome.runtime.openOptionsPage();
    sendResponse({ success: true });
    return false;
  }

  if (message.action === "openSidePanel") {
    const tabId = sender.tab?.id;
    const url = message.url || sender.tab?.url || "";
    debugLog("[Bilibili Digest BG] openSidePanel requested from tab:", tabId);

    // Re-enable the panel (it may have been disabled by auto-close) and open it.
    // IMPORTANT: we call setOptions + open synchronously (no await between them)
    // to preserve the user gesture context. Chrome requires sidePanel.open()
    // to be called within a user gesture — awaiting anything first can expire it.
    if (tabId) {
      chrome.sidePanel.setOptions({
        tabId,
        path: "sidepanel.html",
        enabled: true,
      });
      chrome.sidePanel
        .open({ tabId })
        .then(() => {
          // Broadcast to side panel to start digest (in case it's already open)
          setTimeout(() => {
            chrome.runtime
              .sendMessage({ action: "startDigestFromButton", tabId, url })
              .catch(() => {});
          }, 300);
        })
        .catch((err) => {
          console.error("[Bilibili Digest BG] openSidePanel error:", err);
        });
    } else {
      // Fallback: find the active tab
      chrome.tabs
        .query({ active: true, lastFocusedWindow: true })
        .then((tabs) => {
          if (tabs[0]) {
            chrome.sidePanel.setOptions({
              tabId: tabs[0].id,
              path: "sidepanel.html",
              enabled: true,
            });
            chrome.sidePanel.open({ tabId: tabs[0].id }).catch((err) => {
              console.error(
                "[Bilibili Digest BG] openSidePanel fallback error:",
                err,
              );
            });
            chrome.runtime
              .sendMessage({
                action: "startDigestFromButton",
                tabId: tabs[0].id,
                url: tabs[0].url || "",
              })
              .catch(() => {});
          }
        });
    }

    sendResponse({ success: true });
    return false;
  }

  // Relay messages from side panel to content script
  if (message.action === "relayToContent") {
    debugLog("[Bilibili Digest BG] Relay request:", message.payload?.action);
    (async () => {
      try {
        // The panel records the source tab. Always prefer it: the currently
        // focused tab can be chrome://extensions while transcript tracking runs.
        let tabs;
        if (Number.isInteger(message.tabId)) {
          const sourceTab = await chrome.tabs.get(message.tabId);
          if (!BilibiliAdapter.parseVideoUrl(sourceTab.url || "")) {
            sendResponse({ success: false, error: "The original Bilibili tab is no longer a video." });
            return;
          }
          tabs = [sourceTab];
        } else {
          // Legacy callers without a source tab use the active Bilibili page.
          tabs = await chrome.tabs.query({
            active: true,
            lastFocusedWindow: true,
          });
          debugLog(
            "[Bilibili Digest BG] Active tab in last focused window:",
            tabs.length,
            tabs[0]?.url,
          );

          if (!tabs[0] || !BilibiliAdapter.parseVideoUrl(tabs[0].url || "")) {
            tabs = await chrome.tabs.query({
              url: ["https://bilibili.com/video/*", "https://www.bilibili.com/video/*"],
              active: true,
            });
            debugLog("[Bilibili Digest BG] Active Bilibili tabs:", tabs.length);
          }

          if (!tabs[0]) {
            tabs = await chrome.tabs.query({
              url: ["https://bilibili.com/video/*", "https://www.bilibili.com/video/*"],
            });
            debugLog("[Bilibili Digest BG] Any Bilibili tabs:", tabs.length);
          }
        }

        if (tabs[0]) {
          debugLog(
            "[Bilibili Digest BG] Sending to tab:",
            tabs[0].id,
            "URL:",
            tabs[0].url,
          );
          let response;
          try {
            response = await chrome.tabs.sendMessage(tabs[0].id, message.payload);
          } catch (error) {
            if (isClosedTabError(error)) {
              const replacementTabs = await chrome.tabs.query({
                active: true,
                lastFocusedWindow: true,
              });
              const replacement = replacementTabs.find((candidate) =>
                BilibiliAdapter.parseVideoUrl(candidate?.url || ""),
              );
              if (!replacement?.id) {
                sendResponse({ success: false, error: "No active Bilibili tab found." });
                return;
              }
              response = await chrome.tabs.sendMessage(replacement.id, message.payload);
            } else if (isUnavailableBilibiliTabError(error)) {
              // The panel may outlive the Bilibili page's host access. Playback
              // tracking should stop quietly instead of creating an extension error.
              sendResponse({
                success: false,
                error: "The Bilibili tab is no longer available for playback tracking.",
              });
              return;
            } else if (!String(error?.message || error).includes("Receiving end does not exist")) {
              throw error;
            } else {
              // The extension may have reloaded after this Bilibili tab loaded.
              // Load the receiver into this exact tab, then retry the message once.
              await ensureBilibiliContentScript(tabs[0].id);
              response = await chrome.tabs.sendMessage(tabs[0].id, message.payload);
            }
          }

          debugLog("[Bilibili Digest BG] Got response from content:", response);
          sendResponse({ success: true, response });
        } else {
          debugLog("[Bilibili Digest BG] No Bilibili tab found");
          sendResponse({ success: false, error: "No Bilibili tab found" });
        }
      } catch (err) {
        if (isClosedTabError(err)) {
          sendResponse({ success: false, error: "The Bilibili tab changed before playback could update." });
          return;
        }
        console.error("[Bilibili Digest BG] Relay error:", err.message);
        sendResponse({ success: false, error: err.message });
      }
    })();
    return true; // Keep channel open for async response
  }
});

// ============================================================
// BILIBILI NATIVE SUBTITLES
// ============================================================
function normalizeSubtitleUrl(value) {
  const url = new URL(String(value || ""), "https://www.bilibili.com");
  const allowedHost =
    url.hostname === "bilibili.com" ||
    url.hostname.endsWith(".bilibili.com") ||
    url.hostname === "hdslb.com" ||
    url.hostname.endsWith(".hdslb.com");
  if (url.protocol !== "https:" || !allowedHost) {
    throw new Error("不支持的 Bilibili 字幕地址。");
  }
  return url.toString();
}

function formatTranscriptTimestamp(seconds) {
  const safeSeconds = Math.max(0, Math.floor(Number(seconds) || 0));
  const minutes = Math.floor(safeSeconds / 60);
  return `${minutes}:${String(safeSeconds % 60).padStart(2, "0")}`;
}

function buildTranscriptSuccess(transcript) {
  const entries = Array.isArray(transcript?.entries) ? transcript.entries : [];
  if (!entries.length) {
    return {
      success: false,
      error: "EMPTY_TRANSCRIPT",
      message: "原生字幕不包含可用内容。",
    };
  }
  return {
    success: true,
    source: transcript.source,
    transcript: entries,
    transcriptText: entries.map((entry) => entry.text).join(" "),
    transcriptTextTimestamped: entries
      .map((entry) => `[${formatTranscriptTimestamp(entry.start)}] ${entry.text}`)
      .join("\n"),
    language: transcript.language,
  };
}

function mapNativeSubtitleHttpError(status) {
  if (status === 401 || status === 403) {
    return {
      success: false,
      error: "NO_TRANSCRIPT",
      message: "字幕需要登录或没有访问权限。",
    };
  }
  if (status === 404) {
    return {
      success: false,
      error: "NO_TRANSCRIPT",
      message: "字幕地址不存在或已失效。",
    };
  }
  return {
    success: false,
    error: "NATIVE_SUBTITLE_UNAVAILABLE",
    message: "暂时无法读取原生字幕。",
  };
}

async function handleFetchTranscript(video, tabId) {
  try {
    const context = BilibiliAdapter.normalizeVideoContext(video);
    if (!Number.isInteger(tabId)) {
      throw new Error("缺少 Bilibili 标签页 ID。");
    }
    const page = await getBilibiliNativeSubtitleMetadata(context);
    const subtitleTracks = page?.subtitleTracks || [];
    const track = BilibiliAdapter.chooseOfficialTrack(
      subtitleTracks.filter((candidate) => candidate?.subtitle_url),
      page?.pageLanguage,
    );
    if (!track?.subtitle_url) {
      return {
        success: false,
        error: "NO_TRANSCRIPT",
        message: page.needLoginSubtitle
          ? "B 站未向扩展返回字幕（该视频要求登录访问）。请确认 Chrome 未阻止 bilibili.com Cookie 后重试。"
          : "此分 P 没有可访问的原生字幕。",
      };
    }

    const subtitlePayload = await getBilibiliSubtitleBody(track.subtitle_url);
    if (subtitlePayload.status && subtitlePayload.status >= 400) {
      return mapNativeSubtitleHttpError(subtitlePayload.status);
    }
    const transcript = BilibiliAdapter.normalizeNativeSubtitle(
      subtitlePayload,
      track,
    );
    return buildTranscriptSuccess(transcript);
  } catch (error) {
    console.error("Bilibili native subtitle fetch error:", error);
    if (error?.code === "VIDEO_CONTEXT_CHANGED") {
      return {
        success: false,
        error: "VIDEO_CONTEXT_CHANGED",
        message: "视频已切换；请重新开始分析。",
      };
    }
    if (error?.code === "BILIBILI_SUBTITLE_API_UNREACHABLE") {
      return {
        success: false,
        error: "NATIVE_SUBTITLE_UNAVAILABLE",
        message: "无法连接 B 站官方字幕接口。请检查网络或浏览器扩展拦截设置后重试。",
      };
    }
    if (error?.code === "BILIBILI_SUBTITLE_FILE_UNREACHABLE") {
      return {
        success: false,
        error: "NATIVE_SUBTITLE_UNAVAILABLE",
        message: "B 站官方字幕文件无法访问。请稍后重试。",
      };
    }
    if (Number.isInteger(error?.status)) return mapNativeSubtitleHttpError(error.status);
    return {
      success: false,
      error: "NATIVE_SUBTITLE_UNAVAILABLE",
      message: "暂时无法读取原生字幕。",
    };
  }
}

// ============================================================
// JSON HELPER
// ============================================================

/**
 * Parses JSON returned by an LLM, tolerating the small mistakes they sometimes
 * make. Some models occasionally emit a trailing
 * comma before a ] or }, or wraps the JSON in prose / code fences. Plain
 * JSON.parse throws on those, which is what caused the "Unexpected token ']'"
 * error on the Overview tab. This function strips fences, isolates the outer
 * JSON object, removes trailing commas, and only then parses.
 *
 * @param {string} text - The raw text from the model
 * @returns {Object} - The parsed object (throws if still unparseable)
 */
function parseLooseJson(text) {
  let cleaned = (text || "").trim();

  // Strip ```json ... ``` style code fences
  if (cleaned.startsWith("```")) {
    cleaned = cleaned.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/i, "");
  }

  // Isolate the outermost { ... } in case the model added a sentence around it
  const firstBrace = cleaned.indexOf("{");
  const lastBrace = cleaned.lastIndexOf("}");
  if (firstBrace !== -1 && lastBrace !== -1 && lastBrace > firstBrace) {
    cleaned = cleaned.slice(firstBrace, lastBrace + 1);
  }

  try {
    return JSON.parse(cleaned);
  } catch (firstError) {
    // Most common LLM slip: a trailing comma right before a } or ].
    // e.g. ["a", "b", ]  ->  ["a", "b" ]
    const repaired = cleaned.replace(/,(\s*[}\]])/g, "$1");
    return JSON.parse(repaired);
  }
}

// ============================================================
// DEEPSEEK ANALYSIS
// ============================================================

/**
 * Sends the transcript to DeepSeek for analysis.
 *
 * The prompt asks the model to produce chapters covering the whole video
 * and 3-5 key quotes with timestamps.
 *
 * @param {string} transcriptText - The full transcript as plain text
 * @param {string} videoTitle - The video title
 * @param {string} channelName - The channel name
 * @returns {Object} - { success, analysis } or { success: false, error }
 */
async function handleAnalyzeTranscript(
  transcriptText,
  videoTitle,
  channelName,
  videoDescription,
  videoDuration,
  outputLanguage,
) {
  try {
    const settings = await getSettings();
    if (!settings.aiApiKey) {
      return {
        success: false,
        error: "NO_AI_KEY",
        message: "未配置 DeepSeek API 密钥，请打开 Bilibili Digest 设置。",
      };
    }

    // Convert duration to MM:SS format for context
    // The transcript text is already prefixed with [M:SS] markers. Its LAST
    // marker is the most reliable signal of where the content actually ends —
    // more trustworthy than the duration metadata, which is sometimes missing
    // or wrong. We use the larger of (metadata duration, last transcript stamp).
    let lastTranscriptSeconds = 0;
    const stampMatches = transcriptText.match(/\[(\d+):(\d{2})\]/g) || [];
    if (stampMatches.length) {
      const last =
        stampMatches[stampMatches.length - 1].match(/\[(\d+):(\d{2})\]/);
      lastTranscriptSeconds = parseInt(last[1]) * 60 + parseInt(last[2]);
    }

    const effectiveSeconds = Math.max(
      Math.floor(videoDuration || 0),
      lastTranscriptSeconds,
    );
    const durationMinutes = Math.floor(effectiveSeconds / 60);
    const durationSeconds = Math.floor(effectiveSeconds % 60);
    const durationFormatted = `${durationMinutes}:${String(durationSeconds).padStart(2, "0")}`;
    const maxTimestampSeconds = effectiveSeconds;

    // The "last chapter must be after" threshold (75% in) forces the model to
    // cover the WHOLE video instead of front-loading chapters near the start.
    // We do NOT prescribe a chapter count — the model picks the natural splits.
    const lateThresholdSeconds = Math.floor(effectiveSeconds * 0.75);
    const lateThreshold = `${Math.floor(lateThresholdSeconds / 60)}:${String(
      lateThresholdSeconds % 60,
    ).padStart(2, "0")}`;

    const promptVariables = {
      durationFormatted,
      lateThreshold,
      maxTimestampSeconds,
      videoTitle: videoTitle || "Unknown",
      channelName: channelName || "Unknown",
      videoDescription: videoDescription || "No description available",
      transcriptText,
      outputLanguage: normalizeAnalysisOutputLanguage(outputLanguage),
    };
    const systemPrompt = await loadPromptSection(
      "analysis.md",
      "System prompt",
      promptVariables,
    );
    const userPrompt = await loadPromptSection(
      "analysis.md",
      "User prompt",
      promptVariables,
    );

    debugLog("[Bilibili Digest] Requesting video analysis", settings.aiModel);
    const { text: responseText } = await requestAiCompletion({
      maxTokens: 8192,
      responseFormat: { type: "json_object" },
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt },
      ],
    });

    // Parse the JSON, tolerating trailing commas / stray prose
    let analysis = parseLooseJson(responseText);

    // Treat every model response as untrusted data. Rebuild the supported
    // schema and derive display timestamps from validated numeric seconds.
    analysis = validateAndFixTimestamps(analysis, maxTimestampSeconds);

    return {
      success: true,
      analysis: analysis,
    };
  } catch (error) {
    console.error("Analysis error:", error);
    if (error.status === 401) {
      return {
        success: false,
        error: "INVALID_AI_KEY",
        message: "DeepSeek 拒绝了该 API 密钥。",
      };
    }
    if (error.status === 429) {
      return {
        success: false,
        error: "RATE_LIMITED",
        message: "DeepSeek 限制了此请求，请稍后重试。",
      };
    }
    return {
      success: false,
      error: error.message || "Failed to analyze transcript",
    };
  }
}

/**
 * Validates all timestamps in the analysis and fixes any that exceed video duration.
 * This is a safety net to prevent hallucinated timestamps from reaching the UI.
 *
 * @param {Object} analysis - The parsed analysis from DeepSeek
 * @param {number} maxSeconds - Maximum valid timestamp in seconds
 * @returns {Object} - Analysis with validated timestamps
 */
function validateAndFixTimestamps(analysis, maxSeconds) {
  const safeMax =
    Number.isFinite(Number(maxSeconds)) && Number(maxSeconds) > 0
      ? Number(maxSeconds)
      : Number.MAX_SAFE_INTEGER;

  // Helper to format seconds as MM:SS
  const formatTimestamp = (seconds) => {
    const mins = Math.floor(seconds / 60);
    const secs = Math.floor(seconds % 60);
    return `${mins}:${String(secs).padStart(2, "0")}`;
  };

  const safeString = (value, maxLength) =>
    typeof value === "string" ? value.trim().slice(0, maxLength) : "";
  const safeSeconds = (value) => {
    const seconds = Number(value);
    if (!Number.isFinite(seconds) || seconds < 0 || seconds > safeMax) {
      return null;
    }
    return Math.floor(seconds);
  };

  const chapters = (Array.isArray(analysis?.chapters) ? analysis.chapters : [])
    .slice(0, 100)
    .map((chapter) => {
      const seconds = safeSeconds(chapter?.timestampSeconds);
      const title = safeString(chapter?.title, 300);
      if (seconds === null || !title) return null;
      return {
        title,
        summary: safeString(chapter?.summary, 1500),
        timestampSeconds: seconds,
        timestamp: formatTimestamp(seconds),
      };
    })
    .filter(Boolean)
    .sort((a, b) => a.timestampSeconds - b.timestampSeconds);

  const keyQuotes = (
    Array.isArray(analysis?.keyQuotes) ? analysis.keyQuotes : []
  )
    .slice(0, 50)
    .map((quote) => {
      const seconds = safeSeconds(quote?.timestampSeconds);
      const text = safeString(quote?.quote, 3000);
      if (seconds === null || !text) return null;
      return {
        quote: text,
        timestampSeconds: seconds,
        timestamp: formatTimestamp(seconds),
      };
    })
    .filter(Boolean)
    .sort((a, b) => a.timestampSeconds - b.timestampSeconds);

  const keyMoments = (
    Array.isArray(analysis?.keyMoments) ? analysis.keyMoments : []
  )
    .map(safeSeconds)
    .filter((seconds) => seconds !== null)
    .slice(0, 100);

  return { chapters, keyQuotes, keyMoments };
}

// ============================================================
// EXPLAIN SELECTION
// ============================================================

/**
 * Explains selected text using DeepSeek.
 * Provides context, definitions, and clarification for complex terms.
 *
 * @param {string} selectedText - The text the user selected
 * @param {string} transcriptContext - Surrounding transcript for context
 * @param {string} videoTitle - Video title for additional context
 * @returns {Object} - { success, explanation } or { success: false, error }
 */
// ============================================================
// NOTE MANAGEMENT
// ============================================================

/**
 * Saves a note at the current timestamp.
 * Fetches the transcript if needed, finds the relevant line, and cleans it up.
 */
async function handleSaveNote(
  videoId,
  video,
  timestamp,
  videoTitle,
  channelName,
  tabId,
  videoUrl,
) {
  try {
    let resolvedVideo;
    try {
      resolvedVideo = BilibiliAdapter.normalizeVideoContext(video);
    } catch {
      const resolved = await getBilibiliVideoContext(videoUrl || video?.url || "");
      if (!resolved.success) {
        return {
          success: false,
          error: resolved.error || "未能读取当前 B 站分 P。",
        };
      }
      resolvedVideo = resolved.video;
    }

    const resolvedVideoId = BilibiliAdapter.createVideoKey(resolvedVideo);
    const canonicalVideoUrl = BD_SETTINGS.canonicalVideoUrl(resolvedVideo);
    const safeTimestamp = Math.max(0, Math.floor(Number(timestamp) || 0));

    // First, try to get the transcript from the digest cache. The side panel
    // saves digests to chrome.storage.LOCAL — this used to look in
    // storage.session (the wrong store), so it missed every time and
    // re-read the transcript source on every saved note.
    let transcript = null;
    try {
      const cached = await chrome.storage.local.get(`digest_${resolvedVideoId}`);
      if (cached[`digest_${resolvedVideoId}`]?.transcript) {
        transcript = cached[`digest_${resolvedVideoId}`].transcript;
        debugLog("[Bilibili Digest] Using cached transcript for note");
      }
    } catch (e) {
      debugLog("[Bilibili Digest] No cached transcript is available for this note");
    }

    // The player button must work before the side panel has cached this part.
    // Follow the same native-subtitle path as analysis; do not start local audio
    // transcription from a note action.
    if (!transcript) {
      const transcriptResult = await handleFetchTranscript(resolvedVideo, tabId);
      if (!transcriptResult.success) {
        return {
          success: false,
          error: transcriptResult.message || "无法读取当前分 P 的原生字幕。",
        };
      }
      transcript = transcriptResult.transcript;
    }

    // Find the transcript line at the current timestamp
    // Look for the line that contains this timestamp (or the closest one before)
    let matchedLine = null;
    let matchedIndex = 0;
    let contextLines = [];
    let beforeLine = null; // a few sentences before
    let afterLine = null; // a few sentences after

    for (let i = 0; i < transcript.length; i++) {
      const line = transcript[i];
      if (
        line.start <= safeTimestamp &&
        (!transcript[i + 1] || transcript[i + 1].start > safeTimestamp)
      ) {
        matchedLine = line;
        matchedIndex = i;

        // Build a buffer of 2 lines before and 4 lines after the target.
        // This gives the model enough text to find a natural sentence boundary
        // and complete a thought that spans multiple short caption chunks.
        const beforeLines = [];
        for (let j = 1; j <= 2 && i - j >= 0; j++) {
          beforeLines.unshift(transcript[i - j].text);
        }
        if (beforeLines.length > 0) {
          beforeLine = beforeLines.join(" ");
        }

        const afterLines = [];
        for (let j = 1; j <= 4 && i + j < transcript.length; j++) {
          afterLines.push(transcript[i + j].text);
        }
        if (afterLines.length > 0) {
          afterLine = afterLines.join(" ");
        }

        // Get broader context (8 lines before and 12 lines after) for understanding
        const startIdx = Math.max(0, i - 8);
        const endIdx = Math.min(transcript.length - 1, i + 12);
        for (let j = startIdx; j <= endIdx; j++) {
          contextLines.push(transcript[j].text);
        }
        break;
      }
    }

    if (!matchedLine) {
      // Fallback: use the last line if timestamp is beyond transcript
      matchedLine = transcript[transcript.length - 1];
      matchedIndex = transcript.length - 1;

      // Get buffer sentence (only before, since we're at the end)
      const beforeLines = [];
      for (let j = 1; j <= 2 && matchedIndex - j >= 0; j++) {
        beforeLines.unshift(transcript[matchedIndex - j].text);
      }
      if (beforeLines.length > 0) {
        beforeLine = beforeLines.join(" ");
      }

      const startIdx = Math.max(0, matchedIndex - 8);
      for (let j = startIdx; j <= matchedIndex; j++) {
        contextLines.push(transcript[j].text);
      }
    }

    // Clean up the text with DeepSeek.
    const cleanedText = await cleanupNoteText(
      matchedLine.text,
      beforeLine,
      afterLine,
      contextLines.join(" "),
      videoTitle || resolvedVideo.title,
    );

    // Format timestamp as MM:SS
    const minutes = Math.floor(safeTimestamp / 60);
    const seconds = safeTimestamp % 60;
    const formattedTimestamp = `${minutes}:${String(seconds).padStart(2, "0")}`;

    // Create timestamped URL
    const timestamped = new URL(canonicalVideoUrl);
    timestamped.searchParams.set("t", String(safeTimestamp));
    const timestampedUrl = timestamped.toString();

    // Create the note object
    const note = {
      id: `note_${Date.now()}`,
      videoId: resolvedVideoId,
      videoTitle:
        typeof videoTitle === "string"
          ? videoTitle.slice(0, 500)
          : (resolvedVideo.title || "Untitled Video").slice(0, 500),
      channelName:
        typeof channelName === "string"
          ? channelName.slice(0, 300)
          : (resolvedVideo.channelName || "").slice(0, 300),
      timestamp: formattedTimestamp,
      timestampSeconds: safeTimestamp,
      timestampedUrl: timestampedUrl,
      text: cleanedText,
      rawText: matchedLine.text,
      createdAt: Date.now(),
    };

    // Save to storage
    await saveNoteToStorage(note);

    // Notify side panel to refresh notes list
    chrome.runtime.sendMessage({ action: "noteSaved", note }).catch(() => {});

    return { success: true, note };
  } catch (error) {
    console.error("[Bilibili Digest] Save note error:", error);
    return { success: false, error: error.message };
  }
}

/**
 * Cleans up transcript lines using DeepSeek.
 * Takes the target line plus buffer sentences (1 before, 1 after).
 * Uses JSON output to prevent any preambles from appearing.
 */
async function cleanupNoteText(
  targetText,
  beforeText,
  afterText,
  fullContext,
  videoTitle,
) {
  const settings = await getSettings();
  if (!settings.aiApiKey) {
    return [beforeText, targetText, afterText].filter(Boolean).join(" ");
  }

  try {
    debugLog("[Bilibili Digest] Requesting note cleanup");
    const variables = {
      videoTitle: videoTitle || "Unknown",
      fullContext,
      beforeText: beforeText || "(none)",
      targetText,
      afterText: afterText || "(none)",
    };
    const systemPrompt = await loadPromptSection(
      "note-cleanup.md",
      "System prompt",
      variables,
    );
    const userPrompt = await loadPromptSection(
      "note-cleanup.md",
      "User prompt",
      variables,
    );
    const { text: resultText } = await requestAiCompletion({
      maxTokens: 512,
      responseFormat: { type: "json_object" },
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt },
      ],
    });

    let result = resultText.trim() || targetText;

    // Parse the JSON response (tolerating trailing commas / fences).
    try {
      const parsed = parseLooseJson(result);
      if (typeof parsed.quote === "string" && parsed.quote.trim()) {
        return parsed.quote.trim().slice(0, 3000);
      }
    } catch (parseError) {
      console.warn(
        "[Bilibili Digest] JSON parse failed for note, stripping preambles:",
        parseError,
      );
      result = result.replace(
        /^(Here'?s?( the)?( cleaned)?( version)?:?\s*)/i,
        "",
      );
      result = result.replace(
        /^(The cleaned (quote|text|version)( is)?:?\s*)/i,
        "",
      );
      result = result.replace(/^(I will.*?:?\s*)/i, "");
      result = result.replace(/^(Cleaned:?\s*)/i, "");
      result = result.replace(/^["']|["']$/g, "");
    }

    return result.slice(0, 3000);
  } catch (e) {
    console.error("[Bilibili Digest] Cleanup error:", e);
  }

  // Return combined raw text if cleanup fails
  return [beforeText, targetText, afterText].filter(Boolean).join(" ");
}

/**
 * Saves a note to chrome.storage.local
 */
async function saveNoteToStorage(note) {
  const result = await chrome.storage.local.get("ytd_notes");
  const notes = result.ytd_notes || [];
  notes.unshift(note); // Add to beginning (newest first)

  // Keep only last 100 notes to prevent storage bloat
  if (notes.length > 100) {
    notes.splice(100);
  }

  await chrome.storage.local.set({ ytd_notes: notes });
}

/**
 * Gets notes from storage, optionally filtered by video ID
 */
async function handleGetNotes(videoId) {
  try {
    const result = await chrome.storage.local.get("ytd_notes");
    let notes = result.ytd_notes || [];

    if (videoId) {
      notes = notes.filter((n) => n.videoId === videoId);
    }

    return { success: true, notes };
  } catch (error) {
    return { success: false, error: error.message };
  }
}

/**
 * Deletes a note by ID
 */
async function handleDeleteNote(noteId) {
  try {
    const result = await chrome.storage.local.get("ytd_notes");
    let notes = result.ytd_notes || [];
    notes = notes.filter((n) => n.id !== noteId);
    await chrome.storage.local.set({ ytd_notes: notes });
    return { success: true };
  } catch (error) {
    return { success: false, error: error.message };
  }
}

async function handleExplainSelection(
  selectedText,
  transcriptContext,
  videoTitle,
) {
  try {
    const settings = await getSettings();
    if (!settings.aiApiKey) {
      return {
        success: false,
        error: "NO_AI_KEY",
        message: "未配置 DeepSeek API 密钥。",
      };
    }

    const variables = {
      videoTitle: videoTitle || "Unknown",
      selectedText,
      transcriptContext: transcriptContext || "None",
    };
    const systemPrompt = await loadPromptSection(
      "explain.md",
      "System prompt",
      variables,
    );
    const userPrompt = await loadPromptSection(
      "explain.md",
      "User prompt",
      variables,
    );

    debugLog("[Bilibili Digest] Requesting selection explanation");
    const { text: explanation } = await requestAiCompletion({
      maxTokens: 1024,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt },
      ],
    });

    return {
      success: true,
      explanation: explanation.trim(),
    };
  } catch (error) {
    console.error("Explain selection error:", error);
    return {
      success: false,
      error: error.message || "Failed to explain selection",
    };
  }
}

// ============================================================
// TRANSLATION — Translate transcript batches into Simplified Chinese or English
// ============================================================
// Uses a low temperature for consistent, natural translations.

/**
 * Shared base rules that every translation prompt includes.
 * These ensure translations sound natural rather than machine-translated.
 *
 * @param {string} targetLanguage - 'zh' or 'en'
 * @returns {Promise<string>} - The base translation rules
 */
async function getTranslationBaseRules(targetLanguage) {
  if (targetLanguage !== "zh" && targetLanguage !== "en") {
    throw new Error(`不支持的翻译目标：${targetLanguage}`);
  }
  const langName = targetLanguage === "zh" ? "Simplified Chinese" : "English";
  const langSpecific = await loadPromptSection(
    "translation.md",
    targetLanguage === "zh" ? "Chinese rules" : "English rules",
  );
  return loadPromptSection("translation.md", "Shared base rules", {
    langName,
    langSpecific,
  });
}

function validateTranscriptBatchRequest(content) {
  const segments = content?.segments;
  if (!Array.isArray(segments) || segments.length < 1 || segments.length > 4) {
    throw new Error("字幕翻译需要 1 至 4 个片段。");
  }

  const seenIds = new Set();
  let totalCharacters = 0;
  const normalized = segments.map((segment) => {
    const id = typeof segment?.id === "string" ? segment.id.trim() : "";
    const text = typeof segment?.text === "string" ? segment.text.trim() : "";
    if (!/^[A-Za-z0-9:_-]{1,128}$/.test(id) || seenIds.has(id)) {
      throw new Error("字幕翻译片段 ID 必须唯一且稳定。");
    }
    if (!text || text.length > 4000) {
      throw new Error("字幕翻译片段文本无效或过长。");
    }
    seenIds.add(id);
    totalCharacters += text.length;
    return { id, text };
  });
  if (totalCharacters > 12000) {
    throw new Error("字幕翻译批次过大。");
  }
  return normalized;
}

function looksLikeTargetLanguageTranslation(text, sourceText, targetLanguage) {
  if (targetLanguage === "en") {
    const hanCharacters = (sourceText.match(/[\u3400-\u9fff]/g) || []).length;
    return hanCharacters < 3 || /[A-Za-z]/.test(text);
  }
  const latinLetters = (sourceText.match(/[A-Za-z]/g) || []).length;
  if (latinLetters < 20) return true;
  return /[\u3400-\u9fff]/.test(text);
}

/**
 * Aligns untrusted model output by exact stable ID. Missing, duplicated,
 * unknown, empty, or values in the wrong target language become explicit row errors.
 */
function normalizeTranslatedSegmentBatch(parsed, sourceSegments, targetLanguage = "zh") {
  const candidates = Array.isArray(parsed?.segments) ? parsed.segments : [];
  const sourceById = new Map(sourceSegments.map((segment) => [segment.id, segment]));
  const translatedById = new Map();

  candidates.forEach((candidate) => {
    if (
      typeof candidate?.id !== "string" ||
      typeof candidate?.text !== "string" ||
      !sourceById.has(candidate.id) ||
      translatedById.has(candidate.id)
    ) {
      return;
    }
    const text = candidate.text.trim();
    const source = sourceById.get(candidate.id);
    if (text && looksLikeTargetLanguageTranslation(text, source.text, targetLanguage)) {
      translatedById.set(candidate.id, text);
    }
  });

  return {
    segments: sourceSegments.map((source) => ({
      id: source.id,
      text: translatedById.get(source.id) || "",
      error: translatedById.has(source.id)
        ? ""
        : `Missing or invalid ${targetLanguage === "zh" ? "Chinese" : "English"} translation`,
    })),
  };
}

/**
 * Translates content using DeepSeek.
 * @param {Object} content - JSON object containing semantic transcript segments
 * @param {string} contentType - Must be 'transcriptBatch'
 * @param {string} targetLanguage - 'zh' for Simplified Chinese or 'en' for English
 * @param {string} videoTitle - The video title (for context)
 * @returns {Object} - { success, translatedContent } or { success: false, error }
 */
async function handleTranslateContent(
  content,
  contentType,
  targetLanguage,
  videoTitle,
) {
  try {
    if (targetLanguage !== "zh" && targetLanguage !== "en") {
      return {
        success: false,
        error: `Unsupported translation target: ${String(targetLanguage)}`,
      };
    }
    if (contentType !== "transcriptBatch") {
      return {
        success: false,
        error: `Unsupported translation content type: ${String(contentType)}`,
      };
    }

    const settings = await getSettings();
    if (!settings.aiApiKey) {
      return { success: false, error: "未配置 DeepSeek API 密钥。" };
    }

    const sourceSegments = validateTranscriptBatchRequest(content);
    const langName = targetLanguage === "zh" ? "Simplified Chinese" : "English";
    const baseRules = await getTranslationBaseRules(targetLanguage);
    const systemPrompt = await loadPromptSection(
      "translation.md",
      "Transcript batch translation",
      {
        langName,
        videoTitle: videoTitle || "Unknown",
        baseRules,
      },
    );
    const userContent = JSON.stringify({ segments: sourceSegments });
    const translationOptions = {
      temperature: 0.2,
      maxTokens: 1536,
      responseFormat: { type: "json_object" },
    };
    let result = await callAiTranslation(
      systemPrompt,
      userContent,
      translationOptions,
    );
    let parsed = null;
    let needsRetry = result.code === "EMPTY_AI_RESPONSE";

    if (result.success) {
      try {
        parsed = parseLooseJson(result.text);
      } catch {
        needsRetry = true;
      }
    } else if (!needsRetry) {
      return result;
    }

    // JSON mode can still yield malformed content (for example, an unescaped
    // quotation mark inside a translated sentence). Retry that one batch once
    // with a strict reminder and without response_format.
    if (needsRetry) {
      result = await callAiTranslation(
        `${systemPrompt}\n\nReturn exactly one syntactically valid JSON object. Escape quotation marks inside string values. Do not include prose or code fences.`,
        userContent,
        {
          temperature: translationOptions.temperature,
          maxTokens: translationOptions.maxTokens,
        },
      );
      if (!result.success) return result;
      parsed = parseLooseJson(result.text);
    }

    const aligned = normalizeTranslatedSegmentBatch(
      parsed,
      sourceSegments,
      targetLanguage,
    );
    if (!aligned.segments.some((segment) => segment.text)) {
      return {
        success: false,
        error: `翻译未返回有效的${targetLanguage === "zh" ? "中文" : "英文"}片段。`,
      };
    }
    return { success: true, translatedContent: aligned };
  } catch (error) {
    console.error("[Bilibili Digest] Translation error:", error);
    return { success: false, error: error.message || "翻译失败。" };
  }
}

/**
 * Makes a single DeepSeek call for translation.
 * Uses temperature 0.3 for consistent, predictable translations.
 *
 * @param {string} systemPrompt - The system-level instructions
 * @param {string} userContent - The user message (content to translate)
 * @returns {Object} - { success, text } or { success: false, error }
 */
async function callAiTranslation(
  systemPrompt,
  userContent,
  { temperature = 0.3, maxTokens = 8192, responseFormat } = {},
) {
  try {
    const { text } = await requestAiCompletion({
      temperature,
      maxTokens,
      responseFormat,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userContent },
      ],
    });

    return { success: true, text };
  } catch (error) {
    if (error.status === 429) {
      return {
        success: false,
        error: "请求过于频繁，请稍后重试。",
        code: "RATE_LIMITED",
      };
    }
    return { success: false, error: error.message, code: error.code };
  }
}

async function localFetch(path, options = {}) {
  return fetch(`${LOCAL_TRANSCRIBER_URL}${path}`, options);
}

function normalizeAnalysisOutputLanguage(outputLanguage) {
  if (outputLanguage === "Simplified Chinese" || outputLanguage === "English") {
    return outputLanguage;
  }
  return "the transcript's original language";
}

async function checkLocalTranscriber() {
  try {
    const response = await localFetch("/v1/health");
    const health = await response.json();
    return response.ok && health.listenAddress === "127.0.0.1:8765"
      ? { status: "ready" }
      : { status: "not-running" };
  } catch {
    return { status: "not-running" };
  }
}

async function ensureLocalPairing() {
  const stored = await chrome.storage.local.get(LOCAL_TRANSCRIBER_TOKEN_KEY);
  const token = stored[LOCAL_TRANSCRIBER_TOKEN_KEY] || crypto.randomUUID();
  const response = await localFetch("/v1/pair", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token }),
  });
  if (!response.ok) throw new Error("无法与本地转写服务配对。");
  await chrome.storage.local.set({ [LOCAL_TRANSCRIBER_TOKEN_KEY]: token });
  return token;
}

async function ensureOffscreenDocument() {
  const hasDocument = await chrome.offscreen.hasDocument?.();
  if (hasDocument) return;
  await chrome.offscreen.createDocument({
    url: "offscreen.html",
    reasons: ["USER_MEDIA"],
    justification: "Record user-confirmed Bilibili tab audio for local Whisper transcription",
  });
}

async function startLocalTranscription({ video, tabId }) {
  const context = BilibiliAdapter.normalizeVideoContext(video);
  const page = await chrome.tabs.sendMessage(tabId, { action: "getBilibiliContext" });
  const active = BilibiliAdapter.normalizeVideoContext(page);
  if (BilibiliAdapter.createVideoKey(context) !== BilibiliAdapter.createVideoKey(active)) {
    throw new Error("当前 Bilibili 分 P 已变化，请重新开始。 ");
  }
  if ((await checkLocalTranscriber()).status !== "ready") {
    return { success: false, message: "本地转写服务未运行。" };
  }
  const token = await ensureLocalPairing();
  const createResponse = await localFetch("/v1/jobs", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-BD-Local-Token": token },
    body: JSON.stringify({ video: context }),
  });
  if (!createResponse.ok) throw new Error("无法创建本地转写任务。 ");
  const { jobId } = await createResponse.json();
  localTranscriptionJobs.set(jobId, {
    jobId,
    tabId,
    token,
    videoKey: BilibiliAdapter.createVideoKey(context),
  });
  try {
    const playback = await chrome.tabs.sendMessage(tabId, {
      action: "playFromStartAtNormalSpeed",
    });
    if (!playback?.success) throw new Error(playback?.error || "无法开始播放。 ");
    await ensureOffscreenDocument();
    const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tabId });
    await chrome.runtime.sendMessage({
      action: "startCapture",
      streamId,
      jobId,
      token,
      localBaseUrl: LOCAL_TRANSCRIBER_URL,
      chunkMillis: 300000,
    });
    return { success: true, jobId };
  } catch (error) {
    await cancelLocalTranscription(jobId, "start-failed");
    await chrome.tabs.sendMessage(tabId, { action: "restorePlaybackRate" }).catch(() => {});
    throw error;
  }
}

async function cancelLocalTranscription(jobId, reason) {
  const job = localTranscriptionJobs.get(jobId);
  if (!job) return;
  await chrome.runtime.sendMessage({ action: "cancelCapture", jobId, reason }).catch(() => {});
  await localFetch(`/v1/jobs/${encodeURIComponent(jobId)}/cancel`, {
    method: "POST",
    headers: { "X-BD-Local-Token": job.token },
  }).catch(() => {});
  await chrome.tabs.sendMessage(job.tabId, { action: "restorePlaybackRate" }).catch(() => {});
  localTranscriptionJobs.delete(jobId);
}

// Pure validators are exposed for the repository's Node tests only.
globalThis.__YTD_TRANSLATION_TESTING__ = {
  requestAiCompletion,
  callAiTranslation,
  handleAnalyzeTranscript,
  validateTranscriptBatchRequest,
  normalizeTranslatedSegmentBatch,
  normalizeAnalysisOutputLanguage,
  handleTranslateContent,
};

globalThis.__BD_TRANSCRIPT_TESTING__ = {
  handleFetchTranscript,
  handleSaveNote,
  normalizeSubtitleUrl,
  buildTranscriptSuccess,
  mapNativeSubtitleHttpError,
  ensureBilibiliContentScript,
  getBilibiliVideoContext,
  getBilibiliNativeSubtitleMetadata,
  refreshExistingBilibiliContentScripts,
};
