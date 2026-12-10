/**
 * OpenAI 兼容适配器（Chat Completions + SSE）。
 *
 * 关键取舍：
 * - 用 `max_tokens` 还是 `max_completion_tokens` 由模型目录决定——OpenAI 新模型只认后者，
 *   第三方兼容服务大多只认前者，不能统一写死。
 * - `stream_options.include_usage` 是「请求」不是「保证」：不支持的网关会忽略它，
 *   此时 usage 缺失，交给 TokenEstimator 估算，不报错。
 * - 构造 SDK 时关掉自带重试（`maxRetries: 0`），重试只发生在注册表的「首字之前」一次。
 */

import OpenAI from "openai"

import {
  errorMessage,
  errorStatus,
  ProviderError,
  toProviderError,
} from "./errors"
import { buildToolCall, syntheticToolCallId } from "./tool-call"
import type {
  ChatMessage,
  ChatProviderAdapter,
  ChatRequest,
  ChatStreamEvent,
  FetchLike,
  ProviderContext,
  ProviderProbeResult,
  ProviderUsage,
} from "./types"

interface OpenAIStreamChunk {
  choices?: Array<{
    delta?: {
      content?: string | null
      reasoning_content?: string | null
      reasoning?: string | null
      thinking?: string | null
      tool_calls?: Array<{
        index: number
        id?: string
        function?: { name?: string; arguments?: string }
      }>
    }
    finish_reason?: string | null
  }>
  usage?: {
    prompt_tokens?: number
    completion_tokens?: number
    prompt_tokens_details?: { cached_tokens?: number | null } | null
  } | null
}

interface OpenAIListPage {
  data: Array<{ id: string }>
}

/** 只声明用得到的部分，便于测试注入假 client；真实 SDK 通过 cast 适配 */
export interface OpenAIClientLike {
  chat: {
    completions: {
      create(
        body: Record<string, unknown>,
        options: { signal: AbortSignal },
      ): Promise<AsyncIterable<OpenAIStreamChunk>>
    }
  }
  models: {
    list(
      params: Record<string, never>,
      options: { signal: AbortSignal },
    ): Promise<OpenAIListPage>
  }
}

export type OpenAIClientFactory = (options: {
  apiKey: string
  baseURL?: string
}) => OpenAIClientLike

/**
 * SDK 默认用全局 fetch（Node HTTP 栈），不读系统代理；装配层传入 net.fetch
 * 让请求和浏览器一样走系统代理。单测仍可注入假 client 或假 fetch。
 */
export function createOpenAIClientFactory(
  fetchImpl: FetchLike = fetch,
): OpenAIClientFactory {
  return ({ apiKey, baseURL }) =>
    new OpenAI({
      apiKey,
      baseURL,
      maxRetries: 0,
      fetch: fetchImpl,
    }) as unknown as OpenAIClientLike
}

const defaultClientFactory = createOpenAIClientFactory()

/** 兼容无 Key 的本地网关：OpenAI SDK 拒绝空 apiKey，`not-required` 不会命中鉴权失败路径 */
const keyOrPlaceholder = (key: string | null) => key ?? "not-required"

export class OpenAICompatibleProvider implements ChatProviderAdapter {
  private readonly createClient: OpenAIClientFactory

  constructor(createClient: OpenAIClientFactory = defaultClientFactory) {
    this.createClient = createClient
  }

  async *stream(
    req: ChatRequest,
    ctx: ProviderContext,
  ): AsyncIterable<ChatStreamEvent> {
    const client = this.createClient({
      apiKey: keyOrPlaceholder(ctx.apiKey),
      baseURL: ctx.config.baseURL || undefined,
    })

    const body: Record<string, unknown> = {
      model: req.model,
      messages: toOpenAIMessages(req),
      stream: true,
      stream_options: { include_usage: true },
    }
    if (req.maxTokens !== undefined) {
      body[req.spec?.maxTokensParam ?? "max_tokens"] = req.maxTokens
    }
    if (temperatureOf(req) !== undefined) body.temperature = temperatureOf(req)
    if (req.tools?.length) {
      body.tools = req.tools.map((tool) => ({
        type: "function",
        function: {
          name: tool.name,
          description: tool.description,
          parameters: tool.inputSchema,
        },
      }))
    }
    applyThinking(body, req, ctx)

    let finishReason: string | undefined
    let usage: ProviderUsage | undefined
    const pendingCalls = new Map<
      number,
      { id?: string; name: string; argumentsText: string }
    >()

    let stream: AsyncIterable<OpenAIStreamChunk>
    try {
      stream = await client.chat.completions.create(body, {
        signal: req.signal,
      })
    } catch (err) {
      // 有些兼容网关不认识 stream_options，直接 400；去掉它再试一次（仍受首字前重试约束）
      const message = errorMessage(err).toLowerCase()
      if (errorStatus(err) === 400 && message.includes("stream_options")) {
        const retryBody = { ...body }
        delete retryBody.stream_options
        try {
          stream = await client.chat.completions.create(retryBody, {
            signal: req.signal,
          })
        } catch (retryErr) {
          throw toProviderError(retryErr, req.signal, ctx.apiKey)
        }
      } else {
        throw toProviderError(err, req.signal, ctx.apiKey)
      }
    }

    try {
      for await (const chunk of stream) {
        const choice = chunk.choices?.[0]
        const reasoning =
          choice?.delta?.reasoning_content ??
          choice?.delta?.reasoning ??
          choice?.delta?.thinking
        if (reasoning) yield { type: "reasoning", text: reasoning }
        if (choice?.delta?.content) {
          yield { type: "text", text: choice.delta.content }
        }
        for (const call of choice?.delta?.tool_calls ?? []) {
          const current = pendingCalls.get(call.index) ?? {
            name: "",
            argumentsText: "",
          }
          if (call.id) current.id = call.id
          if (call.function?.name) current.name += call.function.name
          if (call.function?.arguments) {
            current.argumentsText += call.function.arguments
          }
          pendingCalls.set(call.index, current)
        }
        if (choice?.finish_reason) finishReason = choice.finish_reason
        if (chunk.usage) usage = toUsage(chunk)
      }
    } catch (err) {
      throw toProviderError(err, req.signal, ctx.apiKey)
    }

    for (const [index, call] of [...pendingCalls.entries()].sort(
      ([a], [b]) => a - b,
    )) {
      yield {
        type: "tool_call",
        call: buildToolCall(
          call.id ?? syntheticToolCallId(index),
          call.name,
          call.argumentsText,
        ),
      }
    }
    if (usage) yield { type: "usage", usage }
    yield { type: "done", finishReason }
  }

  async probe(
    ctx: ProviderContext,
    signal: AbortSignal,
  ): Promise<ProviderProbeResult> {
    const client = this.createClient({
      apiKey: keyOrPlaceholder(ctx.apiKey),
      baseURL: ctx.config.baseURL || undefined,
    })

    try {
      const page = await client.models.list({}, { signal })
      return { models: uniqueSorted(page.data.map((m) => m.id)) }
    } catch (err) {
      const listError = toProviderError(err, signal, ctx.apiKey)
      const model = ctx.config.model?.trim()
      if (!model) {
        throw new ProviderError(
          listError.code,
          `${listError.message}。该服务不支持模型列表，请先填写模型 ID 再测试连接`,
          listError,
        )
      }
      // 有些兼容网关不实现 /models：用一次 max_tokens=1 的流式请求证明鉴权与地址可用
      try {
        const stream = await client.chat.completions.create(
          {
            model,
            messages: [{ role: "user", content: "ping" }],
            max_tokens: 1,
            stream: true,
          },
          { signal },
        )
        await stream[Symbol.asyncIterator]().next()
      } catch (probeErr) {
        throw toProviderError(probeErr, signal, ctx.apiKey)
      }
      return {
        models: [],
        warning: "该服务不支持模型列表，已用一次极小请求验证连接",
      }
    }
  }
}

/**
 * 各厂商的思考参数形状不同，统一在这里映射；custom 永远不发。
 * `default`（辅助调用遇到常思考模型）刻意什么都不加，让模型用自己的默认。
 */
function applyThinking(
  body: Record<string, unknown>,
  req: ChatRequest,
  ctx: ProviderContext,
): void {
  const thinking = req.thinking
  if (!thinking || thinking.mode === "default") return
  const level = thinking.level
  const off = thinking.mode === "off"

  switch (ctx.vendor) {
    case "openai":
      body.reasoning_effort = off ? "none" : level
      return
    case "deepseek":
      body.thinking = { type: off ? "disabled" : "enabled" }
      if (!off && level) body.reasoning_effort = level
      return
    case "qwen":
      if (off) {
        body.enable_thinking = false
      } else if (level) {
        body.reasoning_effort = level
      } else {
        body.enable_thinking = true
      }
      return
    case "glm":
      body.thinking = { type: "enabled" }
      if (level) body.reasoning_effort = level
      return
    case "kimi":
      if (level) body.reasoning_effort = level
      return
    case "minimax":
      body.thinking = { type: off ? "disabled" : "adaptive" }
      if (!off) {
        body.reasoning_split = true
        if (level) body.reasoning_effort = level
      }
      return
    case "doubao":
      body.thinking = { type: off ? "disabled" : "enabled" }
      if (!off && level) body.reasoning_effort = level
      return
    case "xai":
      if (level) body.reasoning_effort = level
      return
    case "gemini":
      body.google = {
        thinking_config: {
          thinking_level: off ? "low" : (level ?? "medium"),
          include_thoughts: !off,
        },
      }
      return
    default:
      return
  }
}

/** cacheBreakpoint 只是给 Anthropic 的提示：不能把内部字段漏进请求体 */
function toOpenAIMessages(req: ChatRequest): unknown[] {
  const messages: unknown[] = []
  if (req.system) messages.push({ role: "system", content: req.system })
  for (const message of req.messages) {
    messages.push(toOpenAIMessage(message))
  }
  return messages
}

function toOpenAIMessage(message: ChatMessage): unknown {
  if (message.role === "tool") {
    return {
      role: "tool",
      tool_call_id: message.toolCallId ?? message.toolName ?? "",
      content: message.content,
    }
  }
  if (message.role === "assistant" && message.toolCalls?.length) {
    return {
      role: "assistant",
      content: message.content || null,
      tool_calls: message.toolCalls.map((call) => ({
        id: call.id,
        type: "function",
        function: {
          name: call.name,
          arguments: call.argumentsText,
        },
      })),
    }
  }
  return { role: message.role, content: message.content }
}

function toUsage(chunk: OpenAIStreamChunk): ProviderUsage {
  const usage = chunk.usage ?? {}
  return {
    inputTokens: usage.prompt_tokens,
    outputTokens: usage.completion_tokens,
    cacheReadTokens: usage.prompt_tokens_details?.cached_tokens ?? undefined,
  }
}

/** 未知模型按「支持温度」处理；已知模型以目录为准 */
function temperatureOf(req: ChatRequest): number | undefined {
  const supported = req.spec ? req.spec.supportsTemperature : true
  return supported ? req.temperature : undefined
}

function uniqueSorted(values: string[]): string[] {
  return [...new Set(values)].sort((a, b) => a.localeCompare(b))
}
