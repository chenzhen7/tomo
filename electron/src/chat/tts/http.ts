/**
 * TTS 的 HTTP 基座：注入式 fetch、超时、非 2xx 归一、Key 脱敏。
 *
 * 适配器只描述请求；这里保证每次请求都有上限、错误可读且不泄露 Key。
 */

import { redact } from "../provider/errors"
import { TtsError, ttsHttpError, toTtsError } from "./errors"

export type FetchLike = typeof fetch

/** 单次合成请求上限；快速聊天等待某段语音时也用它兜底（取消可能永远没有回调） */
export const TTS_SYNTH_TIMEOUT_MS = 60_000
const TTS_LOOKUP_TIMEOUT_MS = 30_000

interface RequestOptions {
  fetchImpl: FetchLike
  url: string
  init: RequestInit
  timeoutMs: number
  /** Key 只用于脱敏；不会写进日志 */
  secret?: string | null
  signal?: AbortSignal
}

/** 请求正文只截这一段进日志，避免大 payload 刷屏 */
const LOG_BODY_MAX = 1000

/**
 * TTS 调用日志：每次请求与结果都打一行，排查语气标记 / 厂商接口时直接看终端。
 * 正文里只有文本与音色，不含 Key（Key 在请求头里，从不落日志）。
 */
function logRequest(method: string, url: string, body: unknown): void {
  const text = typeof body === "string" ? body : ""
  const preview =
    text.length > LOG_BODY_MAX ? `${text.slice(0, LOG_BODY_MAX)}…` : text
  console.info(
    `[chat-tts] → ${method} ${url}${preview ? ` body=${preview}` : ""}`,
  )
}

async function run<T>(
  options: RequestOptions,
  read: (response: Response) => Promise<T>,
): Promise<T> {
  const { fetchImpl, url, init, timeoutMs, secret, signal } = options
  const method = (init.method ?? "GET").toUpperCase()
  const startedAt = Date.now()
  const elapsedMs = () => Date.now() - startedAt
  logRequest(method, url, init.body)
  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)
  const onAbort = () => controller.abort()
  if (signal) {
    if (signal.aborted) controller.abort()
    else signal.addEventListener("abort", onAbort, { once: true })
  }

  try {
    const res = await fetchImpl(url, { ...init, signal: controller.signal })
    if (!res.ok) {
      const body = await res.text().catch(() => "")
      throw ttsHttpError(res.status, body, secret)
    }
    const result = await read(res)
    console.info(
      `[chat-tts] ← ${res.status} ${elapsedMs()}ms ${method} ${url}`,
    )
    return result
  } catch (err) {
    let error: TtsError
    if (timedOut) {
      error = new TtsError("timeout", `请求超时（${timeoutMs / 1000}s）`, err)
    } else if (err instanceof TtsError) {
      const message = secret ? redact(err.message, secret) : err.message
      error = new TtsError(err.code, message, err)
    } else {
      error = toTtsError(err, signal, secret)
    }
    // 取消是正常路径（停止生成 / 删消息），不刷失败日志
    if (error.code !== "cancelled") {
      console.warn(
        `[chat-tts] ✗ ${error.code} ${elapsedMs()}ms ${method} ${url}：${error.message}`,
      )
    }
    throw error
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener("abort", onAbort)
  }
}

export function requestJson<T>(
  options: Omit<RequestOptions, "timeoutMs"> & { timeoutMs?: number },
): Promise<T> {
  return run(
    { ...options, timeoutMs: options.timeoutMs ?? TTS_LOOKUP_TIMEOUT_MS },
    async (res) => {
      const text = await res.text()
      try {
        return JSON.parse(text) as T
      } catch (err) {
        throw new TtsError(
          "bad_request",
          `响应不是合法 JSON：${text.slice(0, 200)}`,
          err,
        )
      }
    },
  )
}

export function requestBytes(
  options: Omit<RequestOptions, "timeoutMs"> & { timeoutMs?: number },
): Promise<Uint8Array> {
  return run(
    { ...options, timeoutMs: options.timeoutMs ?? TTS_SYNTH_TIMEOUT_MS },
    async (res) => new Uint8Array(await res.arrayBuffer()),
  )
}

/** 拼接接口根与路径：去掉尾部斜杠，避免 baseURL + "/v1/..." 出现双斜杠 */
export function joinUrl(baseURL: string, path: string): string {
  return `${baseURL.replace(/\/+$/, "")}${path.startsWith("/") ? path : `/${path}`}`
}
