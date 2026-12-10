import fs from "node:fs"
import os from "node:os"
import path from "node:path"

import { afterEach, describe, expect, it, vi } from "vitest"

import { openDatabase } from "../../database/db"
import { CharacterRepository } from "../../database/repository/CharacterRepository"
import { SettingsRepository } from "../../database/repository/SettingsRepository"
import { ChatAudioStore } from "./ChatAudioStore"
import { TtsRegistry } from "./TtsRegistry"
import { TtsService } from "./TtsService"
import { TtsSettingsService } from "./TtsSettingsService"
import type { TtsVendorId } from "../../../../src/shared/tts"

const MP3 = new Uint8Array([0x49, 0x44, 0x33, 0x04, 0x00, 0x00, 0x00])

/** MPEG1 Layer III / 128kbps / 44100Hz 的 CBR 字节流：时长 ≈ length * 8 / 128 ms */
function cbrMp3(length: number): Uint8Array {
  const bytes = new Uint8Array(length)
  bytes.set([0xff, 0xfb, 0x90, 0x00])
  return bytes
}

interface SetupOptions {
  vendor?: TtsVendorId
  fetchImpl?: typeof fetch
}

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

function setup(options: SetupOptions = {}) {
  const db = openDatabase(":memory:")
  const settings = new SettingsRepository(db)
  const characters = new CharacterRepository(db)
  const registry = new TtsRegistry(options.fetchImpl ?? fetch)
  const ttsSettings = new TtsSettingsService(settings, characters, registry)
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tomo-tts-"))
  roots.push(root)
  const audio = new ChatAudioStore(root)
  const service = new TtsService({ settings: ttsSettings, registry, audio })
  const characterId = characters.create("角色A")
  const entryId = ttsSettings.saveEntry({
    vendor: options.vendor ?? "fish",
    model: "test-model",
    baseURL: "https://api.example.com",
    apiKey: "secret-key",
  }).entries[0].id
  ttsSettings.setCharacterVoice(characterId, {
    entryId,
    voiceId: "voice-1",
  })
  return {
    settings,
    ttsSettings,
    audio,
    service,
    characterId,
    entryId,
    root,
  }
}

function jobInput(service: ReturnType<typeof setup>, text: string) {
  const round = service.service.prepareRound(service.characterId, () => 0)
  if (!round) throw new Error("测试需要先准备语音配置")
  return {
    round,
    characterId: service.characterId,
    sessionId: 7,
    messageId: 11,
    segmentId: "seg-1",
    text,
  }
}

function bytesResponse(bytes: Uint8Array = MP3) {
  return new Response(bytes, { status: 200 })
}

describe("TtsService.prepareRound", () => {
  it("频率、配置、Key 齐全时按概率掷一次", () => {
    const ctx = setup()
    expect(ctx.service.prepareRound(ctx.characterId, () => 0.1)).toEqual({
      entryId: ctx.entryId,
      voiceId: "voice-1",
      model: "test-model",
    })
    expect(ctx.service.prepareRound(ctx.characterId, () => 0.9)).toBeNull()
    ctx.ttsSettings.setFrequency(ctx.characterId, 0)
    expect(ctx.service.prepareRound(ctx.characterId, () => 0)).toBeNull()
  })

  it("没有角色音色 / 条目 Key 时不出语音", () => {
    const ctx = setup()
    const other = ctx.service.prepareRound(ctx.characterId, () => 0)
    expect(other).not.toBeNull()

    ctx.settings.setTtsKey(ctx.entryId, null)
    expect(ctx.service.prepareRound(ctx.characterId, () => 0)).toBeNull()

    ctx.settings.setCharacterVoice(ctx.characterId, null)
    expect(ctx.service.prepareRound(ctx.characterId, () => 0)).toBeNull()
  })
})

describe("TtsService 队列", () => {
  it("串行合成、原子落盘、成功后回调 file", async () => {
    let release: Array<(response: Response) => void> = []
    const fakeFetch = (async () =>
      new Promise<Response>((resolve) => {
        release.push(resolve)
      })) as typeof fetch
    const ctx = setup({ fetchImpl: fakeFetch })

    const done = vi.fn()
    const error = vi.fn()
    const job = jobInput(ctx, "你好呀，今天过得怎么样？")
    ctx.service.enqueue({ ...job, onDone: done, onError: error })

    const second = vi.fn()
    ctx.service.enqueue({
      ...job,
      segmentId: "seg-2",
      text: "第二段也来一句。",
      onDone: second,
      onError: error,
    })

    await vi.waitFor(() => expect(release).toHaveLength(1))
    release[0](bytesResponse())
    release = release.slice(1)

    await vi.waitFor(() => expect(done).toHaveBeenCalledTimes(1))
    const voice = done.mock.calls[0][0] as { file: string }
    expect(voice.file).toMatch(/^1\/7\/11\/[A-Za-z0-9_-]+\.mp3$/)
    expect(ctx.audio.exists(voice.file)).toBe(true)
    expect(fs.existsSync(path.join(ctx.root, voice.file))).toBe(true)

    await vi.waitFor(() => expect(release).toHaveLength(1))
    release[0](bytesResponse())
    await vi.waitFor(() => expect(second).toHaveBeenCalledTimes(1))
  })

  it("非 MP3 / HTTP 失败走 onError，且不留下文件", async () => {
    const ctx = setup({
      fetchImpl: (async () =>
        new Response("<html>not audio</html>", { status: 200 })) as typeof fetch,
    })
    const done = vi.fn()
    const error = vi.fn()
    ctx.service.enqueue({
      ...jobInput(ctx, "这是一段会失败的文字"),
      onDone: done,
      onError: error,
    })
    await vi.waitFor(() => expect(error).toHaveBeenCalledTimes(1))
    expect(error.mock.calls[0][0]).toMatchObject({ code: "invalid_audio" })
    expect(done).not.toHaveBeenCalled()
    expect(fs.existsSync(path.join(ctx.root, "1"))).toBe(false)
  })

  it("本地解析 MP3 时长并落库", async () => {
    const ctx = setup({
      fetchImpl: (async () => new Response(cbrMp3(1000), { status: 200 })) as typeof fetch,
    })
    const done = vi.fn()
    ctx.service.enqueue({
      ...jobInput(ctx, "解析一下时长"),
      onDone: done,
      onError: vi.fn(),
    })
    await vi.waitFor(() => expect(done).toHaveBeenCalledTimes(1))
    expect(done.mock.calls[0][0]).toMatchObject({ durationMs: 63 })
  })

  it("本地解析出的时长同样受 15 秒上限约束", async () => {
    // 320_000 字节 / 128kbps ≈ 20 秒
    const ctx = setup({
      fetchImpl: (async () =>
        new Response(cbrMp3(320_000), { status: 200 })) as typeof fetch,
    })
    const done = vi.fn()
    const skip = vi.fn()
    ctx.service.enqueue({
      ...jobInput(ctx, "太长的一段"),
      onDone: done,
      onError: vi.fn(),
      onSkip: skip,
    })
    await vi.waitFor(() => expect(skip).toHaveBeenCalledWith("音频超过 15 秒"))
    expect(done).not.toHaveBeenCalled()
  })

  it("删除消息/会话/角色会取消任务并清理目录", async () => {
    const ctx = setup({ fetchImpl: (async () => bytesResponse()) as typeof fetch })
    const done = vi.fn()
    ctx.service.enqueue({
      ...jobInput(ctx, "先写一条再删掉"),
      onDone: done,
      onError: vi.fn(),
    })
    await vi.waitFor(() => expect(done).toHaveBeenCalledTimes(1))
    const voice = done.mock.calls[0][0] as { file: string }

    ctx.service.removeMessage(ctx.characterId, 7, 11)
    expect(ctx.audio.exists(voice.file)).toBe(false)
    expect(fs.existsSync(path.join(ctx.root, String(ctx.characterId)))).toBe(
      false,
    )
  })

  it("shutdown 后不再接受新任务", async () => {
    const ctx = setup({
      fetchImpl: (async () =>
        new Promise<Response>(() => {})) as typeof fetch,
    })
    ctx.service.shutdown()
    const done = vi.fn()
    ctx.service.enqueue({
      ...jobInput(ctx, "不会执行的一段话"),
      onDone: done,
      onError: vi.fn(),
    })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(done).not.toHaveBeenCalled()
  })
})

describe("ChatAudioStore", () => {
  it("写入/存在性/URL/按角色清理", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "tomo-audio-store-"))
    roots.push(root)
    const store = new ChatAudioStore(root, () => "uuid")
    const written = await store.write(
      { characterId: 2, sessionId: 3, messageId: 4 },
      MP3,
    )
    expect(written.file).toBe("2/3/4/uuid.mp3")
    expect(store.exists(written.file)).toBe(true)
    expect(store.url(written.file)).toBe("tomo-res://chat-audio/2/3/4/uuid.mp3")

    store.removeCharacter(2)
    expect(store.exists(written.file)).toBe(false)
  })

  it("删除消息会清掉整个消息目录", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "tomo-audio-store-"))
    roots.push(root)
    const store = new ChatAudioStore(root, () => "uuid")
    const written = await store.write(
      { characterId: 2, sessionId: 3, messageId: 4 },
      MP3,
    )

    store.removeMessage(2, 3, 4)

    expect(store.exists(written.file)).toBe(false)
  })
})
