/**
 * 主进程与渲染进程共享的契约类型。
 * 渲染进程（src/lib/types.ts）从这里 re-export，避免两处漂移。
 *
 * 事件语义层（抽象事件目录 / 各 Agent 原生映射 / 两通道默认层）已迁到 src/shared/events.ts，
 * 本文件只保留 Agent 身份与数据模型。两文件互引均为 `import type`，编译期擦除、无运行时环。
 */

import type { CharacterSettingsApi } from "./chat"
import type { ChangelogRelease } from "./changelog"
import type { AbstractEvent } from "./events"
import type { EventAiFailureStage, EventAiSettingsView } from "./event-ai"
import type { PetBodyDescriptor } from "./pet"
import type {
  ModelSettingsView,
  ModelTestInput,
  ProviderTestResult,
  SaveModelInput,
} from "./providers"
import type {
  SaveTtsEntryInput,
  TtsSettingsView,
  TtsTestResult,
} from "./tts"
import type {
  AsrSettingsView,
  AsrTestResult,
  AsrVendorId,
  SaveAsrVendorInput,
} from "./call"
import type { StatsRange, StatsView } from "./stats"
import type { PetdexSource } from "./tomo-res-url"
import type { WindowControlsApi } from "./window-chrome"
import type {
  PetBubbleFont,
  PetBubbleSettings,
  PetBubbleStyle,
  PetOutlineStyle,
  PetToolbarPosition,
} from "./pet"

// ---------------------------------------------------------------- Agent

/**
 * 已知的 Agent 适配器 id。**唯一事实源是这份元组**：`AgentId` 由它推导，
 * 侧边栏顺序也来自它——不能再手写一份数组，否则 union 与运行时列表会漂移。
 */
export const AGENT_IDS = [
  "claude-code",
  "codex",
  "opencode",
  "cursor",
  "kimi-code",
  "copilot",
  "grok",
  "gemini-cli",
  "antigravity",
  "windsurf",
  "codebuddy",
  "trae",
  "qwen-code",
  "qoder",
  "kiro",
  "zcode",
  "pi",
  "minimax",
  "deepseek-harness",
] as const

export type AgentId = (typeof AGENT_IDS)[number]

export function isAgentId(v: unknown): v is AgentId {
  return typeof v === "string" && (AGENT_IDS as readonly string[]).includes(v)
}

export const AGENT_META: Record<AgentId, { label: string }> = {
  "claude-code": { label: "Claude Code" },
  codex: { label: "Codex" },
  opencode: { label: "opencode" },
  cursor: { label: "Cursor" },
  "kimi-code": { label: "Kimi Code" },
  copilot: { label: "Copilot" },
  grok: { label: "Grok" },
  "gemini-cli": { label: "Gemini CLI" },
  antigravity: { label: "Antigravity" },
  windsurf: { label: "Windsurf" },
  codebuddy: { label: "CodeBuddy" },
  trae: { label: "TRAE" },
  "qwen-code": { label: "Qwen Code" },
  qoder: { label: "Qoder" },
  kiro: { label: "Kiro" },
  zcode: { label: "ZCode" },
  pi: { label: "Pi" },
  minimax: { label: "MiniMax Code" },
  "deepseek-harness": { label: "DeepSeek Harness" },
}

// ---------------------------------------------------------------- 数据模型

/** 角色：全局命名容器（3.0 起不再归属某个 Agent） */
export interface CharacterInfo {
  id: number
  name: string
  createdAt: string
  /** 身体图集 URL（`tomo-res://`，带内容指纹）；**没有身体或为 WebM → null** */
  petSheetUrl: string | null
  /** 统一身体描述符（PetDex 或 tomo-webm；没有身体时 null） */
  petBody?: PetBodyDescriptor | null
  /** 有没有身体 */
  hasBody: boolean
}

/**
 * 「已安装的宠物」列表项：本机 PetDex 目录扫描的结果（见 `PetdexLibraryService`）。
 * **扫描不做任何合格性预判**——读不出 pet.json 的目录照样在列（名字退回 slug），
 * 点它时才由 `extractBodyFromDir` 报出真正的原因。
 */
export interface InstalledPetView {
  /** 来源根：`petdex` = ~/.petdex/pets，`codex` = ${CODEX_HOME:-~/.codex}/pets（两处都列，不去重） */
  source: PetdexSource
  /** 目录名（PetDex 的 slug）——回传给主进程时用它定位，渲染进程永远不传路径 */
  slug: string
  /** pet.json 的 name → displayName → slug；读不出来时退回 slug */
  name: string
  /** 图集 URL（`tomo-res://petdex/...`，带内容指纹）；目录里没有图集时 null（缩略图退成首字占位） */
  sheetUrl: string | null
}

/**
 * 某个 Agent 的角色制作工具（make-character + tomo-hatch-pet 一对 skill）安装状态。
 * 判定靠**内容哈希对比**，磁盘文件是唯一事实——不写版本戳、不记同步状态（决策：总是自动覆盖）。
 */
export type MakerToolStatus =
  /** 两个 skill 目录都不存在 */
  | "not-installed"
  /** 已安装且与安装包内置版本逐字节一致 */
  | "current"
  /** 已安装但内容不同：旧版 / 用户改过 / 只剩一个目录。下次启动自动覆盖，或点「更新」立即重装 */
  | "differs"

/** 单个 Agent 一行的制作工具视图 */
export interface MakerToolAgentView {
  agent: AgentId
  /** 安装目标（适配器 configDir 派生）。仅作 UI 提示——渲染进程**不得**回传它定位，安装只传 agent */
  skillDir: string
  status: MakerToolStatus
}

/** 设置页「角色制作工具」卡片视图：内置版本 + 各 Agent 一行 */
export interface MakerToolsView {
  /** 应用版本（app.getVersion()）：随包分发的 skill 与 tomo 同生同灭，无独立版本号 */
  bundledVersion: string
  agents: MakerToolAgentView[]
}

/** 一条音频绑定（定位与展示解耦）。所属 Agent 由角色的 agent 决定，不在此冗余 */
export interface AudioBinding {  /** 绑定记录 id（event_audio.id） */
  id: number
  characterId: number
  /** 抽象事件名（16 词表之一，见 src/shared/events.ts） */
  event: AbstractEvent
  /** 文件定位符：内嵌=角色目录内相对路径（audio/<uuid>.<ext>）；外链=绝对路径 */
  path: string
  /** 原台词（导入 v3 包=label、v2 包=旧 name；手动添加默认=源文件名去扩展名），可在绑定页编辑 */
  label: string
  /** 源文件是否缺失（内嵌/外链统一 stat 检测；缺失时 UI 标红、播放报错） */
  missing: boolean
  /** 时长（秒）。主进程无法解码音频，由渲染进程探测后本地缓存，这里恒为 null */
  durationSec: number | null
}

/** 暴露给 UI 的守卫子集；内部还有 queueMax/noInterrupt 用默认值 */
export interface GuardSettings {
  /** 同事件防抖窗口（秒） */
  debounceSec: number
  /** 播放间隔（秒）：语音（含队列）播完后起算，窗口内该 Agent 的所有事件直接丢弃；0 = 不限制 */
  cooldownSec: number
  /** 全局音量 0~1 */
  volume: number
  /**
   * 静音：守卫的第一道门（`EventProcessor` 在防抖之前判它），命中的事件结局记作 `"muted"`。
   * 它独立于 `volume`——静音时音量滑块的值原样保留，取消静音即恢复。
   */
  muted: boolean
}

/** 收到的事件的最终结局（运行状态页事件流水用） */
export type EventOutcome =
  | { kind: "played"; clipName: string }
  /** AI 现生成的通知已交给播放器；`text` 是角色当时说出的那句话 */
  | { kind: "ai-played"; text: string }
  /** AI 语音任一环节失败：不发声，阶段进运行日志 */
  | { kind: "ai-error"; stage: EventAiFailureStage }
  | { kind: "queued" }
  /**
   * 不是语音事件（post-tool-use 等）：只驱动桌宠与工作快照，本来就不参与音频。
   * 与 `skipped/no-audio` 区分开——后者是「可绑但没绑」，前者没有可绑的选择。
   */
  | { kind: "non-voice" }
  | {
      kind: "skipped"
      reason: "debounce" | "cooldown" | "no-audio" | "no-character" | "muted" | "queue-full"
    }

export interface RecentEvent {
  /** ISO 时间戳 */
  at: string
  agent: AgentId
  event: AbstractEvent
  outcome: EventOutcome
}

/** 运行时仪表盘数据（内存态，重启清空）。只记当前 Agent 的事件——非当前 Agent 的在门控处就丢弃了 */
export interface RuntimeInfo {
  /** hook 服务监听端口 */
  port: number
  playedToday: number
  /** 最近一次收到的事件（无论结局） */
  lastEvent: { at: string; agent: AgentId; event: AbstractEvent } | null
  /** 最近事件流水，新的在前，最多 20 条 */
  recentEvents: RecentEvent[]
}

// ---------------------------------------------------------------- 软件更新

/**
 * 更新状态机（主进程 UpdateService 持有，经 IPC 推送渲染进程）：
 *   idle → checking → available → downloading → downloaded
 * 任何环节失败 → error；检查无更新 → 回 idle。
 */
export type UpdateStatus =
  | { state: "idle" }
  | { state: "checking" }
  | { state: "available"; version: string }
  | { state: "downloading"; percent: number }
  | { state: "downloaded"; version: string }
  | { state: "error"; message: string }

/** 更新视图：设置页「软件更新」卡片 + 更新弹窗共用 */
export interface UpdateView {
  /** 当前运行版本（app.getVersion()） */
  currentVersion: string
  /** 此构建是否配置了更新源；false 时设置页不提供检查入口 */
  supported: boolean
  /** 闸门拦截的强制更新：弹窗不可关闭、无「以后再说」，错误走主进程原生弹窗 */
  forced: boolean
  /**
   * 安装方式：auto = 应用内下载并重启安装（Windows）；
   * manual = 打开浏览器下载 dmg，用户手动安装（macOS，ad-hoc 签名无法自更新）
   */
  installMode: "auto" | "manual"
  status: UpdateStatus
}

/** macOS 手动更新的下载来源：官网落地页 / GitHub Release 页面 */
export type UpdateDownloadSource = "website" | "github"

// ---------------------------------------------------------------- 页面视图

/**
 * 状态同步：静态数据由各页面挂载时自治拉取，只有 runtime 走推送。
 * 角色详情页按 characterId 显式读写（与激活解耦）。主进程只存两个全局指针（都在 settings 表）：
 * `activeCharacter`（全局唯一）与 `currentAgent`。hook 写入由角色生命周期驱动，tomo 不回读 Agent 配置。
 */
export interface BindingsView {
  /** 详情页目标角色（getBindingsView 查不到角色时整个视图返回 null） */
  character: CharacterInfo
  /** 该角色是否是全局激活角色（详情页「使用中」徽章用） */
  active: boolean
  /** 全部绑定；未出现在这里的抽象事件 = 该角色没配音频 */
  bindings: AudioBinding[]
  /** 人格文本；null/空白 = 未设置（Prompt 回退内核提示词） */
  persona: string | null
  /** AI 模式：开关状态、缺失项与使用中的音色/模型 */
  eventAi: EventAiSettingsView
}

/** 设置页的左侧分区 */
export type SettingsSectionKey =
  | "general"
  | "pet"
  | "chat"
  | "tts"
  | "asr"
  | "chat-preferences"
  | "voice"
  | "about"

/** 管理窗口内部跳转目标（聊天页「去设置」/「编辑角色」） */
export type NavigateTarget =
  | { page: "settings"; section?: SettingsSectionKey }
  | { page: "character-detail"; characterId: number }

/**
 * 角色管理页的卡片数据 = 身份 + 卡片上要展示的本机统计。
 * 统计只服务这一页（详情页自会读绑定与会话），所以不塞进 `CharacterInfo`——
 * 否则所有构造该类型的路径都得跟着查一遍库。
 */
export interface CharacterCardInfo extends CharacterInfo {
  /** 最近一次成为激活角色的时间；null = 存量角色，2.0 迁移后从未激活过 */
  lastUsedAt: string | null
  /** 已配语音的事件数（分子；分母是 `VOICE_EVENTS.length`） */
  voiceBound: number
  /** 聊天会话数 */
  chatSessions: number
  /** 人格首行摘要（未写人格时为 null） */
  personaExcerpt: string | null
}

/** 角色管理页视图：全局角色列表 + 全局激活指针 */
export interface CharactersView {
  characters: CharacterCardInfo[]
  activeId: number | null
}

export interface SettingsView {
  guard: GuardSettings
  /** 当前 Agent：事件门控与 hook 安装的对象（侧边栏切换器读写） */
  currentAgent: AgentId
  /** 桌面宠物总开关（全局，设置页入口） */
  petVisible: boolean
  /** 全局桌宠缩放百分比，范围与步长见 shared/pet.ts */
  petScale: number
  petToolbarPosition: PetToolbarPosition
  /** 头顶消息气泡的样式 / 字体 / 字号（全局共用） */
  petBubble: PetBubbleSettings
  /** 本体描边色（全局共用；宽度固定 1 CSS px） */
  petOutline: PetOutlineStyle
  /** 开机自启（全局，默认开）。开发态不写登录项，且设置页禁用该开关 */
  autostart: boolean
  /** 当前运行形态是否支持开机自启（打包态为 true；dev 为 false） */
  autostartAvailable: boolean
  /** 是否把当前工作快照注入聊天（默认开；关闭 = 整段不注入） */
  workSnapshot: boolean
  /** 多气泡回复（全局；关闭 = 文本不切分、贴纸归末尾，只影响新生成） */
  multiBubble: boolean
  /** 角色主动搭话（默认开；关闭后不再发起新的搭话） */
  nudgeEnabled: boolean
  /** 聊天页主题是否跟随角色形象取色（默认开；关闭 = 固定樱花粉） */
  characterTheme: boolean
  /** 上下文估算占用达到这个百分比就触发摘要（60–90） */
  summaryTriggerPercent: number
  /** 最近保留多少条消息原文（4–30） */
  summaryKeepMessages: number
}

/** 内部完整守卫参数（DB 里按 key 分散存储） */
export interface GuardInternal {
  muted: boolean
  dedupWindowSec: number
  /** 播放间隔（秒）：语音（含队列）播完后起算；0 = 不限制 */
  cooldownSec: number
  queueMax: number
  noInterrupt: boolean
  volume: number
}

export const DEFAULT_GUARD: GuardInternal = {
  muted: false,
  dedupWindowSec: 5,
  cooldownSec: 10,
  queueMax: 2,
  noInterrupt: true,
  volume: 0.8,
}

/**
 * hook 转发器 POST 到本地服务的事件信封。
 * `event` 已是**抽象事件名**——转发器按烘焙在源码里的 NATIVE_TO_ABSTRACT 翻译后才投递，
 * Runtime 全链路只见抽象名（契约见 docs/contracts/事件目录契约.md §四）。
 */
export interface HookEnvelope {
  agent: AgentId
  event: AbstractEvent
  cwd: string | null
  at?: string
  raw?: unknown
}

/** 切换当前 Agent 的结果：切换本身成功，hook 写入失败或装上了但不会生效只作为警告返回（不阻断切换） */
export interface SetCurrentAgentResult {
  settings: SettingsView
  /** 目标 Agent 的 hook 写入失败 / 非阻断警告；一切正常为 null */
  hookWarning: string | null
}

/** window.tomo 的 IPC 接口（preload 实现，渲染进程调用）。写操作返回对应切片 */
export interface TomoApi {
  /** 角色详情视图（全部绑定）；角色不存在返回 null */
  getBindingsView: (characterId: number) => Promise<BindingsView | null>
  getCharactersView: () => Promise<CharactersView>
  getSettingsView: () => Promise<SettingsView>
  /** 运行状态页仪表盘（端口/今日播放/事件流水） */
  getRuntimeView: () => Promise<RuntimeInfo>
  /** 统计页视图；range 非法时主进程抛错（不静默回落） */
  getStatsView: (range: StatsRange) => Promise<StatsView>
  /** 添加音频到指定角色的指定事件（弹文件对话框；用户取消返回当前绑定列表） */
  addAudio: (characterId: number, event: AbstractEvent) => Promise<AudioBinding[]>
  removeAudio: (bindingId: number) => Promise<AudioBinding[]>
  /** 改绑定台词（纯元数据；空台词/超长由后端拒绝，返回更新后的绑定列表） */
  updateAudioLabel: (bindingId: number, label: string) => Promise<AudioBinding[]>
  preview: (bindingId: number) => Promise<void>
  /** AI 模式总开关（每角色）；缺配置时开启抛错，返回最新详情视图 */
  setCharacterEventAi: (
    characterId: number,
    enabled: boolean,
  ) => Promise<BindingsView>
  setGuard: (patch: Partial<GuardSettings>) => Promise<GuardSettings>
  /** 切换当前 Agent：此后事件门控/宠物/语音服务它，并幂等安装它的 hook；失败只回警告 */
  setCurrentAgent: (agent: AgentId) => Promise<SetCurrentAgentResult>
  /** 打开指定 Agent 的 hook 配置文件所在目录并选中该文件；Agent 未接入抛错 */
  openConfigFolder: (agent: AgentId) => Promise<void>
  /** 打开指定角色的私有目录（userData/characters/<id>）；不存在则先创建 */
  openCharacterFolder: (characterId: number) => Promise<void>
  /** 角色管理（全局角色，与 Agent 无关）。写操作返回最新 CharactersView */
  createCharacter: (name: string) => Promise<CharactersView>
  renameCharacter: (characterId: number, name: string) => Promise<CharactersView>
  deleteCharacter: (characterId: number) => Promise<CharactersView>
  copyCharacter: (characterId: number) => Promise<CharactersView>
  /** 激活角色（顺带装当前 Agent 的 hook）；null = 不使用角色（只清指针，不卸 hook） */
  activateCharacter: (characterId: number | null) => Promise<CharactersView>
  /** 管理窗口「打开聊天」：把聊天窗口定位到该角色，不改激活指针；返回最新角色视图 */
  openChat: (characterId: number) => Promise<CharactersView>
  /** 侧边栏「聊天」：只打开聊天窗口，不改激活角色 */
  openChatWindow: () => Promise<void>
  /**
   * 打开聊天窗口并直接弹出该角色的语音设置（AI 模式缺音色时的跳转入口）。
   * 不改激活角色——语音是每角色配置，聊天窗口拿到目标角色 id 即可读写。
   */
  openChatVoiceSettings: (characterId: number) => Promise<void>
  /** 手动移除当前 Agent 的 hook（设置页）；不持久化，下次启动/切 Agent 会重装 */
  removeCurrentAgentHooks: () => Promise<void>
  /**
   * 更换角色身体：从宠物包（.zip / 1.0 存量 .tomochar / PetDex zip）提取身体段覆盖角色目录，
   * 音频绑定与激活状态一概不动。弹文件对话框，用户取消返回 null。
   */
  setCharacterBody: (characterId: number) => Promise<CharactersView | null>
  /**
   * 本机已安装的 PetDex 宠物（扫 ~/.petdex/pets 与 ${CODEX_HOME:-~/.codex}/pets）。
   * 每次调用都重新扫——用户是**在 tomo 之外**跑 `npx petdex install` 的，
   * 不重扫就看不见刚装的那只。
   */
  listInstalledPets: () => Promise<InstalledPetView[]>
  /**
   * 用某只已安装宠物的身体段覆盖角色（「添加宠物」弹窗里点一行）。
   * 只传 (source, slug)：**渲染进程永远不传路径**，主进程自己拼、自己判目录是否安全。
   */
  setCharacterBodyFromPet: (
    characterId: number,
    source: PetdexSource,
    slug: string,
  ) => Promise<CharactersView>
  /** 打开 PetDex 宠物画廊（系统浏览器；URL 主进程写死，见 src/shared/urls.ts） */
  openPetdexGallery: () => Promise<void>
  /**
   * 各 Agent 的角色制作工具（make-character + tomo-hatch-pet 一对）安装状态。
   * 每次调用重扫磁盘——用户可能在 tomo 之外手改/手删了 skill 目录。
   */
  listMakerTools: () => Promise<MakerToolsView>
  /**
   * 把内置的两个 skill 整目录覆盖安装到指定 Agent 的用户级 skill 目录。
   * 两个 skill 必须同目录成对（make-character 引用「同目录的 tomo-hatch-pet」）。
   * differs 状态的立即出口（不点也会在下次启动被自动覆盖）；失败抛错（调用方 toast），成功返回最新视图。
   */
  installMakerTools: (agent: AgentId) => Promise<MakerToolsView>
  /**
   * 桌面宠物总开关（全局，落库）。关掉后宠物窗口消失，但语音照常——
   * 与「当前 Agent 没有激活角色 / 角色没有身体」是三道**独立**的门，任一不成立就没有宠物。
   */
  setPetVisible: (visible: boolean) => Promise<SettingsView>
  setPetScale: (scale: number) => Promise<SettingsView>
  setPetToolbarPosition: (position: PetToolbarPosition) => Promise<SettingsView>
  /** 气泡外观三项分开保存：设置页每次只改一项，合并写入会让失败归因变模糊 */
  setPetBubbleStyle: (style: PetBubbleStyle) => Promise<SettingsView>
  setPetBubbleFont: (font: PetBubbleFont) => Promise<SettingsView>
  setPetBubbleFontSize: (fontSize: number) => Promise<SettingsView>
  /** 本体描边色（白 / 黑 / 无）；宽度固定，不做设置项 */
  setPetOutlineStyle: (style: PetOutlineStyle) => Promise<SettingsView>
  /** 开机自启开关（真正写系统登录项；dev 模式调用抛错） */
  setAutostart: (enabled: boolean) => Promise<SettingsView>
  /**
   * 忘掉宠物上次的停靠位置，把它搬回默认的右下角。宠物被拖到屏幕外（换了显示器、
   * 拔了外接屏）时唯一的回头路——此时它仍在运行、仍在播动画，只是不在任何看得见的地方。
   */
  resetPetPosition: () => Promise<void>
  /** 整段替换角色人格；null/空白 = 清除并回退内核提示词。返回最新详情视图 */
  setCharacterPersona: (
    characterId: number,
    persona: string | null,
  ) => Promise<BindingsView>
  /** 导入 CCv2/V3 角色卡（JSON / PNG 的 chara、ccv3 tEXt），整段替换人格；用户取消返回 null */
  importCharacterCard: (characterId: number) => Promise<BindingsView | null>
  /** 导出角色为 .zip（弹保存对话框；完整三件校验——身体 + 8 个可绑事件各至少一条音频，缺任一拒绝；用户取消返回 false） */
  exportCharacter: (characterId: number) => Promise<boolean>
  /** 导入 .zip（含 1.0 存量 .tomochar）/ PetDex zip（弹多选对话框；用户取消返回 null；单个失败不中断其余，失败信息汇入 Error.message 抛出） */
  importCharacters: () => Promise<CharactersView | null>
  /** 从内存数据导入角色包（角色库下载场景；校验失败抛错） */
  importCharacterPackage: (data: Uint8Array) => Promise<CharactersView>
  /** 打开上传角色包落地页（系统浏览器；URL 主进程写死，见 src/shared/urls.ts） */
  openUploadPage: () => Promise<void>
  /** 订阅运行时推送（事件到达/播放开始结束）；返回退订函数 */
  onRuntimeChanged: (cb: (runtime: RuntimeInfo) => void) => () => void
  /** 订阅宠物身体渲染失败（宠物窗口已留空，原因在此回报）；返回退订函数 */
  onPetError: (cb: (message: string) => void) => () => void
  /**
   * 订阅设置项推送（整份 SettingsView）。托盘是设置页之外的第二个入口，
   * 它改静音时设置页必须跟着走，否则两处显示的状态会分裂。
   */
  onSettingsChanged: (cb: (view: SettingsView) => void) => () => void
  /**
   * 订阅角色列表推送。角色页的操作自己拿 IPC 返回值就够了；这条通道服务的是
   * **管理界面之外**的改动——托盘/桌宠右键的「停用桌宠」，否则页面开着时徽章会停在「使用中」。
   */
  onCharactersChanged: (cb: (view: CharactersView) => void) => () => void
  /** 更新视图（当前版本 + 状态机）；未启用更新源时返回 supported=false 的只读视图 */
  getUpdateView: () => Promise<UpdateView | null>
  getChangelog: () => Promise<ChangelogRelease[] | null>
  /** 手动检查更新（设置页按钮）；检查失败抛错（调用方 toast），成功返回最新视图 */
  checkUpdate: () => Promise<UpdateView | null>
  /**
   * 下载已发现的更新（仅 available 状态有效，其余状态为空操作）。
   * source 仅 macOS 手动模式使用：选择官网或 GitHub 下载页；Windows 忽略。
   */
  downloadUpdate: (source?: UpdateDownloadSource) => Promise<void>
  /** 重启并安装已下载的更新（仅 downloaded 状态有效） */
  quitAndInstallUpdate: () => Promise<void>
  /** 订阅更新状态推送；返回退订函数 */
  onUpdateStatus: (cb: (view: UpdateView) => void) => () => void
  /** 订阅主进程要求的管理页跳转（聊天页「去设置」/「编辑角色」）；返回退订函数 */
  onNavigate: (cb: (target: NavigateTarget) => void) => () => void
  // ---- 3.0 模型配置 ----
  /** 模型列表 + 当前聊天/摘要模型指针；**不含任何 API Key** */
  getModelSettings: () => Promise<ModelSettingsView>
  /** 新建（省略 id）或更新模型；apiKey 省略=不改、null=清除、字符串=替换 */
  saveModel: (input: SaveModelInput) => Promise<ModelSettingsView>
  /** 删除模型，并清空引用它的指针；返回最新视图（调用方据此提示被清空的选择） */
  deleteModel: (id: string) => Promise<ModelSettingsView>
  /** 连接测试：不落库；省略 apiKey 时用已保存的 Key */
  testModel: (input: ModelTestInput) => Promise<ProviderTestResult>
  /** 设为当前聊天模型 */
  useModel: (id: string) => Promise<ModelSettingsView>
  /** 设置摘要模型；null = 跟随聊天模型 */
  setSummaryModel: (id: string | null) => Promise<ModelSettingsView>
  /** 设置情绪分类模型；null = 跟随聊天模型 */
  setEmotionModel: (id: string | null) => Promise<ModelSettingsView>
  /** 设置事件语音模型；null = 跟随聊天模型 */
  setEventModel: (id: string | null) => Promise<ModelSettingsView>
  // ---- P1 语音模型（全局共用；Key 只回 hasKey） ----
  /** 语音模型条目列表 */
  getTtsSettings: () => Promise<TtsSettingsView>
  /** 新建（省略 id）或更新语音模型；apiKey 三态语义与聊天模型一致 */
  saveTtsEntry: (input: SaveTtsEntryInput) => Promise<TtsSettingsView>
  /** 删除语音模型，并清空引用它的角色音色 */
  deleteTtsEntry: (id: string) => Promise<TtsSettingsView>
  /** 连接测试：只校验地址与 Key；省略 apiKey 时用已保存的 Key */
  testTtsEntry: (input: SaveTtsEntryInput) => Promise<TtsTestResult>
  // ---- 角色通话的语音识别（全局共用；Key 只回 hasKey） ----
  /** 两家 ASR 厂商的当前配置与默认供应商 */
  getAsrSettings: () => Promise<AsrSettingsView>
  /** 保存一家厂商的模型/端点/Key；apiKey 三态与聊天模型一致 */
  saveAsrVendor: (input: SaveAsrVendorInput) => Promise<AsrSettingsView>
  /** 删除一家厂商的配置与 Key；默认供应商被删时一并清空 */
  deleteAsrVendor: (vendor: AsrVendorId) => Promise<AsrSettingsView>
  /** 连接测试：用草稿跑一轮静音识别；省略 apiKey 时用已保存的 Key */
  testAsrVendor: (input: SaveAsrVendorInput) => Promise<AsrTestResult>
  /** 切换通话默认供应商；null = 清空 */
  setAsrDefaultVendor: (vendor: AsrVendorId | null) => Promise<AsrSettingsView>
  /** 是否把当前工作快照注入聊天；返回最新设置视图 */
  setWorkSnapshot: (enabled: boolean) => Promise<SettingsView>
  /** 多气泡回复开关；返回最新设置视图 */
  setMultiBubble: (enabled: boolean) => Promise<SettingsView>
  /** 角色主动搭话开关（只影响后续调度，进行中的生成让它完成） */
  setNudgeEnabled: (enabled: boolean) => Promise<SettingsView>
  /** 聊天页是否跟随角色主题色；返回最新设置视图 */
  setCharacterTheme: (enabled: boolean) => Promise<SettingsView>
  /** 摘要触发阈值（估算占用百分比，60–90） */
  setSummaryTriggerPercent: (percent: number) => Promise<SettingsView>
  /** 摘要保留的最近消息条数（4–30） */
  setSummaryKeepMessages: (count: number) => Promise<SettingsView>
  /**
   * 角色详情页的聊天设置入口（记忆 / 表情包 / 语音）。
   * 与聊天窗口共用同一批 IPC 通道，但每个方法都显式带 characterId。
   */
  characterSettings: CharacterSettingsApi
  /** 自绘窗口 chrome：最小化 / 最大化 / 关闭 / 缩放 */
  windowControls: WindowControlsApi
}
