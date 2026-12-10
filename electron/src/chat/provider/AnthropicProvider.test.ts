import { describe, expect, it } from "vitest"

import { findModelSpec } from "../../../../src/shared/models"
import type { ChatRequest, FetchLike } from "./types"
import {
  AnthropicProvider,
  createAnthropicClientFactory,
  type AnthropicClientLike,
} from "./AnthropicProvider"

function request(overrides: Partial<ChatRequest> = {}): ChatRequest {
  return {
    model: "claude-sonnet-4-6",
    spec: findModelSpec("claude-sonnet-4-6", "anthropic"),
    system: "你是 tomo",
    messages: [{ role: "user", content: "你好" }],
    maxTokens: 2048,
    contextWindow: 1_000_000,
    temperature: 0.8,
    signal: new AbortController().signal,
    ...overrides,
  }
}

const ctx = {
  config: {
    id: "p1",
    kind: "anthropic" as const,
    label: "Anthropic",
    baseURL: "",
  },
  vendor: "anthropic" as const,
  apiKey: "sk-ant-secret",
}

async function collect<T>(iterable: AsyncIterable<T>): Promise<T[]> {
  const events: T[] = []
  for await (const event of iterable) events.push(event)
  return events
}

function fakeClient(options: {
  events?: Array<Record<string, unknown>>
  streamError?: unknown
  params?: (params: Record<string, unknown>) => void
  models?: string[]
  listError?: unknown
}): AnthropicClientLike {
  return {
    messages: {
      stream(params) {
        options.params?.(params)
        if (options.streamError) throw options.streamError
        return (async function* () {
          for (const event of options.events ?? []) yield event
        })() as never
      },
    },
    models: {
      async list() {
        if (options.listError) throw options.listError
        return { data: (options.models ?? []).map((id) => ({ id })) }
      },
    },
  } as AnthropicClientLike
}

describe("AnthropicProvider", () => {
  it("system 带 cache_control，不发 temperature，usage 含缓存读写", async () => {
    let params: Record<string, unknown> = {}
    const provider = new AnthropicProvider(() =>
      fakeClient({
        params: (p) => (params = p),
        events: [
          {
            type: "message_start",
            message: {
              usage: {
                input_tokens: 10,
                output_tokens: 1,
                cache_read_input_tokens: 3,
                cache_creation_input_tokens: 2,
              },
            },
          },
          {
            type: "content_block_delta",
            delta: { type: "text_delta", text: "你" },
          },
          {
            type: "message_delta",
            usage: { output_tokens: 5 },
            delta: { stop_reason: "end_turn" },
          },
        ],
      }),
    )

    const events = await collect(provider.stream(request(), ctx))

    expect(params.max_tokens).toBe(2048)
    expect(params.temperature).toBeUndefined()
    expect(params.system).toEqual([
      {
        type: "text",
        text: "你是 tomo",
        cache_control: { type: "ephemeral" },
      },
    ])
    expect(events).toEqual([
      { type: "text", text: "你" },
      {
        type: "usage",
        usage: {
          inputTokens: 15,
          outputTokens: 5,
          cacheReadTokens: 3,
          cacheWriteTokens: 2,
        },
      },
      { type: "done", finishReason: "end_turn" },
    ])
  })

  it("未设输出上限时用「上限的一半」兜底（Anthropic 的 max_tokens 必填）", async () => {
    let params: Record<string, unknown> = {}
    const provider = new AnthropicProvider(() =>
      fakeClient({ params: (p) => (params = p) }),
    )

    await collect(
      provider.stream(
        request({
          model: "claude-sonnet-5-5",
          spec: findModelSpec("claude-sonnet-5-5", "anthropic"),
          maxTokens: undefined,
        }),
        ctx,
      ),
    )

    expect(params.max_tokens).toBe(64_000)
  })

  it("未知型号按最新旗舰的输出上限算默认值", async () => {
    let params: Record<string, unknown> = {}
    const provider = new AnthropicProvider(() =>
      fakeClient({ params: (p) => (params = p) }),
    )

    await collect(
      provider.stream(
        request({ model: "claude-private-preview", spec: null, maxTokens: undefined }),
        ctx,
      ),
    )

    expect(params.max_tokens).toBe(64_000)
  })

  it("历史末条 cacheBreakpoint 转成 content block 的 cache_control，其余消息保持字符串", async () => {
    let params: Record<string, unknown> = {}
    const provider = new AnthropicProvider(() =>
      fakeClient({
        params: (p) => (params = p),
        events: [{ type: "message_delta", delta: { stop_reason: "end_turn" } }],
      }),
    )

    await collect(
      provider.stream(
        request({
          messages: [
            { role: "user", content: "上一轮", cacheBreakpoint: true },
            { role: "assistant", content: "回答" },
            { role: "user", content: "这一轮" },
          ],
        }),
        ctx,
      ),
    )

    expect(params.messages).toEqual([
      {
        role: "user",
        content: [
          {
            type: "text",
            text: "上一轮",
            cache_control: { type: "ephemeral" },
          },
        ],
      },
      { role: "assistant", content: "回答" },
      { role: "user", content: "这一轮" },
    ])
  })

  it("thinking_delta 产出 reasoning 事件，正文仍然只收 text_delta", async () => {
    const provider = new AnthropicProvider(() =>
      fakeClient({
        events: [
          {
            type: "content_block_delta",
            delta: { type: "thinking_delta", thinking: "内部思考" },
          },
          {
            type: "content_block_delta",
            delta: { type: "text_delta", text: "回答" },
          },
        ],
      }),
    )
    const events = await collect(provider.stream(request(), ctx))
    expect(events).toEqual([
      { type: "reasoning", text: "内部思考" },
      { type: "text", text: "回答" },
      { type: "done", finishReason: undefined },
    ])
  })

  it("开思考发 adaptive + summarized + effort；关思考只发 disabled", async () => {
    let params: Record<string, unknown> = {}
    await collect(
      new AnthropicProvider(() =>
        fakeClient({ params: (p) => (params = p) }),
      ).stream(
        request({ thinking: { mode: "on", level: "high" } }),
        ctx,
      ),
    )
    expect(params.thinking).toEqual({
      type: "adaptive",
      display: "summarized",
    })
    expect(params.output_config).toEqual({ effort: "high" })

    let offParams: Record<string, unknown> = {}
    await collect(
      new AnthropicProvider(() =>
        fakeClient({ params: (p) => (offParams = p) }),
      ).stream(request({ thinking: { mode: "off" } }), ctx),
    )
    expect(offParams.thinking).toEqual({ type: "disabled" })
    expect(offParams.output_config).toBeUndefined()
  })

  it("401 归一为 auth，并抹掉错误里的 Key", async () => {
    const provider = new AnthropicProvider(() =>
      fakeClient({
        streamError: Object.assign(new Error("invalid key sk-ant-secret"), {
          status: 401,
        }),
      }),
    )
    await expect(collect(provider.stream(request(), ctx))).rejects.toMatchObject({
      code: "auth",
      message: "invalid key [redacted]",
    })
  })

  it("probe 返回模型列表", async () => {
    const provider = new AnthropicProvider(() =>
      fakeClient({ models: ["claude-opus-5", "claude-haiku-4-5"] }),
    )
    await expect(
      provider.probe(ctx, new AbortController().signal),
    ).resolves.toEqual({
      models: ["claude-haiku-4-5", "claude-opus-5"],
    })
  })

  it("发送 tools，工具结果合并成一条 user，解析分片 tool_use", async () => {
    let params: Record<string, unknown> = {}
    const provider = new AnthropicProvider(() =>
      fakeClient({
        params: (p) => (params = p),
        events: [
          {
            type: "message_start",
            message: { usage: { input_tokens: 1 } },
          },
          {
            type: "content_block_start",
            index: 0,
            content_block: {
              type: "tool_use",
              id: "call_1",
              name: "memory_write",
              input: {},
            },
          },
          {
            type: "content_block_delta",
            index: 0,
            delta: {
              type: "input_json_delta",
              partial_json: '{"description":"偏好"',
            },
          },
          {
            type: "content_block_delta",
            index: 0,
            delta: {
              type: "input_json_delta",
              partial_json: ',"content":"短"}',
            },
          },
          {
            type: "message_delta",
            usage: { output_tokens: 2 },
            delta: { stop_reason: "tool_use" },
          },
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
          content: "看看",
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
        { role: "tool", toolCallId: "call_0", content: "结果2" },
      ],
    })

    const events = await collect(provider.stream(req, ctx))

    expect(params.tools).toEqual([
      {
        name: "memory_write",
        description: "写记忆",
        input_schema: { type: "object" },
      },
    ])
    expect(params.messages).toEqual([
      {
        role: "assistant",
        content: [
          { type: "text", text: "看看" },
          {
            type: "tool_use",
            id: "call_0",
            name: "memory_read",
            input: { id: 1 },
          },
        ],
      },
      {
        role: "user",
        content: [
          { type: "tool_result", tool_use_id: "call_0", content: "结果" },
          { type: "tool_result", tool_use_id: "call_0", content: "结果2" },
        ],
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
        usage: { inputTokens: 1, outputTokens: 2 },
      },
      { type: "done", finishReason: "tool_use" },
    ])
  })
})

describe("createAnthropicClientFactory", () => {
  it("把注入的 fetch 交给 SDK（装配层据此让请求走系统代理）", () => {
    const fetchImpl = (async () => new Response("{}")) as unknown as FetchLike
    const client = createAnthropicClientFactory(fetchImpl)({
      apiKey: "sk-test",
      baseURL: "https://example.com",
    }) as unknown as { fetch: unknown }
    expect(client.fetch).toBe(fetchImpl)
  })
})
