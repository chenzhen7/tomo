<p align="center">
  <img src="public/logo.png" width="128" alt="tomo logo">
</p>

<h1 align="center">tomo</h1>

<p align="center">给 AI Coding Agent 当桌面搭子的应用。</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="License: MIT"></a>
  <img src="https://img.shields.io/badge/platform-Windows%2010%2F11%20x64-0078D4" alt="Platform: Windows 10/11 x64">
  <img src="https://img.shields.io/badge/platform-macOS%20%28Apple%20Silicon%20%2F%20Intel%29-555555" alt="支持平台：macOS（Apple Silicon / Intel）">
  <a href="https://linux.do"><img src="https://img.shields.io/badge/Community-LINUX%20DO-ffb003" alt="社区：LINUX DO"></a>
</p>

<p align="center">
  <a href="README.en.md">English</a>
</p>

---

tomo 看着你的 AI Coding Agent 干活，把它的工作变成看得见、听得见的东西：一个会在任务开始、工具失败、回合结束时做出反应的桌面宠物，以及一个可以陪你聊天的角色。

它通过各 Agent 原生的 hook 机制接入，事件走本机 HTTP 服务。聊天记录、记忆、设置、API Key 全部留在你自己的电脑上。

## 功能

- **支持多家 Agent**：Claude Code、Codex、Cursor、Gemini CLI、GitHub Copilot、opencode、Kimi Code、Qwen Code、Windsurf、TRAE 等。激活/停用角色时自动安装和剥离 hook。
- **桌面宠物**：透明置顶窗口，支持透明 WebM 动态桌宠（多画幅、`extras` 互动动作池）与存量 PetDex 精灵图集，状态机响应事件、点击与空闲，带右键快捷菜单。
- **事件语音**：按角色给每个抽象事件（任务开始、任务完成、工具失败、请求权限……）绑定音频。
- **角色聊天**：角色自带人格，支持多会话与长期记忆；可接 OpenAI 兼容、Anthropic、Responses、Ollama 等 Provider。
- **语音合成（TTS）**：可选语音回复，按角色配置音色。
- **亲密度**：每个角色独立的关系等级，随使用增长，并反馈进角色 Prompt。
- **角色包**：角色以 `.zip` 导入导出（v5 标准为 [`tomo-webm`](docs/contracts/WebM宠物包格式.md) 透明 WebM 宠物包，兼容存量 [PetDex](docs/contracts/PetDex宠物包格式.md) 包），与具体 Agent 无关。详见[角色包格式](docs/contracts/角色库包格式.md)。
- **本地优先**：SQLite 存储，无需账号，无遥测。

## 软件演示

<p align="center">
  <img src="docs/images/demo.gif" width="460" alt="WebM 桌宠状态与气泡演示">
</p>

| 角色管理 | 角色详情（WebM 动作预览） | 聊天 |
| --- | --- | --- |
| ![角色管理](docs/images/characters.png) | ![角色详情](docs/images/management.png) | ![聊天](docs/images/chat.png) |

| 桌面宠物与悬浮操作栏 | 快捷输入框 | 实时通话 |
| --- | --- | --- |
| ![桌面宠物](docs/images/pet.png) | ![快捷输入框](docs/images/quick-chat.png) | ![实时通话](docs/images/call.jpg) |

### 动画预览

| 待机 | 工作中 | 戳一戳 | 成功 |
| --- | --- | --- | --- |
| ![待机](docs/images/preview/idle.webp) | ![工作中](docs/images/preview/running.webp) | ![戳一戳](docs/images/preview/poke.webp) | ![成功](docs/images/preview/success.webp) |

| 打招呼 | 等待 | 失败 | 拖拽中 |
| --- | --- | --- | --- |
| ![打招呼](docs/images/preview/waving.webp) | ![等待](docs/images/preview/waiting.webp) | ![失败](docs/images/preview/failed.webp) | ![拖拽中](docs/images/preview/dragging.webp) |

除了上面 8 种核心状态，`tomo-webm` 角色包还支持可选的「检查中（review）」状态、同一状态多变体随机轮播，以及最多 16 个自定义空闲/点击互动动作（`extras`）；应用内也兼容存量 PetDex 精灵图集。

## 下载

- 官网：<https://tomo.vocallabs.cn>
- GitHub Releases：[最新版本](../../releases/latest)（安装包也会附在这里）

支持 **Windows 10/11 x64** 和 **macOS（Apple Silicon / Intel）**。

- **Windows** 安装包未签名，首次运行可能触发 SmartScreen 警告。信任来源时点「更多信息 → 仍要运行」。`electron-updater` 对更新包做 SHA-512 完整性校验。
- **macOS** 用户按芯片选 dmg（Apple Silicon 选 `arm64`，Intel 选 `x64`），打开后将 `tomo.app` 拖入「应用程序」（Applications）。应用使用 ad-hoc 签名。首次打开被 Gatekeeper 拦截且信任来源时，右键选「打开」，或到「系统设置 → 隐私与安全性 → 仍要打开」。必要时在终端执行 `xattr -dr com.apple.quarantine /Applications/tomo.app`。macOS 不支持应用内自动安装：有新版本时会在应用内提示，可选择官网或 GitHub 下载 dmg，下载后手动拖入「应用程序」。[更新机制](docs/更新机制.md#已知限制)

## 从源码构建

需要 **Node.js ≥ 22.12** 和 npm。在对应平台打包，Windows 生成 NSIS 安装包，macOS 生成 dmg。[打包配置](electron-builder.yml)

```bash
npm ci

# 开发：Vite + 主进程 watch
npm run dev:desktop

# 类型检查、测试、Lint
npm run typecheck
npm test
npm run lint

# 生产构建与平台安装包（产物在 release/）
npm run dist
```

## 配置

### 模型与服务 Key

模型 Provider 与 TTS 的 API Key 在应用设置里填写，保存在本机用户数据目录的 SQLite 中。不会写进仓库，也不会发往你配置的服务商之外的任何地方。

### 构建期变量

| 变量 | 默认值 | 用途 |
| --- | --- | --- |
| `MARKET_BASE_URL` | `https://tomo.vocallabs.cn` | 角色市场 API 的基础地址 |
| `UPDATE_BASE_URL` | *（空）* | 更新源地址（Windows 自动更新 / macOS 版本提示），留空关闭更新检查 |

在 Windows 上配置自定义更新源（Bash）：

```bash
MARKET_BASE_URL=https://example.com \
UPDATE_BASE_URL=https://example.com/updates/ \
npm run dist -- --config.publish.provider=generic --config.publish.url=https://example.com/updates/
```

Windows PowerShell 先设置环境变量：

```powershell
$env:MARKET_BASE_URL="https://example.com"
$env:UPDATE_BASE_URL="https://example.com/updates/"
npm run dist -- --config.publish.provider=generic --config.publish.url=https://example.com/updates/
```

`UPDATE_BASE_URL` 控制应用内的版本闸门与检查。Windows 自动更新还需要 `--config.publish.*`，让 electron-builder 把 `app-update.yml` 写进安装包；macOS 只读更新源上的 `mac-latest.json`，构建时只需 `UPDATE_BASE_URL`。

> 配置项一律用长写 `--config.x=y`：PowerShell 会把 `-c.x=y` 拆成 `-c` + `.x=y` 两个参数。

### Fork 分发

如果要对外分发自己构建的版本：

- 换 `appId`，避免与官方安装冲突：`npm run dist -- --config.appId=com.example.tomo`
- 改名并替换图标，见 [TRADEMARK.md](TRADEMARK.md)
- 配置自己的 `UPDATE_BASE_URL`，或者留空关闭更新

保留官方 `appId` 又配置官方更新源的 fork 包，可能被官方更新静默覆盖。

## 数据与隐私

- 数据库位于 Windows 的 `%APPDATA%/tomo/` 或 macOS 的 `~/Library/Application Support/tomo/`（SQLite + `better-sqlite3`），在安装目录之外；更新不会动它。
- API Key 只存在本机，只用于你配置的服务商。
- 无统计、无遥测、无账号。
- 出网请求只有三类：你配置的模型/TTS 服务商、角色市场（只读，可选）、更新源（配置时）。
- 角色包导入会先校验再解压。

## 角色市场

应用内的角色库连接官方只读 HTTP API。用本仓库构建的版本默认连官方地址；如果官方服务不可用，可以用 `MARKET_BASE_URL` 指向你自己的兼容服务，或直接使用本地角色包。导入导出与随包 skill 都不依赖市场。

## 参与

**不接受 Pull Request**，PR 会被自动关闭。欢迎在 Issues 里报告 Bug、提问和讨论功能。

安全问题请走 GitHub 私密漏洞报告，见 [SECURITY.md](SECURITY.md)。

## 致谢

本项目认可并感谢 [LINUX DO](https://linux.do) 社区的支持与交流。

## 许可证

代码使用 [MIT License](LICENSE)。

**tomo 名称、logo 与应用图标不在 MIT 授权范围内**；公开分发的 fork 必须改名换图标，见 [TRADEMARK.md](TRADEMARK.md)。

第三方组件及其许可证见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。随包的 `skills/tomo-hatch-pet` 使用 Apache-2.0，另有 `LICENSE.txt` 与 `NOTICE`。
