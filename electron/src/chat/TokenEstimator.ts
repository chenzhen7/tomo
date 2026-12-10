/**
 * 启发式 Token 估算（主进程）。
 *
 * 不引入 tiktoken：BPE 词表随模型变、体积大，而且估算只用于**摘要触发阈值**，
 * 真实 usage 回来后用 EMA 校准即可。界面显示 ≈，有真实数字时优先显示真实值。
 *
 * 规则（以本文件为准）：
 * - CJK 等全角字符 ≈ 1 token/字；其余 ≈ 4 字符/token
 * - 每条消息 +4 token 开销
 * - 安全垫 max(512, 可用预算 × 5%)
 */

import type { TokenCalibration } from "../../../src/shared/providers"
import type { SettingsRepository } from "../database/repository/SettingsRepository"

/** 校准键：`providerId/model` */
export const calibrationKey = (providerId: string, model: string) =>
  `${providerId}/${model}`

const EMA_ALPHA = 0.25
const FACTOR_MIN = 0.5
const FACTOR_MAX = 2

export interface EstimatorMessage {
  role: "user" | "assistant"
  content: string
}

export class TokenEstimator {
  private readonly settings: SettingsRepository
  /**
   * 校准表内存镜像：Prompt 组装对每段文本都要查一次系数（历史条数 + 槽位数次），
   * 而表只在 calibrate 里变——写入后同步刷新，避免每次估文本都读设置并解析。
   */
  private calibration: Record<string, TokenCalibration> | null = null

  constructor(settings: SettingsRepository) {
    this.settings = settings
  }

  /** 单段文本的估算值（已乘校准系数） */
  estimateText(text: string, modelKey?: string): number {
    const base = rawTextTokens(text)
    if (base === 0) return 0
    return Math.max(1, Math.ceil(base * this.factorOf(modelKey)))
  }

  /** 消息数组（含每条 +4 开销，已乘校准系数） */
  estimateMessages(messages: EstimatorMessage[], modelKey?: string): number {
    const raw = messages.reduce(
      (sum, message) => sum + rawTextTokens(message.content) + 4,
      0,
    )
    return raw === 0 ? 0 : Math.ceil(raw * this.factorOf(modelKey))
  }

  /** 一次请求的输入估算：system + 历史 */
  estimatePrompt(
    system: string,
    messages: EstimatorMessage[],
    modelKey?: string,
  ): number {
    return (
      this.estimateText(system, modelKey) +
      this.estimateMessages(messages, modelKey)
    )
  }

  factorOf(modelKey?: string): number {
    if (!modelKey) return 1
    this.calibration ??= this.settings.getTokenCalibration()
    return this.calibration[modelKey]?.factor ?? 1
  }

  /**
   * 用真实 usage 校准输入估算。只对「估算与真实都 > 0」的样本生效；
   * 比率夹在 0.5–2，防止一次异常 usage 把后续预算带沟里。
   */
  calibrate(modelKey: string, estimatedInput: number, actualInput: number): void {
    if (!modelKey || estimatedInput <= 0 || actualInput <= 0) return
    const map = this.settings.getTokenCalibration()
    const previous: TokenCalibration = map[modelKey] ?? { factor: 1, samples: 0 }
    const ratio = actualInput / estimatedInput
    const factor = clamp(
      previous.factor * (1 - EMA_ALPHA) + ratio * EMA_ALPHA,
      FACTOR_MIN,
      FACTOR_MAX,
    )
    map[modelKey] = {
      // 保留 4 位小数，避免每次写库都带一长串浮点尾巴
      factor: Math.round(factor * 10_000) / 10_000,
      samples: previous.samples + 1,
    }
    this.settings.setTokenCalibration(map)
    this.calibration = map
  }
}

/**
 * 用户没设输出上限时预算里的保留量。请求本身不带 max_tokens（由模型决定长度），
 * 但裁剪预算必须假定回复会占一些位置；80% 窗口本身已留了余量，2048 足够兜底。
 */
export const DEFAULT_OUTPUT_RESERVE = 2048

/**
 * 可用输入预算：`contextWindow × 80% − 预留输出 − 安全垫`。
 * 返回 0 表示模型窗口连固定前缀都放不下，调用方不应据此触发摘要。
 */
export function usableInputTokens(
  contextWindow: number,
  maxTokens: number | undefined,
): number {
  const base = Math.floor(contextWindow * 0.8) - (maxTokens ?? DEFAULT_OUTPUT_RESERVE)
  if (base <= 0) return 0
  const margin = Math.max(512, Math.floor(base * 0.05))
  return Math.max(0, base - margin)
}

/** CJK/全角按 1 字 1 token；拉丁按 4 字符 1 token（Markdown/代码同样按字符近似） */
export function rawTextTokens(text: string): number {
  let wide = 0
  let narrow = 0
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0
    if (isWideCodePoint(cp)) wide++
    else narrow++
  }
  return wide + narrow / 4
}

function isWideCodePoint(cp: number): boolean {
  return (
    (cp >= 0x1100 && cp <= 0x11ff) || // 韩文字母
    (cp >= 0x2e80 && cp <= 0xa4cf) || // CJK 部首、假名、汉字、彝文等
    (cp >= 0xac00 && cp <= 0xd7a3) || // 韩文音节
    (cp >= 0xf900 && cp <= 0xfaff) || // CJK 兼容汉字
    (cp >= 0xfe30 && cp <= 0xfe4f) || // CJK 兼容形式
    (cp >= 0xff00 && cp <= 0xff60) || // 全角 ASCII
    (cp >= 0x20000 && cp <= 0x3fffd) // CJK 扩展
  )
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v))
}
