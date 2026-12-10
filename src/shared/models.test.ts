import { describe, expect, it } from "vitest"

import {
  MODEL_CATALOG,
  anthropicDefaultMaxTokens,
  catalogFor,
  defaultThinkingState,
  findModelSpec,
  thinkingCapabilityFor,
  thinkingRequestFor,
} from "./models"
import { VENDOR_IDS } from "./providers"

describe("模型目录", () => {
  it("目录条目自身合法：窗口 >= 输出上限 > 0，厂商来自预设表", () => {
    for (const spec of MODEL_CATALOG) {
      expect(spec.contextWindow).toBeGreaterThan(0)
      expect(spec.maxOutput).toBeGreaterThan(0)
      expect(spec.contextWindow).toBeGreaterThanOrEqual(spec.maxOutput)
      expect(VENDOR_IDS).toContain(spec.vendor)
    }
  })

  it("除自定义/本机外，每个厂商都有候选型号", () => {
    for (const vendor of VENDOR_IDS) {
      if (vendor === "custom") {
        expect(catalogFor(vendor)).toEqual([])
        continue
      }
      expect(catalogFor(vendor).length).toBeGreaterThan(0)
    }
  })

  it("按 id 精确匹配（忽略大小写与空白）", () => {
    expect(findModelSpec("deepseek-flash")?.id).toBe("deepseek-flash")
    expect(findModelSpec("  GPT-6-ASTRA  ")?.id).toBe("gpt-6-astra")
  })

  it("匹配日期后缀与 Ollama tag", () => {
    expect(findModelSpec("gpt-6-luna-2026-01-01")?.id).toBe("gpt-6-luna")
    expect(findModelSpec("qwen3:7b", "ollama")?.id).toBe("qwen3")
  })

  it("厂商不匹配时不返回", () => {
    expect(findModelSpec("qwen3", "anthropic")).toBeNull()
    expect(findModelSpec("claude-opus-5", "ollama")).toBeNull()
  })

  it("未知模型返回 null（不做 8k 兜底）", () => {
    expect(findModelSpec("my-private-model")).toBeNull()
    expect(findModelSpec("")).toBeNull()
  })

  it("catalogFor 只返回该厂商的条目", () => {
    for (const vendor of VENDOR_IDS) {
      expect(catalogFor(vendor).every((m) => m.vendor === vendor)).toBe(true)
    }
  })

  it("Anthropic 默认输出上限 = 模型输出上限的一半", () => {
    for (const spec of catalogFor("anthropic")) {
      expect(anthropicDefaultMaxTokens(spec.id)).toBe(spec.maxOutput / 2)
    }
  })

  it("未知 Anthropic 型号按最新旗舰（128K 输出上限）算默认值", () => {
    expect(anthropicDefaultMaxTokens("claude-private-preview")).toBe(64_000)
    expect(anthropicDefaultMaxTokens("")).toBe(64_000)
  })
})

describe("思考能力", () => {
  it("两个 OpenAI 厂商共用型号但档位不同（Responses 才有 max）", () => {
    const chat = thinkingCapabilityFor("gpt-6-astra", "openai")
    const responses = thinkingCapabilityFor("gpt-6-astra", "openai-responses")
    expect(chat).toMatchObject({
      mode: "always",
      defaultLevel: "medium",
      levels: ["low", "medium", "high", "xhigh"],
    })
    expect(responses).toMatchObject({
      mode: "always",
      defaultLevel: "medium",
      levels: ["low", "medium", "high", "xhigh", "max"],
    })
  })

  it("目录内按型号，目录外按厂商旗舰，本机/自定义不接入", () => {
    expect(thinkingCapabilityFor("claude-haiku-5-5", "anthropic").mode).toBe(
      "switchable",
    )
    expect(thinkingCapabilityFor("claude-fable-5-1", "anthropic").mode).toBe(
      "always",
    )
    expect(thinkingCapabilityFor("deepseek-private", "deepseek")).toMatchObject({
      mode: "switchable",
      levels: ["low", "high", "max"],
    })
    expect(thinkingCapabilityFor("some-relay-model", "custom")).toEqual({
      mode: "none",
      levels: [],
    })
    expect(thinkingCapabilityFor("my-local-model", "ollama")).toEqual({
      mode: "none",
      levels: [],
    })
  })

  it("默认状态：可关模型为关，常思考模型为厂商默认，固定思考无档位", () => {
    expect(
      defaultThinkingState(
        "p1",
        thinkingCapabilityFor("deepseek-flash", "deepseek"),
      ),
    ).toEqual({ modelId: "p1", enabled: false, level: null })
    expect(
      defaultThinkingState(
        "p1",
        thinkingCapabilityFor("glm-5.3", "glm"),
      ),
    ).toEqual({ modelId: "p1", enabled: true, level: "max" })
    expect(
      defaultThinkingState(
        "p1",
        thinkingCapabilityFor("M2-her", "minimax"),
      ),
    ).toEqual({ modelId: "p1", enabled: true, level: null })
  })

  it("请求三态：聊天关/开，辅助可关=off、常思考=default，无思考=undefined", () => {
    const deepseek = thinkingCapabilityFor("deepseek-flash", "deepseek")
    expect(thinkingRequestFor(null, deepseek, "chat")).toEqual({ mode: "off" })
    expect(
      thinkingRequestFor(
        { modelId: "p1", enabled: true, level: "max" },
        deepseek,
        "chat",
      ),
    ).toEqual({ mode: "on", level: "max" })
    expect(thinkingRequestFor(null, deepseek, "aux")).toEqual({ mode: "off" })

    const glm = thinkingCapabilityFor("glm-5.3", "glm")
    expect(thinkingRequestFor(null, glm, "chat")).toEqual({
      mode: "on",
      level: "max",
    })
    expect(thinkingRequestFor(null, glm, "aux")).toEqual({ mode: "default" })

    const custom = thinkingCapabilityFor("anything", "custom")
    expect(thinkingRequestFor(null, custom, "chat")).toBeUndefined()
  })
})
