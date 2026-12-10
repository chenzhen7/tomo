/**
 * 模型配置的共享契约。
 *
 * 用户世界里只有一个概念：**模型条目**。每个条目自包含（厂商、模型 ID、接口地址、
 * API Key、上下文窗口、参数），一个条目就是一份完整的 Provider 配置——同一厂商可以
 * 添加多份（不同 Key / 中转站），彼此互不影响。
 *
 * 主进程持有 API Key 与网络请求；渲染进程只拿到 `ModelEntryView`（`hasKey` 而不是 key 本身）。
 */

/** 协议类型：决定用哪个适配器，用户界面上不出现 */
export type ProviderKind =
  | "anthropic"
  | "openai-compatible"
  | "openai-responses"
  | "ollama"

/** 厂商预设：添加模型时的第一项，负责填协议、默认地址与 Key 是否必填 */
export type VendorId =
  | "openai"
  | "openai-responses"
  | "anthropic"
  | "gemini"
  | "xai"
  | "deepseek"
  | "qwen"
  | "glm"
  | "kimi"
  | "minimax"
  | "doubao"
  | "ollama"
  | "custom"

/** 下拉顺序：先国际主流，再国内，最后本机与自定义 */
export const VENDOR_IDS: readonly VendorId[] = [
  "openai",
  "openai-responses",
  "anthropic",
  "gemini",
  "xai",
  "deepseek",
  "qwen",
  "glm",
  "kimi",
  "minimax",
  "doubao",
  "ollama",
  "custom",
]

// ---------------------------------------------------------------- 思考模式

/** 厂商无关的强度档位；具体模型只暴露它实际支持的子集 */
export const THINKING_LEVELS = [
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const

export type ThinkingLevel = (typeof THINKING_LEVELS)[number]

export function isThinkingLevel(v: unknown): v is ThinkingLevel {
  return typeof v === "string" && (THINKING_LEVELS as readonly string[]).includes(v)
}

/** 一次请求里的思考意图；`default` = 不发厂商参数，让模型用默认行为（辅助调用用） */
export interface ThinkingRequest {
  mode: "off" | "on" | "default"
  level?: ThinkingLevel
}

/** 全局思考状态；`modelId` 用来识别聊天模型已切换 */
export interface ThinkingState {
  modelId: string | null
  enabled: boolean
  level: ThinkingLevel | null
}

export function isThinkingState(v: unknown): v is ThinkingState {
  if (typeof v !== "object" || v === null) return false
  const s = v as Record<string, unknown>
  return (
    (s.modelId === null || typeof s.modelId === "string") &&
    typeof s.enabled === "boolean" &&
    (s.level === null || isThinkingLevel(s.level))
  )
}

export interface VendorPreset {
  label: string
  kind: ProviderKind
  /** 默认接口地址；`custom` 为空字符串，由用户必填 */
  baseURL: string
  keyRequired: boolean
}

export const VENDOR_PRESETS: Record<VendorId, VendorPreset> = {
  openai: {
    label: "OpenAI",
    kind: "openai-compatible",
    baseURL: "https://api.openai.com/v1",
    keyRequired: true,
  },
  "openai-responses": {
    label: "OpenAI（Responses）",
    kind: "openai-responses",
    baseURL: "https://api.openai.com/v1",
    keyRequired: true,
  },
  anthropic: {
    label: "Anthropic",
    kind: "anthropic",
    baseURL: "https://api.anthropic.com",
    keyRequired: true,
  },
  gemini: {
    label: "Google Gemini",
    kind: "openai-compatible",
    baseURL: "https://generativelanguage.googleapis.com/v1beta/openai",
    keyRequired: true,
  },
  xai: {
    label: "xAI",
    kind: "openai-compatible",
    baseURL: "https://api.x.ai/v1",
    keyRequired: true,
  },
  deepseek: {
    label: "DeepSeek",
    kind: "openai-compatible",
    baseURL: "https://api.deepseek.com/v1",
    keyRequired: true,
  },
  qwen: {
    label: "通义千问",
    kind: "openai-compatible",
    baseURL: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    keyRequired: true,
  },
  glm: {
    label: "智谱 GLM",
    kind: "openai-compatible",
    baseURL: "https://open.bigmodel.cn/api/paas/v4",
    keyRequired: true,
  },
  kimi: {
    label: "Kimi",
    kind: "openai-compatible",
    baseURL: "https://api.moonshot.cn/v1",
    keyRequired: true,
  },
  minimax: {
    label: "MiniMax",
    kind: "openai-compatible",
    baseURL: "https://api.minimax.cn/v1",
    keyRequired: true,
  },
  doubao: {
    label: "豆包",
    kind: "openai-compatible",
    baseURL: "https://ark.cn-beijing.volces.com/api/v3",
    keyRequired: true,
  },
  ollama: {
    label: "Ollama",
    kind: "ollama",
    baseURL: "http://localhost:11434",
    keyRequired: false,
  },
  custom: {
    label: "Chat Completions 兼容",
    kind: "openai-compatible",
    baseURL: "",
    keyRequired: false,
  },
}

export function isVendorId(v: unknown): v is VendorId {
  return typeof v === "string" && Object.hasOwn(VENDOR_PRESETS, v)
}

/** 已添加的模型；自包含，不含 API Key */
export interface ModelEntry {
  id: string
  vendor: VendorId
  /** 展示名；缺省为「厂商 · 模型名」，可改 */
  label: string
  /** 请求体里的 model 字段 */
  model: string
  /** 归一化后的接口地址（无尾斜杠） */
  baseURL: string
  /** 单次回复上限；省略 = 请求里不带该参数，由模型自己决定 */
  maxTokens?: number
  contextWindow: number
  /** 仅当模型支持时才保存 */
  temperature?: number
}

export function isModelEntry(v: unknown): v is ModelEntry {
  if (typeof v !== "object" || v === null) return false
  const m = v as Record<string, unknown>
  return (
    typeof m.id === "string" &&
    m.id.length > 0 &&
    isVendorId(m.vendor) &&
    typeof m.label === "string" &&
    m.label.length > 0 &&
    typeof m.model === "string" &&
    m.model.length > 0 &&
    typeof m.baseURL === "string" &&
    m.baseURL.length > 0 &&
    (m.maxTokens === undefined ||
      (typeof m.maxTokens === "number" &&
        Number.isInteger(m.maxTokens) &&
        m.maxTokens > 0)) &&
    typeof m.contextWindow === "number" &&
    Number.isInteger(m.contextWindow) &&
    m.contextWindow > 0 &&
    (m.temperature === undefined ||
      (typeof m.temperature === "number" &&
        m.temperature >= 0 &&
        m.temperature <= 2))
  )
}

/** UI 视图：多一个 hasKey，永不包含 key 本身 */
export interface ModelEntryView extends ModelEntry {
  hasKey: boolean
}

/** 保存模型（新建省略 id；apiKey 三态：省略=不改、null=清除、字符串=替换） */
export interface SaveModelInput {
  id?: string
  vendor: VendorId
  label?: string
  model: string
  /** 省略 = 用厂商预设地址；custom 必填 */
  baseURL?: string
  apiKey?: string | null
  /** 省略 = 目录已知则用目录值，未知模型必须由用户填写 */
  contextWindow?: number
  /** 省略 = 请求里不带输出上限，由模型决定（编辑时留空会清掉旧值） */
  maxTokens?: number
  temperature?: number
}

/** 连接测试的配置**还没有落库**，允许无 id */
export interface ModelTestInput {
  id?: string
  vendor: VendorId
  baseURL?: string
  model: string
  /** 省略 = 用已保存条目的 Key（仅当 id 存在）；null/空字符串 = 不带 Key */
  apiKey?: string | null
}

export function isModelTestInput(v: unknown): v is ModelTestInput {
  if (typeof v !== "object" || v === null) return false
  const t = v as Record<string, unknown>
  return (
    (t.id === undefined || typeof t.id === "string") &&
    isVendorId(t.vendor) &&
    (t.baseURL === undefined || typeof t.baseURL === "string") &&
    typeof t.model === "string" &&
    t.model.length > 0 &&
    (t.apiKey === undefined ||
      t.apiKey === null ||
      typeof t.apiKey === "string")
  )
}

/**
 * 解析后的聊天模型配置；`providerId` 是**模型条目 id**（历史字段名沿用）。
 * 请求参数与预算都从这里取，调用方不再自己查目录。
 */
export interface ChatModelConfig {
  providerId: string
  vendor: VendorId
  model: string
  /** 已按模型能力收敛：不支持的模型不会存这个值 */
  temperature?: number
  /** 省略 = 请求不带输出上限（摘要等内部调用会自己给一个值） */
  maxTokens?: number
  contextWindow: number
}

/** 模型设置视图：列表 + 三个指针 */
export interface ModelSettingsView {
  models: ModelEntryView[]
  /** 当前聊天模型；null = 未配置 */
  chatModelId: string | null
  /** 摘要模型；null = 跟随聊天模型 */
  summaryModelId: string | null
  /** 情绪分类模型；null = 跟随聊天模型 */
  emotionModelId: string | null
  /** 事件语音模型；null = 跟随聊天模型 */
  eventModelId: string | null
}

/** Token 估算的真实 usage 校准系数（按 条目 id/模型 维护） */
export interface TokenCalibration {
  factor: number
  samples: number
}

export type ProviderErrorCode =
  | "auth"
  | "rate_limit"
  | "context_overflow"
  | "network"
  | "timeout"
  | "cancelled"
  | "bad_request"
  | "server"
  | "unknown"

export type ProviderTestResult =
  | {
      ok: true
      latencyMs: number
      /** 服务端返回的模型 id；接口不支持列表时为空数组 */
      models: string[]
      /** 非致命提示，例如“该服务不支持模型列表，已用一次极小请求验证” */
      warning?: string
    }
  | {
      ok: false
      latencyMs: number
      code: ProviderErrorCode
      message: string
    }

/** 错误码对应的界面文案（不暴露 SDK 原文里的技术细节） */
export const PROVIDER_ERROR_LABEL: Record<ProviderErrorCode, string> = {
  auth: "认证失败，请检查 API Key",
  rate_limit: "请求过于频繁，请稍后重试",
  context_overflow: "上下文超出模型上限，请缩短人格或换更大的模型",
  network: "网络连接失败，请检查地址与网络",
  timeout: "请求超时，请稍后重试",
  cancelled: "已取消",
  bad_request: "请求被拒绝，请检查模型名称与参数",
  server: "服务端错误，请稍后重试",
  unknown: "未知错误",
}

/** 适配器需要的端点信息：由模型条目派生，不持久化 */
export interface ProviderConfig {
  id: string
  kind: ProviderKind
  label: string
  baseURL: string
  /** 连接测试时若服务不提供 /models，用它发一次极小请求 */
  model?: string
}
