/**
 * 阿里云百炼 Paraformer 实时识别（task-based WebSocket）。
 *
 * run-task → 二进制 PCM → finish-task；结果按「当前句」下发，`sentence_end` 后
 * 该句才算确定。本地 VAD 已经决定一轮的起止，这里只把一轮内的句子拼起来。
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

/** task-started 迟迟不来，说明服务端没接这轮任务 */
const START_TIMEOUT_MS = 8_000
/** finish-task 之后等最终结果的兜底 */
const FINAL_TIMEOUT_MS = 8_000

export function dashscopeRunTask(taskId: string, model: string): unknown {
  return {
    header: { action: "run-task", task_id: taskId, streaming: "duplex" },
    payload: {
      task_group: "audio",
      task: "asr",
      function: "recognition",
      model,
      parameters: { format: "pcm", sample_rate: 16000, channel: 1 },
      input: {},
    },
  }
}

export function dashscopeFinishTask(taskId: string): unknown {
  return {
    header: { action: "finish-task", task_id: taskId, streaming: "duplex" },
    payload: { input: {} },
  }
}

interface DashEvent {
  header?: { event?: string; task_id?: string }
  payload?: {
    output?: { sentence?: { text?: string; sentence_end?: boolean } }
    message?: string
    code?: string
  }
}

export class DashscopeAsr implements AsrAdapter {
  readonly vendor = "dashscope" as const

  start(
    config: ResolvedAsrConfig,
    callbacks: AsrSessionCallbacks,
  ): AsrUtterance {
    return new DashUtterance(config, callbacks)
  }
}

class DashUtterance implements AsrUtterance {
  private readonly callbacks: AsrSessionCallbacks
  private readonly taskId = randomUUID()
  private ws: WebSocket | null = null
  private readonly pending: Buffer[] = []
  private started = false
  private finishing = false
  private finishSent = false
  private settled = false
  private closed = false
  /** 已经 sentence_end 的句子 */
  private readonly confirmed: string[] = []
  /** 当前句的实时文本 */
  private current = ""
  private startTimer: NodeJS.Timeout | null = null
  private finalTimer: NodeJS.Timeout | null = null

  constructor(config: ResolvedAsrConfig, callbacks: AsrSessionCallbacks) {
    this.callbacks = callbacks
    openAsrSocket(config.endpoint, {
      Authorization: `Bearer ${config.apiKey}`,
    })
      .then((ws) => {
        if (this.closed) {
          ws.terminate()
          return
        }
        this.ws = ws
        this.attach(ws)
        ws.send(JSON.stringify(dashscopeRunTask(this.taskId, config.model)))
        this.armStartTimer()
      })
      .catch((err: unknown) => this.fail(err))
  }

  push(pcm: Buffer): void {
    if (this.closed || this.finishing || pcm.length === 0) return
    if (!this.started) {
      this.pending.push(Buffer.from(pcm))
      return
    }
    this.ws?.send(pcm)
  }

  finish(): void {
    if (this.closed || this.finishing) return
    this.finishing = true
    this.flush()
    this.armFinalTimer()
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
    const text = Buffer.isBuffer(data)
      ? data.toString("utf8")
      : Array.isArray(data)
        ? Buffer.concat(data).toString("utf8")
        : Buffer.from(data).toString("utf8")
    let event: DashEvent
    try {
      event = JSON.parse(text) as DashEvent
    } catch (err) {
      this.fail(
        new AsrError("bad_response", "识别服务返回了无法解析的结果", {
          cause: err,
        }),
      )
      return
    }

    switch (event.header?.event) {
      case "task-started":
        this.started = true
        this.clearStartTimer()
        this.flush()
        return
      case "result-generated": {
        const sentence = event.payload?.output?.sentence
        if (typeof sentence?.text !== "string") return
        if (sentence.sentence_end) {
          this.confirmed.push(sentence.text)
          this.current = ""
        } else {
          this.current = sentence.text
        }
        this.callbacks.onPartial(this.text())
        return
      }
      case "task-finished":
        this.complete()
        return
      case "task-failed":
        this.fail(
          new AsrError(
            "server",
            `识别服务返回错误 ${event.payload?.code ?? ""}：${event.payload?.message ?? "未知错误"}`,
          ),
        )
        return
      default:
        return
    }
  }

  private text(): string {
    return this.confirmed.join("") + this.current
  }

  private flush(): void {
    if (!this.ws || !this.started) return
    while (this.pending.length > 0) {
      const chunk = this.pending.shift()
      if (chunk) this.ws.send(chunk)
    }
    if (this.finishing && !this.finishSent) {
      this.finishSent = true
      this.ws.send(JSON.stringify(dashscopeFinishTask(this.taskId)))
    }
  }

  private armStartTimer(): void {
    this.startTimer = setTimeout(() => {
      this.fail(new AsrError("timeout", "识别服务未能在预期时间内开始任务"))
    }, START_TIMEOUT_MS)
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

  private clearStartTimer(): void {
    if (this.startTimer) clearTimeout(this.startTimer)
    this.startTimer = null
  }

  private clearTimers(): void {
    this.clearStartTimer()
    if (this.finalTimer) clearTimeout(this.finalTimer)
    this.finalTimer = null
  }
}
