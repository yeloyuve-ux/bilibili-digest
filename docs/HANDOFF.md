# Bilibili Digest 维护交接文档

当前发布基线：`v1.3.5`

本文件面向公开仓库的维护者，记录可复现的工程事实与后续验证要求；不记录个人设备、浏览器会话、账号、凭据或临时排障信息。

## 项目与核心决策

- 这是基于 [zarazhangrui/youtube-digest](https://github.com/zarazhangrui/youtube-digest) 改造的 Manifest V3 扩展，目标网站为 Bilibili；保留上游 MIT 许可证与 Zara Zhang 版权声明。
- 官方字幕优先：以当前视频和分 P 的身份查询 Bilibili 播放器字幕元数据，再读取该分 P 返回的字幕文件。缓存、翻译和笔记均按视频分 P 隔离。
- 本地 Whisper 是用户主动确认的备用方案。没有可访问的官方字幕时，扩展不会自动采集音频、不会自动转写，也不会用其他视频的文本替代。
- DeepSeek 仅在用户主动请求概览、翻译、解释或笔记润色时处理所需文本；密钥只保存在本地浏览器配置中。

## v1.3.5 变更

- 扩展默认使用中文界面，保留用户主动切换英文界面的能力。
- 三种尺寸的扩展图标改为蓝色；侧边栏、设置页和播放器注入控件使用一致的蓝色主题。
- 逐字稿保留“原文 / 中文 / 英文”模式，概览随所选语言变化；复制和导出内容按时间点分段。
- 支持播放器“笔记”按钮和 `N` 快捷键，保存播放位置对应的字幕段。
- Windows 打包脚本显式按 UTF-8 读取 `manifest.json`，避免非英文文案导致的打包解析问题。

## 已验证的可复现事实

以下是自动化与打包验证，不代表真实浏览器端到端验收。

- `npm test`：`93/93` 通过。
- `npm run check`：通过公开发布白名单、Manifest、脚本语法和凭据扫描检查。
- `npm run package`：通过后生成发布 ZIP。
- 发布白名单包含 `33` 个文件；发布包不包含本地配置、环境文件、模型、虚拟环境或运行时数据。
- 当前发布包：`dist/bilibili-digest-v1.3.5.zip`
- 当前发布包 SHA-256：`b75fe6aa660b4cad50aa014bc1ab97eaaedcaefc745955e8846682487fd6fd93`

## 未验证项与已知限制

- 每次发布后，都必须在真实 Chrome 和 Edge 的 Bilibili 视频页人工验证：可访问字幕、切换后的翻译、播放器笔记入口、`N` 快捷键及 Notes 卡片。自动化检查不能写成端到端通过。
- 播放器画面显示字幕，不必然意味着官方字幕接口会为当前浏览器会话返回可读轨道。
- 官方接口没有可读字幕时，扩展应返回可读提示；不自动开始本地转写，也不伪造字幕或笔记。

## 维护流程

1. 仅审查和修改与当前任务直接相关的文件；工作区可能包含未提交的移植改动，不使用批量回退命令覆盖它们。
2. 修改后依次运行 `npm test`、`npm run check`、`npm run package`。
3. 从最终生成的 ZIP 计算 SHA-256，并把实际值更新到本文件后再创建 Release。
4. 发布前检查 README、交接文档和待提交 diff，不应包含任何凭据、认证材料、模型文件、虚拟环境、本机绝对路径或浏览器会话信息。
5. 仅提交审查过的文件；暂存后运行 `git diff --cached --check` 与 `git diff --cached`。

## 常用命令与交付物

```powershell
npm test
npm run check
npm run package
Get-FileHash dist/bilibili-digest-v1.3.5.zip -Algorithm SHA256
```

发布 ZIP 通过 GitHub Release 提供；`dist/` 是忽略的构建输出，不进入源码提交。
