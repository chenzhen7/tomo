<p align="center">
  <img src="public/logo.png" width="128" alt="tomo logo">
</p>

<h1 align="center">tomo</h1>

<p align="center">A desktop companion for AI coding agents.</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="License: MIT"></a>
  <img src="https://img.shields.io/badge/platform-Windows%2010%2F11%20x64-0078D4" alt="Platform: Windows 10/11 x64">
  <img src="https://img.shields.io/badge/platform-macOS%20%28Apple%20Silicon%20%2F%20Intel%29-555555" alt="Platform: macOS (Apple Silicon / Intel)">
  <a href="https://linux.do"><img src="https://img.shields.io/badge/Community-LINUX%20DO-ffb003" alt="Community: LINUX DO"></a>
</p>

<p align="center">
  <a href="README.md">中文</a>
</p>

---

tomo watches your AI coding agent and turns its work into something you can see and hear: a desktop pet that reacts when a task starts, a tool call fails, or a turn completes, and a character you can talk to.

It plugs into agents through their native hook systems and receives events over a local HTTP server. Everything — conversations, memory, settings, API keys — stays on your machine.

## Features

- **Works with many agents.** Claude Code, Codex, Cursor, Gemini CLI, GitHub Copilot, opencode, Kimi Code, Qwen Code, Windsurf, TRAE, and more. Hooks are installed and removed automatically when you activate or deactivate a character.
- **Desktop pet.** A transparent, always-on-top window supporting transparent WebM animations (multi-aspect ratios and an `extras` interaction pool) as well as legacy PetDex sprite sheets, driven by a state machine that reacts to events, clicks, and idleness, with a right-click context menu.
- **Voice lines.** Bind an audio clip to each abstract event (task started, task completed, tool failed, permission requested, …), per character.
- **Character chat.** Give a character its own persona, chat in multiple sessions, and let it remember what matters. Supports OpenAI-compatible, Anthropic, Responses, and Ollama providers.
- **TTS.** Optional voice replies, with per-character voice configuration.
- **Affinity.** A per-character relationship level that grows with use and feeds back into the character's prompt.
- **Character packages.** Import and export characters as `.zip` files (v5 uses the [`tomo-webm`](docs/contracts/WebM宠物包格式.md) transparent WebM format and remains compatible with legacy [PetDex](docs/contracts/PetDex宠物包格式.md) packages), independent of any specific agent. See the [character package format](docs/contracts/角色库包格式.md).
- **Local-first.** SQLite storage, no account, no telemetry.

## Demo

<p align="center">
  <img src="docs/images/demo.gif" width="460" alt="WebM desktop pet states and speech bubble demo">
</p>

| Characters | Character detail (WebM preview) | Chat |
| --- | --- | --- |
| ![Characters](docs/images/characters.png) | ![Character detail](docs/images/management.png) | ![Chat](docs/images/chat.png) |

| Desktop pet & toolbar | Quick chat | Voice call |
| --- | --- | --- |
| ![Desktop pet](docs/images/pet.png) | ![Quick chat](docs/images/quick-chat.png) | ![Voice call](docs/images/call.jpg) |

### Animation Preview

| Idle | Working | Poke | Success |
| --- | --- | --- | --- |
| ![Idle](docs/images/preview/idle.webp) | ![Working](docs/images/preview/running.webp) | ![Poke](docs/images/preview/poke.webp) | ![Success](docs/images/preview/success.webp) |

| Waving | Waiting | Failed | Dragging |
| --- | --- | --- | --- |
| ![Waving](docs/images/preview/waving.webp) | ![Waiting](docs/images/preview/waiting.webp) | ![Failed](docs/images/preview/failed.webp) | ![Dragging](docs/images/preview/dragging.webp) |

Beyond these 8 core states, `tomo-webm` character packages also support an optional `review` state, multiple random variants per state, and up to 16 custom idle/click interaction clips (`extras`), while remaining compatible with legacy PetDex sprite sheets.

## Download

- Official site: <https://tomo.vocallabs.cn>
- GitHub Releases: [latest release](../../releases/latest) (installer is also attached there)

Supported platforms are **Windows 10/11 x64** and **macOS (Apple Silicon and Intel)**.

- **Windows.** The unsigned installer may trigger a SmartScreen warning. Choose **More info → Run anyway** if you trust the source. `electron-updater` verifies update packages with SHA-512.
- **macOS.** Download the `arm64` DMG for Apple Silicon or the `x64` DMG for Intel, open it, and drag `tomo.app` into **Applications**. The app uses an ad-hoc signature. If Gatekeeper blocks the first launch and you trust the source, right-click the app and choose **Open**, or go to **System Settings → Privacy & Security → Open Anyway**. If needed, run `xattr -dr com.apple.quarantine /Applications/tomo.app` in Terminal. Automatic updates are disabled on macOS. Download and install new versions manually. [Update mechanism](docs/更新机制.md#已知限制)

## Build from source

Use **Node.js ≥ 22.12** and npm. Build the NSIS installer on Windows and the DMGs on macOS. [Packaging configuration](electron-builder.yml)

```bash
npm ci

# Development: Vite + Electron main process watch mode
npm run dev:desktop

# Type check, tests, lint
npm run typecheck
npm test
npm run lint

# Production build and platform installer (output in release/)
npm run dist
```

The packaged app is written to `release/`.

## Configuration

### Model and service keys

API keys for model providers and TTS are entered in the app settings and stored in the local SQLite database under your user data directory. They are never written to the repository and never leave the machine except in requests to the provider you configured.

### Build-time variables

Two values can be set at build time:

| Variable | Default | Purpose |
| --- | --- | --- |
| `MARKET_BASE_URL` | `https://tomo.vocallabs.cn` | Base URL of the character market API |
| `UPDATE_BASE_URL` | *(empty)* | Base URL of the Windows `electron-updater` generic feed. Empty disables update checks |

Windows build with a custom update feed (Bash):

```bash
MARKET_BASE_URL=https://example.com \
UPDATE_BASE_URL=https://example.com/updates/ \
npm run dist -- --config.publish.provider=generic --config.publish.url=https://example.com/updates/
```

On Windows PowerShell, set the variables first:

```powershell
$env:MARKET_BASE_URL="https://example.com"
$env:UPDATE_BASE_URL="https://example.com/updates/"
npm run dist -- --config.publish.provider=generic --config.publish.url=https://example.com/updates/
```

`UPDATE_BASE_URL` only controls the in-app gate and version check; `--config.publish.*` makes electron-builder write `app-update.yml` into the package. Set both or neither.

> Always use the long form `--config.x=y`: PowerShell splits `-c.x=y` into `-c` + `.x=y`.

### Forking

If you distribute your own build:

- change `appId` so it does not collide with the official install: `npm run dist -- --config.appId=com.example.tomo`
- rename the app and replace the icon — see [TRADEMARK.md](TRADEMARK.md)
- either configure your own `UPDATE_BASE_URL` or leave it empty

A fork that keeps the official `appId` and a configured official update feed may be silently replaced by official updates.

## Data and privacy

- The database lives in `%APPDATA%/tomo/` on Windows or `~/Library/Application Support/tomo/` on macOS (SQLite via `better-sqlite3`), outside the install directory. Updates do not touch it.
- API keys are stored locally and used only for the providers you configure.
- No analytics, no telemetry, no account.
- The only network requests are: the model/TTS providers you configure, the character market (read-only, if enabled), and the update feed (if configured).
- Character imports are ZIP archives validated before extraction.

## The market

The in-app character library talks to an official read-only HTTP API. A build made from this repository defaults to the official endpoint; if it is unavailable, set `MARKET_BASE_URL` to your own compatible service or use local character packages. Import/export and the bundled skills do not depend on the market.

## Contributing

Pull requests are **not** accepted and are closed automatically. Bug reports, questions, and feature discussions are welcome in the issue tracker.

Security issues: please use GitHub's private vulnerability reporting — see [SECURITY.md](SECURITY.md).

## Acknowledgements

This project recognizes and thanks the [LINUX DO](https://linux.do) community for its support and discussion.

## License

Code is licensed under the [MIT License](LICENSE).

The **tomo** name, logo, and app icon are not covered by the MIT License; forks distributed publicly must be renamed and re-branded. See [TRADEMARK.md](TRADEMARK.md).

Third-party components and their licenses are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). The bundled `skills/tomo-hatch-pet` component is licensed under Apache-2.0; see its own `LICENSE.txt` and `NOTICE`.
