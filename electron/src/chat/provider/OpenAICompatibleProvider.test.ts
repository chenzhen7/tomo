import { describe, expect, it } from "vitest"

import { findModelSpec } from "../../../../src/shared/models"
import type { ChatRequest, FetchLike } from "./types"
import {
  OpenAICompatibleProvider,
  createOpenAIClientFactory,
  type OpenAIClientLike,
} from "./OpenAICompatibleProvider"

function request(overrides: Partial<ChatRequest> = {}): ChatRequest {
  return {
    model: "deepseek-flash",
    spec: findModelSpec("deepseek-flash", "deepseek"),
    system: "你是 tomo",
    // cacheBreakpoint 是 Anthropic 专用提示，OpenAI 请求体里必须被剥掉（下面断言了完整消息形状）
    messages: [{ role: "user", content: "你好", cacheBreakpoint: true }],
    maxTokens: 1024,
    contextWindow: 128_000,
    temperature: 0.8,
    signal: new AbortController().signal,
    ...overrides,
  }
}

const ctx = {
  config: {
    id: "p1",
    kind: "openai-compatible" as const,
    label: "测试",
    baseURL: "https://example.com/v1",
  },
  vendor: "deepseek" as const,
  apiKey: "sk-secret",
}

async function collect<T>(iterable: AsyncIterable<T>): Promise<T[]> {
  const events: T[] = []
  for await (const event of iterable) events.push(event)
  return events
}

function fakeClient(options: {
  chunks?: Array<Record<string, unknown>>
  createError?: unknown
  /** 只在第一次 create 时抛，用于测试兼容性回退 */
  createErrorOnce?: unknown
  models?: string[]
  listError?: unknown
  onBody?: (body: Record<string, unknown>) => void
}): OpenAIClientLike {
  let createCalls = 0
  return {
    chat: {
      completions: {
        async create(body) {
          options.onBody?.(body)
          createCalls++
          if (createCalls === 1 && options.createErrorOnce) {
            throw options.createErrorOnce
          }
          if (options.createError) throw options.createError
          return (async function* () {
            for (const chunk of options.chunks ?? []) yield chunk
          })()
        },
      },
    },
    models: {
      async list() {
        if (options.listError) throw options.listError
        return { data: (options.models ?? []).map((id) => ({ id })) }
      },
    },
  }
}

describe("OpenAICompatibleProvider", () => {
  it("发送 system、temperature 与 max_tokens，并归一文本/usage/done", async () => {
    let body: Record<string, unknown> = {}
    const provider = new OpenAICompatibleProvider(() =>
      fakeClient({
        onBody: (b) => (body = b),
        chunks: [
          { choices: [{ delta: { content: "你" } }] },
          { choices: [{ delta: { content: "好" } }] },
          {
            choices: [{ delta: {}, finish_reason: "stop" }],
            usage: {
              prompt_tokens: 10,
              completion_tokens: 5,
              prompt_tokens_details: { cached_tokens: 2 },
            },
          },
        ],
      }),
    )

    const events = await collect(provider.stream(request(), ctx))

    expect(body.model).toBe("deepseek-flash")
    expect(body.max_tokens).toBe(1024)
    expect(body.temperature).toBe(0.8)
    expect(body.stream_options).toEqual({ include_usage: true })
    expect(body.messages).toEqual([
      { role: "system", content: "你是 tomo" },
      { role: "user", content: "你好" },
    ])
    expect(events).toEqual([
      { type: "text", text: "你" },
      { type: "text", text: "好" },
      {
        type: "usage",
        usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 2 },
      },
      { type: "done", finishReason: "stop" },
    ])
  })

  it("不支持温度的模型不发送 temperature，并用 max_completion_tokens", async () => {
    let body: Record<string, unknown> = {}
    const provider = new OpenAICompatibleProvider(() =>
      fakeClient({ onBody: (b) => (body = b), chunks: [] }),
    )
    const req = request({
      model: "gpt-6-astra",
      spec: findModelSpec("gpt-6-astra", "openai"),
      temperature: 0.5,
    })

    await collect(provider.stream(req, ctx))

    expect(body.max_completion_tokens).toBe(1024)
    expect(body.max_tokens).toBeUndefined()
    expect(body.temperature).toBeUndefined()
  })

  it("未设输出上限时不带 max_tokens，交给模型决定", async () => {
    let body: Record<string, unknown> = {}
    const provider = new OpenAICompatibleProvider(() =>
      fakeClient({ onBody: (b) => (body = b), chunks: [] }),
    )

    await collect(provider.stream(request({ maxTokens: undefined }), ctx))

    expect(body.max_tokens).toBeUndefined()
    expect(body.max_completion_tokens).toBeUndefined()
  })

  it("网关不认 stream_options 时去掉它再试一次", async () => {
    const bodies: Array<Record<string, unknown>> = []
    const provider = new OpenAICompatibleProvider(() =>
      fakeClient({
        createErrorOnce: Object.assign(
          new Error("Unrecognized request argument: stream_options"),
          { status: 400 },
        ),
        onBody: (b) => bodies.push(b),
        chunks: [{ choices: [{ delta: { content: "好" } }] }],
      }),
    )

    const events = await collect(provider.stream(request(), ctx))

    expect(bodies).toHaveLength(2)
    expect(bodies[0].stream_options).toBeDefined()
    expect(bodies[1].stream_options).toBeUndefined()
    expect(events[0]).toEqual({ type: "text", text: "好" })
  })

  it("429 归一为 rate_limit", async () => {
    const provider = new OpenAICompatibleProvider(() =>
      fakeClient({
        createError: Object.assign(new Error("rate limited"), { status: 429 }),
      }),
    )
    await expect(collect(provider.stream(request(), ctx))).rejects.toMatchObject({
      code: "rate_limit",
    })
  })

  it("错误文案里的 Key 被抹掉", async () => {
    const provider = new OpenAICompatibleProvider(() =>
      fakeClient({
        createError: Object.assign(new Error("bad key sk-secret"), {
          status: 401,
        }),
      }),
    )
    await expect(collect(provider.stream(request(), ctx))).rejects.toMatchObject({
      code: "auth",
      message: "bad key [redacted]",
    })
  })

  it("probe 返回去重排序后的模型列表", async () => {
    const provider = new OpenAICompatibleProvider(() =>
      fakeClient({ models: ["b", "a", "b"] }),
    )
    await expect(provider.probe(ctx, new AbortController().signal)).resolves.toEqual({
      models: ["a", "b"],
    })
  })

  it("模型列表不可用时用默认模型发一次极小请求", async () => {
    const bodies: Array<Record<string, unknown>> = []
    const provider = new OpenAICompatibleProvider(() =>
      fakeClient({
        listError: Object.assign(new Error("not found"), { status: 404 }),
        onBody: (b) => bodies.push(b),
        chunks: [{ choices: [{ delta: { content: "ok" } }] }],
      }),
    )
    const result = await provider.probe(
      { config: { ...ctx.config, model: "gpt-6-luna" }, vendor: ctx.vendor, apiKey: null },
      new AbortController().signal,
    )

    expect(result.models).toEqual([])
    expect(result.warning).toContain("不支持模型列表")
    expect(bodies[0]).toMatchObject({
      model: "gpt-6-luna",
      max_tokens: 1,
      stream: true,
    })
  })

  it("列表不可用且没填默认模型时给出可操作错误", async () => {
    const provider = new OpenAICompatibleProvider(() =>
      fakeClient({
        listError: Object.assign(new Error("not found"), { status: 404 }),
      }),
    )
    await expect(
      provider.probe(ctx, new AbortController().signal),
    ).rejects.toThrow("填写模型 ID")
  })

  it("把 reasoning_content / reasoning 单独产出为 reasoning 事件", async () => {
    const provider = new OpenAICompatibleProvider(() =>
      fakeClient({
        chunks: [
          { choices: [{ delta: { reasoning_content: "先想" } }] },
          { choices: [{ delta: { reasoning: "再想" } }] },
          { choices: [{ delta: { content: "回答" } }] },
          { choices: [{ delta: {}, finish_reason: "stop" }] },
        ],
      }),
    )

    const events = await collect(provider.stream(request(), ctx))
    expect(events).toEqual([
      { type: "reasoning", text: "先想" },
      { type: "reasoning", text: "再想" },
      { type: "text", text: "回答" },
      { type: "done", finishReason: "stop" },
    ])
  })

  it("DeepSeek：开思考带 enabled + effort，关思考只发 disabled", async () => {
    const on: Record<string, unknown> = {}
    await collect(
      new OpenAICompatibleProvider(() =>
        fakeClient({ onBody: (b) => Object.assign(on, b) }),
      ).stream(
        request({ thinking: { mode: "on", level: "high" } }),
        ctx,
      ),
    )
    expect(on.thinking).toEqual({ type: "enabled" })
    expect(on.reasoning_effort).toBe("high")

    const off: Record<string, unknown> = {}
    await collect(
      new OpenAICompatibleProvider(() =>
        fakeClient({ onBody: (b) => Object.assign(off, b) }),
      ).stream(request({ thinking: { mode: "off" } }), ctx),
    )
    expect(off.thinking).toEqual({ type: "disabled" })
    expect(off.reasoning_effort).toBeUndefined()
  })

  it("Qwen：关思考发 enable_thinking=false，开思考优先发 effort", async () => {
    const qctx = { ...ctx, vendor: "qwen" as const }
    const off: Record<string, unknown> = {}
    await collect(
      new OpenAICompatibleProvider(() =>
        fakeClient({ onBody: (b) => Object.assign(off, b) }),
      ).stream(request({ thinking: { mode: "off" } }), qctx),
    )
    expect(off.enable_thinking).toBe(false)
    expect(off.reasoning_effort).toBeUndefined()

    const on: Record<string, unknown> = {}
    await collect(
      new OpenAICompatibleProvider(() =>
        fakeClient({ onBody: (b) => Object.assign(on, b) }),
      ).stream(
        request({ thinking: { mode: "on", level: "medium" } }),
        qctx,
      ),
    )
    expect(on.enable_thinking).toBeUndefined()
    expect(on.reasoning_effort).toBe("medium")
  })

  it("Gemini 通过 google.thinking_config 请求摘要", async () => {
    const gctx = { ...ctx, vendor: "gemini" as const }
    let body: Record<string, unknown> = {}
    await collect(
      new OpenAICompatibleProvider(() =>
        fakeClient({ onBody: (b) => (body = b) }),
      ).stream(
        request({ thinking: { mode: "on", level: "medium" } }),
        gctx,
      ),
    )
    expect(body.google).toEqual({
      thinking_config: {
        thinking_level: "medium",
        include_thoughts: true,
      },
    })
  })

  it("MiniMax 开思考带 reasoning_split，关思考发 disabled", async () => {
    const mctx = { ...ctx, vendor: "minimax" as const }
    const on: Record<string, unknown> = {}
    await collect(
      new OpenAICompatibleProvider(() =>
        fakeClient({ onBody: (b) => Object.assign(on, b) }),
      ).stream(
        request({ thinking: { mode: "on", level: "high" } }),
        mctx,
      ),
    )
    expect(on.thinking).toEqual({ type: "adaptive" })
    expect(on.reasoning_split).toBe(true)
    expect(on.reasoning_effort).toBe("high")

    const off: Record<string, unknown> = {}
    await collect(
      new OpenAICompatibleProvider(() =>
        fakeClient({ onBody: (b) => Object.assign(off, b) }),
      ).stream(request({ thinking: { mode: "off" } }), mctx),
    )
    expect(off.thinking).toEqual({ type: "disabled" })
    expect(off.reasoning_split).toBeUndefined()
  })

  it("Chat Completions 兼容（custom）即使带 thinking 也不发思考参数", async () => {
    const cctx = { ...ctx, vendor: "custom" as const }
    let body: Record<string, unknown> = {}
    await collect(
      new OpenAICompatibleProvider(() =>
        fakeClient({ onBody: (b) => (body = b) }),
      ).stream(
        request({ thinking: { mode: "on", level: "high" } }),
        cctx,
      ),
    )
    expect(body.thinking).toBeUndefined()
    expect(body.reasoning_effort).toBeUndefined()
    expect(body.google).toBeUndefined()
  })

  it("发送 tools，序列化工具消息，并按 index 合并流式调用", async () => {
    let body: Record<string, unknown> = {}
    const provider = new OpenAICompatibleProvider(() =>
      fakeClient({
        onBody: (b) => (body = b),
        chunks: [
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "call_1",
                      function: {
                        name: "memory_write",
                        arguments: '{"description":',
                      },
                    },
                  ],
                },
              },
            ],
          },
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      function: {
                        arguments: '"偏好","content":"短回复"}',
                      },
                    },
                  ],
                },
              },
            ],
          },
          { choices: [{ delta: {}, finish_reason: "tool_calls" }] },
        ],
      }),
    )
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

    const events = await collect(provider.stream(req, ctx))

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
        content: null,
        tool_calls: [
          {
            id: "call_0",
            type: "function",
            function: { name: "memory_read", arguments: '{"id":1}' },
          },
        ],
      },
      { role: "tool", tool_call_id: "call_0", content: "结果" },
    ])
    expect(events).toEqual([
      {
        type: "tool_call",
        call: {
          id: "call_1",
          name: "memory_write",
          arguments: { description: "偏好", content: "短回复" },
          argumentsText: '{"description":"偏好","content":"短回复"}',
        },
      },
      { type: "done", finishReason: "tool_calls" },
    ])
  })
})

describe("createOpenAIClientFactory", () => {
  it("把注入的 fetch 交给 SDK（装配层据此让请求走系统代理）", () => {
    const fetchImpl = (async () => new Response("{}")) as unknown as FetchLike
    const client = createOpenAIClientFactory(fetchImpl)({
      apiKey: "sk-test",
      baseURL: "https://example.com/v1",
    }) as unknown as { fetch: unknown }
    expect(client.fetch).toBe(fetchImpl)
  })
})
