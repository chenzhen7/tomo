import { describe, expect, it } from "vitest"

import { findModelSpec } from "../../../../src/shared/models"
import { OpenAIResponsesProvider } from "./OpenAIResponsesProvider"
import type { ChatRequest, FetchLike, ProviderContext } from "./types"

function request(overrides: Partial<ChatRequest> = {}): ChatRequest {
  return {
    model: "gpt-6-astra",
    spec: findModelSpec("gpt-6-astra", "openai-responses"),
    system: "你是 tomo",
    messages: [
      { role: "user", content: "你好" },
      { role: "assistant", content: "你好呀" },
    ],
    maxTokens: 1024,
    contextWindow: 1_050_000,
    temperature: 0.8,
    signal: new AbortController().signal,
    ...overrides,
  }
}

const ctx: ProviderContext = {
  config: {
    id: "p1",
    kind: "openai-responses",
    label: "OpenAI（Responses）",
    baseURL: "https://api.openai.com/v1/",
  },
  vendor: "openai-responses",
  apiKey: "sk-secret",
}

function sseResponse(events: Array<Record<string, unknown>>, status = 200) {
  const body = events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("")
  return new Response(body, {
    status,
    headers: { "content-type": "text/event-stream" },
  })
}

async function collect<T>(iterable: AsyncIterable<T>): Promise<T[]> {
  const events: T[] = []
  for await (const event of iterable) events.push(event)
  return events
}

describe("OpenAIResponsesProvider", () => {
  it("请求走 instructions/input，开思考请求摘要，正文与摘要分流", async () => {
    let url = ""
    let body: Record<string, unknown> = {}
    const fetchImpl: FetchLike = async (input, init) => {
      url = String(input)
      body = JSON.parse(String(init?.body)) as Record<string, unknown>
      return sseResponse([
        {
          type: "response.reasoning_summary_text.delta",
          delta: "先想",
        },
        { type: "response.output_text.delta", delta: "回答" },
        {
          type: "response.completed",
          response: {
            status: "completed",
            usage: {
              input_tokens: 10,
              output_tokens: 5,
              input_tokens_details: { cached_tokens: 2 },
              output_tokens_details: { reasoning_tokens: 3 },
            },
          },
        },
      ])
    }

    const events = await collect(
      new OpenAIResponsesProvider(fetchImpl).stream(
        request({ thinking: { mode: "on", level: "medium" } }),
        ctx,
      ),
    )

    expect(url).toBe("https://api.openai.com/v1/responses")
    expect(body.instructions).toBe("你是 tomo")
    expect(body.input).toEqual([
      {
        role: "user",
        content: [{ type: "input_text", text: "你好" }],
      },
      {
        role: "assistant",
        content: [{ type: "output_text", text: "你好呀" }],
      },
    ])
    expect(body.reasoning).toEqual({ effort: "medium", summary: "auto" })
    expect(body.max_output_tokens).toBe(1024)
    expect(body.store).toBe(false)
    expect(body.temperature).toBeUndefined()
    expect(events).toEqual([
      { type: "reasoning", text: "先想" },
      { type: "text", text: "回答" },
      {
        type: "usage",
        usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 2 },
      },
      { type: "done", finishReason: undefined },
    ])
  })

  it("关思考（Sol/Luna）发 effort=none 且不请求摘要", async () => {
    let body: Record<string, unknown> = {}
    const fetchImpl: FetchLike = async (_input, init) => {
      body = JSON.parse(String(init?.body)) as Record<string, unknown>
      return sseResponse([{ type: "response.output_text.delta", delta: "答" }])
    }

    await collect(
      new OpenAIResponsesProvider(fetchImpl).stream(
        request({
          model: "gpt-6.1-sol",
          spec: findModelSpec("gpt-6.1-sol", "openai-responses"),
          thinking: { mode: "off" },
        }),
        ctx,
      ),
    )

    expect(body.reasoning).toEqual({ effort: "none" })
  })

  it("辅助调用 mode=default 不发 reasoning", async () => {
    let body: Record<string, unknown> = {}
    const fetchImpl: FetchLike = async (_input, init) => {
      body = JSON.parse(String(init?.body)) as Record<string, unknown>
      return sseResponse([])
    }

    await collect(
      new OpenAIResponsesProvider(fetchImpl).stream(
        request({ thinking: { mode: "default" } }),
        ctx,
      ),
    )

    expect(body.reasoning).toBeUndefined()
  })

  it("response.failed 归一为错误", async () => {
    const fetchImpl: FetchLike = async () =>
      sseResponse([
        {
          type: "response.failed",
          response: { error: { message: "模型过载" } },
        },
      ])

    await expect(
      collect(
        new OpenAIResponsesProvider(fetchImpl).stream(request(), ctx),
      ),
    ).rejects.toMatchObject({ code: "server", message: "模型过载" })
  })

  it("probe 读取 /models", async () => {
    let url = ""
    const fetchImpl: FetchLike = async (input) => {
      url = String(input)
      return new Response(
        JSON.stringify({ data: [{ id: "gpt-6-astra" }, { id: "gpt-6-luna" }] }),
        { status: 200, headers: { "content-type": "application/json" } },
      )
    }

    const result = await new OpenAIResponsesProvider(fetchImpl).probe(
      ctx,
      new AbortController().signal,
    )
    expect(url).toBe("https://api.openai.com/v1/models")
    expect(result.models).toEqual(["gpt-6-astra", "gpt-6-luna"])
  })

  it("发送 tools，回传 function_call/output，并解析流式调用", async () => {
    let body: Record<string, unknown> = {}
    const fetchImpl: FetchLike = async (_input, init) => {
      body = JSON.parse(String(init?.body)) as Record<string, unknown>
      return sseResponse([
        {
          type: "response.output_item.added",
          item: {
            id: "item_1",
            type: "function_call",
            call_id: "call_1",
            name: "memory_write",
            arguments: "",
          },
        },
        {
          type: "response.function_call_arguments.delta",
          item_id: "item_1",
          delta: '{"description":"偏好","content":"短"}',
        },
        {
          type: "response.function_call_arguments.done",
          item_id: "item_1",
          arguments: '{"description":"偏好","content":"短"}',
        },
        {
          type: "response.completed",
          response: {
            status: "completed",
            usage: { input_tokens: 3, output_tokens: 2 },
          },
        },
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
              id: "call_0",
              name: "memory_read",
              arguments: { id: 1 },
              argumentsText: '{"id":1}',
            },
          ],
        },
        { role: "tool", toolCallId: "call_0", content: "结果" },
      ],
    })

    const events = await collect(
      new OpenAIResponsesProvider(fetchImpl).stream(req, ctx),
    )

    expect(body.tools).toEqual([
      {
        type: "function",
        name: "memory_write",
        description: "写记忆",
        parameters: { type: "object" },
      },
    ])
    expect(body.input).toEqual([
      {
        type: "function_call",
        call_id: "call_0",
        name: "memory_read",
        arguments: '{"id":1}',
      },
      {
        type: "function_call_output",
        call_id: "call_0",
        output: "结果",
      },
    ])
    expect(events).toEqual([
      {
        type: "tool_call",
        call: {
          id: "call_1",
          name: "memory_write",
          arguments: { description: "偏好", content: "短" },
          argumentsText: '{"description":"偏好","content":"短"}',
        },
      },
      {
        type: "usage",
        usage: { inputTokens: 3, outputTokens: 2 },
      },
      { type: "done", finishReason: undefined },
    ])
  })
})
