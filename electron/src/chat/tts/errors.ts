/**
 * TTS 错误归一：把 HTTP / 网络 / 厂商业务错误收敛成 VoiceErrorCode。
 *
 * 文案可能回显请求头，Key 一律 redact 后再进日志/事件；不做静默兜底。
 */

import type { VoiceErrorCode } from "../../../../src/shared/tts"
import {
  errorMessage,
  errorStatus,
  isAbortError,
  mapHttpStatus,
  redact,
} from "../provider/errors"

export class TtsError extends Error {
  readonly code: VoiceErrorCode
  readonly cause?: unknown

  constructor(code: VoiceErrorCode, message: string, cause?: unknown) {
    super(message)
    this.code = code
    this.cause = cause
    this.name = "TtsError"
  }
}

export function isTtsError(err: unknown): err is TtsError {
  return err instanceof TtsError
}

/** ProviderErrorCode → VoiceErrorCode（TTS 没有上下文超限） */
function voiceCodeOf(status: number, message: string): VoiceErrorCode {
  const code = mapHttpStatus(status, message)
  return code === "context_overflow" ? "bad_request" : code
}

/** 非 2xx 的统一错误：带响应片段，Key 已脱敏 */
export function ttsHttpError(
  status: number,
  body: string,
  secret?: string | null,
): TtsError {
  const message = redact(
    `TTS HTTP ${status} ${body.slice(0, 300)}`,
    secret ?? "",
  )
  return new TtsError(voiceCodeOf(status, message), message)
}

export function toTtsError(
  err: unknown,
  signal?: AbortSignal,
  secret?: string | null,
): TtsError {
  if (isTtsError(err)) {
    return secret ? new TtsError(err.code, redact(err.message, secret), err) : err
  }
  if (isAbortError(err, signal)) return new TtsError("cancelled", "已取消", err)

  const raw = errorMessage(err)
  const message = secret ? redact(raw, secret) : raw
  const status = errorStatus(err)
  if (status !== null) {
    return new TtsError(voiceCodeOf(status, message), message, err)
  }

  const name =
    typeof err === "object" && err !== null
      ? (err as { name?: unknown }).name
      : ""
  if (
    (typeof name === "string" && name.includes("Timeout")) ||
    /net::ERR_(TIMED_OUT|CONNECTION_TIMED_OUT)/i.test(message)
  ) {
    return new TtsError("timeout", message, err)
  }
  if (
    typeof name === "string" &&
    (name.includes("Connection") || name.includes("Network"))
  ) {
    return new TtsError("network", message, err)
  }
  if (
    // net::ERR_* 是 Chromium 网络栈（net.fetch）的错误形态；代理没开就是 ERR_PROXY_CONNECTION_FAILED
    /fetch failed|Failed to fetch|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|network|socket hang up|net::ERR_/i.test(
      message,
    )
  ) {
    return new TtsError("network", message, err)
  }
  return new TtsError("unknown", message, err)
}
