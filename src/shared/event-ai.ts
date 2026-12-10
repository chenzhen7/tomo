/**
 * AI 模式的共享契约：角色详情页开关卡片需要的状态视图。
 * `event-audio` 的文件形状与 URL 解析在 tomo-res-url.ts（与 chat-audio 同一处维护）。
 */

/** 阻止开启开关的缺失项（顺序即 UI 展示顺序） */
export const EVENT_AI_MISSING = ["tts", "voice", "model"] as const

export type EventAiMissing = (typeof EVENT_AI_MISSING)[number]

export const EVENT_AI_MISSING_LABEL: Record<EventAiMissing, string> = {
  tts: "语音服务 Key",
  voice: "角色音色",
  model: "事件语音模型",
}

/**
 * 生成链路的失败阶段（运行状态页据此显示原因）。
 * `storage` 是落盘/写表失败；计划表里没有单列，但它是真实可发生的环节，不能混进 tts。
 */
export const EVENT_AI_FAILURE_STAGES = [
  "config",
  "model",
  "timeout",
  "eligibility",
  "tts",
  "storage",
  "discarded",
] as const

export type EventAiFailureStage = (typeof EVENT_AI_FAILURE_STAGES)[number]

export interface EventAiSettingsView {
  /** 该角色是否开启（配置失效时仍可能为 true，运行期不出声） */
  enabled: boolean
  /** 阻止开启的缺失项；空数组 = 可开启 */
  missing: EventAiMissing[]
  /** 展示用；null = 未解析到 */
  voiceLabel: string | null
  modelLabel: string | null
}
