# Privacy

Native Bilibili subtitles are read only for the current video part. The extension uses the current Bilibili 登录会话 only to request Bilibili's official subtitle metadata and subtitle file for that part; cookies are not read, stored, or sent to any third party. Local Whisper transcription records current-tab audio only after explicit confirmation and sends it only to the loopback service at `127.0.0.1:8765`; audio is never uploaded and temporary chunks are deleted after completion or cancellation.

DeepSeek receives transcript text and relevant video metadata only when the user requests an AI feature. The DeepSeek key, cached digests, translations, and notes stay in the current Chrome profile.
