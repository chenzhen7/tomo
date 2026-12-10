/**
 * OpenAI Responses 适配器（`/v1/responses` + SSE）。
 *
 * 与 Chat Completions 的关键差异：
 * - 系统提示走顶层 `instructions`，历史走 `input` 数组；
 * - 输出上限是 `max_output_tokens`，思考 token 也计入；
 * - 只有 Responses 能拿到思考摘要（`reasoning.summary: "auto"` →
 *   `response.reasoning_summary_text.delta`），Chat Completions 没有；
 * - `store: false`：不使用服务端会话，也不回传思考，符合「思考不进下一轮」。
 *
 * 这里用原生 fetch 而不是 SDK：Responses 的事件名与正文/摘要分流都需要逐事件判断，
 * SDK 的类型联合反而更难在适配器内收口。
 */

import { mapHttpStatus, ProviderError, toProviderError } from "./errors"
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

const DEFAULT_BASE_URL = "https://api.openai.com/v1"

interface ResponsesUsage {
  input_tokens?: number
  output_tokens?: number
  input_tokens_details?: { cached_tokens?: number | null } | null
  output_tokens_details?: { reasoning_tokens?: number | null } | null
}

interface ResponsesStreamEvent {
  type?: string
  delta?: string
  /** function_call_arguments.done 的完整参数 */
  arguments?: string
  /** function_call 相关事件的 item id */
  item_id?: string
  item?: {
    id?: string
    type?: string
    call_id?: string
    name?: string
    arguments?: string
  }
  response?: {
    status?: string
    usage?: ResponsesUsage
    error?: { message?: string } | null
    incomplete_details?: { reason?: string } | null
  }
  error?: { message?: string; code?: string } | null
}

interface ResponsesModelsPage {
  data?: Array<{ id?: string }>
}

export class OpenAIResponsesProvider implements ChatProviderAdapter {
  private readonly fetchImpl: FetchLike

  constructor(fetchImpl: FetchLike = fetch) {
    this.fetchImpl = fetchImpl
  }

  async *stream(
    req: ChatRequest,
    ctx: ProviderContext,
  ): AsyncIterable<ChatStreamEvent> {
    const baseURL = baseURLOf(ctx)
    const body: Record<string, unknown> = {
      model: req.model,
      input: toResponsesInput(req.messages),
      stream: true,
      store: false,
    }
    if (req.system) body.instructions = req.system
    if (req.maxTokens !== undefined) body.max_output_tokens = req.maxTokens
    if (temperatureOf(req) !== undefined) body.temperature = temperatureOf(req)
    if (req.tools?.length) {
      body.tools = req.tools.map((tool) => ({
        type: "function",
        name: tool.name,
        description: tool.description,
        parameters: tool.inputSchema,
      }))
    }

    if (req.thinking) {
      if (req.thinking.mode === "off") {
        body.reasoning = { effort: "none" }
      } else if (req.thinking.mode === "on") {
        body.reasoning = {
          effort: req.thinking.level ?? "medium",
          summary: "auto",
        }
      }
      // mode=default：不设置 reasoning，让模型使用默认行为（辅助调用）
    }

    let response: Response
    try {
      response = await this.fetchImpl(`${baseURL}/responses`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${ctx.apiKey ?? ""}`,
        },
        body: JSON.stringify(body),
        signal: req.signal,
      })
    } catch (err) {
      throw toProviderError(err, req.signal, ctx.apiKey)
    }

    if (!response.ok) throw await httpError(response)
    if (!response.body) {
      throw new ProviderError("server", "OpenAI Responses 返回了空响应")
    }

    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ""
    let usage: ProviderUsage | undefined
    let finishReason: string | undefined
    let completed = false
    /** item id → 正在累积的 function_call */
    const pendingCalls = new Map<
      string,
      { callId?: string; name: string; argumentsText: string }
    >()

    const upsertCall = (
      itemId: string,
      item: NonNullable<ResponsesStreamEvent["item"]>,
    ) => {
      const current = pendingCalls.get(itemId) ?? {
        name: "",
        argumentsText: "",
      }
      if (item.call_id) current.callId = item.call_id
      if (item.name) current.name = item.name
      if (typeof item.arguments === "string") {
        current.argumentsText = item.arguments
      }
      pendingCalls.set(itemId, current)
    }

    const handleData = (raw: string): ChatStreamEvent[] => {
      if (!raw || raw === "[DONE]") return []
      let event: ResponsesStreamEvent
      try {
        event = JSON.parse(raw) as ResponsesStreamEvent
      } catch (e) {
        throw new ProviderError(
          "server",
          `OpenAI Responses 返回了无法解析的事件：${raw.slice(0, 120)}`,
          e,
        )
      }

      if (event.type === "response.reasoning_summary_text.delta") {
        return typeof event.delta === "string" && event.delta.length > 0
          ? [{ type: "reasoning", text: event.delta }]
          : []
      }
      if (event.type === "response.output_text.delta") {
        return typeof event.delta === "string" && event.delta.length > 0
          ? [{ type: "text", text: event.delta }]
          : []
      }
      if (
        (event.type === "response.output_item.added" ||
          event.type === "response.output_item.done") &&
        event.item?.type === "function_call" &&
        event.item.id
      ) {
        upsertCall(event.item.id, event.item)
        return []
      }
      if (
        event.type === "response.function_call_arguments.delta" &&
        event.item_id &&
        typeof event.delta === "string"
      ) {
        const current = pendingCalls.get(event.item_id)
        if (current) current.argumentsText += event.delta
        return []
      }
      if (
        event.type === "response.function_call_arguments.done" &&
        event.item_id
      ) {
        const current = pendingCalls.get(event.item_id)
        if (current) {
          const complete = event.arguments ?? event.item?.arguments
          if (typeof complete === "string") current.argumentsText = complete
        }
        return []
      }
      if (event.type === "response.completed") {
        usage = fromUsage(event.response?.usage, usage)
        completed = true
        return []
      }
      if (event.type === "response.incomplete") {
        usage = fromUsage(event.response?.usage, usage)
        finishReason =
          event.response?.incomplete_details?.reason ?? "incomplete"
        completed = true
        return []
      }
      if (event.type === "response.failed") {
        throw new ProviderError(
          "server",
          event.response?.error?.message ?? "OpenAI Responses 生成失败",
        )
      }
      if (event.type === "error") {
        throw new ProviderError(
          mapErrorCode(event.error?.code),
          event.error?.message ?? "OpenAI Responses 返回错误",
        )
      }
      return []
    }

    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        let index = buffer.indexOf("\n")
        while (index >= 0) {
          const line = buffer.slice(0, index).replace(/\r$/, "")
          buffer = buffer.slice(index + 1)
          if (line.startsWith("data:")) {
            for (const event of handleData(line.slice(5).trim())) yield event
          }
          index = buffer.indexOf("\n")
        }
      }
      buffer += decoder.decode()
      if (buffer.trim().startsWith("data:")) {
        for (const event of handleData(buffer.trim().slice(5).trim())) yield event
      }
    } catch (err) {
      throw toProviderError(err, req.signal, ctx.apiKey)
    } finally {
      reader.releaseLock()
    }

    let callIndex = 0
    for (const call of pendingCalls.values()) {
      yield {
        type: "tool_call",
        call: buildToolCall(
          call.callId ?? syntheticToolCallId(callIndex),
          call.name,
          call.argumentsText,
        ),
      }
      callIndex += 1
    }
    if (usage) yield { type: "usage", usage }
    if (completed || finishReason !== undefined) {
      yield { type: "done", finishReason }
    } else {
      yield { type: "done" }
    }
  }

  async probe(
    ctx: ProviderContext,
    signal: AbortSignal,
  ): Promise<ProviderProbeResult> {
    let response: Response
    try {
      response = await this.fetchImpl(`${baseURLOf(ctx)}/models`, {
        method: "GET",
        headers: { authorization: `Bearer ${ctx.apiKey ?? ""}` },
        signal,
      })
    } catch (err) {
      throw toProviderError(err, signal, ctx.apiKey)
    }
    if (!response.ok) throw await httpError(response)

    let page: ResponsesModelsPage
    try {
      page = (await response.json()) as ResponsesModelsPage
    } catch (e) {
      throw new ProviderError("server", "OpenAI Responses 返回了无法解析的模型列表", e)
    }
    const models = (page.data ?? [])
      .map((m) => m.id ?? "")
      .filter((id) => id.length > 0)
    return {
      models: [...new Set(models)].sort((a, b) => a.localeCompare(b)),
    }
  }
}

/** 工具历史：function_call 用 call_id 回传，结果用 function_call_output */
function toResponsesInput(messages: ChatMessage[]): unknown[] {
  const input: unknown[] = []
  for (const message of messages) {
    if (message.role === "tool") {
      input.push({
        type: "function_call_output",
        call_id: message.toolCallId ?? message.toolName ?? "",
        output: message.content,
      })
      continue
    }
    if (message.role === "assistant" && message.toolCalls?.length) {
      if (message.content.trim()) {
        input.push({
          role: "assistant",
          content: [{ type: "output_text", text: message.content }],
        })
      }
      for (const call of message.toolCalls) {
        input.push({
          type: "function_call",
          call_id: call.id,
          name: call.name,
          arguments: call.argumentsText,
        })
      }
      continue
    }
    input.push({
      role: message.role,
      content: [
        {
          type: message.role === "assistant" ? "output_text" : "input_text",
          text: message.content,
        },
      ],
    })
  }
  return input
}

function baseURLOf(ctx: ProviderContext): string {
  const base = ctx.config.baseURL.trim() || DEFAULT_BASE_URL
  return base.replace(/\/+$/, "")
}

async function httpError(response: Response): Promise<ProviderError> {
  const text = await response.text().catch(() => "")
  let message = text
  try {
    const parsed = JSON.parse(text) as { error?: { message?: string } }
    if (parsed.error?.message) message = parsed.error.message
  } catch {
    // 错误体不是 JSON：保留原文（截断），至少让用户看到服务端说了什么
  }
  return new ProviderError(
    mapHttpStatus(response.status, message),
    message || `HTTP ${response.status}`,
  )
}

function fromUsage(
  next: ResponsesUsage | undefined,
  previous: ProviderUsage | undefined,
): ProviderUsage | undefined {
  if (!next) return previous
  return {
    inputTokens: next.input_tokens ?? previous?.inputTokens,
    outputTokens: next.output_tokens ?? previous?.outputTokens,
    cacheReadTokens:
      next.input_tokens_details?.cached_tokens ?? previous?.cacheReadTokens,
  }
}

function mapErrorCode(code: string | undefined) {
  if (!code) return "server" as const
  if (code.includes("rate")) return "rate_limit" as const
  if (code.includes("auth") || code.includes("key")) return "auth" as const
  if (code.includes("context")) return "context_overflow" as const
  return "server" as const
}

function temperatureOf(req: ChatRequest): number | undefined {
  const supported = req.spec ? req.spec.supportsTemperature : true
  return supported ? req.temperature : undefined
}
