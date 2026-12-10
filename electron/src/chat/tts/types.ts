import type { MessageVoice } from "../../../../src/shared/chat"
import type { TtsVoicePage } from "../../../../src/shared/tts"
import { TtsError } from "./errors"

/** 一轮冻结的语音配置：不含 Key；Key 在合成时按 entryId 现取 */
export interface VoiceRound {
  entryId: string
  voiceId: string
  /** 冻结的模型 ID：语音标记指令按模型区分（drama-3 有独立的一套） */
  model: string
}

/** 一段待合成语音；回调由 ChatGenerationService 提供（落库/事件/失败提示） */
export interface VoiceJob {
  round: VoiceRound
  characterId: number
  sessionId: number
  messageId: number
  segmentId: string
  text: string
  /** 主动搭话轮次：合成成功也不触发亲密度里程碑 */
  proactive?: boolean
  onDone: (voice: MessageVoice) => void
  onError: (error: TtsError, segmentId: string) => void
  /** 合成成功但按规则丢弃（例如超过 15 秒）；不是失败，不弹 toast */
  onSkip?: (reason: string) => void
}

export interface TtsSynthesisRequest {
  text: string
  voiceId: string
  model: string
  baseURL: string
  apiKey: string
  signal?: AbortSignal
}

export interface TtsSynthesisResult {
  bytes: Uint8Array
}

export interface TtsLookupRequest {
  model: string
  baseURL: string
  apiKey: string
  query?: string
  /** 从 1 开始的页码；缺省第 1 页 */
  page?: number
  signal?: AbortSignal
}

export interface TtsAdapter {
  synthesize(request: TtsSynthesisRequest): Promise<TtsSynthesisResult>
  listVoices(request: TtsLookupRequest): Promise<TtsVoicePage>
  /** 只校验地址与 Key，不要求真的合成 */
  probe(request: Omit<TtsLookupRequest, "query" | "page">): Promise<void>
}

export function requireKey(apiKey: string): string {
  const key = apiKey.trim()
  if (!key) throw new TtsError("auth", "缺少 API Key")
  return key
}

export function authBearer(apiKey: string): Record<string, string> {
  return { Authorization: `Bearer ${requireKey(apiKey)}` }
}

export function authJson(apiKey: string): Record<string, string> {
  return {
    ...authBearer(apiKey),
    "Content-Type": "application/json",
  }
}
