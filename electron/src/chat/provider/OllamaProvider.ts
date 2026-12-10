/**
 * Ollama 原生适配器（/api/chat，NDJSON 流）。
 *
 * 不经过 OpenAI 兼容层：Ollama 的 usage 字段（prompt_eval_count / eval_count）、
 * 取消语义与错误体都在原生接口里，绕一层反而丢信息。
 * `num_ctx` 用用户在全局模型里配置的上下文窗口——它直接决定 KV 缓存分配，不能悄悄拉满。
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

interface OllamaToolCall {
  type?: string
  function?: {
    index?: number
    name?: string
    /** Ollama 返回对象；个别版本可能是 JSON 字符串 */
    arguments?: unknown
  }
}

interface OllamaMessage {
  role?: string
  content?: string
  thinking?: string
  tool_calls?: OllamaToolCall[]
}

interface OllamaChatLine {
  message?: OllamaMessage
  done?: boolean
  done_reason?: string
  prompt_eval_count?: number
  eval_count?: number
  error?: string
}

interface OllamaTagsResponse {
  models?: Array<{ name?: string; model?: string }>
}

const DEFAULT_BASE_URL = "http://localhost:11434"

export class OllamaProvider implements ChatProviderAdapter {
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
      messages: toOllamaMessages(req),
      stream: true,
      options: {
        ...(req.spec?.supportsTemperature !== false &&
        req.temperature !== undefined
          ? { temperature: req.temperature }
          : {}),
        ...(req.maxTokens !== undefined ? { num_predict: req.maxTokens } : {}),
        num_ctx: req.contextWindow,
      },
    }
    if (req.thinking && req.thinking.mode !== "default") {
      body.think =
        req.thinking.mode === "off" ? false : (req.thinking.level ?? true)
    }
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

    let response: Response
    try {
      response = await this.fetchImpl(`${baseURL}/api/chat`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: req.signal,
      })
    } catch (err) {
      throw toProviderError(err, req.signal)
    }

    if (!response.ok) {
      throw await httpError(response)
    }
    if (!response.body) {
      throw new ProviderError("server", "Ollama 返回了空响应")
    }

    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ""
    let usage: ProviderUsage | undefined
    let finishReason: string | undefined
    let doneEmitted = false
    /** Ollama 无调用 id：按 function.index 合并，没有 index 时按出现顺序 */
    const pendingCalls = new Map<
      number,
      { name: string; argumentsText: string }
    >()
    let nextCallIndex = 0

    const handleLine = (line: string): ChatStreamEvent[] => {
      const trimmed = line.trim()
      if (!trimmed) return []
      let parsed: OllamaChatLine
      try {
        parsed = JSON.parse(trimmed) as OllamaChatLine
      } catch (e) {
        throw new ProviderError(
          "server",
          `Ollama 返回了无法解析的行：${trimmed.slice(0, 120)}`,
          e,
        )
      }
      if (parsed.error) {
        throw new ProviderError("bad_request", parsed.error)
      }
      const events: ChatStreamEvent[] = []
      if (parsed.message?.thinking) {
        events.push({ type: "reasoning", text: parsed.message.thinking })
      }
      if (parsed.message?.content) {
        events.push({ type: "text", text: parsed.message.content })
      }
      for (const call of parsed.message?.tool_calls ?? []) {
        const index = call.function?.index ?? nextCallIndex++
        const args = call.function?.arguments
        pendingCalls.set(index, {
          name: call.function?.name ?? "",
          argumentsText:
            typeof args === "string" ? args : JSON.stringify(args ?? {}),
        })
      }
      if (parsed.done) {
        usage = {
          inputTokens: parsed.prompt_eval_count,
          outputTokens: parsed.eval_count,
        }
        finishReason = parsed.done_reason
        doneEmitted = true
      }
      return events
    }

    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        let index = buffer.indexOf("\n")
        while (index >= 0) {
          const line = buffer.slice(0, index)
          buffer = buffer.slice(index + 1)
          for (const event of handleLine(line)) yield event
          index = buffer.indexOf("\n")
        }
      }
      buffer += decoder.decode()
      if (buffer.trim()) {
        for (const event of handleLine(buffer)) yield event
      }
    } catch (err) {
      throw toProviderError(err, req.signal)
    } finally {
      reader.releaseLock()
    }

    for (const [index, call] of [...pendingCalls.entries()].sort(
      ([a], [b]) => a - b,
    )) {
      yield {
        type: "tool_call",
        call: buildToolCall(
          syntheticToolCallId(index),
          call.name,
          call.argumentsText,
        ),
      }
    }
    if (usage) yield { type: "usage", usage }
    if (doneEmitted) yield { type: "done", finishReason }
  }

  async probe(
    ctx: ProviderContext,
    signal: AbortSignal,
  ): Promise<ProviderProbeResult> {
    const baseURL = baseURLOf(ctx)
    let response: Response
    try {
      response = await this.fetchImpl(`${baseURL}/api/tags`, { signal })
    } catch (err) {
      throw toProviderError(err, signal)
    }
    if (!response.ok) throw await httpError(response)

    let parsed: OllamaTagsResponse
    try {
      parsed = (await response.json()) as OllamaTagsResponse
    } catch (e) {
      throw new ProviderError("server", "Ollama 返回了无法解析的模型列表", e)
    }
    const models = (parsed.models ?? [])
      .map((m) => m.name ?? m.model ?? "")
      .filter((name) => name.length > 0)
    return {
      models: [...new Set(models)].sort((a, b) => a.localeCompare(b)),
    }
  }
}

/** Ollama 的 tool 消息用 tool_name；assistant 回传 tool_calls 时带 function.index */
function toOllamaMessages(req: ChatRequest): unknown[] {
  const messages: unknown[] = []
  if (req.system) messages.push({ role: "system", content: req.system })
  for (const message of req.messages) {
    messages.push(toOllamaMessage(message))
  }
  return messages
}

function toOllamaMessage(message: ChatMessage): unknown {
  if (message.role === "tool") {
    return {
      role: "tool",
      tool_name: message.toolName ?? "",
      content: message.content,
    }
  }
  if (message.role === "assistant" && message.toolCalls?.length) {
    return {
      role: "assistant",
      content: message.content,
      tool_calls: message.toolCalls.map((call, index) => ({
        type: "function",
        function: {
          index,
          name: call.name,
          arguments: call.arguments,
        },
      })),
    }
  }
  return { role: message.role, content: message.content }
}

function baseURLOf(ctx: ProviderContext): string {
  const base = ctx.config.baseURL.trim() || DEFAULT_BASE_URL
  return base.replace(/\/+$/, "")
}

async function httpError(response: Response): Promise<ProviderError> {
  // 读错误体失败不应掩盖真正的状态码：兜底空字符串，下面仍按 HTTP status 归一
  const text = await response.text().catch(() => "")
  let message = text
  try {
    const parsed = JSON.parse(text) as { error?: string }
    if (parsed.error) message = parsed.error
  } catch {
    // 错误体不是 JSON：保留原文（截断），至少让用户看到服务端说了什么
  }
  return new ProviderError(
    mapHttpStatus(response.status, message),
    message || `HTTP ${response.status}`,
  )
}
