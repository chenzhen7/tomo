/**
 * ElevenLabs：POST /v1/text-to-dialogue?output_format=mp3_44100_128。
 * 旗舰 v4 只走 Text to Dialogue（旧的 /v1/text-to-speech 不提供 v4）；
 * 单段合成就是只有一个 input 的对话。认证头是 xi-api-key（不是 Bearer）。
 */

import type { TtsVoice, TtsVoicePage } from "../../../../src/shared/tts"
import { TtsError } from "./errors"
import {
  joinUrl,
  requestBytes,
  requestJson,
  type FetchLike,
} from "./http"
import {
  requireKey,
  type TtsAdapter,
  type TtsLookupRequest,
  type TtsSynthesisRequest,
  type TtsSynthesisResult,
} from "./types"

export class ElevenLabsTts implements TtsAdapter {
  private readonly fetchImpl: FetchLike

  constructor(fetchImpl: FetchLike = fetch) {
    this.fetchImpl = fetchImpl
  }

  private headers(apiKey: string): Record<string, string> {
    return {
      "xi-api-key": requireKey(apiKey),
      "Content-Type": "application/json",
    }
  }

  async synthesize(request: TtsSynthesisRequest): Promise<TtsSynthesisResult> {
    const key = requireKey(request.apiKey)
    const bytes = await requestBytes({
      fetchImpl: this.fetchImpl,
      url: joinUrl(
        request.baseURL,
        "/v1/text-to-dialogue?output_format=mp3_44100_128",
      ),
      init: {
        method: "POST",
        headers: this.headers(key),
        body: JSON.stringify({
          model_id: request.model,
          inputs: [{ text: request.text, voice_id: request.voiceId }],
        }),
      },
      secret: key,
      signal: request.signal,
    })
    return { bytes }
  }

  async listVoices(request: TtsLookupRequest): Promise<TtsVoicePage> {
    const key = requireKey(request.apiKey)
    const data = await requestJson<unknown>({
      fetchImpl: this.fetchImpl,
      url: joinUrl(request.baseURL, "/v1/voices"),
      init: { headers: this.headers(key) },
      secret: key,
      signal: request.signal,
    })
    // /v1/voices 一次返回全量，没有分页
    return { voices: parseElevenLabsVoices(data), page: 1, hasMore: false }
  }

  /** 列表接口就是鉴权探针：能拉到音色就说明地址与 Key 都可用 */
  async probe(request: Omit<TtsLookupRequest, "query" | "page">): Promise<void> {
    await this.listVoices(request)
  }
}

function parseElevenLabsVoices(data: unknown): TtsVoice[] {
  const voices =
    typeof data === "object" && data !== null
      ? (data as { voices?: unknown }).voices
      : null
  if (!Array.isArray(voices)) {
    throw new TtsError("bad_request", "ElevenLabs 音色列表响应格式不正确")
  }
  const result: TtsVoice[] = []
  for (const item of voices) {
    if (typeof item !== "object" || item === null) continue
    const row = item as Record<string, unknown>
    if (typeof row.voice_id !== "string" || row.voice_id.length === 0) continue
    const label =
      typeof row.name === "string" && row.name.length > 0 ? row.name : row.voice_id
    const note = [
      typeof row.category === "string" ? row.category : "",
      typeof row.labels === "object" && row.labels !== null
        ? Object.values(row.labels)
            .filter((value): value is string => typeof value === "string")
            .slice(0, 3)
            .join(" ")
        : "",
    ]
      .filter(Boolean)
      .join(" · ")
    result.push({ voiceId: row.voice_id, label, ...(note ? { note } : {}) })
  }
  return result
}
