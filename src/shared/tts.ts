/**
 * 聊天语音（TTS）的共享契约：语音模型条目、音色、频率、合格段判定与气泡纯函数。
 *
 * 语音是文本段的展示形态，不是消息的新事实源：模型写的方括号语气标记只交给 TTS，
 * 进入展示正文、历史与摘要前一律剥离（解析规则见 electron/src/chat/voice-tag.ts）。
 */

// ---------------------------------------------------------------- 语音模型

/** 两家专用适配器；与聊天模型厂商是两套枚举 */
export const TTS_VENDOR_IDS = [
  "fish",
  "elevenlabs",
] as const

export type TtsVendorId = (typeof TTS_VENDOR_IDS)[number]

export interface TtsVendorPreset {
  label: string
  /** 接口根；适配器自己拼具体端点（各家路径前缀不同） */
  baseURL: string
  defaultModel: string
  /** 模型候选，用于界面下拉建议；允许手填 */
  models: readonly string[]
  keyRequired: boolean
}

export const TTS_VENDOR_PRESETS: Record<TtsVendorId, TtsVendorPreset> = {
  fish: {
    label: "Fish Audio",
    baseURL: "https://api.fish.audio",
    defaultModel: "s3-pro-free",
    models: ["s3-pro-free", "s3-pro", "drama-3"],
    keyRequired: true,
  },
  elevenlabs: {
    label: "ElevenLabs",
    baseURL: "https://api.elevenlabs.io",
    defaultModel: "eleven_v4",
    models: ["eleven_v4"],
    keyRequired: true,
  },
}

export function isTtsVendorId(v: unknown): v is TtsVendorId {
  return typeof v === "string" && (TTS_VENDOR_IDS as readonly string[]).includes(v)
}

/** drama-3 的文本标记是导演指令 + 成对标签，Prompt 与展示剥离规则都和别的模型不同 */
export function isDramaTtsModel(model: string): boolean {
  return model.trim().toLowerCase() === "drama-3"
}

/** 一条全局语音模型；所有角色共用，Key 不在这里 */
export interface TtsEntry {
  id: string
  vendor: TtsVendorId
  label: string
  model: string
  baseURL: string
}

export function isTtsEntry(v: unknown): v is TtsEntry {
  if (typeof v !== "object" || v === null) return false
  const e = v as Record<string, unknown>
  return (
    typeof e.id === "string" &&
    e.id.length > 0 &&
    isTtsVendorId(e.vendor) &&
    typeof e.label === "string" &&
    e.label.length > 0 &&
    typeof e.model === "string" &&
    e.model.length > 0 &&
    typeof e.baseURL === "string" &&
    e.baseURL.length > 0
  )
}

/** 视图只多 hasKey；Key 永不进入渲染进程 */
export interface TtsEntryView extends TtsEntry {
  hasKey: boolean
}

/** 保存条目：apiKey 三态（省略=不改、null=清除、字符串=替换） */
export interface SaveTtsEntryInput {
  id?: string
  vendor: TtsVendorId
  label?: string
  model: string
  baseURL?: string
  apiKey?: string | null
}

export function isSaveTtsEntryInput(v: unknown): v is SaveTtsEntryInput {
  if (typeof v !== "object" || v === null) return false
  const i = v as Record<string, unknown>
  return (
    (i.id === undefined || (typeof i.id === "string" && i.id.length > 0)) &&
    isTtsVendorId(i.vendor) &&
    (i.label === undefined || typeof i.label === "string") &&
    typeof i.model === "string" &&
    (i.baseURL === undefined || typeof i.baseURL === "string") &&
    (i.apiKey === undefined || i.apiKey === null || typeof i.apiKey === "string")
  )
}

export interface TtsSettingsView {
  entries: TtsEntryView[]
}

// ---------------------------------------------------------------- 音色

/** 每角色的音色：引用全局条目 + 服务商自己的 voiceId */
export interface CharacterVoice {
  entryId: string
  voiceId: string
  /** 从列表里选时记下展示名；手填时缺省 */
  voiceLabel?: string
}

export function isCharacterVoice(v: unknown): v is CharacterVoice {
  if (typeof v !== "object" || v === null) return false
  const c = v as Record<string, unknown>
  return (
    typeof c.entryId === "string" &&
    c.entryId.length > 0 &&
    typeof c.voiceId === "string" &&
    c.voiceId.length > 0 &&
    (c.voiceLabel === undefined || typeof c.voiceLabel === "string")
  )
}

/** 服务商音色列表的一项 */
export interface TtsVoice {
  voiceId: string
  label: string
  note?: string
  /** 封面图完整 URL；服务商不提供时缺省 */
  coverUrl?: string
}

/** 一页音色；没有分页能力的厂商永远只返回第 1 页 */
export interface TtsVoicePage {
  voices: TtsVoice[]
  /** 从 1 开始 */
  page: number
  hasMore: boolean
}

export interface VoiceSettingsView {
  entries: TtsEntryView[]
  /** 当前角色的发语音概率（0-100 的整数百分比） */
  frequency: VoiceFrequencyPercent
  /** null = 当前角色没配音色，完全不出语音 */
  selected: CharacterVoice | null
}

export type TtsTestResult =
  | { ok: true; latencyMs: number; warning?: string }
  | { ok: false; latencyMs: number; message: string }

/** 语音失败码；播放失败由渲染层单独处理，不经过这里 */
export type VoiceErrorCode =
  | "auth"
  | "rate_limit"
  | "timeout"
  | "network"
  | "cancelled"
  | "bad_request"
  | "server"
  | "invalid_audio"
  | "storage"
  | "unknown"

// ---------------------------------------------------------------- 频率

/** 每角色发语音概率（0-100 的整数百分比）；与贴纸频率相互独立 */
export type VoiceFrequencyPercent = number

/** 未设置过频率时的缺省概率：30%（沿用原「偶尔」） */
export const DEFAULT_VOICE_FREQUENCY_PERCENT = 30

export function isVoiceFrequencyPercent(
  v: unknown,
): v is VoiceFrequencyPercent {
  return (
    typeof v === "number" &&
    Number.isInteger(v) &&
    v >= 0 &&
    v <= 100
  )
}

// ---------------------------------------------------------------- 段资格

/** 去掉空白后少于这个可读字符数就不值得发语音 */
export const VOICE_MIN_CHARS = 4
/** 约 15 秒的字数上限（主进程无法解码音频时的预筛） */
export const VOICE_MAX_CHARS = 75
/** 实际时长上限；MiniMax 能返回 audio_length，其余厂商靠渲染端 probe */
export const VOICE_MAX_SECONDS = 15
/** 多气泡模式每轮最多几条语音 */
export const VOICE_MAX_PER_ROUND = 6

export type VoiceSkipReason =
  | "too_short"
  | "too_long"
  | "code"
  | "url"
  | "markdown_link"

export type VoiceEligibility =
  | { ok: true }
  | { ok: false; reason: VoiceSkipReason }

/**
 * 合格段判定：只处理纯文本段。过短/过长、代码、URL、Markdown 链接一律保持文字。
 * 纯标点/emoji 会因可读字符不足而落到 too_short。
 */
export function voiceTextEligibility(text: string): VoiceEligibility {
  const visible = text.replace(/\s+/g, "")
  if (visible.length === 0) return { ok: false, reason: "too_short" }

  // \p{L}/\p{N} 之外的符号（标点、emoji）不参与「够不够一句话」
  const readable = [...visible.replace(/[^\p{L}\p{N}]/gu, "")].length
  if (readable < VOICE_MIN_CHARS) return { ok: false, reason: "too_short" }
  if ([...visible].length > VOICE_MAX_CHARS) {
    return { ok: false, reason: "too_long" }
  }
  if (text.includes("`") || /(^|\n)\s*(```|~~~)/.test(text)) {
    return { ok: false, reason: "code" }
  }
  // Markdown 链接优先于裸 URL：它的语义是「链接」，不是普通网址
  if (/\[[^\]]*\]\([^)]*\)/.test(text)) {
    return { ok: false, reason: "markdown_link" }
  }
  if (/https?:\/\//i.test(text) || /\bwww\./i.test(text)) {
    return { ok: false, reason: "url" }
  }
  return { ok: true }
}

// ---------------------------------------------------------------- 气泡纯函数

/** 语音气泡上的秒数：四舍五入到整秒，至少 1″ */
export function formatVoiceDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "1″"
  return `${Math.max(1, Math.round(seconds))}″`
}

/** 宽度随时长变化：1s→96px，15s→230px，上限 240px */
export function voiceBubbleWidth(seconds: number): number {
  const sec = Number.isFinite(seconds) && seconds > 0 ? seconds : 1
  return Math.round(Math.min(240, Math.max(96, 80 + sec * 10)))
}

/** 元数据未到时按中文语速约 5 字/秒估算 */
export function estimateVoiceSeconds(text: string): number {
  const chars = [...text.replace(/\s+/g, "")].length
  return Math.max(1, Math.round(chars / 5))
}

/** 转文字/未播状态的稳定 key：messageId 区分同一条消息内的重复段 id（测试/兜底 id 可能重复） */
export function voiceKey(messageId: number, segmentId: string): string {
  return `${messageId}:${segmentId}`
}

/** 连播队列的一项；key 与 voiceKey 同源，url 已由视图层解析好 */
export interface VoiceClip {
  key: string
  url: string
}

export interface VoiceClipSegmentLike {
  id: string
  kind: string
  voice?: { url: string } | null
}

/** 同一条消息内按段顺序收集可播语音：连播只在一轮回复内进行，不跨消息 */
export function voiceClipsFrom(
  messageId: number,
  segments: readonly VoiceClipSegmentLike[],
): VoiceClip[] {
  const clips: VoiceClip[] = []
  for (const segment of segments) {
    if (segment.kind !== "text" || !segment.voice) continue
    clips.push({
      key: voiceKey(messageId, segment.id),
      url: segment.voice.url,
    })
  }
  return clips
}

/**
 * 连播候选：起点之后、点播瞬间仍未播过的语音下标。
 * 播放中标记的「已播」不回补——候选在点播那一刻定格。
 */
export function voiceContinuationIndexes(
  clips: readonly VoiceClip[],
  isPlayed: (key: string) => boolean,
  startIndex: number,
): number[] {
  const indexes: number[] = []
  for (let index = startIndex + 1; index < clips.length; index++) {
    if (!isPlayed(clips[index].key)) indexes.push(index)
  }
  return indexes
}

/** 解锁「当前及其下方所有语音」：按消息展示顺序、段顺序收集 */
export interface TranscriptMessageLike {
  id: number
  segments: readonly {
    id: string
    kind: string
    voice?: unknown
  }[]
}

export function transcriptKeysFrom(
  messages: readonly TranscriptMessageLike[],
  messageId: number,
  segmentId: string,
): string[] {
  const keys: string[] = []
  let found = false
  for (const message of messages) {
    for (const segment of message.segments) {
      if (!found) {
        if (message.id === messageId && segment.id === segmentId) found = true
        else continue
      }
      if (segment.kind === "text" && segment.voice) {
        keys.push(voiceKey(message.id, segment.id))
      }
    }
  }
  return keys
}
