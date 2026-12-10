/**
 * 两家 TTS 适配器的分发入口。适配器只依赖注入的 fetch，单测无需 Electron。
 */

import {
  TTS_VENDOR_PRESETS,
  type TtsEntry,
  type TtsTestResult,
  type TtsVendorId,
  type TtsVoicePage,
} from "../../../../src/shared/tts"
import { TtsError, toTtsError } from "./errors"
import { ElevenLabsTts } from "./ElevenLabsTts"
import { FishAudioTts } from "./FishAudioTts"
import type { FetchLike } from "./http"
import type {
  TtsAdapter,
  TtsSynthesisRequest,
  TtsSynthesisResult,
} from "./types"

export class TtsRegistry {
  private readonly adapters: Record<TtsVendorId, TtsAdapter>

  constructor(fetchImpl: FetchLike = fetch) {
    this.adapters = {
      fish: new FishAudioTts(fetchImpl),
      elevenlabs: new ElevenLabsTts(fetchImpl),
    }
  }

  private adapterFor(vendor: TtsVendorId): TtsAdapter {
    const adapter = this.adapters[vendor]
    if (!adapter) throw new TtsError("unknown", `未知的语音厂商：${vendor}`)
    return adapter
  }

  synthesize(
    entry: TtsEntry,
    apiKey: string,
    voiceId: string,
    text: string,
    signal?: AbortSignal,
  ): Promise<TtsSynthesisResult> {
    const request: TtsSynthesisRequest = {
      text,
      voiceId,
      model: entry.model,
      baseURL: entry.baseURL,
      apiKey,
      ...(signal ? { signal } : {}),
    }
    return this.adapterFor(entry.vendor).synthesize(request)
  }

  listVoices(
    entry: TtsEntry,
    apiKey: string,
    query?: string,
    page?: number,
    signal?: AbortSignal,
  ): Promise<TtsVoicePage> {
    return this.adapterFor(entry.vendor).listVoices({
      model: entry.model,
      baseURL: entry.baseURL,
      apiKey,
      ...(query ? { query } : {}),
      ...(page !== undefined ? { page } : {}),
      ...(signal ? { signal } : {}),
    })
  }

  /** 连接测试：只校验地址与 Key；失败也返回结果而不是抛给 IPC */
  async test(
    entry: TtsEntry,
    apiKey: string,
    signal?: AbortSignal,
  ): Promise<TtsTestResult> {
    const started = Date.now()
    try {
      const adapter = this.adapterFor(entry.vendor)
      await adapter.probe({
        model: entry.model,
        baseURL: entry.baseURL,
        apiKey,
        ...(signal ? { signal } : {}),
      })
      return {
        ok: true,
        latencyMs: Date.now() - started,
      }
    } catch (err) {
      const error = toTtsError(err, signal, apiKey)
      return {
        ok: false,
        latencyMs: Date.now() - started,
        message: `${labelOf(entry.vendor)}：${error.message}`,
      }
    }
  }
}

function labelOf(vendor: TtsVendorId): string {
  return TTS_VENDOR_PRESETS[vendor]?.label ?? vendor
}
