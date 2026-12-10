/**
 * 语音模型条目的业务校验与读写（全局共用），以及每角色音色 / 全局频率。
 *
 * Key 与聊天模型同一套安全例外：明文落 settings，视图只回 hasKey，IPC 永不回传。
 */

import { randomUUID } from "node:crypto"

import {
  TTS_VENDOR_PRESETS,
  isTtsVendorId,
  isVoiceFrequencyPercent,
  type CharacterVoice,
  type SaveTtsEntryInput,
  type TtsEntry,
  type TtsSettingsView,
  type TtsTestResult,
  type TtsVoicePage,
  type VoiceFrequencyPercent,
  type VoiceSettingsView,
} from "../../../../src/shared/tts"
import type { CharacterRepository } from "../../database/repository/CharacterRepository"
import type { SettingsRepository } from "../../database/repository/SettingsRepository"
import { TtsError } from "./errors"
import type { TtsRegistry } from "./TtsRegistry"

const MAX_LABEL_LENGTH = 60
const MAX_MODEL_LENGTH = 160
const MAX_VOICE_ID_LENGTH = 200

interface ResolvedVoice {
  entry: TtsEntry
  voice: CharacterVoice
  /** 条目 Key；缺失时调用方不出语音 */
  apiKey: string | null
}

export class TtsSettingsService {
  private readonly settings: SettingsRepository
  private readonly characters: CharacterRepository
  private readonly registry: TtsRegistry

  constructor(
    settings: SettingsRepository,
    characters: CharacterRepository,
    registry: TtsRegistry,
  ) {
    this.settings = settings
    this.characters = characters
    this.registry = registry
  }

  view(): TtsSettingsView {
    return {
      entries: this.settings.getTtsEntries().map((entry) => ({
        ...entry,
        hasKey: this.settings.getTtsKey(entry.id) !== null,
      })),
    }
  }

  voiceSetup(characterId: number): VoiceSettingsView {
    return {
      entries: this.view().entries,
      frequency: this.frequency(characterId),
      selected: this.settings.getCharacterVoice(characterId),
    }
  }

  private entryOf(entryId: string): TtsEntry | undefined {
    return this.settings
      .getTtsEntries()
      .find((entry) => entry.id === entryId)
  }

  /** 按条目 id 取合成所需的条目与 Key；条目缺失返回 null */
  resolveEntry(
    entryId: string,
  ): { entry: TtsEntry; apiKey: string | null } | null {
    const entry = this.entryOf(entryId)
    if (!entry) return null
    return { entry, apiKey: this.settings.getTtsKey(entry.id) }
  }

  /** 当前角色可用的语音配置；没有条目/音色时返回 null */
  resolveVoice(characterId: number): ResolvedVoice | null {
    const voice = this.settings.getCharacterVoice(characterId)
    if (voice === null) return null
    const resolved = this.resolveEntry(voice.entryId)
    if (!resolved) return null
    return { entry: resolved.entry, voice, apiKey: resolved.apiKey }
  }

  frequency(characterId: number): VoiceFrequencyPercent {
    return this.settings.getCharacterVoiceFrequency(characterId)
  }

  setFrequency(
    characterId: number,
    frequency: VoiceFrequencyPercent,
  ): VoiceSettingsView {
    if (!isVoiceFrequencyPercent(frequency)) {
      throw new Error("语音频率必须是 0-100 的整数")
    }
    this.settings.setCharacterVoiceFrequency(characterId, frequency)
    return this.voiceSetup(characterId)
  }

  setCharacterVoice(
    characterId: number,
    voice: CharacterVoice | null,
  ): VoiceSettingsView {
    if (voice === null) {
      this.settings.setCharacterVoice(characterId, null)
      return this.voiceSetup(characterId)
    }
    const voiceId = voice.voiceId.trim()
    if (!voiceId) throw new Error("请选择或填写音色 ID")
    if (voiceId.length > MAX_VOICE_ID_LENGTH) {
      throw new Error(`音色 ID 不能超过 ${MAX_VOICE_ID_LENGTH} 个字符`)
    }
    const entry = this.entryOf(voice.entryId)
    if (!entry) throw new Error("引用的语音模型不存在")
    const next: CharacterVoice = {
      entryId: entry.id,
      voiceId,
      ...(voice.voiceLabel?.trim()
        ? { voiceLabel: voice.voiceLabel.trim() }
        : {}),
    }
    this.settings.setCharacterVoice(characterId, next)
    return this.voiceSetup(characterId)
  }

  saveEntry(input: SaveTtsEntryInput): TtsSettingsView {
    const draft = normalizeDraft(input)

    const entries = this.settings.getTtsEntries()
    const id = input.id?.trim() || randomUUID()
    const index = input.id ? entries.findIndex((entry) => entry.id === id) : -1
    if (input.id && index < 0) throw new Error("语音模型不存在")
    const existing = index >= 0 ? entries[index] : null

    const keyToWrite =
      input.apiKey === undefined ? undefined : input.apiKey?.trim() || null
    const keyAfter =
      keyToWrite === undefined
        ? existing
          ? this.settings.getTtsKey(id)
          : null
        : keyToWrite
    if (draft.preset.keyRequired && !keyAfter) throw new Error("请填写 API Key")

    const entry: TtsEntry = {
      id,
      vendor: draft.vendor,
      label: draft.label,
      model: draft.model,
      baseURL: draft.baseURL,
    }
    if (index >= 0) entries[index] = entry
    else entries.push(entry)
    this.settings.setTtsEntries(entries)
    if (keyToWrite !== undefined) this.settings.setTtsKey(id, keyToWrite)
    return this.view()
  }

  /** 删除条目时连带清空引用它的角色音色；留着指向不存在条目的配置只会让下一轮更难查 */
  deleteEntry(id: string): TtsSettingsView {
    const entries = this.settings.getTtsEntries()
    const next = entries.filter((entry) => entry.id !== id)
    if (next.length === entries.length) throw new Error("语音模型不存在")
    this.settings.setTtsEntries(next)
    this.settings.setTtsKey(id, null)
    for (const character of this.characters.list()) {
      const voice = this.settings.getCharacterVoice(character.id)
      if (voice?.entryId === id) {
        this.settings.setCharacterVoice(character.id, null)
      }
    }
    return this.view()
  }

  async testEntry(input: SaveTtsEntryInput): Promise<TtsTestResult> {
    const draft = normalizeDraft(input)

    const savedKey =
      input.id && input.apiKey === undefined
        ? this.settings.getTtsKey(input.id)
        : null
    const apiKey =
      input.apiKey === undefined
        ? savedKey
        : input.apiKey?.trim() || null
    if (draft.preset.keyRequired && !apiKey) {
      return { ok: false, latencyMs: 0, message: "请先填写 API Key" }
    }

    return this.registry.test(
      {
        id: input.id ?? "unsaved",
        vendor: draft.vendor,
        label: draft.label,
        model: draft.model,
        baseURL: draft.baseURL,
      },
      apiKey ?? "",
    )
  }

  async listVoices(
    entryId: string,
    query?: string,
    page?: number,
  ): Promise<TtsVoicePage> {
    const entry = this.entryOf(entryId)
    if (!entry) throw new Error("语音模型不存在")
    const apiKey = this.settings.getTtsKey(entry.id)
    if (!apiKey) throw new TtsError("auth", "语音模型缺少 API Key")
    return this.registry.listVoices(entry, apiKey, query, page)
  }
}

/** 保存与连接测试共用的输入校验：厂商、模型、地址、展示名 */
function normalizeDraft(input: SaveTtsEntryInput) {
  if (!isTtsVendorId(input.vendor)) throw new Error("未知的语音厂商")
  const preset = TTS_VENDOR_PRESETS[input.vendor]
  const model = input.model.trim()
  if (!model) throw new Error("请填写模型 ID")
  if (model.length > MAX_MODEL_LENGTH) {
    throw new Error(`模型 ID 不能超过 ${MAX_MODEL_LENGTH} 个字符`)
  }
  return {
    vendor: input.vendor,
    preset,
    model,
    baseURL: normalizeBaseURL(input.baseURL ?? preset.baseURL),
    label: labelOf(input.label, preset.label, model),
  }
}

function normalizeBaseURL(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) throw new Error("请填写接口地址")
  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    throw new Error("接口地址不是合法地址")
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("接口地址只支持 http 或 https")
  }
  return trimmed.replace(/\/+$/, "")
}

function labelOf(
  input: string | undefined,
  vendorLabel: string,
  model: string,
): string {
  const label = input?.trim() || `${vendorLabel} · ${model}`
  if (label.length > MAX_LABEL_LENGTH) {
    throw new Error(`名称不能超过 ${MAX_LABEL_LENGTH} 个字符`)
  }
  return label
}
