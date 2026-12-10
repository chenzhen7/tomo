import { describe, expect, it, vi } from "vitest"

import {
  EMOTION_LABELS,
  type ChatStreamPush,
} from "../../../src/shared/chat"
import type { ChatModelConfig } from "../../../src/shared/providers"
import { EmotionService, parseEmotionLabel, type EmotionProviderSource } from "./EmotionService"
import type { ProviderStreamRequest } from "./provider/ProviderRegistry"
import type { ChatStreamEvent } from "./provider/types"

const MODEL: ChatModelConfig = {
  providerId: "p1",
  vendor: "custom",
  model: "fake",
  maxTokens: 512,
  contextWindow: 128_000,
}

function textStream(text: string, finishReason = "stop") {
  return async function* (): AsyncIterable<ChatStreamEvent> {
    yield { type: "text", text }
    yield { type: "done", finishReason }
  }
}

function setup(options: {
  providers?: EmotionProviderSource
  model?: ChatModelConfig | null
}) {
  const emitted: ChatStreamPush[] = []
  const providers: EmotionProviderSource = options.providers ?? {
    stream: () => textStream("joy")(),
  }
  const service = new EmotionService({
    models: {
      resolveEmotionModelConfig: () => (options.model === null ? null : (options.model ?? MODEL)),
    },
    providers,
    emit: (event) => emitted.push(event),
    now: () => new Date("2026-10-31T10:00:00.000Z"),
  })
  return { service, emitted, providers }
}

async function waitFor(predicate: () => boolean) {
  for (let i = 0; i < 200; i++) {
    if (predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error("等待超时")
}

describe("EmotionService", () => {
  it("解析标签、写入内存并推送 emotion 事件", async () => {
    const { service, emitted } = setup({
      providers: { stream: () => textStream("emotion: Joy\n")() },
    })
    service.observe(7, "今天好累", "那先休息一下吧")

    await waitFor(() => emitted.length > 0)
    expect(emitted[0]).toEqual({
      type: "emotion",
      sessionId: 7,
      emotion: { label: "joy", at: "2026-10-31T10:00:00.000Z" },
    })
    expect(service.get(7)).toEqual({
      label: "joy",
      at: "2026-10-31T10:00:00.000Z",
    })
  })

  it("分类请求不指定输出上限，并显式关闭可关模型的思考", async () => {
    const captured: { request?: ProviderStreamRequest } = {}
    const { service, emitted } = setup({
      model: { ...MODEL, vendor: "deepseek" },
      providers: {
        stream: (_providerId, request) => {
          captured.request = request
          return textStream("neutral")()
        },
      },
    })

    service.observe(7, "你好", "嗯")
    await waitFor(() => emitted.length > 0)
    expect(captured.request?.maxTokens).toBeUndefined()
    expect(captured.request?.thinking).toEqual({ mode: "off" })
  })

  it("常思考模型做辅助调用时不发思考参数，交给模型默认", async () => {
    const captured: { request?: ProviderStreamRequest } = {}
    const { service, emitted } = setup({
      model: { ...MODEL, vendor: "glm", model: "glm-5.3" },
      providers: {
        stream: (_providerId, request) => {
          captured.request = request
          return textStream("neutral")()
        },
      },
    })

    service.observe(7, "你好", "嗯")
    await waitFor(() => emitted.length > 0)
    expect(captured.request?.maxTokens).toBeUndefined()
    expect(captured.request?.thinking).toEqual({ mode: "default" })
  })

  it("分类 prompt 由同一份标签表生成", async () => {
    const captured: { request?: ProviderStreamRequest } = {}
    const { service, emitted } = setup({
      providers: {
        stream: (_providerId, request) => {
          captured.request = request
          return textStream("joy")()
        },
      },
    })

    service.observe(7, "你好", "嗯")
    await waitFor(() => emitted.length > 0)
    expect(captured.request?.system).toContain(`以下 ${EMOTION_LABELS.length} 个`)
    for (const label of EMOTION_LABELS) {
      expect(captured.request?.system).toContain(label)
    }
  })

  it("无法识别的标签按失败处理：保留上一情绪，不推送", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    let text = "joy"
    const { service, emitted } = setup({
      providers: { stream: () => textStream(text)() },
    })

    service.observe(7, "你好", "你好呀")
    await waitFor(() => emitted.length > 0)

    text = "happy"
    service.observe(7, "你好", "嗯")
    await waitFor(() => warn.mock.calls.length > 0)

    expect(service.get(7)?.label).toBe("joy")
    expect(emitted).toHaveLength(1)
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
  })

  it("模型未配置或返回错误时保留上一情绪", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    let mode: "ok" | "error" = "ok"
    const { service, emitted } = setup({
      providers: {
        stream: async function* (): AsyncIterable<ChatStreamEvent> {
          if (mode === "error") {
            yield { type: "error", code: "auth", message: "认证失败" }
            return
          }
          yield { type: "text", text: "sadness" }
          yield { type: "done" }
        },
      },
    })

    service.observe(7, "a", "b")
    await waitFor(() => emitted.length === 1)

    mode = "error"
    service.observe(7, "a", "c")
    await waitFor(() => warn.mock.calls.length > 0)
    expect(service.get(7)?.label).toBe("sadness")

    const noModel = setup({ model: null })
    expect(noModel.service.get(7)).toBeNull()
    const warnsBefore = warn.mock.calls.length
    noModel.service.observe(7, "a", "b")
    await waitFor(() => warn.mock.calls.length > warnsBefore)
    expect(noModel.emitted).toHaveLength(0)
    warn.mockRestore()
  })

  it("新回复会取消上一轮分类，旧结果不覆盖新结果", async () => {
    let calls = 0
    const { service, emitted } = setup({
      providers: {
        stream: async function* (
          _providerId: string,
          request: { signal: AbortSignal },
        ): AsyncIterable<ChatStreamEvent> {
          calls += 1
          if (calls === 1) {
            await new Promise<void>((resolve) => {
              request.signal.addEventListener("abort", () => resolve(), { once: true })
            })
            throw new Error("aborted")
          }
          yield { type: "text", text: "surprise" }
          yield { type: "done" }
        },
      },
    })

    service.observe(7, "a", "第一版")
    await new Promise((resolve) => setTimeout(resolve, 10))
    service.observe(7, "a", "第二版")

    await waitFor(() => emitted.length === 1)
    expect(service.get(7)?.label).toBe("surprise")
  })

  it("forget / shutdown 清掉会话情绪并中止任务", async () => {
    const signals: AbortSignal[] = []
    const { service } = setup({
      providers: {
        stream: async function* (
          _providerId: string,
          request: { signal: AbortSignal },
        ): AsyncIterable<ChatStreamEvent> {
          signals.push(request.signal)
          await new Promise<void>((resolve) => {
            request.signal.addEventListener("abort", () => resolve(), { once: true })
          })
          // 中止后不发文本：让 run 走到解析失败分支，由 signal.aborted 吞掉
          yield { type: "done" }
        },
      },
    })

    service.observe(7, "a", "b")
    await waitFor(() => signals.length === 1)
    service.forget(7)
    expect(service.get(7)).toBeNull()
    expect(signals[0].aborted).toBe(true)

    service.observe(8, "a", "b")
    await waitFor(() => signals.length === 2)
    service.shutdown()
    expect(signals[1].aborted).toBe(true)
    expect(service.get(8)).toBeNull()
  })
})

describe("parseEmotionLabel", () => {
  it("取第一个合法标签，忽略大小写与包装", () => {
    expect(parseEmotionLabel("joy")).toBe("joy")
    expect(parseEmotionLabel("  Anger.  ")).toBe("anger")
    expect(parseEmotionLabel("情绪：surprise")).toBe("surprise")
    expect(parseEmotionLabel("Shyness")).toBe("shyness")
    expect(parseEmotionLabel("affection")).toBe("affection")
    expect(parseEmotionLabel("affectionate")).toBeNull()
    expect(parseEmotionLabel("happy")).toBeNull()
    expect(parseEmotionLabel("")).toBeNull()
  })
})
