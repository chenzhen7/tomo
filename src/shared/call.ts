/**
 * 角色通话的共享契约：ASR 厂商预设、语音识别设置视图与校验、通话阶段。
 *
 * 通话是聊天会话的语音形态：每轮语音转写后仍走 ChatService 生成，消息落回同一会话
 * （`MessageData.channel = "call"`），不复用 TTS 语音气泡的持久化。
 * Key 与聊天/语音模型同一套安全例外：明文落 settings，视图只回 hasKey。
 */

// ---------------------------------------------------------------- ASR 厂商

/** 两家实时语音识别；第一版都在设置页可配，通话用「默认供应商」 */
export const ASR_VENDOR_IDS = ["volcengine", "dashscope"] as const

export type AsrVendorId = (typeof ASR_VENDOR_IDS)[number]

export interface AsrModelPreset {
  id: string
  label: string
}

export interface AsrVendorPreset {
  label: string
  /** 控制台里这个凭据到底填什么，避免用户拿旧版 AppID/Access Token 来填 */
  keyHint: string
  /** WebSocket 端点；留空由适配器按模型拼 */
  endpoint: string
  defaultModel: string
  models: readonly AsrModelPreset[]
}

export const ASR_VENDOR_PRESETS: Record<AsrVendorId, AsrVendorPreset> = {
  volcengine: {
    label: "火山引擎 · 豆包实时识别",
    keyHint: "新版控制台的 API Key（X-Api-Key）；旧版 AppID/Access Token 不可用",
    endpoint: "wss://openspeech.bytedance.com/api/v3/speech-to-text/realtime",
    defaultModel: "seed-asr-realtime-2.0",
    models: [{ id: "seed-asr-realtime-2.0", label: "豆包实时识别 2.0" }],
  },
  dashscope: {
    label: "阿里云百炼 · Paraformer 实时识别",
    keyHint: "百炼（Model Studio）的 DASHSCOPE_API_KEY",
    endpoint: "wss://dashscope.aliyuncs.com/api-ws/v1/inference",
    defaultModel: "paraformer-realtime-v2",
    models: [
      { id: "paraformer-realtime-v2", label: "Paraformer 实时识别 v2" },
    ],
  },
}

export function isAsrVendorId(v: unknown): v is AsrVendorId {
  return typeof v === "string" && (ASR_VENDOR_IDS as readonly string[]).includes(v)
}

// ---------------------------------------------------------------- 设置视图

/** 一家已配置的 ASR；未配置的厂商不出现在视图里（与 TTS 条目列表一致） */
export interface AsrVendorView {
  vendor: AsrVendorId
  /** 展示名；默认用厂商预设名，可自定义 */
  label: string
  model: string
  endpoint: string
  hasKey: boolean
}

export interface AsrSettingsView {
  vendors: AsrVendorView[]
  /** 通话实际使用的供应商；null = 还没选定 */
  defaultVendor: AsrVendorId | null
}

/** 保存一家 ASR 配置；apiKey 三态：省略=不改、null=清除、字符串=替换 */
export interface SaveAsrVendorInput {
  vendor: AsrVendorId
  /** 展示名；省略时用厂商预设名 */
  label?: string
  /** 编辑时传原厂商：允许把这一条切换到另一家 */
  previousVendor?: AsrVendorId
  model: string
  endpoint?: string
  apiKey?: string | null
}

/** 连接测试：与会话相同的一条静音音频推到服务商，能拿到最终结果即成功 */
export type AsrTestResult =
  | { ok: true; latencyMs: number }
  | { ok: false; latencyMs: number; message: string }

export function isSaveAsrVendorInput(v: unknown): v is SaveAsrVendorInput {
  if (typeof v !== "object" || v === null) return false
  const i = v as Record<string, unknown>
  return (
    isAsrVendorId(i.vendor) &&
    typeof i.model === "string" &&
    (i.label === undefined || typeof i.label === "string") &&
    (i.previousVendor === undefined || isAsrVendorId(i.previousVendor)) &&
    (i.endpoint === undefined || typeof i.endpoint === "string") &&
    (i.apiKey === undefined || i.apiKey === null || typeof i.apiKey === "string")
  )
}

/** 主进程内部解析出的可用配置（含 Key，只在主进程流转） */
export interface ResolvedAsrConfig {
  vendor: AsrVendorId
  model: string
  endpoint: string
  apiKey: string
}

// ---------------------------------------------------------------- 通话阶段

/** 通话方向；`incoming` 为「角色主动来电」预留，第一版不产生 */
export const CALL_DIRECTIONS = ["outgoing", "incoming"] as const
export type CallDirection = (typeof CALL_DIRECTIONS)[number]

/** ringing = 呼叫/接通中；connected = 已接通；ended = 已挂断（随后回收） */
export const CALL_PHASES = ["ringing", "connected", "ended"] as const
export type CallPhase = (typeof CALL_PHASES)[number]

/** 连续出声达到该时长才认为「你开始说话了」，防咳嗽/噪声触发打断 */
export const CALL_VAD_ONSET_MS = 400

/** 静音达到该时长判定「你说完了」，再提交最终转写。说话中的自然停顿（换句前的思考）常接近 1s，留够余量 */
export const CALL_VAD_END_MS = 1_200

/** 通话中沉默多久在界面上提示「对方在等你」（不触发生成） */
export const CALL_SILENCE_HINT_MS = 15_000

/** 识别连接意外断开后的第一次重连等待；重连失败即结束通话 */
export const CALL_RECONNECT_DELAY_MS = 1_500

// ---------------------------------------------------------------- 通话前置检查

/** 通话三前提：角色音色 / 默认识别配置 / 聊天模型 */
export type CallMissing = "voice" | "asr" | "model"

export interface CallPreflight {
  ok: boolean
  missing: CallMissing[]
}

// ---------------------------------------------------------------- IPC 事件

export interface CallStartView {
  characterId: number
  sessionId: number
  phase: CallPhase
  /** 接通时刻（ISO）；渲染层据此计时，避免两端口各算一份 */
  startedAt: string
}

/** 渲染层上报的播放进度：被打断/挂断时只保留你真正听到的部分 */
export interface CallPlaybackProgress {
  /** 已经完整播完的段 */
  playedSegments: string[]
  /** 正在播的那段；没有则省略 */
  current?: {
    segmentId: string
    playedMs: number
    durationMs: number
  }
}

export function isCallPlaybackProgress(v: unknown): v is CallPlaybackProgress {
  if (typeof v !== "object" || v === null) return false
  const p = v as Record<string, unknown>
  if (
    !Array.isArray(p.playedSegments) ||
    !p.playedSegments.every((id) => typeof id === "string")
  ) {
    return false
  }
  if (p.current === undefined) return true
  if (typeof p.current !== "object" || p.current === null) return false
  const c = p.current as Record<string, unknown>
  return (
    typeof c.segmentId === "string" &&
    typeof c.playedMs === "number" &&
    Number.isFinite(c.playedMs) &&
    c.playedMs >= 0 &&
    typeof c.durationMs === "number" &&
    Number.isFinite(c.durationMs) &&
    c.durationMs > 0
  )
}

/** 单块音频上限：渲染层按 100ms 发包，正常远小于这个值 */
export const CALL_AUDIO_CHUNK_MAX_BYTES = 256 * 1024

export type CallErrorStage = "asr" | "model" | "tts"

/** 主进程 → 聊天窗口的通话事件 */
export type CallEvent =
  | { type: "partial"; text: string }
  | { type: "userFinal"; text: string }
  | { type: "assistantText"; segmentId: string; text: string }
  | { type: "assistantAudio"; segmentId: string; audio: Uint8Array }
  | { type: "assistantAudioError"; segmentId: string; message: string }
  | { type: "assistantDone" }
  | { type: "interrupted" }
  /** 通话时长已写进最后一条消息：聊天页据此重拉，把「通话时长」记录显示出来 */
  | { type: "callRecorded" }
  | {
      type: "error"
      stage: CallErrorStage
      message: string
      recoverable: boolean
    }
  | { type: "ended"; reason: "user" | "error"; message?: string }

