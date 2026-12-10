import { describe, expect, it } from "vitest"

import { openDatabase } from "../database/db"
import { SettingsRepository } from "../database/repository/SettingsRepository"
import { ModelSettingsService } from "./ModelSettingsService"
import { ProviderRegistry } from "./provider/ProviderRegistry"

function setup() {
  const settings = new SettingsRepository(openDatabase(":memory:"))
  const service = new ModelSettingsService(settings, new ProviderRegistry(settings))
  return { settings, service }
}

const deepseek = {
  vendor: "deepseek" as const,
  model: "deepseek-flash",
  apiKey: "sk-test",
}

describe("ModelSettingsService · 模型条目", () => {
  it("新建补默认名称与预设地址，视图只回 hasKey", () => {
    const { service } = setup()
    const view = service.saveModel({ ...deepseek })

    expect(view.models).toHaveLength(1)
    expect(view.models[0].label).toBe("DeepSeek · DeepSeek Flash")
    expect(view.models[0].baseURL).toBe("https://api.deepseek.com/v1")
    expect(view.models[0].hasKey).toBe(true)
    expect("apiKey" in view.models[0]).toBe(false)
    expect(JSON.stringify(view)).not.toContain("sk-test")
  })

  it("更新时省略 apiKey 保持原 Key；null 清除", () => {
    const { service } = setup()
    const created = service.saveModel({ ...deepseek })
    const id = created.models[0].id

    const kept = service.saveModel({
      vendor: "deepseek",
      model: "deepseek-flash",
      id,
      label: "改名",
    })
    expect(kept.models[0].label).toBe("改名")
    expect(kept.models[0].hasKey).toBe(true)

    const ollama = service.saveModel({
      vendor: "ollama",
      model: "qwen3",
      apiKey: "local-key",
    })
    const ollamaId = ollama.models[1].id
    const cleared = service.saveModel({
      vendor: "ollama",
      model: "qwen3",
      id: ollamaId,
      apiKey: null,
    })
    expect(cleared.models[1].hasKey).toBe(false)
  })

  it("必填 Key 的厂商缺 Key 时拒绝", () => {
    const { service } = setup()
    expect(() =>
      service.saveModel({ vendor: "deepseek", model: "deepseek-flash" }),
    ).toThrow("请填写 API Key")
  })

  it("非法厂商 / 空模型 / 非法地址 / 自定义缺地址被拒绝", () => {
    const { service } = setup()
    expect(() =>
      service.saveModel({ ...deepseek, vendor: "nope" as never }),
    ).toThrow("未知的厂商")
    expect(() => service.saveModel({ ...deepseek, model: "  " })).toThrow(
      "请填写模型 ID",
    )
    expect(() =>
      service.saveModel({ ...deepseek, baseURL: "file:///c:/keys" }),
    ).toThrow("接口地址只支持 http 或 https")
    expect(() =>
      service.saveModel({
        vendor: "custom",
        model: "my-model",
        contextWindow: 8192,
      }),
    ).toThrow("请填写接口地址")
  })

  it("已知模型自动补上下文窗口；输出上限不填就不存", () => {
    const { service } = setup()
    const known = service.saveModel({ ...deepseek })
    expect(known.models[0].contextWindow).toBe(1_048_576)
    expect(known.models[0].maxTokens).toBeUndefined()

    expect(() =>
      service.saveModel({
        vendor: "deepseek",
        model: "my-private-model",
        apiKey: "sk-test",
      }),
    ).toThrow("必须填写上下文窗口")

    const custom = service.saveModel({
      vendor: "deepseek",
      model: "my-private-model",
      apiKey: "sk-test",
      contextWindow: 16_384,
    })
    expect(custom.models[1].contextWindow).toBe(16_384)
  })

  it("不支持温度的模型拒绝保存温度", () => {
    const { service } = setup()
    expect(() =>
      service.saveModel({
        vendor: "openai",
        model: "gpt-6-astra",
        apiKey: "sk-test",
        temperature: 0.5,
      }),
    ).toThrow("不支持温度")
  })

  it("最大回复不能超过目录上限或上下文窗口", () => {
    const { service } = setup()
    expect(() =>
      service.saveModel({ ...deepseek, maxTokens: 400_000 }),
    ).toThrow("单次回复上限")
    expect(() =>
      service.saveModel({
        vendor: "deepseek",
        model: "my-private-model",
        apiKey: "sk-test",
        contextWindow: 2_000,
        maxTokens: 3_000,
      }),
    ).toThrow("不能超过上下文窗口")
  })

  it("第一个模型自动成为聊天模型，后续添加不自动切换", () => {
    const { service } = setup()
    const first = service.saveModel({ ...deepseek })
    const firstId = first.models[0].id
    expect(first.chatModelId).toBe(firstId)

    const second = service.saveModel({ vendor: "ollama", model: "qwen3" })
    expect(second.models).toHaveLength(2)
    expect(second.chatModelId).toBe(firstId)
  })

  it("useModel 切换当前模型；不存在的条目拒绝", () => {
    const { service } = setup()
    const view = service.saveModel({ ...deepseek })
    const id = view.models[0].id
    const ollama = service.saveModel({ vendor: "ollama", model: "qwen3" })
    const ollamaId = ollama.models[1].id

    expect(service.useModel(ollamaId).chatModelId).toBe(ollamaId)
    expect(service.useModel(id).chatModelId).toBe(id)
    expect(() => service.useModel("missing")).toThrow("模型不存在")
  })

  it("删除模型清 Key 与引用它的指针", () => {
    const { settings, service } = setup()
    const created = service.saveModel({ ...deepseek })
    const id = created.models[0].id
    const ollama = service.saveModel({ vendor: "ollama", model: "qwen3" })
    const ollamaId = ollama.models[1].id
    service.setSummaryModel(ollamaId)
    service.setEmotionModel(ollamaId)

    const next = service.deleteModel(id)

    expect(next.models).toHaveLength(1)
    expect(next.chatModelId).toBeNull()
    expect(next.summaryModelId).toBe(ollamaId)
    expect(next.emotionModelId).toBe(ollamaId)
    expect(settings.getModelKey(id)).toBeNull()

    const last = service.deleteModel(ollamaId)
    expect(last.models).toEqual([])
    expect(last.summaryModelId).toBeNull()
    expect(last.emotionModelId).toBeNull()
  })

  it("情绪模型独立配置优先，否则跟随聊天模型；不存在的条目拒绝", () => {
    const { service } = setup()
    expect(service.resolveEmotionModelConfig(16)).toBeNull()

    const chat = service.saveModel({ ...deepseek })
    const chatId = chat.models[0].id
    expect(service.resolveEmotionModelConfig(16)?.providerId).toBe(chatId)

    const ollama = service.saveModel({ vendor: "ollama", model: "qwen3" })
    const ollamaId = ollama.models[1].id
    expect(service.setEmotionModel(ollamaId).emotionModelId).toBe(ollamaId)
    expect(service.resolveEmotionModelConfig(16)?.providerId).toBe(ollamaId)
    expect(() => service.setEmotionModel("missing")).toThrow("模型不存在")

    expect(service.setEmotionModel(null).emotionModelId).toBeNull()
    expect(service.resolveEmotionModelConfig(16)?.providerId).toBe(chatId)
  })
})

describe("ModelSettingsService · 解析", () => {
  it("resolveChatModel 未配置时报错，配置后返回条目参数", () => {
    const { service } = setup()
    expect(() => service.resolveChatModel()).toThrow("尚未配置聊天模型")

    const view = service.saveModel({
      ...deepseek,
      temperature: 0.7,
    })
    expect(service.resolveChatModel()).toEqual({
      providerId: view.models[0].id,
      vendor: "deepseek",
      model: "deepseek-flash",
      temperature: 0.7,
      contextWindow: 1_048_576,
    })
  })

  it("Anthropic 条目没设输出上限时按默认值（上限的一半）解析", () => {
    const { service } = setup()
    service.saveModel({
      vendor: "anthropic",
      model: "claude-opus-5-5",
      apiKey: "sk-ant",
    })

    expect(service.resolveChatModel().maxTokens).toBe(64_000)
  })

  it("摘要模型独立配置优先，否则跟随聊天模型；都没有返回 null", () => {
    const { service } = setup()
    expect(service.resolveSummaryModelConfig(800)).toBeNull()

    const chat = service.saveModel({ ...deepseek })
    const chatId = chat.models[0].id
    expect(service.resolveSummaryModelConfig(800)?.providerId).toBe(chatId)

    const ollama = service.saveModel({ vendor: "ollama", model: "qwen3" })
    const ollamaId = ollama.models[1].id
    service.setSummaryModel(ollamaId)
    expect(service.resolveSummaryModelConfig(800)).toMatchObject({
      providerId: ollamaId,
      maxTokens: 800,
      contextWindow: 8192,
    })

    service.setSummaryModel(null)
    expect(service.resolveSummaryModelConfig(800)?.providerId).toBe(chatId)
  })

  it("testModel 拒绝形状不完整的输入", () => {
    const { service } = setup()
    expect(() => service.testModel({} as never)).toThrow("模型配置不完整")
  })

  it("切换聊天模型重置全局思考，删除当前模型清空思考状态", () => {
    const { settings, service } = setup()
    const deepseekView = service.saveModel({ ...deepseek })
    const deepseekId = deepseekView.models[0].id
    expect(settings.getThinkingState()).toEqual({
      modelId: deepseekId,
      enabled: false,
      level: null,
    })

    settings.setThinkingState({
      modelId: deepseekId,
      enabled: true,
      level: "max",
    })
    const glmView = service.saveModel({
      vendor: "glm",
      model: "glm-5.3",
      apiKey: "sk-test",
    })
    const glmId = glmView.models.find((m) => m.model === "glm-5.3")?.id
    if (!glmId) throw new Error("缺少 GLM 条目")

    service.useModel(glmId)
    expect(settings.getThinkingState()).toEqual({
      modelId: glmId,
      enabled: true,
      level: "max",
    })

    service.useModel(deepseekId)
    expect(settings.getThinkingState()).toEqual({
      modelId: deepseekId,
      enabled: false,
      level: null,
    })

    service.deleteModel(deepseekId)
    expect(settings.getThinkingState()).toBeNull()
  })
})

describe("ModelSettingsService · 事件语音模型", () => {
  it("eventModelId 默认 null，设置与清除往返", () => {
    const { service } = setup()
    const view = service.saveModel({ ...deepseek })
    const id = view.models[0].id
    expect(view.eventModelId).toBeNull()
    expect(service.setEventModel(id).eventModelId).toBe(id)
    expect(service.setEventModel(null).eventModelId).toBeNull()
  })

  it("未单独配置时 resolveEventModel 跟随聊天模型，且不携带 maxTokens", () => {
    const { service } = setup()
    const view = service.saveModel({ ...deepseek })
    const id = view.models[0].id
    const resolved = service.resolveEventModel()
    expect(resolved?.config.providerId).toBe(id)
    expect(resolved?.label).toBe("DeepSeek · DeepSeek Flash")
    expect("maxTokens" in (resolved?.config ?? {})).toBe(false)
  })

  it("没有聊天模型时 resolveEventModel 返回 null", () => {
    const { service } = setup()
    expect(service.resolveEventModel()).toBeNull()
  })

  it("删除被引用的模型会清空 eventModelId", () => {
    const { service } = setup()
    const view = service.saveModel({ ...deepseek })
    const id = view.models[0].id
    service.setEventModel(id)
    expect(service.deleteModel(id).eventModelId).toBeNull()
  })
})
