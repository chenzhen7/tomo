import { describe, expect, it } from "vitest"

import type { TtsEntry } from "../../../../src/shared/tts"
import { openDatabase } from "../../database/db"
import { CharacterRepository } from "../../database/repository/CharacterRepository"
import { SettingsRepository } from "../../database/repository/SettingsRepository"
import { TtsRegistry } from "./TtsRegistry"
import { TtsSettingsService } from "./TtsSettingsService"

function setup(fetchImpl: typeof fetch = fetch) {
  const db = openDatabase(":memory:")
  const settings = new SettingsRepository(db)
  const characters = new CharacterRepository(db)
  const registry = new TtsRegistry(fetchImpl)
  const service = new TtsSettingsService(settings, characters, registry)
  return { db, settings, characters, service }
}

const fishEntry = {
  vendor: "fish" as const,
  model: "s3-pro-free",
  baseURL: "https://api.fish.audio",
  apiKey: "fish-key",
}

describe("TtsSettingsService", () => {
  it("已下线厂商的旧条目被丢弃，不影响读取", () => {
    const { service, settings } = setup()
    service.saveEntry(fishEntry)
    settings.setTtsEntries([
      ...settings.getTtsEntries(),
      {
        id: "legacy",
        vendor: "minimax",
        label: "MiniMax",
        model: "speech-2.8-hd",
        baseURL: "https://api.minimaxi.com",
      } as unknown as TtsEntry,
    ])

    expect(service.view().entries).toHaveLength(1)
    expect(settings.getTtsEntries()).toHaveLength(1)
  })

  it("新建条目后视图只有 hasKey，不泄露 Key", () => {
    const { service, settings } = setup()
    const view = service.saveEntry(fishEntry)
    expect(view.entries).toHaveLength(1)
    expect(view.entries[0].hasKey).toBe(true)
    expect(view.entries[0].baseURL).toBe("https://api.fish.audio")
    expect(JSON.stringify(view)).not.toContain("fish-key")
    expect(settings.getTtsKey(view.entries[0].id)).toBe("fish-key")
  })

  it("Key 三态：省略保留、null 清除（必填厂商拒绝）、字符串替换", () => {
    const { service, settings } = setup()
    const id = service.saveEntry(fishEntry).entries[0].id
    service.saveEntry({ id, ...fishEntry, apiKey: undefined })
    expect(settings.getTtsKey(id)).toBe("fish-key")

    expect(() =>
      service.saveEntry({ id, ...fishEntry, apiKey: null }),
    ).toThrow("请填写 API Key")

    service.saveEntry({ id, ...fishEntry, apiKey: "next-key" })
    expect(settings.getTtsKey(id)).toBe("next-key")
  })

  it("缺 Key、非法地址、空模型都拒绝", () => {
    const { service } = setup()
    expect(() =>
      service.saveEntry({ ...fishEntry, apiKey: undefined }),
    ).toThrow("请填写 API Key")
    expect(() =>
      service.saveEntry({ ...fishEntry, model: "  " }),
    ).toThrow("请填写模型 ID")
    expect(() =>
      service.saveEntry({ ...fishEntry, baseURL: "ftp://example.com" }),
    ).toThrow("只支持 http 或 https")
  })

  it("每角色音色与发语音频率持久化；条目不存在时拒绝", () => {
    const { service, characters } = setup()
    const characterId = characters.create("角色A")
    const otherId = characters.create("角色B")
    const entryId = service.saveEntry(fishEntry).entries[0].id

    const setupView = service.setCharacterVoice(characterId, {
      entryId,
      voiceId: "voice-1",
      voiceLabel: "音色 1",
    })
    expect(setupView.selected).toEqual({
      entryId,
      voiceId: "voice-1",
      voiceLabel: "音色 1",
    })
    expect(setupView.frequency).toBe(30)

    service.setFrequency(characterId, 65)
    expect(service.voiceSetup(characterId).frequency).toBe(65)
    expect(service.voiceSetup(otherId).frequency).toBe(30)
    expect(() => service.setFrequency(characterId, 101)).toThrow(
      "语音频率必须是 0-100 的整数",
    )

    expect(() =>
      service.setCharacterVoice(characterId, {
        entryId: "missing",
        voiceId: "x",
      }),
    ).toThrow("引用的语音模型不存在")
    expect(() =>
      service.setCharacterVoice(characterId, {
        entryId,
        voiceId: "  ",
      }),
    ).toThrow("请选择或填写音色 ID")
  })

  it("删除条目会清空引用它的角色音色，未引用的不动", () => {
    const { service, characters, settings } = setup()
    const first = characters.create("角色A")
    const second = characters.create("角色B")
    const entryId = service.saveEntry(fishEntry).entries[0].id
    service.setCharacterVoice(first, { entryId, voiceId: "v1" })
    // 模拟一条引用已不存在条目的存量配置
    settings.setCharacterVoice(second, { entryId: "other", voiceId: "v2" })

    const view = service.deleteEntry(entryId)
    expect(view.entries).toEqual([])
    expect(service.voiceSetup(first).selected).toBeNull()
    expect(service.voiceSetup(second).selected).toEqual({
      entryId: "other",
      voiceId: "v2",
    })
  })

  it("resolveVoice：配置完整时返回条目/音色/Key；缺条目或 Key 返回 null", () => {
    const { service, characters, settings } = setup()
    const characterId = characters.create("角色A")
    expect(service.resolveVoice(characterId)).toBeNull()

    const entryId = service.saveEntry(fishEntry).entries[0].id
    service.setCharacterVoice(characterId, { entryId, voiceId: "v1" })
    const resolved = service.resolveVoice(characterId)
    expect(resolved?.entry.id).toBe(entryId)
    expect(resolved?.voice.voiceId).toBe("v1")
    expect(resolved?.apiKey).toBe("fish-key")

    settings.setTtsKey(entryId, null)
    expect(service.resolveVoice(characterId)?.apiKey).toBeNull()
  })

  it("音色列表与连接测试走注册表（fake fetch）", async () => {
    const calls: string[] = []
    const fakeFetch = (async (url: string) => {
      calls.push(String(url))
      return new Response(
        JSON.stringify({ items: [{ _id: "voice-1", title: "音色 1" }] }),
        { status: 200, headers: { "content-type": "application/json" } },
      )
    }) as unknown as typeof fetch
    const { service } = setup(fakeFetch)
    const entryId = service.saveEntry(fishEntry).entries[0].id

    await expect(service.listVoices(entryId)).resolves.toEqual({
      page: 1,
      hasMore: false,
      voices: [{ voiceId: "voice-1", label: "音色 1" }],
    })
    expect(calls.some((url) => url.includes("/model?"))).toBe(true)

    const result = await service.testEntry({
      id: entryId,
      ...fishEntry,
      apiKey: undefined,
    })
    expect(result.ok).toBe(true)
    expect(calls.some((url) => url.includes("self=true"))).toBe(true)
  })
})
