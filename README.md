# Bilibili Digest

[English](README.md) | [简体中文](README.zh-CN.md)

Bilibili Digest turns ordinary Bilibili video pages into timestamped learning resources. It is a Manifest V3 side-panel extension with official Bilibili subtitles, optional on-device Whisper transcription, DeepSeek text features, and timestamped notes.

## Features

- Reads the accessible official subtitle track for the exact video part.
- Shows timestamped **Original**, **Chinese**, and **English** transcript modes; Overview follows the selected language.
- Creates summaries, explanations, and translations with DeepSeek only when you request them.
- Saves the subtitle segment currently being discussed through the player **笔记** button or the `N` shortcut.
- Copies and exports transcript text in readable timestamped sections.

## Transcript sources

### Official Bilibili subtitles first

For the current part, the extension follows Bilibili's official subtitle route: video identity → part identity → player subtitle metadata → subtitle file. It prefers creator-provided subtitles and Bilibili AI subtitles when they are accessible to the signed-in browser session.

Visible subtitles in the player are not a guarantee that an official subtitle track is accessible through this route. If Bilibili does not return a readable track, the extension reports that clearly instead of reusing text from another video part.

### Optional local Whisper fallback

Local transcription is a user-started fallback, not an automatic action. When there is no accessible subtitle, choose local transcription in the side panel and confirm it. The extension records only the current tab from 0:00 at 1x, sends audio only to the local loopback service, and deletes temporary audio after completion or cancellation.

On Windows, run `install-local-transcriber.ps1` once, then keep `start-local-transcriber.cmd` running before selecting local transcription. The model and audio processing tools stay on your device; no transcription cloud key is required.

## Privacy and AI features

Native subtitles are requested through the current signed-in Bilibili browser session. The extension does not read, store, or transmit browser cookies. Your DeepSeek key is stored in the current browser profile and is used only when you actively request an AI feature; DeepSeek then receives the transcript text and relevant video context needed for that request. See [PRIVACY.md](PRIVACY.md) and [SECURITY.md](SECURITY.md) for the full boundaries.

## Install from an unpacked folder

1. Download a release ZIP from this repository's **GitHub Releases** page and extract it.
2. In Chrome, open `chrome://extensions`; in Microsoft Edge, open `edge://extensions`.
3. Turn on Developer mode, choose **Load unpacked**, and select the extracted folder containing `manifest.json`.
4. Open the extension settings and save your DeepSeek key only if you want AI summaries, translations, explanations, or note polishing.

Release ZIPs are delivery artifacts. The `dist/` directory is intentionally ignored by Git and is not part of source commits.

## Development checks

From the repository root:

```powershell
npm test
npm run check
npm run package
```

`npm run package` first validates the public release allowlist, then creates the versioned ZIP in `dist/`.

## Origin and license

This project adapts [zarazhangrui/youtube-digest](https://github.com/zarazhangrui/youtube-digest) for Bilibili. It retains the upstream [MIT License](LICENSE), including the original Zara Zhang copyright notice. Bilibili-specific changes cover subtitle discovery, local fallback transcription, and the Bilibili player workflow.
