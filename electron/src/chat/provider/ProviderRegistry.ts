/**
 * Provider 注册表：模型条目解析、适配器选择、首字前重试、错误归一。
 *
 * 一个模型条目就是一份完整的 Provider 配置（协议 / 地址 / Key），所以这里按条目 id
 * 解析，不再维护独立的厂商列表。
 *
 * 重试只在这里做一次，且只针对 429/5xx/网络/超时、发生在**第一个文本 delta 之前**。
 * 首字之后再重试会把前半句再吐一遍，比直接报错更糟。
 */

import { findModelSpec } from "../../../../src/shared/models"
import {
  VENDOR_PRESETS,
  type ModelEntry,
  type ModelTestInput,
  type ProviderConfig,
  type ProviderKind,
  type ProviderTestResult,
} from "../../../../src/shared/providers"
import type { SettingsRepository } from "../../database/repository/SettingsRepository"
import { AnthropicProvider } from "./AnthropicProvider"
import {
  ProviderError,
  errorMessage,
  isRetryable,
  redact,
  toProviderError,
} from "./errors"
import { OllamaProvider } from "./OllamaProvider"
import { OpenAICompatibleProvider } from "./OpenAICompatibleProvider"
import { OpenAIResponsesProvider } from "./OpenAIResponsesProvider"
import { splitContentThinking } from "./think-tags"
import type {
  ChatProviderAdapter,
  ChatRequest,
  ChatStreamEvent,
  ProviderContext,
} from "./types"

const PROBE_TIMEOUT_MS = 15_000

export type ProviderStreamRequest = Omit<ChatRequest, "spec">

export type ProviderAdapterOverrides = Partial<
  Record<ProviderKind, ChatProviderAdapter>
>

export class ProviderRegistry {
  private readonly settings: SettingsRepository
  private readonly adapters: Record<ProviderKind, ChatProviderAdapter>

  constructor(
    settings: SettingsRepository,
    overrides: ProviderAdapterOverrides = {},
  ) {
    this.settings = settings
    this.adapters = {
      anthropic: overrides.anthropic ?? new AnthropicProvider(),
      "openai-compatible":
        overrides["openai-compatible"] ?? new OpenAICompatibleProvider(),
      "openai-responses":
        overrides["openai-responses"] ?? new OpenAIResponsesProvider(),
      ollama: overrides.ollama ?? new OllamaProvider(),
    }
  }

  /** 聊天快照与适配器共用的端点信息 */
  config(providerId: string): ProviderConfig {
    const entry = this.entryOf(providerId)
    return {
      id: entry.id,
      kind: VENDOR_PRESETS[entry.vendor].kind,
      label: entry.label,
      baseURL: entry.baseURL,
    }
  }

  keyOf(providerId: string): string | null {
    return this.settings.getModelKey(providerId)
  }

  /** 全局聊天模型/摘要共用的流式入口 */
  async *stream(
    providerId: string,
    request: ProviderStreamRequest,
  ): AsyncIterable<ChatStreamEvent> {
    let entry: ModelEntry
    let config: ProviderConfig
    let apiKey: string | null
    try {
      entry = this.entryOf(providerId)
      config = this.config(providerId)
      apiKey = this.requireKey(entry)
    } catch (err) {
      const pe = toProviderError(err, request.signal)
      yield { type: "error", code: pe.code, message: pe.message }
      return
    }

    const adapter = this.adapters[config.kind]
    const ctx: ProviderContext = { config, vendor: entry.vendor, apiKey }
    const full: ChatRequest = {
      ...request,
      spec: findModelSpec(entry.model, entry.vendor),
    }

    let emittedText = false
    /**
     * 首字前的 usage/done/tool_call 先攒着：若这次尝试失败要重试，这些事件必须一起丢掉。
     * 工具调用因此只在 `done` 之前成组放行，生成流水线收到 error 时不会执行半截调用。
     */
    let pending: ChatStreamEvent[] = []

    // 本地/自定义网关可能把思考写进正文；原生 reasoning 事件优先
    const parseContentThinking =
      entry.vendor === "ollama" || entry.vendor === "custom"

    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const events = splitContentThinking(
          adapter.stream(full, ctx),
          parseContentThinking,
        )
        for await (const event of events) {
          // 思考也算「已经出字」：首字后重试会把同一段思考再吐一遍
          if (event.type === "text" || event.type === "reasoning") {
            for (const buffered of pending) yield buffered
            pending = []
            emittedText = true
            yield event
            continue
          }
          if (event.type === "error" || event.type === "done") {
            for (const buffered of pending) yield buffered
            pending = []
            yield event
            return
          }
          if (emittedText) yield event
          else pending.push(event)
        }

        for (const buffered of pending) yield buffered
        yield { type: "done" }
        return
      } catch (err) {
        const pe = toProviderError(err, request.signal, apiKey)
        if (
          !emittedText &&
          attempt === 0 &&
          !request.signal.aborted &&
          isRetryable(pe.code)
        ) {
          pending = []
          continue
        }
        for (const buffered of pending) yield buffered
        yield { type: "error", code: pe.code, message: pe.message }
        return
      }
    }
  }

  /** 连接测试：不落库，不写 key；apiKey 省略时用已保存的 */
  async test(input: ModelTestInput): Promise<ProviderTestResult> {
    const start = Date.now()
    const preset = VENDOR_PRESETS[input.vendor]
    const baseURL = (input.baseURL?.trim() || preset.baseURL).replace(/\/+$/, "")
    if (!baseURL) {
      return {
        ok: false,
        latencyMs: 0,
        code: "bad_request",
        message: "接口地址不能为空",
      }
    }
    if (!/^https?:\/\//i.test(baseURL)) {
      return {
        ok: false,
        latencyMs: 0,
        code: "bad_request",
        message: "接口地址只支持 http 或 https",
      }
    }

    const config: ProviderConfig = {
      id: input.id ?? "",
      kind: preset.kind,
      label: preset.label,
      baseURL,
      model: input.model,
    }
    const savedKey =
      input.id && input.id.length > 0 ? this.settings.getModelKey(input.id) : null
    const apiKey =
      input.apiKey === undefined
        ? savedKey
        : input.apiKey === null || input.apiKey.trim() === ""
          ? null
          : input.apiKey.trim()

    if (preset.keyRequired && !apiKey) {
      return {
        ok: false,
        latencyMs: Date.now() - start,
        code: "auth",
        message: "未配置 API Key",
      }
    }

    try {
      const adapter = this.adapters[config.kind]
      const result = await adapter.probe(
        { config, vendor: input.vendor, apiKey },
        AbortSignal.timeout(PROBE_TIMEOUT_MS),
      )
      return {
        ok: true,
        latencyMs: Date.now() - start,
        models: result.models,
        ...(result.warning ? { warning: result.warning } : {}),
      }
    } catch (err) {
      const pe = toProviderError(err, undefined, apiKey)
      return {
        ok: false,
        latencyMs: Date.now() - start,
        code: pe.code,
        message: redact(errorMessage(pe), apiKey ?? ""),
      }
    }
  }

  private entryOf(providerId: string): ModelEntry {
    const entry = this.settings.getModels().find((m) => m.id === providerId)
    if (!entry) {
      throw new ProviderError("bad_request", `模型不存在：${providerId}`)
    }
    return entry
  }

  private requireKey(entry: ModelEntry): string | null {
    const key = this.settings.getModelKey(entry.id)
    if (VENDOR_PRESETS[entry.vendor].keyRequired && !key) {
      throw new ProviderError("auth", "未配置 API Key")
    }
    return key
  }
}
