import { describe, expect, it } from "vitest"

import { findModelSpec } from "../../../../src/shared/models"
import { OllamaProvider } from "./OllamaProvider"
import type { ChatRequest, FetchLike } from "./types"

function request(overrides: Partial<ChatRequest> = {}): ChatRequest {
  return {
    model: "qwen2.5:7b",
    spec: findModelSpec("qwen2.5:7b", "ollama"),
    system: "你是 tomo",
    // cacheBreakpoint 是 Anthropic 专用提示，Ollama 请求体里必须被剥掉（下面断言了完整消息形状）
    messages: [{ role: "user", content: "你好", cacheBreakpoint: true }],
    maxTokens: 1024,
    contextWindow: 8192,
    temperature: 0.7,
    signal: new AbortController().signal,
    ...overrides,
  }
}

const ctx = {
  config: {
    id: "p1",
    kind: "ollama" as const,
    label: "本机 Ollama",
    baseURL: "http://localhost:11434/",
  },
  vendor: "ollama" as const,
  apiKey: null,
}

async function collect<T>(iterable: AsyncIterable<T>): Promise<T[]> {
  const events: T[] = []
  for await (const event of iterable) events.push(event)
  return events
}

/** 把 NDJSON 拆成多个 chunk，验证跨 chunk 的行缓冲 */
function ndjsonResponse(parts: string[], status = 200): Response {
  const encoder = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const part of parts) controller.enqueue(encoder.encode(part))
      controller.close()
    },
  })
  return new Response(stream, {
    status,
    headers: { "content-type": "application/x-ndjson" },
  })
}

describe("OllamaProvider", () => {
  it("按 NDJSON 流式输出，跨 chunk 拼行，usage 来自 eval_count", async () => {
    let url = ""
    let body: Record<string, unknown> = {}
    const fetchImpl: FetchLike = async (input, init) => {
      url = String(input)
      body = JSON.parse(String(init?.body)) as Record<string, unknown>
      const text =
        '{"message":{"content":"你"},"done":false}\n' +
        '{"message":{"content":"好"},"done":false}\n' +
        '{"done":true,"done_reason":"stop","prompt_eval_count":12,"eval_count":3}\n'
      // 故意在第二行的中间切开
      return ndjsonResponse([text.slice(0, 35), text.slice(35, 70), text.slice(70)])
    }

    const provider = new OllamaProvider(fetchImpl)
    const events = await collect(provider.stream(request(), ctx))

    expect(url).toBe("http://localhost:11434/api/chat")
    expect(body.messages).toEqual([
      { role: "system", content: "你是 tomo" },
      { role: "user", content: "你好" },
    ])
    expect(body.options).toEqual({
      temperature: 0.7,
      num_predict: 1024,
      num_ctx: 8192,
    })
    expect(events).toEqual([
      { type: "text", text: "你" },
      { type: "text", text: "好" },
      { type: "usage", usage: { inputTokens: 12, outputTokens: 3 } },
      { type: "done", finishReason: "stop" },
    ])
  })

  it("未设输出上限时不带 num_predict", async () => {
    let body: Record<string, unknown> = {}
    const fetchImpl: FetchLike = async (_input, init) => {
      body = JSON.parse(String(init?.body)) as Record<string, unknown>
      return ndjsonResponse(['{"done":true,"done_reason":"stop"}\n'])
    }

    await collect(new OllamaProvider(fetchImpl).stream(request({ maxTokens: undefined }), ctx))

    expect(body.options).toEqual({ temperature: 0.7, num_ctx: 8192 })
  })

  it("服务端错误体（404 model not found）归一为 bad_request", async () => {
    const fetchImpl: FetchLike = async () =>
      new Response(JSON.stringify({ error: "model not found" }), {
        status: 404,
        headers: { "content-type": "application/json" },
      })
    const provider = new OllamaProvider(fetchImpl)

    await expect(collect(provider.stream(request(), ctx))).rejects.toMatchObject({
      code: "bad_request",
      message: "model not found",
    })
  })

  it("连接失败归一为 network", async () => {
    const fetchImpl: FetchLike = async () => {
      throw new TypeError("fetch failed")
    }
    const provider = new OllamaProvider(fetchImpl)

    await expect(collect(provider.stream(request(), ctx))).rejects.toMatchObject({
      code: "network",
    })
  })

  it("probe 读取 /api/tags 并排序", async () => {
    let url = ""
    const fetchImpl: FetchLike = async (input) => {
      url = String(input)
      return new Response(
        JSON.stringify({
          models: [{ name: "qwen2.5:7b" }, { name: "llama3.1:8b" }, { name: "" }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      )
    }
    const provider = new OllamaProvider(fetchImpl)

    const result = await provider.probe(ctx, new AbortController().signal)

    expect(url).toBe("http://localhost:11434/api/tags")
    expect(result.models).toEqual(["llama3.1:8b", "qwen2.5:7b"])
  })

  it("think 开关随请求发送，message.thinking 单独产出 reasoning", async () => {
    let body: Record<string, unknown> = {}
    const fetchImpl: FetchLike = async (_input, init) => {
      body = JSON.parse(String(init?.body)) as Record<string, unknown>
      return ndjsonResponse([
        '{"message":{"thinking":"先想"},"done":false}\n',
        '{"message":{"content":"回答"},"done":true,"done_reason":"stop","prompt_eval_count":10,"eval_count":2}\n',
      ])
    }

    const events = await collect(
      new OllamaProvider(fetchImpl).stream(
        request({ thinking: { mode: "on" } }),
        ctx,
      ),
    )

    expect(body.think).toBe(true)
    expect(events).toEqual([
      { type: "reasoning", text: "先想" },
      { type: "text", text: "回答" },
      { type: "usage", usage: { inputTokens: 10, outputTokens: 2 } },
      { type: "done", finishReason: "stop" },
    ])
  })

  it("关思考发 think=false；model default 不发该字段", async () => {
    let body: Record<string, unknown> = {}
    const fetchImpl: FetchLike = async (_input, init) => {
      body = JSON.parse(String(init?.body)) as Record<string, unknown>
      return ndjsonResponse(['{"done":true}\n'])
    }
    await collect(
      new OllamaProvider(fetchImpl).stream(
        request({ thinking: { mode: "off" } }),
        ctx,
      ),
    )
    expect(body.think).toBe(false)

    await collect(
      new OllamaProvider(fetchImpl).stream(
        request({ thinking: { mode: "default" } }),
        ctx,
      ),
    )
    expect(body.think).toBeUndefined()
  })

  it("发送 tools，回传 tool_calls/tool_name，解析无 id 的调用", async () => {
    let body: Record<string, unknown> = {}
    const fetchImpl: FetchLike = async (_input, init) => {
      body = JSON.parse(String(init?.body)) as Record<string, unknown>
      return ndjsonResponse([
        '{"message":{"tool_calls":[{"type":"function","function":{"index":0,"name":"memory_write","arguments":{"description":"偏好","content":"短"}}}]},"done":false}\n',
        '{"done":true,"done_reason":"stop","prompt_eval_count":4,"eval_count":2}\n',
      ])
    }
    const req = request({
      tools: [
        {
          name: "memory_write",
          description: "写记忆",
          inputSchema: { type: "object" },
        },
      ],
      messages: [
        {
          role: "assistant",
          content: "",
          toolCalls: [
            {
              id: "call-0",
              name: "memory_read",
              arguments: { id: 1 },
              argumentsText: '{"id":1}',
            },
          ],
        },
        { role: "tool", toolCallId: "call-0", toolName: "memory_read", content: "结果" },
      ],
    })

    const events = await collect(new OllamaProvider(fetchImpl).stream(req, ctx))

    expect(body.tools).toEqual([
      {
        type: "function",
        function: {
          name: "memory_write",
          description: "写记忆",
          parameters: { type: "object" },
        },
      },
    ])
    expect(body.messages).toEqual([
      { role: "system", content: "你是 tomo" },
      {
        role: "assistant",
        content: "",
        tool_calls: [
          {
            type: "function",
            function: {
              index: 0,
              name: "memory_read",
              arguments: { id: 1 },
            },
          },
        ],
      },
      { role: "tool", tool_name: "memory_read", content: "结果" },
    ])
    expect(events).toEqual([
      {
        type: "tool_call",
        call: {
          id: "call-0",
          name: "memory_write",
          arguments: { description: "偏好", content: "短" },
          argumentsText: '{"description":"偏好","content":"短"}',
        },
      },
      { type: "usage", usage: { inputTokens: 4, outputTokens: 2 } },
      { type: "done", finishReason: "stop" },
    ])
  })
})
