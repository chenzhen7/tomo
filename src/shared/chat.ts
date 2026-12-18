/**
 * 聊天文档的类型契约：`sessions.meta` / `messages.data` 存 JSON 字符串，
 * `characters.persona` 直接存人格提示词。形状以本文件为准（契约见 docs/tomo3.4-摘要重构实施计划.md §3）。
 *
 * 这些类型同时被主进程与渲染进程使用；仓储层读写时按此校验，坏数据报错，不静默回退。
 */

import type {
  AffinityMilestoneKey,
  AffinityPanelView,
  AffinityView,
} from "./affinity"
import type { MemoryPanelView, MemoryStatus } from "./memory"
import type { ThinkingSpec } from "./models"
import type { PetBodyDescriptor } from "./pet"
import type {
  CharacterVoice,
  TtsVoicePage,
  VoiceErrorCode,
  VoiceFrequencyPercent,
  VoiceSettingsView,
} from "./tts"
import { isSafeChatAudioFile } from "./tomo-res-url"
import type {
  ProviderErrorCode,
  ThinkingLevel,
  ThinkingState,
  VendorId,
} from "./providers"
import type { WindowControlsApi } from "./window-chrome"
import type {
  CallEvent,
  CallPlaybackProgress,
  CallPreflight,
  CallStartView,
} from "./call"

// ---------------------------------------------------------------- 人格

/** v4 角色包根级人格文件名；不含它 = 该角色没有自定义人格 */
export const PERSONA_TXT = "persona.txt"

/**
 * 人格文本上限（UTF-16 长度，与 Java `String.length()` / 服务端 10000 同口径）。
 * 本地编辑、CCv3 导入、v4 包导入导出与服务端上传共用这一条，避免「本地能存、市场不收」。
 */
export const PERSONA_MAX_LENGTH = 10_000

/** 人格长度校验：合法返回 null，超限返回可直接展示的错误文案（不截断） */
export function personaLengthError(persona: string): string | null {
  if (persona.length <= PERSONA_MAX_LENGTH) return null
  return `人格文本不能超过 ${PERSONA_MAX_LENGTH} 个字符（当前 ${persona.length} 个）`
}

// ---------------------------------------------------------------- 会话

/** 上下文估算占用达到这个百分比就触发摘要 */
export const SUMMARY_TRIGGER_PERCENT_MIN = 60
export const SUMMARY_TRIGGER_PERCENT_MAX = 90
export const DEFAULT_SUMMARY_TRIGGER_PERCENT = 80

/** 最近保留多少条消息原文（按全部消息行计数） */
export const SUMMARY_KEEP_MESSAGES_MIN = 4
export const SUMMARY_KEEP_MESSAGES_MAX = 30
export const DEFAULT_SUMMARY_KEEP_MESSAGES = 10

/** 摘要挂在「第一条未摘要消息」上：它之前的消息都已摘要，它自己及之后原样发送 */
export interface MessageSummary {
  text: string
  /** 生成时的模型快照：`${providerId}/${model}` */
  model: string
  /** ISO；用户编辑也刷新 */
  updatedAt: string
}

export interface SessionMeta {
  /** 摘要任务最近一次失败原因；成功时删除 */
  summaryError?: string
}

/** 摘要面板一次拉取的完整状态（不把 meta 整个暴露给渲染进程） */
export interface SummaryPanelView {
  summary: MessageSummary | null
  /** 书签消息；null = 还没有摘要 */
  anchorMessageId: number | null
  anchorSeq: number | null
  /** 书签之前被覆盖的消息数 */
  coveredCount: number
  /** 后台任务正在跑 */
  running: boolean
  /** 跑完当前任务后还有一批排队 */
  pending: boolean
  error: string | null
}

// ---------------------------------------------------------------- 情绪

/** 情绪模型只能输出下列固定标签之一 */
export const EMOTION_LABELS = [
  "joy",
  "sadness",
  "anger",
  "fear",
  "surprise",
  "disgust",
  "anticipation",
  "shyness",
  "affection",
  "neutral",
] as const

export type EmotionLabel = (typeof EMOTION_LABELS)[number]

export function isEmotionLabel(v: unknown): v is EmotionLabel {
  return typeof v === "string" && (EMOTION_LABELS as readonly string[]).includes(v)
}

/** 界面展示文案；情绪只做标签，不换立绘、不改气泡 */
export const EMOTION_TEXT: Record<EmotionLabel, string> = {
  joy: "开心",
  sadness: "难过",
  anger: "生气",
  fear: "害怕",
  surprise: "惊讶",
  disgust: "厌恶",
  anticipation: "期待",
  shyness: "害羞",
  affection: "亲近",
  neutral: "平静",
}

/** 会话当前情绪（内存态，不落库，重启清空） */
export interface EmotionView {
  label: EmotionLabel
  at: string
}

// ---------------------------------------------------------------- 贴纸

/**
 * 角色发贴纸的频率档位（每角色独立配置）。`off` 不只是「不掷骰子」：连贴纸目录都不注入，
 * 模型没有可选的 ID，自然不会再写标记。
 */
export const STICKER_FREQUENCIES = [
  "off",
  "occasional",
  "frequent",
  "always",
] as const

export type StickerFrequency = (typeof STICKER_FREQUENCIES)[number]

/** 未配置过的角色用「偶尔」 */
export const DEFAULT_STICKER_FREQUENCY: StickerFrequency = "occasional"

/** 掷骰通过的概率；`off` 永不通过（目录也不注入） */
export const STICKER_FREQUENCY_PROBABILITY: Record<StickerFrequency, number> = {
  off: 0,
  occasional: 0.3,
  frequent: 0.6,
  always: 1,
}

export function isStickerFrequency(v: unknown): v is StickerFrequency {
  return (
    typeof v === "string" &&
    (STICKER_FREQUENCIES as readonly string[]).includes(v)
  )
}

/** 每个角色最多 24 张（Prompt 目录也只列这么多） */
export const STICKER_MAX_PER_CHARACTER = 24

/** 单张上限 5MB */
export const STICKER_MAX_BYTES = 5 * 1024 * 1024

/** 支持的图片扩展名（小写，不带点） */
export const STICKER_EXTENSIONS = ["png", "webp", "gif"] as const

/** 新语义 ID 的最大长度（按 Unicode 字符计，中文/emoji 各算一个） */
export const STICKER_MAX_ID_LENGTH = 32

/** ID 的形状校验（不含长度上限）：存量引用沿用这一档，避免旧数据因新规则读不出来 */
function stickerIdShapeError(id: string): string | null {
  if (id.length === 0) return "名字不能为空"
  if (/\s/.test(id)) return "名字不能包含空白"
  if (id.includes("]") || id.includes("/") || id.includes("\\")) {
    return "名字不能包含 ] / \\"
  }
  return null
}

/**
 * 新 ID（导入 / 改名）的校验：形状之外再加 32 字符上限。
 * 返回具体原因，UI 与导入错误直接复用；合法返回 null。
 */
export function stickerIdError(id: string): string | null {
  const shape = stickerIdShapeError(id)
  if (shape !== null) return shape
  if ([...id].length > STICKER_MAX_ID_LENGTH) {
    return `名字不能超过 ${STICKER_MAX_ID_LENGTH} 个字符`
  }
  return null
}

/**
 * 存量引用的形状校验：非空、无空白、无 `]` `/` `\`。
 * 不套用长度上限——旧消息里的 ID 必须永远读得出来。
 */
export function isValidStickerId(id: unknown): id is string {
  return typeof id === "string" && stickerIdShapeError(id) === null
}

/** 落库的贴纸引用（最多一张；`content` 可为空 = 纯贴纸） */
export interface StickerRef {
  id: string
}

/** 贴纸库里的一张（`url` 由主进程按来源拼成 `tomo-res://`） */
export interface StickerView {
  id: string
  url: string
  createdAt: string
}

/** 聊天窗口一次拉取的贴纸库：调用方指定的角色（聊天页传当前查看的角色） */
export interface StickerLibraryView {
  characterId: number | null
  character: StickerView[]
}

/** 图片导入结果：成功条目 + 逐条失败原因（不静默跳过） */
export interface StickerImportResult {
  imported: StickerView[]
  errors: string[]
}

/** 消息上的贴纸视图：文件丢了 `url` 为 null，但 ID 仍保留 */
export interface MessageStickerView extends StickerRef {
  url: string | null
}

/**
 * 文本段上的语音引用：`chat-audio` 根下相对路径；URL 由视图层解析，不落库。
 *
 * `durationMs` 由 TtsService 在合成时写入（服务商返回优先，否则本地解析 MP3），
 * 只供统计读取；旧数据没有这个字段，统计直接忽略该段。
 */
export interface MessageVoice {
  file: string
  durationMs?: number
}

/** 发给渲染进程的语音视图；文件缺失时整个 voice 省略，渲染层自然回退文字 */
export interface MessageVoiceView {
  url: string
  /** 合成时写入的实际时长；快速聊天用它保证气泡与语音同生共死 */
  durationMs?: number
}

/** 一条消息的展示段：文本或贴纸（数据形态；贴纸/语音只存引用） */
export type MessageSegment =
  | { id: string; kind: "text"; text: string; voice?: MessageVoice }
  | { id: string; kind: "sticker"; sticker: StickerRef }

/** 发给渲染进程的段：贴纸/语音引用已解析成 URL */
export type MessageSegmentView =
  | {
    id: string
    kind: "text"
    text: string
    voice?: MessageVoiceView
    /** 已入队合成、音频未就绪：渲染成语音占位，不先冒文字 */
    voicePending?: true
  }
  | { id: string; kind: "sticker"; sticker: MessageStickerView }

// ---------------------------------------------------------------- 消息

export type MessageRole = "user" | "assistant"

export type MessageStatus = "streaming" | "complete" | "failed" | "cancelled"

/** Prompt 检查器读的槽位快照；placement 区分物理位置 */
export interface PromptSlotSnapshot {
  /** 逻辑槽位 1–7（分配见 docs/tomo3.4-摘要重构实施计划.md §5.3） */
  slot: number
  key: string
  placement: "system" | "history" | "summary" | "tail"
  role: "system" | "user" | "assistant"
  content: string
  tokens: number
  /** Anthropic 缓存断点：系统最后一块 / 历史最后一条 */
  cacheBreakpoint?: boolean
}

export interface GenerationSnapshot {
  /** 模型条目 id（字段名沿用历史命名） */
  providerId: string
  model: string
  /**
   * 本轮 Prompt 槽位快照。**不随消息文档落库**：单独存在 `message_prompts`，
   * 由 Prompt 检查器按需取（`getPrompt`），避免列表读取与流式落库反复搬运它。
   */
  prompt?: PromptSlotSnapshot[]
  inputTokens?: number
  outputTokens?: number
  cacheReadTokens?: number
  cacheWriteTokens?: number
  finishReason?: string
  error?: string
  /** 本轮摘要还在后台生成，实际注入的是旧摘要 */
  summaryPending?: boolean
  startedAt: string
  finishedAt?: string
}

/** 一条消息的思考块；`hidden` = 模型思考了但不返回文本 */
export interface MessageReasoning {
  text: string
  durationMs?: number
  hidden?: boolean
}

/**
 * 消息段的唯一读取入口：有 segments 用；没有时按 content 造一条文本段。
 * 只做「缺省补一条」，不做旧 sticker 兼容与运行时 join 校验（不变量见 docs/tomo3.4-摘要重构实施计划.md §3.1）。
 */
export function segmentsOf(
  doc: Pick<MessageData, "content" | "segments">,
): MessageSegment[] {
  if (doc.segments && doc.segments.length > 0) return doc.segments
  if (!doc.content) return []
  return [{ id: "content", kind: "text", text: doc.content }]
}

/**
 * Prompt / 摘要里一条消息的统一正文：按段顺序拼接，贴纸段渲染成单独一行的标记。
 * 纯贴纸消息也会留下标记，不会被空正文过滤掉。
 */
export function messagePromptText(
  doc: Pick<MessageData, "content" | "segments">,
): string {
  let out = ""
  for (const segment of segmentsOf(doc)) {
    if (segment.kind === "text") {
      out += segment.text
      continue
    }
    if (out && !out.endsWith("\n")) out += "\n"
    out += `[sticker:${segment.sticker.id}]\n`
  }
  return out.trim()
}

/** 通话结束记录：挂在本次通话最后一条消息上，聊天记录在它下方显示通话时长 */
export interface MessageCallRecord {
  /** 通话总时长（毫秒） */
  durationMs: number
}

/**
 * 一条消息的完整文档：正文、展示段、生成快照、思考块。
 * 不建 segments / generations 表——读写以整条消息为粒度；唯一例外是 Prompt 槽位快照
 * （`message_prompts`），它不可变且体积大，单独存、按需取。
 */
export interface MessageData {
  /** 整轮正文；唯一事实源，多气泡模式下等于所有文本段拼接 */
  content: string
  /** 展示段；缺省 = 一条文本段（content） */
  segments?: MessageSegment[]
  generation?: GenerationSnapshot
  reasoning?: MessageReasoning
  /** 只存在于「第一条未摘要消息」上；表示它之前的消息都已摘要 */
  summary?: MessageSummary
  /**
   * 这条消息是角色主动搭话（不是用户触发的生成）。只用于调度器判断
   * 「上一条搭话还没被回复」与启动时清理崩溃残留，不参与界面渲染。
   */
  proactive?: boolean
  /**
   * 这条消息来自语音通话。只用于聊天记录的「通话」标记；
   * 通话消息与普通消息共用同一条会话上下文，不另存音频。
   */
  channel?: "call"
  /** 通话结束时挂到本次通话最后一条消息上；只做展示，不参与 Prompt */
  call?: MessageCallRecord
}

// ---------------------------------------------------------------- 视图（渲染进程契约）

/** 会话列表项：不含 meta 正文，摘要面板在阶段 5 单独取 */
export interface SessionView {
  id: number
  characterId: number
  title: string
  /** 最后一条消息的正文预览（空白已折叠、超长已截断）；没有消息时为空串 */
  preview: string
  /** 有未读的搭话；打开会话或在其中发送消息后清除 */
  unread: boolean
  createdAt: string
  updatedAt: string
}

/** 一条消息的展示快照 */
export interface MessageView {
  id: number
  sessionId: number
  seq: number
  role: MessageRole
  status: MessageStatus
  content: string
  /** 思考块；没有思考时为 undefined */
  reasoning?: MessageReasoning
  /** 展示段（贴纸已按角色目录解析 URL；缺文件时 url 为 null） */
  segments: MessageSegmentView[]
  /** 当前正文的生成时间 */
  createdAt: string
  generation?: GenerationSnapshot
  /** 这条消息是摘要书签：聊天页在它之前画「以上内容已摘要」分隔线 */
  summaryAnchor?: boolean
  /** 来自语音通话；聊天记录里显示一个小标记 */
  channel?: "call"
  /** 这通电话的收尾消息：聊天记录在它下方居中显示通话时长 */
  call?: MessageCallRecord
}

/** 聊天窗口位置尺寸（持久化在 `chat:windowBounds`） */
export interface ChatWindowBounds {
  x: number
  y: number
  width: number
  height: number
}

/** 聊天侧的角色信息：名字 + 身体图集 + 当前会话（侧边栏一行就是这个角色的入口） */
export interface ChatCharacter {
  id: number
  name: string
  /** `tomo-res://` 图集 URL；WebM 或无身体时为 null */
  petSheetUrl: string | null
  /** 统一身体描述符（PetDex 或 tomo-webm；没有身体时 null） */
  petBody?: PetBodyDescriptor | null
  hasBody: boolean
  /** false = 人格为空，聊天使用内核提示词 */
  hasPersona: boolean
  /** 「当前进行的会话」；null = 还没有会话（点角色时会按约定新建一条） */
  currentSession: SessionView | null
}

/** 输入框旁模型选择器的一项；`vendor` 供下拉显示厂商图标 */
export interface ChatModelOption {
  id: string
  label: string
  model: string
  vendor: VendorId
  /** 当前型号的思考能力（目录内精确；目录外按厂商旗舰） */
  thinking: ThinkingSpec
}

/**
 * 聊天窗口启动数据：全部角色（含各自当前会话）+ 激活角色指针 + 模型是否就绪。
 *
 * `activeId` 只用于「首次打开时优先定位到桌宠角色」；聊天窗口浏览角色不改写它。
 * 侧边栏需要的会话摘要已挂在 `characters[].currentSession`，完整历史按需拉取。
 */
export interface ChatBootstrap {
  characters: ChatCharacter[]
  activeId: number | null
  hasChatModel: boolean
  /** 全部已添加的模型（选择器用） */
  models: ChatModelOption[]
  /** 当前聊天模型条目 id；null = 未配置 */
  chatModelId: string | null
  /** 全局思考状态；所有会话共用 */
  thinking: ThinkingState | null
  /** 聊天页主题是否跟随当前角色形象（设置页「外观」；关闭 = 固定樱花粉） */
  characterTheme: boolean
}

/** 单会话消息 + 该会话正在生成的 requestId（窗口重开后据此恢复停止按钮） */
export interface ChatMessagesView {
  messages: MessageView[]
  activeRequestId: string | null
  /** 该会话当前情绪；没有分类过为 null（内存态） */
  emotion: EmotionView | null
}

/** 打开会话的返回：消息 + 会话视图（写入当前指针后的最新标题/预览） */
export interface ChatOpenSessionView extends ChatMessagesView {
  session: SessionView
}

/**
 * 全局搜索（聊天侧边栏）结果：角色名命中与会话标题命中分开，
 * 由渲染层分别按「角色行」与「角色 · 会话」渲染。
 */
export interface ChatSearchResponse {
  characterMatches: ChatCharacter[]
  sessionMatches: Array<{ character: ChatCharacter; session: SessionView }>
}

/** 一次发送/重答的返回：requestId 用于订阅流事件，messages 是操作后的完整列表 */
export interface ChatRunResult {
  requestId: string
  session: SessionView
  messages: MessageView[]
}

export interface ChatUsage {
  inputTokens?: number
  outputTokens?: number
  cacheReadTokens?: number
  cacheWriteTokens?: number
}

/**
 * 聊天页的「上下文占用」：按当前模型窗口估算下一轮请求的输入。
 * `usedTokens` 与真实请求同源（system + 摘要 + 历史 + 尾部骨架），不含用户还没发出的内容。
 */
export interface ChatContextUsage {
  usedTokens: number
  contextWindow: number
}

/**
 * 主进程 → 聊天窗口的流式事件。三者在通道上分开（chat:delta / chat:done / chat:error），
 * preload 合并成一个订阅入口；`error` 是终态，`done` 也是终态。
 */
export type ChatStreamPush =
  | {
    type: "delta"
    requestId: string
    sessionId: number
    messageId: number

    text: string
  }
  | {
    /** 多气泡模式：完成/更新一段后推送；渲染层按 id upsert */
    type: "segment"
    requestId: string
    sessionId: number
    messageId: number

    segment: MessageSegmentView
  }
  | {
    type: "reasoningDelta"
    requestId: string
    sessionId: number
    messageId: number

    text: string
  }
  | {
    /** 正文开始（或思考结束）：让界面把「思考中…」换成「思考了 X 秒」 */
    type: "reasoningDone"
    requestId: string
    sessionId: number
    messageId: number

    durationMs: number
    /** 模型思考但不返回文本（正文开始时先落一个空块） */
    hidden?: boolean
  }
  | {
    type: "done"
    requestId: string
    sessionId: number
    messageId: number

    usage?: ChatUsage
    finishReason?: string
    /** 终态思考块；没有请求思考时不带 */
    reasoning?: MessageReasoning
    /** 终态全量段；渲染层只在还没收到任何段时用它兜底（单气泡模式） */
    segments?: MessageSegmentView[]
  }
  | {
    type: "error"
    requestId: string
    sessionId: number
    messageId: number

    code: ProviderErrorCode
    message: string
    /** 已收到的思考片段（停止/失败时保留） */
    reasoning?: MessageReasoning
    /** 失败/取消时已定稿的段；单气泡模式靠它把正文与贴纸补上 */
    segments?: MessageSegmentView[]
  }
  /** 后台摘要成功写入（聊天页据此刷新摘要面板） */
  | { type: "summary"; sessionId: number }
  /** 后台摘要失败；旧摘要保留，面板显示原因 */
  | { type: "summaryError"; sessionId: number; message: string }
  /** 后台情绪分类完成（只更新聊天页标签，不驱动桌宠） */
  | { type: "emotion"; sessionId: number; emotion: EmotionView }
  /**
   * 亲密度变化（角色级，与当前会话无关）。徽章据此刷新；
   * `previousStage !== view.stage` 时聊天页弹一次升阶提示。
   */
  | {
      type: "affinity"
      characterId: number
      view: AffinityView
      previousStage: AffinityView["stage"]
      unlocked: AffinityMilestoneKey[]
    }
  /**
   * 模型改动了当前角色的记忆：面板据此刷新；只有模型新建条目时带 undoToken。
   * 不绑定 requestId——失败/取消后已写入的记忆仍然有效。
   */
  | {
    type: "memoryChanged"
    characterId: number
    summary: string
    undoToken?: string
  }
  /**
   * 某段语音合成完成：携带更新后的完整 segment（text + voice.url），
   * 渲染层直接走 enqueueSegment，已显示则原地刷新、仍在揭示队列则 upsert。
   */
  | {
    type: "voice"
    requestId: string
    sessionId: number
    messageId: number

    segmentId: string
    segment: MessageSegmentView
  }
  /** 本轮第一次语音失败（主进程保证每轮最多一条）；渲染层 toast 一次 */
  | {
    type: "voiceError"
    requestId: string
    sessionId: number
    messageId: number

    segmentId: string
    code: VoiceErrorCode
    message: string
  }
  /**
   * 主动搭话开始：渲染层插入一条流式 assistant 占位。普通发送由 IPC 返回值带入占位，
   * 只有用户没主动发起的搭话需要这个事件。
   */
  | {
    type: "messageStart"
    requestId: string
    sessionId: number
    message: MessageView
  }
  /** 主动搭话失败/被停止：占位已从库中删除，渲染层同步移除并清掉停止按钮 */
  | {
    type: "messageRemoved"
    requestId: string
    sessionId: number
    messageId: number
  }

/**
 * 主进程 → 聊天窗口：直接弹出指定角色的语音设置（管理窗口「AI 模式」的缺失项跳转）。
 * 带上角色名是因为目标角色不一定是聊天页当前展示的那个。
 */
export interface ChatVoiceTarget {
  characterId: number
  characterName: string
}

/**
 * 管理窗口「角色详情」里的聊天设置入口（记忆 / 表情包 / 语音）。
 *
 * 与聊天窗口共用同一套主进程服务；两边都**一律显式传 characterId**——
 * 详情页可以编辑非激活角色，聊天页传的是当前查看的角色，都不依赖激活指针。
 */
export interface CharacterSettingsApi {
  /** 角色详情页「关系」栏：累计值 + 全部里程碑达成状态 */
  getAffinity: (characterId: number) => Promise<AffinityPanelView>
  listMemories: (characterId: number) => Promise<MemoryPanelView>
  createMemory: (
    characterId: number,
    input: { description: string; content: string },
  ) => Promise<MemoryPanelView>
  updateMemory: (
    characterId: number,
    id: number,
    input: { description: string; content: string },
  ) => Promise<MemoryPanelView>
  setMemoryStatus: (
    characterId: number,
    id: number,
    status: MemoryStatus,
  ) => Promise<MemoryPanelView>
  deleteMemory: (characterId: number, id: number) => Promise<MemoryPanelView>
  clearMemories: (characterId: number) => Promise<MemoryPanelView>
  setMemoryToolsPaused: (
    characterId: number,
    paused: boolean,
  ) => Promise<MemoryPanelView>
  listCharacterStickers: (characterId: number) => Promise<StickerView[]>
  getStickerFrequency: (characterId: number) => Promise<StickerFrequency>
  setStickerFrequency: (
    characterId: number,
    frequency: StickerFrequency,
  ) => Promise<StickerFrequency>
  importCharacterStickers: (
    characterId: number,
  ) => Promise<StickerImportResult | null>
  deleteCharacterSticker: (
    characterId: number,
    stickerId: string,
  ) => Promise<StickerView[]>
  renameCharacterSticker: (
    characterId: number,
    stickerId: string,
    nextId: string,
  ) => Promise<StickerView[]>
  getVoiceSetup: (characterId: number) => Promise<VoiceSettingsView>
  setCharacterVoice: (
    characterId: number,
    voice: CharacterVoice | null,
  ) => Promise<VoiceSettingsView>
  setVoiceFrequency: (
    characterId: number,
    frequency: VoiceFrequencyPercent,
  ) => Promise<VoiceSettingsView>
  listTtsVoices: (
    entryId: string,
    query?: string,
    page?: number,
  ) => Promise<TtsVoicePage>
}

/**
 * 聊天窗口 preload 暴露的全部能力（不暴露 settings 写接口、API Key、导出）。
 * 唯一例外是 `useChatModel`：输入框旁的选择器只传模型条目 id，不读写 Key。
 */
export interface TomoChatApi {
  getBootstrap: () => Promise<ChatBootstrap>
  /** 某角色的完整会话列表（历史弹层按需拉取） */
  listSessions: (characterId: number) => Promise<SessionView[]>
  /** 全局搜索角色名与会话标题 */
  searchSessions: (query: string) => Promise<ChatSearchResponse>
  /** 新建会话并把该角色的当前指针指向它 */
  createSession: (characterId: number) => Promise<SessionView>
  renameSession: (sessionId: number, title: string) => Promise<SessionView>
  deleteSession: (sessionId: number) => Promise<void>
  /** 打开会话：返回消息，并把该角色的当前指针指向它 */
  openSession: (sessionId: number) => Promise<ChatOpenSessionView>
  /** 用户正看着该会话时清除未读（窗口可见时由渲染层回报） */
  markSessionRead: (sessionId: number) => Promise<void>
  /** Prompt 检查器按需取某条消息的槽位快照；没有快照（如用户消息）返回 null */
  getPrompt: (messageId: number) => Promise<PromptSlotSnapshot[] | null>
  /** 输入框旁的上下文占用；未配置聊天模型时返回 null */
  getContextUsage: (sessionId: number) => Promise<ChatContextUsage | null>
  sendMessage: (sessionId: number, text: string) => Promise<ChatRunResult>
  /** 指定角色的亲密度（切换查看角色时刷新徽章） */
  getAffinity: (characterId: number) => Promise<AffinityView>
  /** 指定角色的长期记忆（含已停用条目） */
  listMemories: (characterId: number) => Promise<MemoryPanelView>
  createMemory: (
    characterId: number,
    input: { description: string; content: string },
  ) => Promise<MemoryPanelView>
  updateMemory: (
    characterId: number,
    id: number,
    input: { description: string; content: string },
  ) => Promise<MemoryPanelView>
  setMemoryStatus: (
    characterId: number,
    id: number,
    status: MemoryStatus,
  ) => Promise<MemoryPanelView>
  deleteMemory: (
    characterId: number,
    id: number,
  ) => Promise<MemoryPanelView>
  clearMemories: (characterId: number) => Promise<MemoryPanelView>
  /** 全局暂停记忆工具；返回指定角色包含新开关状态的面板视图 */
  setMemoryToolsPaused: (
    characterId: number,
    paused: boolean,
  ) => Promise<MemoryPanelView>
  /** 撤销一次模型写入；token 过期/失效会抛错 */
  undoMemory: (token: string) => Promise<MemoryPanelView>
  /** 指定角色的贴纸库 */
  listStickers: (characterId: number) => Promise<StickerLibraryView>
  /** 指定角色的发贴纸频率；关闭时 Prompt 不注入该角色的贴纸目录 */
  getStickerFrequency: (characterId: number) => Promise<StickerFrequency>
  setStickerFrequency: (
    characterId: number,
    frequency: StickerFrequency,
  ) => Promise<StickerFrequency>
  /** 多选图片导入角色贴纸；用户取消返回 null */
  importCharacterStickers: (
    characterId: number,
  ) => Promise<StickerImportResult | null>
  deleteCharacterSticker: (
    characterId: number,
    stickerId: string,
  ) => Promise<StickerLibraryView>
  /** 改语义 ID；只改元数据，不迁移历史消息 */
  renameCharacterSticker: (
    characterId: number,
    stickerId: string,
    nextId: string,
  ) => Promise<StickerLibraryView>
  regenerate: (messageId: number) => Promise<ChatRunResult>
  cancel: (requestId: string) => Promise<void>
  /**
   * 只允许编辑用户消息；AI 回复不可编辑。目标之后的消息会被删除，
   * 然后立即以编辑后的消息重新生成回复。
   */
  editMessage: (messageId: number, content: string) => Promise<ChatRunResult>
  deleteMessage: (messageId: number) => Promise<MessageView[]>
  /** 摘要面板状态 */
  getSummary: (sessionId: number) => Promise<SummaryPanelView>
  /** 立即摘要：忽略触发阈值，把书签之后、最近 N 条之前的消息吸收进摘要 */
  absorbSummary: (sessionId: number) => Promise<SummaryPanelView>
  /** 手动重建摘要：重算书签之前全部消息，书签不动 */
  rebuildSummary: (sessionId: number) => Promise<SummaryPanelView>
  /** 手动编辑摘要正文；空文本 = 清除摘要 */
  editSummary: (sessionId: number, text: string) => Promise<SummaryPanelView>
  /** 打开管理窗口并跳到设置页；默认「聊天模型」分区，语音弹窗跳「TTS模型」 */
  openSettings: (
    section?: "chat" | "tts" | "voice" | "asr",
  ) => Promise<void>
  /** 当前角色的语音设置：全局条目 + 本角色频率 + 已选音色 */
  getVoiceSetup: (characterId: number) => Promise<VoiceSettingsView>
  /** 保存/清除当前角色音色（只引用条目 id，不涉及 Key） */
  setCharacterVoice: (
    characterId: number,
    voice: CharacterVoice | null,
  ) => Promise<VoiceSettingsView>
  /** 保存当前角色的发语音概率（0-100） */
  setVoiceFrequency: (
    characterId: number,
    frequency: VoiceFrequencyPercent,
  ) => Promise<VoiceSettingsView>
  /**
   * 从服务商拉取一页音色；Fish 默认按热度排序、不按语言过滤，
   * 支持搜索词与服务端分页，其余厂商一次返回全量（hasMore=false）。
   */
  listTtsVoices: (
    entryId: string,
    query?: string,
    page?: number,
  ) => Promise<TtsVoicePage>
  /** 读角色人格文本（聊天窗口的人格编辑入口）；null = 未设置 */
  getCharacterPersona: (characterId: number) => Promise<string | null>
  /** 整段保存人格；null/空白 = 清除并回退内核提示词。返回落库后的人格 */
  setCharacterPersona: (
    characterId: number,
    persona: string | null,
  ) => Promise<string | null>
  /** 导入 CCv2/V3 角色卡并整段替换人格；用户取消返回 null */
  importCharacterCard: (characterId: number) => Promise<string | null>
  /** 切换当前聊天模型；返回切换后的启动数据 */
  useChatModel: (modelId: string) => Promise<ChatBootstrap>
  /** 修改全局思考状态（所有会话共用）；返回更新后的启动数据 */
  setThinking: (
    enabled: boolean,
    level: ThinkingLevel | null,
  ) => Promise<ChatBootstrap>
  /** 订阅流式事件；返回退订函数 */
  onStreamEvent: (cb: (event: ChatStreamPush) => void) => () => void
  /**
   * 主进程改了启动数据（激活角色、模型配置……）后触发；聊天页据此重新拉取 bootstrap。
   * 聊天窗口隐藏时也会收到——不需要等重新显示再刷新。
   */
  onBootstrapChanged: (cb: () => void) => () => void
  /** 取走管理页「打开聊天」留下的角色定位请求；没有时返回 null */
  takeFocusCharacter: () => Promise<number | null>
  /** 订阅「直接打开某角色的语音设置」命令；返回退订函数 */
  onOpenVoiceSettings: (cb: (target: ChatVoiceTarget) => void) => () => void
  /** 自绘窗口 chrome：最小化 / 最大化 / 关闭 / 缩放 */
  windowControls: WindowControlsApi

  // ---- 角色通话（语音识别 → 聊天轮次 → 逐段语音） ----
  /** 拨号前检查：缺音色/识别/模型时给出明确原因 */
  callPreflight: (characterId: number) => Promise<CallPreflight>
  /** 开始通话；调用前渲染层已拿到麦克风权限 */
  callStart: (characterId: number, sessionId: number) => Promise<CallStartView>
  /** 本地 VAD：开始说 / 说完（一轮识别） */
  callSpeechStart: () => void
  callSpeechEnd: () => void
  /** 麦克风 PCM（16k/16bit/mono）增量；静音期间不发送 */
  callAudio: (chunk: ArrayBuffer) => void
  /** 角色说话时你插话：停播并按已听到的进度裁剪回复 */
  callInterrupt: (progress: CallPlaybackProgress) => void
  /** 挂断：立即断，无告别语 */
  callHangup: (progress: CallPlaybackProgress) => void
  /** 订阅主进程的通话事件；返回退订函数 */
  onCallEvent: (cb: (event: CallEvent) => void) => () => void
}

// ---------------------------------------------------------------- 校验
// 仓储层读写用这些守卫：坏数据抛错，不静默回退（见 docs/tomo3.4-摘要重构实施计划.md §5.1）。

const isString = (v: unknown): v is string => typeof v === "string"

const optionalString = (v: unknown) => v === undefined || isString(v)

export function isMessageStatus(v: unknown): v is MessageStatus {
  return (
    v === "streaming" || v === "complete" || v === "failed" || v === "cancelled"
  )
}

export function isMessageRole(v: unknown): v is MessageRole {
  return v === "user" || v === "assistant"
}

export function isPromptSlotSnapshot(v: unknown): v is PromptSlotSnapshot {
  if (typeof v !== "object" || v === null) return false
  const s = v as Record<string, unknown>
  return (
    typeof s.slot === "number" &&
    Number.isInteger(s.slot) &&
    isString(s.key) &&
    (s.placement === "system" ||
      s.placement === "history" ||
      s.placement === "summary" ||
      s.placement === "tail") &&
    (s.role === "system" || s.role === "user" || s.role === "assistant") &&
    isString(s.content) &&
    typeof s.tokens === "number" &&
    Number.isFinite(s.tokens) &&
    (s.cacheBreakpoint === undefined ||
      typeof s.cacheBreakpoint === "boolean")
  )
}

export function isGenerationSnapshot(v: unknown): v is GenerationSnapshot {
  if (typeof v !== "object" || v === null) return false
  const g = v as Record<string, unknown>
  if (
    !isString(g.providerId) ||
    !isString(g.model) ||
    !isString(g.startedAt)
  ) {
    return false
  }
  if (
    g.prompt !== undefined &&
    (!Array.isArray(g.prompt) || !g.prompt.every(isPromptSlotSnapshot))
  ) {
    return false
  }
  const numbers = [
    "inputTokens",
    "outputTokens",
    "cacheReadTokens",
    "cacheWriteTokens",
  ] as const
  for (const key of numbers) {
    const n = g[key]
    if (n !== undefined && (typeof n !== "number" || !Number.isFinite(n))) {
      return false
    }
  }
  return (
    optionalString(g.finishReason) &&
    optionalString(g.error) &&
    optionalString(g.finishedAt) &&
    (g.summaryPending === undefined || typeof g.summaryPending === "boolean")
  )
}

export function isMessageReasoning(v: unknown): v is MessageReasoning {
  if (typeof v !== "object" || v === null) return false
  const r = v as Record<string, unknown>
  return (
    isString(r.text) &&
    (r.durationMs === undefined ||
      (typeof r.durationMs === "number" &&
        Number.isFinite(r.durationMs) &&
        r.durationMs >= 0)) &&
    (r.hidden === undefined || typeof r.hidden === "boolean")
  )
}

export function isStickerRef(v: unknown): v is StickerRef {
  if (typeof v !== "object" || v === null) return false
  return isValidStickerId((v as Record<string, unknown>).id)
}

export function isMessageVoice(v: unknown): v is MessageVoice {
  if (typeof v !== "object" || v === null) return false
  const r = v as Record<string, unknown>
  return (
    isString(r.file) &&
    isSafeChatAudioFile(r.file) &&
    (r.durationMs === undefined ||
      (typeof r.durationMs === "number" &&
        Number.isFinite(r.durationMs) &&
        r.durationMs >= 0))
  )
}

export function isMessageSegment(v: unknown): v is MessageSegment {
  if (typeof v !== "object" || v === null) return false
  const s = v as Record<string, unknown>
  if (!isString(s.id) || s.id.length === 0) return false
  if (s.kind === "text") {
    return isString(s.text) && (s.voice === undefined || isMessageVoice(s.voice))
  }
  if (s.kind === "sticker") return isStickerRef(s.sticker)
  return false
}

export function isMessageData(v: unknown): v is MessageData {
  if (typeof v !== "object" || v === null) return false
  const d = v as Record<string, unknown>
  return (
    isString(d.content) &&
    (d.segments === undefined ||
      (Array.isArray(d.segments) && d.segments.every(isMessageSegment))) &&
    (d.generation === undefined || isGenerationSnapshot(d.generation)) &&
    (d.reasoning === undefined || isMessageReasoning(d.reasoning)) &&
    (d.summary === undefined || isMessageSummary(d.summary)) &&
    (d.proactive === undefined || typeof d.proactive === "boolean") &&
    (d.channel === undefined || d.channel === "call") &&
    (d.call === undefined || isMessageCallRecord(d.call))
  )
}

export function isMessageCallRecord(v: unknown): v is MessageCallRecord {
  if (typeof v !== "object" || v === null) return false
  const c = v as Record<string, unknown>
  return (
    typeof c.durationMs === "number" &&
    Number.isFinite(c.durationMs) &&
    c.durationMs >= 0
  )
}

export function isMessageSummary(v: unknown): v is MessageSummary {
  if (typeof v !== "object" || v === null) return false
  const s = v as Record<string, unknown>
  return isString(s.text) && isString(s.model) && isString(s.updatedAt)
}

export function isSessionMeta(v: unknown): v is SessionMeta {
  if (typeof v !== "object" || v === null) return false
  const m = v as Record<string, unknown>
  // 只接受 summaryError：迁移后不该再出现旧版 summary
  return (
    Object.keys(m).every((key) => key === "summaryError") &&
    (m.summaryError === undefined || isString(m.summaryError))
  )
}
