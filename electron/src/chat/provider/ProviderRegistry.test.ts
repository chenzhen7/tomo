import { describe, expect, it } from "vitest"

import { openDatabase } from "../../database/db"
import { SettingsRepository } from "../../database/repository/SettingsRepository"
import { ProviderError } from "./errors"
import {
  ProviderRegistry,
  type ProviderAdapterOverrides,
  type ProviderStreamRequest,
} from "./ProviderRegistry"
import type {
  ChatProviderAdapter,
  ChatStreamEvent,
  ProviderContext,
  ProviderProbeResult,
} from "./types"

function setup(overrides: ProviderAdapterOverrides = {}) {
  const settings = new SettingsRepository(openDatabase(":memory:"))
  settings.setModels([
    {
      id: "p1",
      vendor: "ollama",
      label: "本机",
      model: "qwen3:7b",
      baseURL: "http://localhost:11434",
      maxTokens: 1024,
      contextWindow: 8192,
    },
    {
      id: "a1",
      vendor: "anthropic",
      label: "Anthropic",
      model: "claude-opus-5",
      baseURL: "https://api.anthropic.com",
      maxTokens: 1024,
      contextWindow: 1_000_000,
    },
  ])
  return { settings, registry: new ProviderRegistry(settings, overrides) }
}

function request(overrides: Partial<ProviderStreamRequest> = {}): ProviderStreamRequest {
  return {
    model: "qwen2.5:7b",
    system: "你是 tomo",
    messages: [{ role: "user", content: "你好" }],
    maxTokens: 1024,
    contextWindow: 8192,
    temperature: 0.7,
    signal: new AbortController().signal,
    ...overrides,
  }
}

async function collect<T>(iterable: AsyncIterable<T>): Promise<T[]> {
  const events: T[] = []
  for await (const event of iterable) events.push(event)
  return events
}

function fakeAdapter(
  attempts: Array<{ events?: ChatStreamEvent[]; error?: unknown }>,
  probe: (ctx: ProviderContext) => Promise<ProviderProbeResult> = async () => ({
    models: [],
  }),
): ChatProviderAdapter & { calls: number } {
  let call = 0
  return {
    get calls() {
      return call
    },
    async *stream() {
      const attempt = attempts[call] ?? { events: [] }
      call++
      for (const event of attempt.events ?? []) yield event
      if (attempt.error) throw attempt.error
    },
    probe,
  }
}

describe("ProviderRegistry.stream", () => {
  it("首字前遇到网络错误重试一次，并丢弃上次的 usage", async () => {
    const adapter = fakeAdapter([
      {
        events: [{ type: "usage", usage: { inputTokens: 1 } }],
        error: new ProviderError("network", "断了"),
      },
      {
        events: [
          { type: "text", text: "你好" },
          { type: "usage", usage: { inputTokens: 2 } },
          { type: "done", finishReason: "stop" },
        ],
      },
    ])
    const { registry } = setup({ ollama: adapter })

    const events = await collect(registry.stream("p1", request()))

    expect(adapter.calls).toBe(2)
    expect(events).toEqual([
      { type: "text", text: "你好" },
      { type: "usage", usage: { inputTokens: 2 } },
      { type: "done", finishReason: "stop" },
    ])
  })

  it("首字之后不再重试（避免重复输出），错误作为终态事件", async () => {
    const adapter = fakeAdapter([
      {
        events: [{ type: "text", text: "前半" }],
        error: new ProviderError("rate_limit", "限流"),
      },
    ])
    const { registry } = setup({ ollama: adapter })

    const events = await collect(registry.stream("p1", request()))

    expect(adapter.calls).toBe(1)
    expect(events).toEqual([
      { type: "text", text: "前半" },
      { type: "error", code: "rate_limit", message: "限流" },
    ])
  })

  it("认证失败不重试", async () => {
    const adapter = fakeAdapter([{ error: new ProviderError("auth", "没有 Key") }])
    const { registry } = setup({ ollama: adapter })

    const events = await collect(registry.stream("p1", request()))

    expect(adapter.calls).toBe(1)
    expect(events).toEqual([{ type: "error", code: "auth", message: "没有 Key" }])
  })

  it("anthropic 没有 Key 时不调用适配器", async () => {
    const adapter = fakeAdapter([{ events: [] }])
    const { registry } = setup({ anthropic: adapter })

    const events = await collect(registry.stream("a1", request()))

    expect(adapter.calls).toBe(0)
    expect(events).toEqual([
      { type: "error", code: "auth", message: "未配置 API Key" },
    ])
  })

  it("适配器正常结束但没发 done 时补一个 done", async () => {
    const adapter = fakeAdapter([{ events: [{ type: "text", text: "嗯" }] }])
    const { registry } = setup({ ollama: adapter })

    const events = await collect(registry.stream("p1", request()))

    expect(events).toEqual([
      { type: "text", text: "嗯" },
      { type: "done" },
    ])
  })

  it("未知模型条目直接报错事件", async () => {
    const { registry } = setup()
    const events = await collect(registry.stream("missing", request()))
    expect(events[0]).toMatchObject({ type: "error", code: "bad_request" })
  })

  it("纯工具调用流在 done 前成组放行", async () => {
    const call = {
      id: "call_1",
      name: "memory_write",
      arguments: { description: "偏好", content: "短" },
      argumentsText: '{"description":"偏好","content":"短"}',
    }
    const adapter = fakeAdapter([
      {
        events: [
          { type: "tool_call", call },
          { type: "done", finishReason: "tool_calls" },
        ],
      },
    ])
    const { registry } = setup({ ollama: adapter })

    const events = await collect(registry.stream("p1", request()))

    expect(events).toEqual([
      { type: "tool_call", call },
      { type: "done", finishReason: "tool_calls" },
    ])
  })

  it("首字前失败重试时丢弃上一轮的工具调用，不执行半截调用", async () => {
    const call = {
      id: "call_1",
      name: "memory_write",
      arguments: {},
      argumentsText: "{}",
    }
    const adapter = fakeAdapter([
      {
        events: [{ type: "tool_call", call }],
        error: new ProviderError("network", "断了"),
      },
      {
        events: [
          { type: "text", text: "好了" },
          { type: "done", finishReason: "stop" },
        ],
      },
    ])
    const { registry } = setup({ ollama: adapter })

    const events = await collect(registry.stream("p1", request()))

    expect(adapter.calls).toBe(2)
    expect(events).toEqual([
      { type: "text", text: "好了" },
      { type: "done", finishReason: "stop" },
    ])
  })
})

describe("ProviderRegistry.test", () => {
  it("成功时返回延迟与模型列表", async () => {
    const adapter = fakeAdapter([], async () => ({
      models: ["qwen2.5:7b"],
      warning: "提示",
    }))
    const { registry } = setup({ ollama: adapter })

    const result = await registry.test({
      id: "p1",
      vendor: "ollama",
      model: "qwen3:7b",
    })

    expect(result).toMatchObject({
      ok: true,
      models: ["qwen2.5:7b"],
      warning: "提示",
    })
  })

  it("失败时归一错误码，并抹掉 API Key", async () => {
    const adapter = fakeAdapter([], async () => {
      throw new ProviderError("auth", "bad sk-secret")
    })
    const { registry } = setup({ ollama: adapter })

    const result = await registry.test({
      id: "p1",
      vendor: "ollama",
      model: "qwen3:7b",
      apiKey: "sk-secret",
    })

    expect(result).toMatchObject({
      ok: false,
      code: "auth",
      message: "bad [redacted]",
    })
  })

  it("未保存的 Provider（空 id）也能测试连接", async () => {
    const adapter = fakeAdapter([], async () => ({ models: ["a"] }))
    const { registry } = setup({ ollama: adapter })

    const result = await registry.test({
      vendor: "ollama",
      baseURL: "",
      model: "qwen3:7b",
    })

    expect(result).toMatchObject({ ok: true, models: ["a"] })
  })

  it("anthropic 未填 Key 时不发请求", async () => {
    const adapter = fakeAdapter([], async () => {
      throw new Error("不应该被调用")
    })
    const { registry } = setup({ anthropic: adapter })

    const result = await registry.test({
      id: "a1",
      vendor: "anthropic",
      model: "claude-opus-5",
    })

    expect(result).toMatchObject({ ok: false, code: "auth", message: "未配置 API Key" })
  })

  it("自定义厂商没填接口地址时直接报错", async () => {
    const { registry } = setup()
    const result = await registry.test({ vendor: "custom", model: "my-model" })
    expect(result).toMatchObject({ ok: false, code: "bad_request" })
  })
})
