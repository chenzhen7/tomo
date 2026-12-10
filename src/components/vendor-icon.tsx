import Anthropic from "@lobehub/icons/es/Anthropic/components/Mono"
import ChatGLM from "@lobehub/icons/es/ChatGLM/components/Color"
import DeepSeek from "@lobehub/icons/es/DeepSeek/components/Color"
import Doubao from "@lobehub/icons/es/Doubao/components/Color"
import ElevenLabs from "@lobehub/icons/es/ElevenLabs/components/Mono"
import FishAudio from "@lobehub/icons/es/FishAudio/components/Mono"
import Gemini from "@lobehub/icons/es/Gemini/components/Color"
import Kimi from "@lobehub/icons/es/Kimi/components/Color"
import LlmApi from "@lobehub/icons/es/LlmApi/components/Mono"
import Minimax from "@lobehub/icons/es/Minimax/components/Color"
import Ollama from "@lobehub/icons/es/Ollama/components/Mono"
import OpenAI from "@lobehub/icons/es/OpenAI/components/Mono"
import Qwen from "@lobehub/icons/es/Qwen/components/Color"
import XAI from "@lobehub/icons/es/XAI/components/Mono"

import type { TtsVendorId, VendorId } from "@/lib/types"

type AnyVendorId = VendorId | TtsVendorId

/**
 * 厂商 → 品牌图标。
 *
 * 有官方彩色标的用 `Color` 变体；OpenAI / Anthropic / xAI / Ollama 官方只有黑白标，
 * LlmApi 的 Color 也是黑白色，这几家统一用 `Mono`（单色，颜色跟随文字）。
 *
 * 刻意用 `components/*` 深路径而不是包入口：入口会把 Avatar/Text 一起导出，
 * 其中 Avatar 依赖 `@lobehub/ui`，装包时也会把整套 UI 库和它的 peer 一起拉进来。
 * Mono / Color 都只是纯 SVG，只吃 React。
 */
const VENDOR_ICONS: Record<AnyVendorId, typeof OpenAI> = {
  openai: OpenAI,
  "openai-responses": OpenAI,
  anthropic: Anthropic,
  gemini: Gemini,
  xai: XAI,
  deepseek: DeepSeek,
  qwen: Qwen,
  glm: ChatGLM,
  kimi: Kimi,
  minimax: Minimax,
  doubao: Doubao,
  ollama: Ollama,
  // 自定义（OpenAI 兼容）没有品牌，用通用的 LLM API 图标
  custom: LlmApi,
  fish: FishAudio,
  elevenlabs: ElevenLabs,
}

export function VendorIcon({
  vendor,
  size = 18,
  className,
}: {
  vendor: AnyVendorId
  size?: number
  className?: string
}) {
  const Icon = VENDOR_ICONS[vendor]
  return <Icon size={size} className={className} />
}
