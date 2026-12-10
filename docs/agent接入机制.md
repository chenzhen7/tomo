# tomo Agent 接入机制

> 面向开发者的机制说明：tomo 如何把 hook 装进各 AI Coding Agent（由角色生命周期驱动）、事件如何回流。
> 代码入口：`electron/src/agent/`（适配器）、`electron/src/server.ts`（事件接收）、`src/pages/status-page.tsx`（运行状态页 UI）。
> 事件名与映射表的定义见 [事件目录契约](contracts/事件目录契约.md)。

---

## 1. 总体形态

```text
AI Coding Agent（Claude Code / Codex…）
    │  command hook + async: true（<50ms 不阻塞 Agent）
    ▼
tomo-forwarder.cjs（薄转发器，安装时生成）
    │  ① 原生事件名 → 抽象事件名（烘焙在源码里的查表，查不到直接 exit 0）
    │  ② stdin JSON → POST 127.0.0.1:<随机端口>/event（X-Tomo-Token 鉴权）
    │  fire-and-forget：投递失败直接丢弃，不 spool 不补发
    ▼
tomo Runtime（主进程 HookServer → EventProcessor → 语音通道 / 宠物通道）
```

核心原则：**Agent 负责工作，tomo 只负责陪伴**——hook 链路是单向旁路，绝不阻塞 Agent 主流程。

**抽象事件层落在投递侧**：转发器/插件在发出去之前就把原生事件名翻成 tomo 的抽象事件名，Runtime 全链路只认抽象名。Agent 加事件只需改 `NATIVE_TO_ABSTRACT` + 重装转发器，Runtime 侧零改动。

---

## 2. 多 Agent 架构

| 层 | 实现 |
|----|------|
| 接口 | `AgentAdapter`：`id` / `install()` / `uninstall()`（install 不接受参数——装什么由 `HOOK_EVENTS[id]` 决定；不回读配置——「接入状态」由写入方保证，见 §5）。`install()` 可返回 `{ warnings }` 表示「装了但可能不生效」（宿主未安装、用户关了 hooks 总开关），失败仍然抛错 |
| 注册表 | `AgentRegistry = Map<AgentId, AgentAdapter>`，主进程启动时组装 |
| 已接入 | `ClaudeCodeAdapter`（claude-code）、`CodexAdapter`（codex）、`OpencodeAdapter`（opencode）、`CursorAdapter`（cursor）、`KimiCodeAdapter`（kimi-code）、`CopilotAdapter`（copilot，GitHub Copilot CLI）、`GrokAdapter`（grok）、`GeminiAdapter`（gemini-cli）、`AntigravityAdapter`（antigravity）、`WindsurfAdapter`（windsurf，经典 Cascade）、`CodeBuddyAdapter`（codebuddy，同时覆盖 WorkBuddy）、`TraeAdapter`（trae，TRAE CN 本地 Hook）、`QwenCodeAdapter`（qwen-code）、`QoderAdapter`（qoder）、`KiroAdapter`（kiro）、`ZcodeAdapter`（zcode）、`PiAdapter`（pi）、`MinimaxAdapter`（minimax）、`DshAdapter`（deepseek-harness，实验性） |
| 存储隔离 | **数据全部按 Agent 隔离**：角色挂在 agent 下，事件绑定按 `(characterId, event)` 隔离，激活指针按 Agent 各存一份，各 Agent 的 hook 各装各的 |
| 服务对象 | 侧边栏选定的「当前 Agent」——宠物与语音只服务它的激活角色，非当前 Agent 的事件一律丢弃（见 §6） |

UI 是单视角：侧边栏切换器选定「当前 Agent」（`currentAgent`，持久化到 settings），角色/运行状态页全部跟随；**角色详情页**是角色管理页的钻取页（「编辑」进入，按 characterId 加载，与激活解耦），含「宠物形象」与「事件与音频」两栏。

---

## 3. hook 写入的触发（以 Claude Code 为例）

**硬语义：hook 集与角色无关**——每个 Agent 固定一份，由两条通道的事件需求反查得出（见 [事件目录契约](contracts/事件目录契约.md) §四）。角色只决定「这些事件里哪些有音频」。因此**激活角色只决定「装不装」，不决定「装什么」**，激活是改变 hook 配置的唯一途径，运行状态页不提供独立的安装/卸载按钮。写入入口全部在角色生命周期（`CharacterService`）：

| 用户操作 | hook 动作 |
|----------|-----------|
| 激活角色（含该 Agent 首角色创建时的自动激活） | `install()` 装该 Agent 的固定 hook 集，**成功才动激活指针**（失败整体不生效并抛错）；指针落地后刷新该角色的使用时间（角色列表排序依据） |
| 切换为「不使用角色」 | `uninstall()` 剥离该 Agent 的全部 tomo hook（失败仅告警，指针照样置空） |
| 删除使用中的角色 | 与「不使用角色」完全同义：`uninstall()` + 指针置空，**不自动顺延**——不留一个隐式接手者，用户自己在列表里选（列表已按最近使用排，上一个用过的那只就在第一行） |

**改动绑定不触发任何 hook 重写**：hook 集固定，用户的音频绑定只是它的子集。绑定页的增删改只动 DB。各 Agent 互不影响——Claude Code 的激活/停用不会碰 Codex 的配置文件。

无适配器的 Agent 跳过一切文件写入，DB/指针语义不变。

### install() 的装配过程

1. 把转发器源码写入 `userData/tomo/tomo-forwarder.cjs`（源码内烘焙**全部** Agent 的 `NATIVE_TO_ABSTRACT` 段，运行时按 argv 选表）
2. 读 `~/.claude/settings.json`（不存在视为 `{}`；**JSON 损坏则抛错，绝不擅自覆盖用户配置**）
3. 先 `stripTomoHooks()` 清掉旧的 tomo 条目（幂等：永远先剥后装，单次写盘）
4. 对 `HOOK_EVENTS[id]` 中的每个事件各注入一组：

```json
{
  "matcher": "",
  "hooks": [{ "type": "command", "command": "node \"…\\tomo-forwarder.cjs\" claude-code", "async": true }]
}
```

5. 写回 settings.json（`JSON.stringify(_, null, 2)`，保留用户其他字段原样）

**命令默认只带 Agent id，不带事件名**（事件名由 Agent 自己通过 stdin 的 `hook_event_name` 传、转发器查表翻译）。这样 Codex 只需信任一次 command，且 hook 集增删不触发重新信任。

**例外**：Antigravity 的载荷里没有事件名字段，适配器把原生事件名作为 `argv[3]` 写入命令（`node "…\tomo-forwarder.cjs" antigravity Stop`）；Grok / Gemini CLI / Windsurf / CodeBuddy / TRAE / Qwen Code / Qoder / Kiro / ZCode 也统一这样传，避免依赖各自载荷的字段名。这几家没有 Codex 式 command 信任机制。

插件式 Agent（opencode / Pi / MiniMax / DSH）根本不走 argv：它们的映射表直接烘焙进生成的插件源码，由插件按自己的事件 API 查表（见 §2「插件式载体」）。

各 Agent 的配置载体与 handler 形态：

| Agent | 配置文件 | 形态 |
|-------|----------|------|
| Claude Code / Codex / Grok | `settings.json` / `hooks.json` / `~/.grok/hooks/tomo.json` | `{ hooks: { 事件: [{ matcher, hooks: [...] }] } }`；Grok timeout 单位秒 |
| Gemini CLI | `~/.gemini/settings.json` | 同上；timeout 单位毫秒，无 `async` |
| Antigravity | `~/.gemini/config/hooks.json` | 顶层「hook 名字 → 定义」；工具事件包 `{ matcher, hooks[] }`，其余直接 handler 数组 |
| Windsurf | `~/.codeium/windsurf/hooks.json` | 扁平 `{ hooks: { 事件: [{ command, show_output }] } }`；无 timeout |
| CodeBuddy | `~/.codebuddy/settings.json` | 与 Claude Code 同构；timeout 单位秒，**无 `async`**；Windows 上命令由 Git Bash 执行 |
| TRAE | `~/.trae-cn/hooks.json` | 同上（`version: 1`）；timeout 单位秒；Windows 上命令由 PowerShell 执行 |
| Qwen Code | `~/.qwen/settings.json` | 与 Claude Code 同构；timeout 单位秒；`disableAllHooks: true` 时安装回报警告但不改开关 |
| Qoder | `~/.qoder/settings.json`（国内版 `~/.qoder-cn`） | 与 Qwen 同构；配置目录按存在与否探测，两个都不存在时跳过并警告 |
| Kiro | `~/.kiro/hooks/tomo.json` | 独立文档 `{ version: "v1", hooks: [{ name, trigger, action }] }`；只写基础 trigger；`~/.kiro` 不存在时跳过并警告 |
| ZCode | `~/.zcode/cli/config.json` | `hooks.enabled` + `hooks.events.<Event>`；handler 是 `{ type: "process", command: "node", args, timeoutMs }`；保留用户显式 `enabled: false` 并警告 |
| Pi | `~/.pi/agent/extensions/tomo/index.js` | 进程内扩展：`export default (pi) => pi.on(...)`，无配置文件；安装后需重启 Pi 或 `/reload` |
| MiniMax Code | `<dataDir>/plugins/tomo-state/.claude-plugin/plugin.json` | 0.4.0+ Claude 兼容插件：hooks 内联在清单里，`command` + `args` 走 exec 形式，脚本只回 `{}`；`<dataDir>` = `MINIMAX_DATA_DIR` → `MAVIS_DATA_DIR` → `~/.minimax`；装完需启用插件 |
| DeepSeek Harness | `$DSH_HOME/profiles/<web\|desktop>/package.json` | Cordis bundle：暂存到 `<userData>/tomo/dsh-plugin` 后由 `dsh plugin --profile <p> add` 链接；CLI 在后台跑（不阻塞主进程），失败落状态文件、下次激活经 warnings 带出；版本闸门 `engines.dsh` |

`install()` 不接受参数，装什么由 `HOOK_EVENTS[id]` 唯一决定；改绑定、换角色、增删音频都不进这条路径。

**插件式载体**（opencode / Pi / MiniMax）不写 command hook，而是把转发代码写进宿主的插件目录：映射表与 `runtime.json` 路径在安装时烘焙进源码，查不到原生事件就不投递——翻译仍在投递侧，与转发器同一套规则（`plugin-source.ts` 是 Pi / MiniMax / DSH 共用的投递片段）。插件目录带 `.tomo-managed.json` 归属标记，目录同名但不带标记时安装抛错、卸载只告警，绝不覆盖或删除用户自己的扩展。DSH 的载体还要走外部 CLI：`install()` 只同步暂存，`dsh plugin add/remove` 作为后台任务执行，避免 pnpm 首装把 Electron 主进程冻住。

> hook 集说明：tomo 只收录各 Agent 官方事件中**能映射到抽象事件**的那些（映射表与逐条裁剪理由见 [事件目录契约](contracts/事件目录契约.md) §三）。不映射 = 不接入，Claude Code 的 `Notification` / `WorktreeCreate` / `FileChanged` 即属此类。

### 卸载（uninstall）

1. `stripTomoHooks()` 移除所有 command 含 `tomo-forwarder` 的条目（只动 tomo 的，不碰用户自己的 hook）
2. 空的事件组/空 hooks 对象一并清理
3. **不删除** `<userData>/tomo/tomo-forwarder.cjs`：它是所有 command-hook Agent 共用的单文件，单个 Agent 卸载时删掉会让其它 Agent 已装的 hook 指向不存在的文件；残留文件会在下次 install 时被覆盖
4. 插件式 Agent（opencode / Pi / MiniMax）没有条目可剥，直接删自己的插件目录（先验归属标记）
5. DSH 先从 web / desktop 两个 profile 执行 `dsh plugin remove`（后台任务），两侧都成功才删暂存目录；没有 dsh CLI 时保留暂存并给出手动命令

由「不使用角色」/ 删除使用中的角色触发（后者与前者同义：落到零激活态就剥光，不顺延给下一个），无独立 UI 入口。

### 识别标记

判定「这是 tomo 的 hook」只看一点：**command 字符串包含 `tomo-forwarder`**。安装与卸载共用这一标记。

---

## 4. 没有「接入状态」这个概念

tomo **不回读 Agent 配置文件做状态展示**，适配器接口也没有 `status()`：

- 「应该接入什么」= 该 Agent 的固定 hook 集（`HOOK_EVENTS[id]`，与角色无关，见 §3）；绑定详情页按 characterId 展示任一角色的音频绑定，激活角色的那一份就是此刻真正会出声的
- hook 写入永远先剥后装、单次写盘（§3），写入成功即生效，无需回读确认
- 写入失败直接抛错（activate/create 不动指针），错误当场可见，不需要一个状态面板来事后发现
- 用户在 tomo 之外手动改 settings.json 属于脱管操作；排障入口是运行状态页的「最近事件」流水（收没收到事件一眼可见），不是配置回读

运行状态页因此只剩运行时仪表盘（端口 / 今日播放 / 事件流水，来自 `tomo:getRuntimeView` + `tomo:runtime-changed` 推送）。

---

## 5. 转发器与安全

### 薄转发器（tomo-forwarder.cjs）

- Agent 通过 stdin 传 hook 事件 JSON；转发器解析原生事件名（`argv[3]` → `hook_event_name` → `hookEventName` → `agent_action_name`）与 cwd（`raw.cwd` → `raw.tool_info.cwd` → `raw.workspacePaths[0]`），**查烘焙的抽象事件映射表**，包装成 `{ agent, event: <抽象名>, cwd, at, raw }` 信封 POST 给 tomo
- **查不到映射 → 直接 `process.exit(0)`**（未映射的原生事件不投递，Runtime 不受打扰）
- **同步 Agent 的 stdout 契约**：Gemini CLI 会解析 stdout 为 JSON，Antigravity 的 `Stop` 需要 `decision` 字段，因此转发器对这两家输出 `{}`（Antigravity `Stop` 输出 `{"decision":"allow"}`）；既有 Agent 保持静默
- **Grok 跨配置守卫**：Grok 也会执行 `~/.claude/settings.json` / `~/.cursor/hooks.json` 里的 hook；若进程环境带 `GROK_HOOK_EVENT` 但 argv 的 agent 不是 `grok`，转发器直接退出，避免把其它 Agent 的 hook 执行算到 Grok 头上
- **TRAE 跨配置守卫**：TRAE 同样合并 `~/.claude/settings.json` 的 hooks；若进程环境带 `TRAE_PROJECT_DIR` 但 argv 的 agent 不是 `trae`，转发器直接退出，避免 TRAE 内的活动被记到 claude-code 名下、并与 TRAE 自己 hooks.json 的投递重复
- **fire-and-forget**：读不到 `runtime.json`（tomo 未运行）或 POST 失败 → 直接丢弃。过期事件补发语音没有意义，且 async hook 的输出无人接收，失败无处可报

### 本机防伪

- **随机端口**：启动时优先复用 `runtime.json` 里的上次端口，失败则随机
- **token 文件**：`userData/runtime.json`（mode 0600），转发器读文件取 `port` + `token`，请求头带 `X-Tomo-Token`
- 服务端校验：非 `POST /event` → 404；token 不符 → 401；`agent` 未知或 `event` 不在抽象事件目录 → 422 + warn（旧版转发器投递原生事件名会被挡在这里，提示重装）

防的是本机其他进程/网页向 tomo 投递伪造事件。

---

## 6. 事件门的最后一关：当前 Agent

事件通过鉴权后，Runtime 还会做一次 Agent 门控：

```
env.agent !== settings.currentAgent  →  直接丢弃（不记流水、不驱动任何通道）
```

语义：**宠物与语音只服务「当前 Agent」（侧边栏选择）的激活角色**。非当前 Agent 的事件不属于 tomo 的当前工作范围，不是失败，因此不进流水（否则会灌满 20 条的环形缓冲）。

两个直接后果：

- **切换当前 Agent 是纯设置操作、零 hook 重写**——各 Agent 的 hook 本来就都装着，切换立即生效
- **切换时状态机 reset 到 `idle`**——被忽略期间那个 Agent 的事件已经丢了，它的状态是陈旧的，还原来只会显示假状态

不想要某个 Agent 空转 hook（装了但它不是当前 Agent，事件全被丢弃），出口是**停用它的角色**（停用 = 剥 hook）。
