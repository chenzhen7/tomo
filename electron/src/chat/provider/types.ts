/**
 * Provider 层的内部契约。
 *
 * 适配器**只抛 `ProviderError`**，不自己实现重试/取消/错误事件——统一由 ProviderRegistry
 * 归一成 `ChatStreamEvent`。这样重试策略只有一处，三个 SDK 的差异不会渗进生成流水线。
 */

import type { ModelSpec } from "../../../../src/shared/models"
import type {
  ProviderConfig,
  ProviderErrorCode,
  ThinkingRequest,
  VendorId,
} from "../../../../src/shared/providers"

/** 模型可调用的函数（JSON Schema 参数由 `inputSchema` 描述） */
export interface ToolDefinition {
  name: string
  description: string
  inputSchema: Record<string, unknown>
}

/** 一次完整的工具调用；参数在适配器内部累积后一次性产出 */
export interface ToolCall {
  id: string
  name: string
  /** 已解析对象；解析失败时为 {}，原因见 `argumentsError` */
  arguments: Record<string, unknown>
  /** 模型原始 JSON 文本，用于诊断 */
  argumentsText: string
  argumentsError?: string
}

export interface ChatMessage {
  role: "user" | "assistant" | "tool"
  content: string
  /**
   * 稳定前缀的最后一环：Anthropic 在这里打 cache_control。
   * 其余 Provider 忽略这个标记（OpenAI/Ollama 自动吃前缀缓存）。
   */
  cacheBreakpoint?: boolean
  /** assistant：本轮发起的工具调用 */
  toolCalls?: ToolCall[]
  /** tool：回答哪个调用（Ollama 不用 id，改看 toolName） */
  toolCallId?: string
  /** tool：工具名（Ollama 的 tool 消息必须带 `tool_name`） */
  toolName?: string
  /** tool：结果是否为业务错误 */
  isError?: boolean
}

export interface ChatRequest {
  model: string
  /** 目录里的能力/窗口；未知模型为 null（调用方已要求用户填 contextWindow） */
  spec: ModelSpec | null
  /** 已组装好的稳定前缀 */
  system: string
  messages: ChatMessage[]
  /** 省略 = 不在请求体里带输出上限，交给模型自己决定 */
  maxTokens?: number
  contextWindow: number
  /** 仅当模型支持时才会被适配器发送 */
  temperature?: number
  /** 思考意图；省略 = 不发任何思考参数 */
  thinking?: ThinkingRequest
  /** 记忆工具等函数定义；省略 = 请求里不带 tools */
  tools?: ToolDefinition[]
  signal: AbortSignal
}

export interface ProviderUsage {
  inputTokens?: number
  outputTokens?: number
  cacheReadTokens?: number
  cacheWriteTokens?: number
}

/** 对外（ChatGenerationService / IPC）的流事件；`error` 是终态 */
export type ChatStreamEvent =
  | { type: "text"; text: string }
  /** 思考增量；与正文严格分开，界面折叠显示，永不进 Prompt 历史 */
  | { type: "reasoning"; text: string }
  | { type: "usage"; usage: ProviderUsage }
  /** 本轮完整工具调用；同一轮可能多个，均在 `done` 之前发出 */
  | { type: "tool_call"; call: ToolCall }
  | { type: "done"; finishReason?: string }
  | { type: "error"; code: ProviderErrorCode; message: string }

export interface ProviderContext {
  config: ProviderConfig
  /** 模型条目的厂商；OpenAI 兼容适配器据此选择思考参数形状 */
  vendor: VendorId
  /** 无 Key 的 Provider（Ollama / 本地 OpenAI 兼容）为 null */
  apiKey: string | null
}

/** 连接测试的统一返回：模型列表 + 非致命提示 */
export interface ProviderProbeResult {
  models: string[]
  warning?: string
}

export interface ChatProviderAdapter {
  stream(req: ChatRequest, ctx: ProviderContext): AsyncIterable<ChatStreamEvent>
  /** 连接测试（15s 超时由调用方给 signal）；失败抛 ProviderError */
  probe(ctx: ProviderContext, signal: AbortSignal): Promise<ProviderProbeResult>
}

export type FetchLike = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>
