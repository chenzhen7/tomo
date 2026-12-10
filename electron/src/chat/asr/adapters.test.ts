import { afterEach, describe, expect, it } from "vitest"
import { WebSocketServer, type WebSocket } from "ws"
import type { AddressInfo } from "node:net"

import type { ResolvedAsrConfig } from "../../../../src/shared/call"
import { DashscopeAsr } from "./dashscope"
import type { AsrSessionCallbacks } from "./types"
import { VolcengineAsr } from "./volcengine"

const servers: WebSocketServer[] = []

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          for (const client of server.clients) client.terminate()
          server.close(() => resolve())
        }),
    ),
  )
})

async function startServer(
  onConnection: (ws: WebSocket, headers: Record<string, string>) => void,
): Promise<{ endpoint: string; sockets: WebSocket[] }> {
  const server = new WebSocketServer({ port: 0 })
  servers.push(server)
  const sockets: WebSocket[] = []
  await new Promise<void>((resolve) => server.once("listening", resolve))
  server.on("connection", (ws, request) => {
    sockets.push(ws)
    const headers: Record<string, string> = {}
    for (const [key, value] of Object.entries(request.headers)) {
      if (typeof value === "string") headers[key.toLowerCase()] = value
    }
    onConnection(ws, headers)
  })
  const { port } = server.address() as AddressInfo
  return { endpoint: `ws://127.0.0.1:${port}`, sockets }
}

function volcConfig(endpoint: string): ResolvedAsrConfig {
  return {
    vendor: "volcengine",
    model: "seed-asr-realtime-2.0",
    endpoint,
    apiKey: "volc-key",
  }
}

function dashConfig(endpoint: string): ResolvedAsrConfig {
  return {
    vendor: "dashscope",
    model: "paraformer-realtime-v2",
    endpoint,
    apiKey: "dash-key",
  }
}

describe("VolcengineAsr", () => {
  it("session.create → 追加音频 → session.close，收 partial 与最终文本", async () => {
    let headers: Record<string, string> = {}
    const events: Array<{
      type?: string
      audio?: string
      session?: {
        audio?: {
          input?: {
            format?: { type?: string; rate?: number }
            transcription?: { model?: string }
          }
        }
      }
    }> = []
    const audio: Buffer[] = []
    const { endpoint } = await startServer((ws, received) => {
      headers = received
      ws.on("message", (data) => {
        const event = JSON.parse(
          Buffer.from(data as Buffer).toString("utf8"),
        ) as (typeof events)[number]
        events.push(event)
        if (event.type === "session.create") {
          ws.send(
            JSON.stringify({
              type: "session.created",
              session: { id: "s1" },
            }),
          )
          return
        }
        if (event.type === "input_audio_buffer.append") {
          audio.push(Buffer.from(event.audio ?? "", "base64"))
          ws.send(
            JSON.stringify({
              type: "conversation.item.input_audio_transcription.partial",
              item_id: "i1",
              partial_transcript: "你好",
            }),
          )
          return
        }
        if (event.type === "session.close") {
          ws.send(
            JSON.stringify({
              type: "conversation.item.input_audio_transcription.completed",
              item_id: "i1",
              transcript: "你好世界",
            }),
          )
          ws.send(JSON.stringify({ type: "session.closed", event_id: "e1" }))
        }
      })
    })

    const partials: string[] = []
    const final = await new Promise<string>((resolve, reject) => {
      const callbacks: AsrSessionCallbacks = {
        onPartial: (text) => partials.push(text),
        onFinal: resolve,
        onError: reject,
      }
      const utterance = new VolcengineAsr().start(
        volcConfig(endpoint),
        callbacks,
      )
      const chunk = Buffer.alloc(3200, 7)
      utterance.push(chunk)
      utterance.finish()
    })

    expect(headers["x-api-key"]).toBe("volc-key")
    expect(headers["x-api-resource-id"]).toBeUndefined()
    const create = events[0]
    expect(create.type).toBe("session.create")
    expect(create.session?.audio?.input?.format).toEqual({
      type: "pcm",
      rate: 16000,
    })
    expect(create.session?.audio?.input?.transcription?.model).toBe(
      "seed-asr-realtime-2.0",
    )
    expect(events[events.length - 1]?.type).toBe("session.close")
    expect(audio).toHaveLength(1)
    expect(audio[0].equals(Buffer.alloc(3200, 7))).toBe(true)
    expect(partials).toContain("你好")
    expect(final).toBe("你好世界")
  })

  it("服务端 error 事件转成可见的 AsrError", async () => {
    const { endpoint } = await startServer((ws) => {
      ws.on("message", (data) => {
        const event = JSON.parse(
          Buffer.from(data as Buffer).toString("utf8"),
        ) as { type?: string }
        if (event.type !== "session.create") return
        ws.send(
          JSON.stringify({ type: "session.created", session: { id: "s1" } }),
        )
        ws.send(
          JSON.stringify({
            type: "error",
            error: {
              type: "invalid_request_error",
              code: "45000001",
              message: "参数错误",
            },
          }),
        )
      })
    })

    const error = await new Promise<Error>((resolve, reject) => {
      const callbacks: AsrSessionCallbacks = {
        onPartial: () => {},
        onFinal: () => reject(new Error("不应产生最终结果")),
        onError: resolve,
      }
      new VolcengineAsr().start(volcConfig(endpoint), callbacks)
    })
    expect(error.message).toContain("参数错误")
  })
})

describe("DashscopeAsr", () => {
  it("run-task → 音频 → finish-task，按句拼接最终文本", async () => {
    let headers: Record<string, string> = {}
    let runTask: unknown = null
    let finishTask: unknown = null
    const audio: Buffer[] = []
    const { endpoint } = await startServer((ws, received) => {
      headers = received
      ws.on("message", (data, isBinary) => {
        if (isBinary) {
          audio.push(Buffer.from(data as Buffer))
          return
        }
        const event = JSON.parse(
          Buffer.from(data as Buffer).toString("utf8"),
        ) as { header?: { action?: string; task_id?: string } }
        if (event.header?.action === "run-task") {
          runTask = event
          ws.send(
            JSON.stringify({
              header: { event: "task-started", task_id: event.header.task_id },
              payload: {},
            }),
          )
        }
        if (event.header?.action === "finish-task") {
          finishTask = event
          ws.send(
            JSON.stringify({
              header: { event: "result-generated" },
              payload: { output: { sentence: { text: "你好", sentence_end: false } } },
            }),
          )
          ws.send(
            JSON.stringify({
              header: { event: "result-generated" },
              payload: { output: { sentence: { text: "你好世界", sentence_end: true } } },
            }),
          )
          ws.send(
            JSON.stringify({
              header: { event: "task-finished" },
              payload: {},
            }),
          )
        }
      })
    })

    const partials: string[] = []
    const final = await new Promise<string>((resolve, reject) => {
      const utterance = new DashscopeAsr().start(dashConfig(endpoint), {
        onPartial: (text) => partials.push(text),
        onFinal: resolve,
        onError: reject,
      })
      const chunk = Buffer.alloc(3200, 9)
      utterance.push(chunk)
      utterance.finish()
    })

    expect(headers.authorization).toBe("Bearer dash-key")
    expect(runTask).toMatchObject({
      header: { action: "run-task" },
      payload: { model: "paraformer-realtime-v2" },
    })
    expect(finishTask).toMatchObject({ header: { action: "finish-task" } })
    expect(audio[0].equals(Buffer.alloc(3200, 9))).toBe(true)
    expect(partials).toEqual(["你好", "你好世界"])
    expect(final).toBe("你好世界")
  })
})
