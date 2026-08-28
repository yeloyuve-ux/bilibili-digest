# Bilibili Digest

[English](README.md) | [简体中文](README.zh-CN.md)

Bilibili Digest 将普通 Bilibili 视频页整理为带时间点的学习资料。这是一个 Manifest V3 侧边栏扩展，提供 Bilibili 官方字幕、可选的本地 Whisper 转写、DeepSeek 文本能力和时间点笔记。

## 功能

- 读取当前分 P 可访问的官方字幕，而不是复用其他视频的文本。
- 逐字稿支持“原文 / 中文 / 英文”三种模式；概览会跟随所选语言。
- 仅在你主动发起时，使用 DeepSeek 生成概览、解释或翻译。
- 悬停播放器后，可点击“笔记”或在非输入框位置按 `N`，保存当前正在讲的字幕长句。
- 复制和导出内容按时间点分段，便于阅读和复习。

## 字幕来源

### 原生字幕优先

扩展以当前分 P 的 `BVID + CID` 走 Bilibili 官方字幕链路：视频身份 → 分 P 身份 → 播放器字幕元数据 → 字幕文件。登录 Bilibili 后，会优先读取当前浏览器会话有权限访问的创作者字幕或 Bilibili AI 自动字幕。

播放器中看得见字幕，不代表官方接口一定会返回可访问的字幕轨道。如果没有可读轨道，扩展会明确说明，不会把其他分 P 或其他视频的文字当作当前字幕。

### 本地 Whisper 备用方案

本地转写必须由用户主动启动，不会自动发生。当没有可访问字幕时，在侧边栏选择本地转写并确认；扩展才会从 0:00、1 倍速采集当前标签页音频，只发送给本机回环服务，并在完成或取消后删除临时音频。

Windows 用户首次运行 `install-local-transcriber.ps1` 安装组件，之后保持 `start-local-transcriber.cmd` 运行，再在侧边栏选择本地转写。Whisper 模型与音频处理工具都保留在你的设备上，不需要云端转写密钥。

## 隐私与 AI 功能

原生字幕通过当前已登录的 Bilibili 浏览器会话请求。扩展不会读取、保存或向第三方发送浏览器 Cookie。DeepSeek Key 仅保存在当前浏览器配置文件；只有你主动请求 AI 功能时，才会向 DeepSeek 发送该请求所需的逐字稿文本和相关视频上下文。完整说明见 [PRIVACY.md](PRIVACY.md) 与 [SECURITY.md](SECURITY.md)。

## 在 Chrome / Edge 解压加载

1. 从本仓库的 **GitHub Releases** 下载发布 ZIP 并解压。
2. Chrome 打开 `chrome://extensions`；Microsoft Edge 打开 `edge://extensions`。
3. 开启“开发人员模式”，选择“加载已解压的扩展程序”，并选择包含 `manifest.json` 的解压目录。
4. 如需 AI 概览、翻译、解释或笔记润色，再到扩展设置页保存自己的 DeepSeek Key。

发布 ZIP 是交付产物。`dist/` 已被 Git 忽略，不会作为源码提交。

## 开发验证

在仓库根目录运行：

```powershell
npm test
npm run check
npm run package
```

`npm run package` 会先检查公开发布白名单，再在 `dist/` 中生成带版本号的 ZIP。

## 改编来源与许可证

本项目基于 [zarazhangrui/youtube-digest](https://github.com/zarazhangrui/youtube-digest) 改编，目标从 YouTube 调整为 Bilibili。项目保留上游的 [MIT 许可证](LICENSE)，包括 Zara Zhang 的原始版权声明；Bilibili 相关改动包括字幕发现、本地备用转写和 Bilibili 播放器工作流。
