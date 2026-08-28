let capture = null;

async function post(path, token, body, localBaseUrl = capture?.localBaseUrl) {
  const response = await fetch(`${localBaseUrl}${path}`, {
    method: "POST",
    headers: { "X-BD-Local-Token": token },
    body,
  });
  if (!response.ok) throw new Error(`Local transcription request failed: ${response.status}`);
  return response;
}

async function uploadChunk(blob, active = capture) {
  if (!active || !blob.size) return;
  const form = new FormData();
  form.append("file", blob, "part.webm");
  const offset = active.nextOffset;
  active.nextOffset += active.chunkMillis / 1000;
  await post(
    `/v1/jobs/${encodeURIComponent(active.jobId)}/chunks?offset=${encodeURIComponent(offset)}`,
    active.token,
    form,
    active.localBaseUrl,
  );
  active.completedChunks += 1;
  chrome.runtime.sendMessage({
    action: "offscreenTranscriptProgress",
    jobId: active.jobId,
    phase: "capturing",
    completedChunks: active.completedChunks,
    totalChunks: null,
  }).catch(() => {});
}

async function stopCapture(reason, complete = false) {
  const active = capture;
  if (!active) return;
  capture = null;
  const finalChunk = new Promise((resolve) => {
    active.recorder.addEventListener("stop", resolve, { once: true });
  });
  if (active.recorder.state !== "inactive") active.recorder.stop();
  await finalChunk;
  await Promise.all([...active.pendingUploads]);
  active.stream.getTracks().forEach((track) => track.stop());
  await active.audioContext.close().catch(() => {});
  try {
    if (complete) {
      chrome.runtime.sendMessage({
        action: "offscreenTranscriptProgress",
        jobId: active.jobId,
        phase: "transcribing",
        completedChunks: active.completedChunks,
        totalChunks: active.completedChunks,
      }).catch(() => {});
      const response = await post(
        `/v1/jobs/${encodeURIComponent(active.jobId)}/complete`,
        active.token,
        undefined,
        active.localBaseUrl,
      );
      const transcript = await response.json();
      chrome.runtime.sendMessage({ action: "offscreenTranscriptReady", jobId: active.jobId, transcript }).catch(() => {});
    } else {
      await fetch(`${active.localBaseUrl}/v1/jobs/${encodeURIComponent(active.jobId)}/cancel`, {
        method: "POST",
        headers: { "X-BD-Local-Token": active.token },
      }).catch(() => {});
    }
  } finally {
    chrome.runtime.sendMessage({ action: "captureStopped", jobId: active.jobId, reason }).catch(() => {});
  }
}

async function startCapture(message) {
  if (capture) await stopCapture("replaced");
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      mandatory: {
        chromeMediaSource: "tab",
        chromeMediaSourceId: message.streamId,
      },
    },
    video: false,
  });
  const audioContext = new AudioContext();
  const source = audioContext.createMediaStreamSource(stream);
  source.connect(audioContext.destination);
  const recorder = new MediaRecorder(stream, { mimeType: "audio/webm;codecs=opus" });
  const active = capture = {
    ...message,
    stream,
    audioContext,
    recorder,
    nextOffset: 0,
    completedChunks: 0,
    pendingUploads: new Set(),
  };
  recorder.addEventListener("dataavailable", (event) => {
    const upload = uploadChunk(event.data, active).catch((error) => stopCapture(error.message));
    active.pendingUploads.add(upload);
    upload.finally(() => active.pendingUploads.delete(upload));
  });
  recorder.start(message.chunkMillis);
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message.action === "startCapture") {
    startCapture(message).then(() => sendResponse({ success: true }), (error) => sendResponse({ success: false, error: error.message }));
    return true;
  }
  if (message.action === "completeCapture") {
    stopCapture("completed", true).then(() => sendResponse({ success: true }));
    return true;
  }
  if (message.action === "cancelCapture") {
    stopCapture(message.reason || "cancelled").then(() => sendResponse({ success: true }));
    return true;
  }
  return false;
});
