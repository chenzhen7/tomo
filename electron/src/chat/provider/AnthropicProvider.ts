/**
 * Anthropic 适配器（Messages API + SSE）。
 *
 * - system 是顶层数组，**最后一块带 cache_control**：稳定前缀命中缓存，易变尾部在 messages 里。
 * - 当前 SDK 的 Messages API 不提供 temperature 参数（见 @anthropic-ai/sdk 1.x 类型），
 *   所以这里永不发送；模型目录里 Anthropic 条目也统一标 supportsTemperature=false。
 * - 忽略 thinking / citation 等非文本 delta，只把 text_delta 交给上层。
 * - 输入 usage 按官方口径：input_tokens + cache_read + cache_creation。
 */

import Anthropic from "@anthropic-ai/sdk"

import { anthropicDefaultMaxTokens } from "../../../../src/shared/models"
import { toProviderError } from "./errors"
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

interface AnthropicUsage {
  input_tokens?: number | null
  output_tokens?: number | null
  cache_read_input_tokens?: number | null
  cache_creation_input_tokens?: number | null
}

interface AnthropicStreamEvent {
  type: string
  index?: number
  content_block?: {
    type?: string
    id?: string
    name?: string
    input?: Record<string, unknown>
  }
  message?: { usage?: AnthropicUsage }
  usage?: AnthropicUsage
  delta?: {
    type?: string
    text?: string
    thinking?: string
    partial_json?: string
    stop_reason?: string | null
  }
}

interface AnthropicModelsPage {
  data: Array<{ id: string }>
}

/** 只声明用得到的部分，测试可注入假 client */
export interface AnthropicClientLike {
  messages: {
    stream(
      params: Record<string, unknown>,
      options: { signal: AbortSignal },
    ): AsyncIterable<AnthropicStreamEvent>
  }
  models: {
    list(
      params: { limit?: number },
      options: { signal: AbortSignal },
    ): Promise<AnthropicModelsPage>
  }
}

export type AnthropicClientFactory = (options: {
  apiKey: string
  baseURL?: string
}) => AnthropicClientLike

/**
 * SDK 默认用全局 fetch（Node HTTP 栈），不读系统代理；装配层传入 net.fetch
 * 让请求和浏览器一样走系统代理。单测仍可注入假 client 或假 fetch。
 */
export function createAnthropicClientFactory(
  fetchImpl: FetchLike = fetch,
): AnthropicClientFactory {
  return ({ apiKey, baseURL }) =>
    new Anthropic({
      apiKey,
      baseURL,
      maxRetries: 0,
      fetch: fetchImpl,
    }) as unknown as AnthropicClientLike
}

const defaultClientFactory = createAnthropicClientFactory()

const keyOrPlaceholder = (key: string | null) => key ?? "not-required"

export class AnthropicProvider implements ChatProviderAdapter {
  private readonly createClient: AnthropicClientFactory

  constructor(createClient: AnthropicClientFactory = defaultClientFactory) {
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

    const params: Record<string, unknown> = {
      model: req.model,
      // Anthropic 的 max_tokens 是必填项，没法「不带」：用户没设时取默认值
      // （模型输出上限的一半，未知模型按最新旗舰算）
      max_tokens: req.maxTokens ?? anthropicDefaultMaxTokens(req.model),
      messages: toAnthropicMessages(req.messages),
    }
    if (req.tools?.length) {
      params.tools = req.tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        input_schema: tool.inputSchema,
      }))
    }
    if (req.system) {
      params.system = [
        {
          type: "text",
          text: req.system,
          cache_control: { type: "ephemeral" },
        },
      ]
    }

    if (req.thinking && req.thinking.mode !== "default") {
      if (req.thinking.mode === "off") {
        params.thinking = { type: "disabled" }
      } else {
        // 5.5 全系 adaptive；要文本必须显式 summarized（默认只给空块）
        params.thinking = { type: "adaptive", display: "summarized" }
        if (req.thinking.level) {
          params.output_config = { effort: req.thinking.level }
        }
      }
    }

    let usage: ProviderUsage | undefined
    let finishReason: string | undefined
    const pendingCalls = new Map<
      number,
      {
        id?: string
        name: string
        initial: Record<string, unknown>
        partial: string
      }
    >()

    try {
      const stream = await client.messages.stream(params, {
        signal: req.signal,
      })
      for await (const event of stream) {
        if (event.type === "message_start") {
          usage = fromUsage(event.message?.usage, usage)
        } else if (
          event.type === "content_block_start" &&
          event.content_block?.type === "tool_use"
        ) {
          pendingCalls.set(event.index ?? pendingCalls.size, {
            ...(event.content_block.id ? { id: event.content_block.id } : {}),
            name: event.content_block.name ?? "",
            initial: event.content_block.input ?? {},
            partial: "",
          })
        } else if (
          event.type === "content_block_delta" &&
          event.delta?.type === "text_delta" &&
          typeof event.delta.text === "string"
        ) {
          yield { type: "text", text: event.delta.text }
        } else if (
          event.type === "content_block_delta" &&
          event.delta?.type === "thinking_delta" &&
          typeof event.delta.thinking === "string"
        ) {
          yield { type: "reasoning", text: event.delta.thinking }
        } else if (
          event.type === "content_block_delta" &&
          event.delta?.type === "input_json_delta" &&
          typeof event.delta.partial_json === "string"
        ) {
          const key = event.index ?? [...pendingCalls.keys()].at(-1)
          const current = key === undefined ? undefined : pendingCalls.get(key)
          if (current) current.partial += event.delta.partial_json
        } else if (event.type === "message_delta") {
          usage = fromUsage(event.usage, usage)
          if (event.delta?.stop_reason) finishReason = event.delta.stop_reason
        }
      }
    } catch (err) {
      throw toProviderError(err, req.signal, ctx.apiKey)
    }

    for (const [index, call] of [...pendingCalls.entries()].sort(
      ([a], [b]) => a - b,
    )) {
      const argumentsText =
        call.partial || JSON.stringify(call.initial ?? {})
      yield {
        type: "tool_call",
        call: buildToolCall(
          call.id ?? syntheticToolCallId(index),
          call.name,
          argumentsText,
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
      const page = await client.models.list({ limit: 100 }, { signal })
      return {
        models: [...new Set(page.data.map((m) => m.id))].sort((a, b) =>
          a.localeCompare(b),
        ),
      }
    } catch (err) {
      throw toProviderError(err, signal, ctx.apiKey)
    }
  }
}

type AnthropicBlock = Record<string, unknown>
interface AnthropicMessage {
  role: "user" | "assistant"
  content: string | AnthropicBlock[]
}

/**
 * Anthropic 要求工具结果以 user 消息里的 tool_result block 回传；
 * 连续的 tool 消息必须合并成同一条 user，不能发多条连续 user。
 */
function toAnthropicMessages(messages: ChatMessage[]): AnthropicMessage[] {
  const out: AnthropicMessage[] = []
  for (const message of messages) {
    if (message.role === "tool") {
      const block: AnthropicBlock = {
        type: "tool_result",
        tool_use_id: message.toolCallId ?? message.toolName ?? "",
        content: message.content,
        ...(message.isError ? { is_error: true } : {}),
      }
      const last = out.at(-1)
      if (
        last?.role === "user" &&
        Array.isArray(last.content) &&
        last.content.every((item) => item.type === "tool_result")
      ) {
        last.content.push(block)
      } else {
        out.push({ role: "user", content: [block] })
      }
      continue
    }

    if (message.role === "assistant" && message.toolCalls?.length) {
      const blocks: AnthropicBlock[] = []
      if (message.content.trim()) {
        blocks.push({ type: "text", text: message.content })
      }
      for (const call of message.toolCalls) {
        blocks.push({
          type: "tool_use",
          id: call.id,
          name: call.name,
          input: call.arguments,
        })
      }
      if (message.cacheBreakpoint && blocks.length > 0) {
        blocks[blocks.length - 1]!.cache_control = { type: "ephemeral" }
      }
      out.push({ role: "assistant", content: blocks })
      continue
    }

    if (message.cacheBreakpoint) {
      out.push({
        role: message.role,
        content: [
          {
            type: "text",
            text: message.content,
            cache_control: { type: "ephemeral" },
          },
        ],
      })
    } else {
      out.push({ role: message.role, content: message.content })
    }
  }
  return out
}

/**
 * message_start 给输入侧，message_delta 给输出侧；两次都从同一份 usage 合并，
 * 缺的字段保留上一轮的值，不把已有的数字覆盖成 undefined。
 */
function fromUsage(
  next: AnthropicUsage | undefined,
  previous: ProviderUsage | undefined,
): ProviderUsage | undefined {
  if (!next) return previous
  const input =
    (next.input_tokens ?? 0) +
    (next.cache_read_input_tokens ?? 0) +
    (next.cache_creation_input_tokens ?? 0)
  const merged: ProviderUsage = {
    inputTokens: input > 0 ? input : previous?.inputTokens,
    outputTokens: next.output_tokens ?? previous?.outputTokens,
    cacheReadTokens: next.cache_read_input_tokens ?? previous?.cacheReadTokens,
    cacheWriteTokens:
      next.cache_creation_input_tokens ?? previous?.cacheWriteTokens,
  }
  return merged
}
