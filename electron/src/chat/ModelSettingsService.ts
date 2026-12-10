/**
 * 模型条目的业务校验与读写。
 *
 * 渲染进程能改的只有「配置」；API Key 经这里落库后**永不回传**（视图里只有 hasKey）。
 * 校验失败一律抛错（IPC 把 message 交给设置页 toast），不静默修正。
 */

import { randomUUID } from "node:crypto"

import {
  anthropicDefaultMaxTokens,
  defaultThinkingState,
  findModelSpec,
  thinkingCapabilityFor,
} from "../../../src/shared/models"
import {
  isModelTestInput,
  isVendorId,
  VENDOR_PRESETS,
  type ChatModelConfig,
  type ModelEntry,
  type ModelSettingsView,
  type ModelTestInput,
  type ProviderTestResult,
  type SaveModelInput,
} from "../../../src/shared/providers"
import type { SettingsRepository } from "../database/repository/SettingsRepository"
import type { ProviderRegistry } from "./provider/ProviderRegistry"

const MIN_CONTEXT_WINDOW = 1024
const MAX_CONTEXT_WINDOW = 10_000_000
const MAX_LABEL_LENGTH = 60
const MAX_MODEL_ID_LENGTH = 120

export class ModelSettingsService {
  private readonly settings: SettingsRepository
  private readonly providers: ProviderRegistry

  constructor(settings: SettingsRepository, providers: ProviderRegistry) {
    this.settings = settings
    this.providers = providers
  }

  /** 连接测试：不落库，不缓存结果 */
  testModel(input: ModelTestInput): Promise<ProviderTestResult> {
    if (!isModelTestInput(input)) throw new Error("模型配置不完整")
    return this.providers.test(input)
  }

  view(): ModelSettingsView {
    return {
      models: this.settings.getModels().map((model) => ({
        ...model,
        hasKey: this.settings.getModelKey(model.id) !== null,
      })),
      chatModelId: this.settings.getChatModelId(),
      summaryModelId: this.settings.getSummaryModelId(),
      emotionModelId: this.settings.getEmotionModelId(),
      eventModelId: this.settings.getEventModelId(),
    }
  }

  /**
   * 新建或更新模型条目。
   * 第一个添加的模型自动成为当前聊天模型——否则用户保存完还得再点一次「使用」。
   */
  saveModel(input: SaveModelInput): ModelSettingsView {
    if (!isVendorId(input.vendor)) throw new Error("未知的厂商")
    const vendor = VENDOR_PRESETS[input.vendor]
    const model = input.model.trim()
    if (!model) throw new Error("请填写模型 ID")
    if (model.length > MAX_MODEL_ID_LENGTH) {
      throw new Error(`模型 ID 不能超过 ${MAX_MODEL_ID_LENGTH} 个字符`)
    }

    const models = this.settings.getModels()
    const id = input.id?.trim() || randomUUID()
    const index = input.id ? models.findIndex((m) => m.id === id) : -1
    if (input.id && index < 0) throw new Error("模型不存在")
    const existing = index >= 0 ? models[index] : null

    const spec = findModelSpec(model, input.vendor)
    const contextWindow =
      input.contextWindow !== undefined
        ? validateContextWindow(input.contextWindow)
        : (spec?.contextWindow ?? null)
    if (contextWindow === null) {
      throw new Error("未知模型必须填写上下文窗口")
    }

    // 不填就不发：让模型用自己的默认输出长度，只在用户显式指定时才校验上限
    const maxTokens = input.maxTokens
    if (maxTokens !== undefined) {
      if (!Number.isInteger(maxTokens) || maxTokens < 1) {
        throw new Error("最大回复 token 必须是正整数")
      }
      if (maxTokens > contextWindow) {
        throw new Error(`最大回复 token 不能超过上下文窗口（${contextWindow}）`)
      }
      if (spec && maxTokens > spec.maxOutput) {
        throw new Error(`「${spec.label}」单次回复上限为 ${spec.maxOutput} token`)
      }
    }

    const temperature = input.temperature
    if (temperature !== undefined) {
      if (!Number.isFinite(temperature) || temperature < 0 || temperature > 2) {
        throw new Error("温度必须在 0 到 2 之间")
      }
      if (spec && !spec.supportsTemperature) {
        throw new Error(`「${spec.label}」不支持温度参数`)
      }
    }

    const baseURL = normalizeBaseURL(input.baseURL ?? vendor.baseURL, input.vendor)
    const label = this.labelOf(input.label, vendor.label, spec?.label, model)
    const keyToWrite =
      input.apiKey === undefined ? undefined : input.apiKey?.trim() || null

    const keyAfter =
      keyToWrite === undefined
        ? existing
          ? this.settings.getModelKey(id)
          : null
        : keyToWrite
    if (vendor.keyRequired && !keyAfter) throw new Error("请填写 API Key")

    const entry: ModelEntry = {
      id,
      vendor: input.vendor,
      label,
      model,
      baseURL,
      contextWindow,
      ...(maxTokens !== undefined ? { maxTokens } : {}),
      ...(temperature !== undefined ? { temperature } : {}),
    }

    if (index >= 0) models[index] = entry
    else models.push(entry)
    this.settings.setModels(models)
    if (keyToWrite !== undefined) this.settings.setModelKey(id, keyToWrite)
    // 只对新添加的条目自动启用；编辑已有条目不该改变用户当前选择
    if (index < 0 && this.settings.getChatModelId() === null) {
      this.settings.setChatModelId(id)
      this.resetThinking(entry)
    } else if (
      index >= 0 &&
      this.settings.getChatModelId() === id &&
      existing !== null &&
      (existing.model !== entry.model || existing.vendor !== entry.vendor)
    ) {
      // 编辑当前聊天模型的型号/厂商：思考状态回到新模型默认；只改名字/Key 不重置
      this.resetThinking(entry)
    }

    return this.view()
  }

  /**
   * 删除模型时**连带清空引用它的指针**：留着指向不存在条目的配置，
   * 下一轮聊天才报错，比现在就说清楚更难排查。调用方据返回视图提示哪些被清空了。
   */
  deleteModel(id: string): ModelSettingsView {
    const models = this.settings.getModels()
    const next = models.filter((m) => m.id !== id)
    if (next.length === models.length) throw new Error("模型不存在")
    this.settings.setModels(next)
    this.settings.setModelKey(id, null)

    if (this.settings.getChatModelId() === id) {
      this.settings.setChatModelId(null)
      this.settings.setThinkingState(null)
    }
    if (this.settings.getSummaryModelId() === id) {
      this.settings.setSummaryModelId(null)
    }
    if (this.settings.getEmotionModelId() === id) {
      this.settings.setEmotionModelId(null)
    }
    if (this.settings.getEventModelId() === id) {
      this.settings.setEventModelId(null)
    }
    return this.view()
  }

  /** 设为当前聊天模型（设置页「使用」与聊天窗口选择器共用） */
  useModel(id: string): ModelSettingsView {
    const entry = this.entryOf(id)
    const previous = this.settings.getChatModelId()
    this.settings.setChatModelId(id)
    // 思考是全局状态：真正换了模型才回到新模型默认（可关=关，常思考=厂商档）
    if (previous !== id) this.resetThinking(entry)
    return this.view()
  }

  private resetThinking(entry: ModelEntry) {
    const capability = thinkingCapabilityFor(entry.model, entry.vendor)
    this.settings.setThinkingState(
      capability.mode === "none"
        ? null
        : defaultThinkingState(entry.id, capability),
    )
  }

  /** 摘要模型；null = 跟随聊天模型 */
  setSummaryModel(id: string | null): ModelSettingsView {
    if (id !== null) this.entryOf(id)
    this.settings.setSummaryModelId(id)
    return this.view()
  }

  /** 情绪分类模型；null = 跟随聊天模型 */
  setEmotionModel(id: string | null): ModelSettingsView {
    if (id !== null) this.entryOf(id)
    this.settings.setEmotionModelId(id)
    return this.view()
  }

  /** 聊天前取配置；未配置必须报错（聊天页据此引导去设置） */
  resolveChatModel(): ChatModelConfig {
    const id = this.settings.getChatModelId()
    const entry = id === null ? null : this.findEntry(id)
    if (!entry) throw new Error("尚未配置聊天模型")
    // Anthropic 的 max_tokens 必填：没存过就按默认值（上限的一半）解析出来，
    // 让预算预留与请求体用的是同一个数；其它厂商省略 = 请求不带上限
    const maxTokens =
      entry.maxTokens ??
      (entry.vendor === "anthropic"
        ? anthropicDefaultMaxTokens(entry.model)
        : undefined)
    return {
      providerId: entry.id,
      vendor: entry.vendor,
      model: entry.model,
      contextWindow: entry.contextWindow,
      ...(maxTokens !== undefined ? { maxTokens } : {}),
      ...(entry.temperature !== undefined
        ? { temperature: entry.temperature }
        : {}),
    }
  }

  /**
   * 摘要模型的完整请求配置：独立配置优先，否则跟随聊天模型；都没有返回 null。
   * 摘要没有单独的上下文窗口输入项，直接沿用条目里用户确认过的值。
   */
  resolveSummaryModelConfig(maxTokens: number): ChatModelConfig | null {
    return this.resolveAuxModel(this.settings.getSummaryModelId(), maxTokens)
  }

  /** 情绪分类模型；与摘要同一套回退规则（独立配置 → 聊天模型 → null） */
  resolveEmotionModelConfig(maxTokens: number): ChatModelConfig | null {
    return this.resolveAuxModel(this.settings.getEmotionModelId(), maxTokens)
  }

  /** 事件语音模型；null = 未配置（UI 据此阻止开启开关） */
  setEventModel(id: string | null): ModelSettingsView {
    if (id !== null) this.entryOf(id)
    this.settings.setEventModelId(id)
    return this.view()
  }

  /**
   * 事件语音模型 + 展示标签；独立配置优先，否则跟随聊天模型。
   * 不设置 `maxTokens`：事件通知走辅助调用约定，由模型自身默认输出长度决定。
   */
  resolveEventModel(): { config: ChatModelConfig; label: string } | null {
    const entry = this.resolveAuxEntry(this.settings.getEventModelId())
    if (!entry) return null
    return {
      config: {
        providerId: entry.id,
        vendor: entry.vendor,
        model: entry.model,
        contextWindow: entry.contextWindow,
      },
      label: entry.label,
    }
  }

  private resolveAuxEntry(auxId: string | null): ModelEntry | null {
    const chatId = this.settings.getChatModelId()
    return (
      (auxId === null ? null : this.findEntry(auxId)) ??
      (chatId === null ? null : this.findEntry(chatId))
    )
  }

  private resolveAuxModel(
    auxId: string | null,
    maxTokens: number,
  ): ChatModelConfig | null {
    const entry = this.resolveAuxEntry(auxId)
    if (!entry) return null

    const spec = findModelSpec(entry.model, entry.vendor)
    // 辅助调用总是显式给上限（调用方传了 maxTokens）；条目没设过就只看目录与窗口
    const caps = [maxTokens, spec?.maxOutput, entry.maxTokens, entry.contextWindow].filter(
      (n): n is number => n !== undefined,
    )
    return {
      providerId: entry.id,
      vendor: entry.vendor,
      model: entry.model,
      maxTokens: Math.min(...caps),
      contextWindow: entry.contextWindow,
    }
  }

  private entryOf(id: string): ModelEntry {
    const entry = this.findEntry(id)
    if (!entry) throw new Error("模型不存在")
    return entry
  }

  private findEntry(id: string): ModelEntry | null {
    return this.settings.getModels().find((m) => m.id === id) ?? null
  }

  private labelOf(
    input: string | undefined,
    vendorLabel: string,
    specLabel: string | undefined,
    model: string,
  ): string {
    const fallback = `${vendorLabel} · ${specLabel ?? model}`
    const label = input?.trim() || fallback
    if (label.length > MAX_LABEL_LENGTH) {
      throw new Error(`模型名称不能超过 ${MAX_LABEL_LENGTH} 个字符`)
    }
    return label
  }
}

/** 地址归一化：空 = 用厂商预设；去尾斜杠；只允许 http/https */
function normalizeBaseURL(raw: string, vendor: SaveModelInput["vendor"]): string {
  const trimmed = raw.trim()
  const base = trimmed || VENDOR_PRESETS[vendor].baseURL
  if (!base) throw new Error("请填写接口地址")

  let url: URL
  try {
    url = new URL(base)
  } catch {
    throw new Error("接口地址不是合法地址")
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("接口地址只支持 http 或 https")
  }
  return base.replace(/\/+$/, "")
}

function validateContextWindow(value: number): number {
  if (
    !Number.isInteger(value) ||
    value < MIN_CONTEXT_WINDOW ||
    value > MAX_CONTEXT_WINDOW
  ) {
    throw new Error(
      `上下文窗口必须是 ${MIN_CONTEXT_WINDOW}–${MAX_CONTEXT_WINDOW} 之间的整数`,
    )
  }
  return value
}
