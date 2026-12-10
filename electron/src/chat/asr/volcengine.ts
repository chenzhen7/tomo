/**
 * 火山引擎豆包实时语音识别（Realtime 事件协议）。
 *
 * 连接 → session.create → 等 session.created → 音频以 Base64 JSON 追加 →
 * session.close → 收齐 partial/completed，session.closed 即本轮结束。
 * 契约：https://docs.volcengine.com/docs/doubao-voice/real-time-speech-recognition?lang=zh
 */

import { randomUUID } from "node:crypto"

import type { WebSocket } from "ws"

import type { ResolvedAsrConfig } from "../../../../src/shared/call"
import { openAsrSocket } from "./socket"
import {
  AsrError,
  type AsrAdapter,
  type AsrSessionCallbacks,
  type AsrUtterance,
} from "./types"

/** session.created 迟迟不来，说明服务端没接这轮会话 */
const START_TIMEOUT_MS = 8_000
/** session.close 之后等 session.closed 的兜底 */
const FINAL_TIMEOUT_MS = 8_000

const PARTIAL_EVENT = "conversation.item.input_audio_transcription.partial"
const COMPLETED_EVENT = "conversation.item.input_audio_transcription.completed"

export function volcSessionCreate(model: string): unknown {
  return {
    type: "session.create",
    event_id: randomUUID(),
    session: {
      type: "transcription",
      audio: {
        input: {
          format: { type: "pcm", rate: 16000 },
          transcription: { model },
          turn_detection: { type: "server_vad", silence_duration_ms: 800 },
        },
      },
    },
  }
}

interface VolcEvent {
  type?: string
  item_id?: string
  partial_transcript?: string
  transcript?: string
  error?: { code?: string | number; message?: string }
}

export class VolcengineAsr implements AsrAdapter {
  readonly vendor = "volcengine" as const

  start(
    config: ResolvedAsrConfig,
    callbacks: AsrSessionCallbacks,
  ): AsrUtterance {
    return new VolcUtterance(config, callbacks)
  }
}

class VolcUtterance implements AsrUtterance {
  private readonly callbacks: AsrSessionCallbacks
  private readonly model: string
  private ws: WebSocket | null = null
  private readonly pending: Buffer[] = []
  private ready = false
  private finishing = false
  private finishSent = false
  private settled = false
  private closed = false
  /** 已 completed 的分句；同一轮的多个分句按到达顺序拼接 */
  private readonly items = new Map<string, string>()
  private partial = ""
  private partialItemId: string | null = null
  private lastPartial = ""
  private startTimer: NodeJS.Timeout | null = null
  private finalTimer: NodeJS.Timeout | null = null

  constructor(config: ResolvedAsrConfig, callbacks: AsrSessionCallbacks) {
    this.callbacks = callbacks
    this.model = config.model
    openAsrSocket(config.endpoint, {
      "X-Api-Key": config.apiKey,
    })
      .then((ws) => {
        if (this.closed) {
          ws.terminate()
          return
        }
        this.ws = ws
        this.attach(ws)
        ws.send(JSON.stringify(volcSessionCreate(this.model)))
        this.armStartTimer()
      })
      .catch((err: unknown) => this.fail(err))
  }

  push(pcm: Buffer): void {
    if (this.closed || this.finishing || pcm.length === 0) return
    // 文档要求收到 session.created 后再上传音频；先到的音频按顺序缓冲
    if (!this.ready) {
      this.pending.push(Buffer.from(pcm))
      return
    }
    this.sendAudio(pcm)
  }

  finish(): void {
    if (this.closed || this.finishing) return
    this.finishing = true
    // 连接还没就绪时由 session.created 的 flush 补发 session.close
    this.flush()
  }

  cancel(): void {
    this.closed = true
    this.clearTimers()
    this.ws?.terminate()
  }

  private attach(ws: WebSocket): void {
    ws.on("message", (data: Buffer | ArrayBuffer | Buffer[]) =>
      this.onMessage(data),
    )
    ws.on("error", (err: Error) =>
      this.fail(
        new AsrError("network", `识别连接异常：${err.message}`, { cause: err }),
      ),
    )
    ws.on("close", () => {
      if (!this.settled && !this.closed) {
        this.fail(new AsrError("network", "识别连接意外断开"), false)
      }
    })
  }

  private onMessage(data: Buffer | ArrayBuffer | Buffer[]): void {
    if (this.closed) return
    const raw = Buffer.isBuffer(data)
      ? data
      : Array.isArray(data)
        ? Buffer.concat(data)
        : Buffer.from(data)

    let event: VolcEvent
    try {
      event = JSON.parse(raw.toString("utf8")) as VolcEvent
    } catch (err) {
      this.fail(
        new AsrError("bad_response", "识别服务返回了无法解析的结果", {
          cause: err,
        }),
      )
      return
    }

    switch (event.type) {
      case "session.created":
        this.ready = true
        this.clearStartTimer()
        this.flush()
        return
      case PARTIAL_EVENT:
        this.partialItemId = event.item_id ?? null
        this.partial = event.partial_transcript ?? ""
        this.emitPartial()
        return
      case COMPLETED_EVENT: {
        const id = event.item_id ?? `item-${this.items.size}`
        this.items.set(id, event.transcript ?? "")
        if (this.partialItemId === id) {
          this.partial = ""
          this.partialItemId = null
        }
        this.emitPartial()
        return
      }
      case "session.closed":
        if (this.finishing) this.complete()
        else this.fail(new AsrError("server", "识别服务提前结束了会话"))
        return
      case "error":
      case "session.failed": {
        const code = event.error?.code ?? ""
        const message = event.error?.message ?? "识别服务返回错误"
        this.fail(
          new AsrError(
            "server",
            code ? `识别服务返回错误 ${code}：${message}` : `识别服务返回错误：${message}`,
          ),
        )
        return
      }
      default:
        return
    }
  }

  private sendAudio(pcm: Buffer): void {
    this.ws?.send(
      JSON.stringify({
        type: "input_audio_buffer.append",
        audio: pcm.toString("base64"),
      }),
    )
  }

  private flush(): void {
    if (!this.ready) return
    while (this.pending.length > 0) {
      const chunk = this.pending.shift()
      if (chunk) this.sendAudio(chunk)
    }
    if (this.finishing && !this.finishSent) {
      this.finishSent = true
      this.ws?.send(
        JSON.stringify({ type: "session.close", event_id: randomUUID() }),
      )
      this.armFinalTimer()
    }
  }

  /** 本轮文本 = 已定稿分句 + 当前未定稿分句 */
  private text(): string {
    let text = ""
    for (const value of this.items.values()) text += value
    if (this.partial && !this.items.has(this.partialItemId ?? "")) {
      text += this.partial
    }
    return text
  }

  private emitPartial(): void {
    const text = this.text()
    if (text === this.lastPartial) return
    this.lastPartial = text
    this.callbacks.onPartial(text)
  }

  private armStartTimer(): void {
    if (this.startTimer) return
    this.startTimer = setTimeout(() => {
      this.fail(new AsrError("timeout", "等待识别会话建立超时"))
    }, START_TIMEOUT_MS)
  }

  private clearStartTimer(): void {
    if (this.startTimer) clearTimeout(this.startTimer)
    this.startTimer = null
  }

  private armFinalTimer(): void {
    if (this.finalTimer) return
    this.finalTimer = setTimeout(() => {
      this.fail(new AsrError("timeout", "等待识别结果超时"))
    }, FINAL_TIMEOUT_MS)
  }

  private complete(): void {
    if (this.settled || this.closed) return
    this.settled = true
    this.clearTimers()
    this.callbacks.onFinal(this.text())
    this.ws?.close()
  }

  private fail(err: unknown, terminate = true): void {
    if (this.settled || this.closed) return
    this.settled = true
    this.clearTimers()
    const error =
      err instanceof AsrError
        ? err
        : new AsrError(
            "unknown",
            err instanceof Error ? err.message : String(err),
          )
    this.callbacks.onError(error)
    if (terminate) this.ws?.terminate()
  }

  private clearTimers(): void {
    if (this.startTimer) clearTimeout(this.startTimer)
    if (this.finalTimer) clearTimeout(this.finalTimer)
    this.startTimer = null
    this.finalTimer = null
  }
}
