/**
 * 内置模型目录：上下文窗口、输出上限与参数能力。
 *
 * **目录是预算与请求参数的唯一依据**。未知模型不会被悄悄按 8k 处理——
 * 添加模型时必须由用户手填上下文窗口（见 ModelSettingsService）。
 *
 * 每个厂商只收当前主力型号（2～4 个），不追历史版本：目录要跟着厂商更新，
 * 收得越全维护成本越高。目录外的型号走手动填写。
 *
 * 数字来自各厂商官方文档（2026-10 核对）；备注里写明官方口径与不确定项。
 * Ollama 条目的上下文窗口取 8k 而不是模型训练上限：`num_ctx` 会按这个值分配 KV 缓存，
 * 默认拉满会让本地小显存直接爆掉；需要长上文时用户改模型的上下文窗口即可。
 */

import type {
  ThinkingLevel,
  ThinkingRequest,
  ThinkingState,
  VendorId,
} from "./providers"

/** OpenAI 官方新模型的输出上限参数已改名；第三方兼容服务仍普遍只认 max_tokens */
export type MaxTokensParam = "max_tokens" | "max_completion_tokens"

/**
 * 思考能力：
 * - `switchable` + levels：可关，开启后选档
 * - `switchable` + 空 levels：可关，只有开/关
 * - `always` + levels：常思考，只有档位
 * - `always` + 空 levels：固定思考，无可调项
 * - `none`：不接入
 */
export interface ThinkingSpec {
  mode: "switchable" | "always" | "none"
  levels: readonly ThinkingLevel[]
  /** always 模式的初始档；switchable 默认从「关」开始 */
  defaultLevel?: ThinkingLevel
}

export interface ModelSpec {
  id: string
  label: string
  vendor: VendorId
  contextWindow: number
  maxOutput: number
  /** 模型完全不接受该参数时为 false；固定值（如 Kimi/MiniMax）同样按 false 处理 */
  supportsTemperature: boolean
  /** 省略 = max_tokens */
  maxTokensParam?: MaxTokensParam
  thinking: ThinkingSpec
}

/** 目录的预算/参数部分；思考能力在下方按 vendor:id 单独维护 */
const BASE_CATALOG: readonly Omit<ModelSpec, "thinking">[] = [
  // ---------- Anthropic ----------
  // 2026-10 核对：全系列 1M 上下文 / 128K 输出上限（thinking 也占这 128K），adaptive thinking
  {
    id: "claude-fable-5-1",
    label: "Claude Fable 5.1",
    vendor: "anthropic",
    contextWindow: 1_000_000,
    maxOutput: 128_000,
    supportsTemperature: false,
  },
  {
    id: "claude-opus-5-5",
    label: "Claude Opus 5.5",
    vendor: "anthropic",
    contextWindow: 1_000_000,
    maxOutput: 128_000,
    supportsTemperature: false,
  },
  {
    id: "claude-sonnet-5-5",
    label: "Claude Sonnet 5.5",
    vendor: "anthropic",
    contextWindow: 1_000_000,
    maxOutput: 128_000,
    supportsTemperature: false,
  },
  {
    id: "claude-haiku-5-5",
    label: "Claude Haiku 5.5",
    vendor: "anthropic",
    contextWindow: 1_000_000,
    maxOutput: 128_000,
    supportsTemperature: false,
  },

  // ---------- OpenAI ----------
  // GPT-6 系列始终推理，传 temperature 会直接报错；输出上限参数用 max_completion_tokens
  {
    id: "gpt-6-astra",
    label: "GPT-6 Astra",
    vendor: "openai",
    contextWindow: 1_050_000,
    maxOutput: 128_000,
    supportsTemperature: false,
    maxTokensParam: "max_completion_tokens",
  },
  {
    id: "gpt-6.1-sol",
    label: "GPT-6.1 Sol",
    vendor: "openai",
    contextWindow: 1_050_000,
    maxOutput: 128_000,
    supportsTemperature: false,
    maxTokensParam: "max_completion_tokens",
  },
  {
    id: "gpt-6-luna",
    label: "GPT-6 Luna",
    vendor: "openai",
    contextWindow: 1_050_000,
    maxOutput: 128_000,
    supportsTemperature: false,
    maxTokensParam: "max_completion_tokens",
  },

  // ---------- OpenAI Responses ----------
  // 与 Chat Completions 同一组型号，只换协议；Responses 才能拿到思考摘要
  {
    id: "gpt-6-astra",
    label: "GPT-6 Astra",
    vendor: "openai-responses",
    contextWindow: 1_050_000,
    maxOutput: 128_000,
    supportsTemperature: false,
    maxTokensParam: "max_completion_tokens",
  },
  {
    id: "gpt-6.1-sol",
    label: "GPT-6.1 Sol",
    vendor: "openai-responses",
    contextWindow: 1_050_000,
    maxOutput: 128_000,
    supportsTemperature: false,
    maxTokensParam: "max_completion_tokens",
  },
  {
    id: "gpt-6-luna",
    label: "GPT-6 Luna",
    vendor: "openai-responses",
    contextWindow: 1_050_000,
    maxOutput: 128_000,
    supportsTemperature: false,
    maxTokensParam: "max_completion_tokens",
  },

  // ---------- Google Gemini ----------
  // 3.5/3.8/4 系列忽略自定义 temperature，改用 thinking_level；本应用不暴露该参数
  {
    id: "gemini-4-argon",
    label: "Gemini 4 Argon",
    vendor: "gemini",
    contextWindow: 1_048_576,
    maxOutput: 65_536,
    supportsTemperature: false,
  },
  {
    id: "gemini-3.8-flash",
    label: "Gemini 3.8 Flash",
    vendor: "gemini",
    contextWindow: 1_048_576,
    maxOutput: 65_536,
    supportsTemperature: false,
  },
  {
    id: "gemini-3.5-flash-lite",
    label: "Gemini 3.5 Flash-Lite",
    vendor: "gemini",
    contextWindow: 1_048_576,
    maxOutput: 65_536,
    supportsTemperature: false,
  },

  // ---------- xAI ----------
  // 官方未公布输出上限，按云厂商单次上限取保守值 128K
  {
    id: "grok-4.7",
    label: "Grok 4.7",
    vendor: "xai",
    contextWindow: 500_000,
    maxOutput: 131_072,
    supportsTemperature: true,
  },
  {
    id: "grok-4.3",
    label: "Grok 4.3",
    vendor: "xai",
    contextWindow: 1_000_000,
    maxOutput: 131_072,
    supportsTemperature: true,
  },
  {
    id: "grok-4.20-non-reasoning",
    label: "Grok 4.20",
    vendor: "xai",
    contextWindow: 2_000_000,
    maxOutput: 131_072,
    supportsTemperature: true,
  },

  // ---------- DeepSeek ----------
  // 官方口径「1M / 384K」，数字按 1024 进制取整；旧 deepseek-chat/reasoner 已不是当前型号
  {
    id: "deepseek-flash",
    label: "DeepSeek Flash",
    vendor: "deepseek",
    contextWindow: 1_048_576,
    maxOutput: 393_216,
    supportsTemperature: true,
  },

  // ---------- 通义千问 ----------
  {
    id: "qwen3.8-max",
    label: "Qwen3.8 Max",
    vendor: "qwen",
    contextWindow: 1_000_000,
    maxOutput: 131_072,
    supportsTemperature: true,
  },
  {
    id: "qwen3.7-plus",
    label: "Qwen3.7 Plus",
    vendor: "qwen",
    contextWindow: 1_000_000,
    maxOutput: 131_072,
    supportsTemperature: true,
  },
  {
    id: "qwen3.8-flash",
    label: "Qwen3.8 Flash",
    vendor: "qwen",
    contextWindow: 1_000_000,
    maxOutput: 131_072,
    supportsTemperature: true,
  },

  // ---------- 智谱 GLM ----------
  {
    id: "glm-5.3",
    label: "GLM-5.3",
    vendor: "glm",
    contextWindow: 1_048_576,
    maxOutput: 131_072,
    supportsTemperature: true,
  },
  {
    id: "glm-5-turbo",
    label: "GLM-5 Turbo",
    vendor: "glm",
    contextWindow: 204_800,
    maxOutput: 131_072,
    supportsTemperature: true,
  },

  // ---------- Kimi ----------
  // K2 系列 2026-12 底下线，不收；K3 系列 temperature 固定 1.0
  {
    id: "kimi-k3.1-pro",
    label: "Kimi K3.1 Pro",
    vendor: "kimi",
    contextWindow: 1_048_576,
    maxOutput: 1_048_576,
    supportsTemperature: false,
  },

  // ---------- MiniMax ----------
  {
    id: "MiniMax-M3",
    label: "MiniMax M3",
    vendor: "minimax",
    contextWindow: 1_000_000,
    maxOutput: 524_288,
    supportsTemperature: false,
  },
  {
    id: "MiniMax-M3.1-Flash",
    label: "MiniMax M3.1 Flash",
    vendor: "minimax",
    contextWindow: 1_000_000,
    maxOutput: 524_288,
    supportsTemperature: false,
  },
  // 角色扮演专用模型；上下文与输出都明显小于 M3 系列
  {
    id: "M2-her",
    label: "MiniMax M2-her",
    vendor: "minimax",
    contextWindow: 65_536,
    maxOutput: 2_048,
    supportsTemperature: true,
  },

  // ---------- 豆包（火山方舟） ----------
  // 预置接入点可直接填 Model ID；自定义接入点需填 ep- 开头的 Endpoint ID
  {
    id: "doubao-seed-2-1-pro-260915",
    label: "豆包 Seed 2.1 Pro",
    vendor: "doubao",
    contextWindow: 1_048_576,
    maxOutput: 262_144,
    supportsTemperature: true,
  },
  {
    id: "doubao-seed-2-1-lite-260915",
    label: "豆包 Seed 2.1 Lite",
    vendor: "doubao",
    contextWindow: 1_048_576,
    maxOutput: 262_144,
    supportsTemperature: true,
  },
  {
    id: "doubao-seed-2-1-turbo-260628",
    label: "豆包 Seed 2.1 Turbo",
    vendor: "doubao",
    contextWindow: 262_144,
    maxOutput: 262_144,
    supportsTemperature: true,
  },

  // ---------- Ollama ----------
  {
    id: "qwen3",
    label: "Qwen 3",
    vendor: "ollama",
    contextWindow: 8_192,
    maxOutput: 8_192,
    supportsTemperature: true,
  },
  {
    id: "llama3.1",
    label: "Llama 3.1",
    vendor: "ollama",
    contextWindow: 8_192,
    maxOutput: 8_192,
    supportsTemperature: true,
  },
  {
    id: "gemma3",
    label: "Gemma 3",
    vendor: "ollama",
    contextWindow: 8_192,
    maxOutput: 8_192,
    supportsTemperature: true,
  },
  {
    id: "deepseek-r1",
    label: "DeepSeek R1",
    vendor: "ollama",
    contextWindow: 8_192,
    maxOutput: 8_192,
    supportsTemperature: false,
  },
]

const NO_THINKING: ThinkingSpec = { mode: "none", levels: [] }
const switchable = (levels: readonly ThinkingLevel[]): ThinkingSpec => ({
  mode: "switchable",
  levels,
})
const always = (
  levels: readonly ThinkingLevel[],
  defaultLevel?: ThinkingLevel,
): ThinkingSpec => ({
  mode: "always",
  levels,
  ...(defaultLevel ? { defaultLevel } : {}),
})

/**
 * 目录型号的思考能力。键是 `vendor:id`，与 BASE_CATALOG 的厂商+型号一一对应。
 * 新增目录型号时必须同时在这里登记；漏登记按「不接入思考」处理。
 */
const THINKING_BY_ID: Readonly<Record<string, ThinkingSpec>> = {
  // Anthropic 5.5：除 Haiku 外 adaptive thinking 常开
  "anthropic:claude-fable-5-1": always(
    ["low", "medium", "high", "xhigh", "max"],
    "high",
  ),
  "anthropic:claude-opus-5-5": always(
    ["low", "medium", "high", "xhigh", "max"],
    "medium",
  ),
  "anthropic:claude-sonnet-5-5": always(
    ["low", "medium", "high", "xhigh", "max"],
    "high",
  ),
  "anthropic:claude-haiku-5-5": switchable([
    "low",
    "medium",
    "high",
    "xhigh",
    "max",
  ]),

  // OpenAI Chat Completions：max 档只在 Responses 提供
  "openai:gpt-6-astra": always(["low", "medium", "high", "xhigh"], "medium"),
  "openai:gpt-6.1-sol": switchable(["low", "medium", "high", "xhigh"]),
  "openai:gpt-6-luna": switchable(["low", "medium", "high", "xhigh"]),
  "openai-responses:gpt-6-astra": always(
    ["low", "medium", "high", "xhigh", "max"],
    "medium",
  ),
  "openai-responses:gpt-6.1-sol": switchable([
    "low",
    "medium",
    "high",
    "xhigh",
    "max",
  ]),
  "openai-responses:gpt-6-luna": switchable([
    "low",
    "medium",
    "high",
    "xhigh",
    "max",
  ]),

  "gemini:gemini-4-argon": always(["low", "medium", "high"], "medium"),
  "gemini:gemini-3.8-flash": always(["low", "medium", "high"], "medium"),
  "gemini:gemini-3.5-flash-lite": always(["low", "medium", "high"], "medium"),

  "xai:grok-4.7": always(["low", "medium", "high", "xhigh"], "high"),
  "xai:grok-4.3": always(["low", "medium", "high", "xhigh"], "high"),
  "xai:grok-4.20-non-reasoning": NO_THINKING,

  "deepseek:deepseek-flash": switchable(["low", "high", "max"]),

  "qwen:qwen3.8-max": switchable(["low", "medium", "high", "xhigh"]),
  "qwen:qwen3.7-plus": switchable([]),
  "qwen:qwen3.8-flash": switchable([]),

  "glm:glm-5.3": always(["low", "high", "max"], "max"),
  "glm:glm-5-turbo": always(["low", "high", "max"], "max"),

  "kimi:kimi-k3.1-pro": always(["low", "high", "max"], "max"),

  "minimax:MiniMax-M3": switchable([]),
  "minimax:MiniMax-M3.1-Flash": always(
    ["low", "medium", "high", "xhigh", "max"],
    "max",
  ),
  "minimax:M2-her": always([]),

  "doubao:doubao-seed-2-1-pro-260915": switchable([
    "minimal",
    "low",
    "medium",
    "high",
    "xhigh",
  ]),
  "doubao:doubao-seed-2-1-lite-260915": switchable([
    "minimal",
    "low",
    "medium",
    "high",
    "xhigh",
  ]),
  "doubao:doubao-seed-2-1-turbo-260628": switchable([
    "minimal",
    "low",
    "medium",
    "high",
    "xhigh",
  ]),

  "ollama:qwen3": switchable([]),
  "ollama:llama3.1": NO_THINKING,
  "ollama:gemma3": NO_THINKING,
  "ollama:deepseek-r1": always([]),
}

export const MODEL_CATALOG: readonly ModelSpec[] = BASE_CATALOG.map((spec) => ({
  ...spec,
  thinking: THINKING_BY_ID[`${spec.vendor}:${spec.id}`] ?? NO_THINKING,
}))

/** 同一 id 在两个 OpenAI 厂商下各有一份；无 vendor 的精确查询优先取先登记的 Chat 版 */
const specById = new Map<string, ModelSpec>()
for (const spec of MODEL_CATALOG) {
  const key = spec.id.toLowerCase()
  if (!specById.has(key)) specById.set(key, spec)
}

/** 目录外型号回退到该厂商旗舰的能力；本机/自定义无法判断，按不接入处理 */
const FLAGSHIP_MODEL: Partial<Record<VendorId, string>> = {
  anthropic: "claude-fable-5-1",
  openai: "gpt-6-astra",
  "openai-responses": "gpt-6-astra",
  gemini: "gemini-4-argon",
  xai: "grok-4.7",
  deepseek: "deepseek-flash",
  qwen: "qwen3.8-max",
  glm: "glm-5.3",
  kimi: "kimi-k3.1-pro",
  minimax: "MiniMax-M3.1-Flash",
  doubao: "doubao-seed-2-1-pro-260915",
}

/** 某个模型（目录内精确；目录外按厂商旗舰）的思考能力 */
export function thinkingCapabilityFor(
  model: string,
  vendor: VendorId,
): ThinkingSpec {
  const exact = findModelSpec(model, vendor)
  if (exact) return exact.thinking
  const flagship = FLAGSHIP_MODEL[vendor]
  if (flagship) {
    const spec = findModelSpec(flagship, vendor)
    if (spec) return spec.thinking
  }
  return NO_THINKING
}

/** 新选中模型时的初始全局思考状态 */
export function defaultThinkingState(
  modelId: string,
  capability: ThinkingSpec,
): ThinkingState {
  if (capability.mode === "always") {
    return {
      modelId,
      enabled: true,
      level: capability.defaultLevel ?? null,
    }
  }
  return { modelId, enabled: false, level: null }
}

/**
 * 把全局状态翻译成一次请求的思考意图。
 * `aux` 用于摘要/情绪：可关模型显式关，常思考模型完全不发参数（用模型默认）。
 */
export function thinkingRequestFor(
  state: ThinkingState | null,
  capability: ThinkingSpec,
  purpose: "chat" | "aux",
): ThinkingRequest | undefined {
  if (capability.mode === "none") return undefined
  if (purpose === "aux") {
    return capability.mode === "switchable"
      ? { mode: "off" }
      : { mode: "default" }
  }

  if (capability.mode === "always") {
    const level =
      state?.level && capability.levels.includes(state.level)
        ? state.level
        : (capability.defaultLevel ?? capability.levels[0])
    return level ? { mode: "on", level } : { mode: "on" }
  }

  if (!state?.enabled) return { mode: "off" }
  const level =
    state.level && capability.levels.includes(state.level)
      ? state.level
      : capability.levels[0]
  return level ? { mode: "on", level } : { mode: "on" }
}

/** 某个厂商可选的目录条目（添加模型时的下拉候选） */
export function catalogFor(vendor: VendorId): ModelSpec[] {
  return MODEL_CATALOG.filter((m) => m.vendor === vendor)
}

/**
 * 按模型 id 找目录条目。
 *
 * 精确匹配优先；其次匹配带 tag/日期的变体（`qwen3:7b`、`gpt-4o-2024-08-06`），
 * 更长的 id 先试，避免 `qwen3` 抢走 `qwen3:7b` 之外的精确项。找不到返回 null，**不兜底**。
 */
export function findModelSpec(model: string, vendor?: VendorId): ModelSpec | null {
  const needle = model.trim().toLowerCase()
  if (!needle) return null

  // 同一 id 可能在多个厂商下各有一份（OpenAI Chat / Responses）：先按厂商精确查
  if (vendor) {
    const vendorExact = MODEL_CATALOG.find(
      (m) => m.vendor === vendor && m.id.toLowerCase() === needle,
    )
    if (vendorExact) return vendorExact
  }

  const exact = specById.get(needle)
  if (exact && (!vendor || exact.vendor === vendor)) return exact

  const candidates = (vendor ? catalogFor(vendor) : [...MODEL_CATALOG]).sort(
    (a, b) => b.id.length - a.id.length,
  )
  for (const spec of candidates) {
    const id = spec.id.toLowerCase()
    if (needle.startsWith(`${id}:`) || needle.startsWith(`${id}-`)) return spec
  }
  return null
}

/** 未知 Anthropic 模型的兜底：当前旗舰（Opus 5.5）的输出上限 */
const ANTHROPIC_FLAGSHIP_MAX_OUTPUT = 128_000

/**
 * Anthropic 的 `max_tokens` 都是必填，所以默认值必须具体：取模型输出上限的一半
 * （与 Claude Code 的默认/上限关系一致）。未知模型按最新旗舰算。
 * 其它厂商没有这个默认值——留空就是不传，交给模型自己决定。
 */
export function anthropicDefaultMaxTokens(model: string): number {
  const spec = model.trim() ? findModelSpec(model, "anthropic") : null
  return Math.floor((spec?.maxOutput ?? ANTHROPIC_FLAGSHIP_MAX_OUTPUT) / 2)
}
