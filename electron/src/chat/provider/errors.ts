/**
 * 三家 SDK / fetch 的错误归一。
 *
 * 判定顺序刻意是「状态码 → 连接类名称 → 超明文关键词」，因为不同 SDK 把同一件事
 * 放在不同字段里（Anthropic 有 RetryableError、OpenAI 有的版本只给 message）。
 * 未识别的错误一律 unknown，不假装成可重试。
 */

import type { ProviderErrorCode } from "../../../../src/shared/providers"

export class ProviderError extends Error {
  readonly code: ProviderErrorCode
  readonly cause?: unknown

  constructor(code: ProviderErrorCode, message: string, cause?: unknown) {
    super(message)
    this.code = code
    this.cause = cause
    this.name = "ProviderError"
  }
}

export function isProviderError(err: unknown): err is ProviderError {
  return err instanceof ProviderError
}

export function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message
  if (typeof err === "string") return err
  return String(err)
}

export function errorStatus(err: unknown): number | null {
  if (typeof err !== "object" || err === null) return null
  const status = (err as { status?: unknown }).status
  return typeof status === "number" ? status : null
}

export function isAbortError(err: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true
  if (typeof err !== "object" || err === null) return false
  const name = (err as { name?: unknown }).name
  return name === "AbortError" || name === "APIUserAbortError"
}

/** 不同厂商的上下文超限文案差异很大，统一认这几个关键词 */
export function looksLikeContextOverflow(message: string): boolean {
  const m = message.toLowerCase()
  return (
    m.includes("context_length_exceeded") ||
    m.includes("maximum context length") ||
    m.includes("context window") ||
    m.includes("too many tokens") ||
    m.includes("prompt is too long") ||
    m.includes("input is too long") ||
    m.includes("exceeds the maximum") ||
    m.includes("超出上下文")
  )
}

export function mapHttpStatus(status: number, message: string): ProviderErrorCode {
  if (looksLikeContextOverflow(message)) return "context_overflow"
  if (status === 401 || status === 403) return "auth"
  if (status === 429) return "rate_limit"
  if (status === 408) return "timeout"
  if (status >= 500) return "server"
  if (status >= 400) return "bad_request"
  return "unknown"
}

/** 把任意异常变成可展示的 ProviderError；secret 会被从文案里抹掉 */
export function toProviderError(
  err: unknown,
  signal?: AbortSignal,
  secret?: string | null,
): ProviderError {
  if (isProviderError(err)) {
    return secret ? new ProviderError(err.code, redact(err.message, secret), err) : err
  }
  if (isAbortError(err, signal)) {
    return new ProviderError("cancelled", "已取消", err)
  }

  const raw = errorMessage(err)
  const message = secret ? redact(raw, secret) : raw
  const name = typeof err === "object" && err !== null ? (err as { name?: unknown }).name : ""
  const status = errorStatus(err)

  let code: ProviderErrorCode
  if (
    (typeof name === "string" && name.includes("Timeout")) ||
    /net::ERR_(TIMED_OUT|CONNECTION_TIMED_OUT)/i.test(message)
  ) {
    code = "timeout"
  } else if (status !== null) code = mapHttpStatus(status, message)
  else if (
    typeof name === "string" &&
    (name.includes("Connection") || name.includes("Network"))
  ) {
    code = "network"
  } else if (
    // net::ERR_* 是 Chromium 网络栈（net.fetch）的错误形态；代理没开就是 ERR_PROXY_CONNECTION_FAILED
    /fetch failed|Failed to fetch|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|network|socket hang up|net::ERR_/i.test(
      message,
    )
  ) {
    code = "network"
  } else {
    code = "unknown"
  }

  return new ProviderError(code, message, err)
}

/** 只对 429 / 5xx / 网络 / 超时重试；且调用方保证只在收到第一个文本 delta 之前 */
export function isRetryable(code: ProviderErrorCode): boolean {
  return (
    code === "rate_limit" ||
    code === "server" ||
    code === "network" ||
    code === "timeout"
  )
}

/** 错误文案可能回显请求头；Key 一律替换掉，绝不写进 toast/日志 */
export function redact(message: string, secret: string): string {
  if (!secret) return message
  return message.split(secret).join("[redacted]")
}
