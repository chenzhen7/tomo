import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { AbstractEvent } from "../../../../src/shared/events"
import type { ChatModelConfig } from "../../../../src/shared/providers"
import type { HookEnvelope } from "../../../../src/shared/types"
import type { TtsEntry } from "../../../../src/shared/tts"
import type { ProviderStreamRequest } from "../../chat/provider/ProviderRegistry"
import type { ChatStreamEvent } from "../../chat/provider/types"
import { openDatabase } from "../../database/db"
import { CharacterRepository } from "../../database/repository/CharacterRepository"
import { EventNoticeRepository } from "../../database/repository/EventNoticeRepository"
import { SettingsRepository } from "../../database/repository/SettingsRepository"
import { EventNoticeService } from "./EventNoticeService"
import type { EventPrompt } from "./prompt"

const MODEL: ChatModelConfig = {
  providerId: "model-1",
  vendor: "openai",
  model: "gpt-test",
  contextWindow: 8000,
}

const ENTRY: TtsEntry = {
  id: "tts-1",
  vendor: "fish",
  label: "测试语音",
  model: "s2.1-pro",
  baseURL: "https://api.fish.audio",
}

const VOICE = {
  entry: ENTRY,
  voice: { entryId: ENTRY.id, voiceId: "voice-1" },
  apiKey: "sk-tts",
}

async function* textStream(text: string): AsyncGenerator<ChatStreamEvent> {
  yield { type: "text", text }
  yield { type: "done" }
}

interface HarnessOptions {
  stream?: (request: ProviderStreamRequest) => AsyncIterable<ChatStreamEvent>
  tts?: () => Promise<{ bytes: Uint8Array }>
  write?: () => Promise<{ file: string }>
  model?: ChatModelConfig | null
  voice?: typeof VOICE | null
  now?: () => Date
}

function setup(options: HarnessOptions = {}) {
  const db = openDatabase(":memory:")
  const characters = new CharacterRepository(db)
  const settings = new SettingsRepository(db)
  settings.seedDefaults()
  const notices = new EventNoticeRepository(db)

  const charId = characters.create("角色")
  settings.setActiveCharacter(charId)
  settings.setCharacterEventAi(charId, true)

  const requests: ProviderStreamRequest[] = []
  const providers = {
    stream(_providerId: string, request: ProviderStreamRequest) {
      requests.push(request)
      return (options.stream ?? (() => textStream("搞定了，主人。")))(
        request,
      )
    },
  }

  let fileCounter = 0
  const removedFiles: string[] = []
  const write = vi.fn(async (characterId: number) => {
    if (options.write) return options.write()
    fileCounter++
    return { file: `${characterId}/a${fileCounter}.mp3` }
  })
  const audio = {
    write,
    url(file: string) {
      return `tomo-res://event-audio/${file}`
    },
    removeFile(file: string) {
      removedFiles.push(file)
    },
    removeCharacter: vi.fn(),
  }

  const voices = {
    resolveVoice: () =>
      options.voice === undefined ? VOICE : options.voice,
  }
  const models = {
    resolveEventModel: () =>
      options.model === null
        ? null
        : { config: options.model ?? MODEL, label: "事件模型" },
  }
  let ttsCalls = 0
  const tts = {
    synthesize: async () => {
      ttsCalls++
      return options.tts
        ? options.tts()
        : { bytes: new Uint8Array([0x49, 0x44, 0x33]) }
    },
  }

  const promptLog: EventPrompt[] = []
  const service = new EventNoticeService({
    notices,
    audio,
    characters,
    settings,
    models,
    providers,
    voices,
    tts,
    affinityStage: () => "acquaintance",
    ...(options.now ? { now: options.now } : {}),
    logPrompt: (prompt) => promptLog.push(prompt),
  })

  return {
    db,
    characters,
    settings,
    notices,
    charId,
    service,
    providers,
    requests,
    promptLog,
    audio,
    removedFiles,
    ttsCalls: () => ttsCalls,
  }
}

const env = (
  event: AbstractEvent = "turn-complete",
  raw: unknown = { tool_name: "Bash" },
): HookEnvelope => ({ agent: "claude-code", event, cwd: "G:\\repo\\tomo", raw })

describe("EventNoticeService", () => {
  beforeEach(() => vi.useRealTimers())
  afterEach(() => vi.useRealTimers())

  it("成功：调用模型 → 合成 → 落盘 → 写表，返回完整 URL", async () => {
    const h = setup()
    const result = await h.service.generate(env())

    expect(result).toEqual({
      ok: true,
      url: `tomo-res://event-audio/${h.charId}/a1.mp3`,
      text: "搞定了，主人。",
    })
    expect(h.requests).toHaveLength(1)
    expect(h.requests[0].maxTokens).toBeUndefined()
    expect(h.requests[0].messages.at(-1)?.content).toContain(
      "【事件】turn-complete（回复完成）",
    )
    expect(h.notices.listWindow(h.charId, "2026-01-01T00:00:00.000Z", 20)).toEqual([
      expect.objectContaining({
        event: "turn-complete",
        responseText: "搞定了，主人。",
        audioFile: `${h.charId}/a1.mp3`,
      }),
    ])
  })

  it("logPrompt 拿到最终完整提示词：system 指令 + 本轮事件消息", async () => {
    const h = setup()
    await h.service.generate(env())

    expect(h.promptLog).toHaveLength(1)
    const prompt = h.promptLog[0]
    expect(prompt.system).toContain("【任务】")
    expect(prompt.messages.at(-1)).toEqual({
      role: "user",
      content: expect.stringContaining("【事件】turn-complete"),
    })
  })

  it("配置缺失：没有音色 → config，不调模型、不写表", async () => {
    const h = setup({ voice: null })
    const result = await h.service.generate(env())

    expect(result).toMatchObject({ ok: false, stage: "config" })
    expect(h.requests).toHaveLength(0)
    expect(h.notices.listWindow(h.charId, "2026-01-01T00:00:00.000Z", 20)).toEqual([])
  })

  it("模型返回 error → model，不合成、不写表", async () => {
    const h = setup({
      stream: async function* () {
        yield { type: "error", code: "server", message: "502" }
      },
    })
    const result = await h.service.generate(env())

    expect(result).toMatchObject({ ok: false, stage: "model", message: "502" })
    expect(h.notices.listWindow(h.charId, "2026-01-01T00:00:00.000Z", 20)).toEqual([])
  })

  it("15 秒传输超时 → timeout", async () => {
    vi.useFakeTimers()
    const h = setup({
      stream: async function* (request) {
        // 模拟挂死的请求：只有在 signal 被 abort 时才结束
        await new Promise<void>((resolve) => {
          if (request.signal.aborted) return resolve()
          request.signal.addEventListener("abort", () => resolve(), { once: true })
        })
        yield { type: "error", code: "cancelled", message: "已取消" }
      },
    })

    const promise = h.service.generate(env())
    await vi.advanceTimersByTimeAsync(15_000)
    const result = await promise

    expect(result).toMatchObject({ ok: false, stage: "timeout" })
    expect(h.notices.listWindow(h.charId, "2026-01-01T00:00:00.000Z", 20)).toEqual([])
  })

  it("文本不合格（过短）→ eligibility，不合成", async () => {
    const h = setup({ stream: () => textStream("好。") })
    const result = await h.service.generate(env())

    expect(result).toMatchObject({ ok: false, stage: "eligibility" })
    expect(h.ttsCalls()).toBe(0)
    expect(h.notices.listWindow(h.charId, "2026-01-01T00:00:00.000Z", 20)).toEqual([])
  })

  it("TTS 失败 → tts，不落盘", async () => {
    const h = setup({
      tts: async () => {
        throw new Error("合成炸了")
      },
    })
    const result = await h.service.generate(env())

    expect(result).toMatchObject({ ok: false, stage: "tts" })
    expect(h.audio.write).not.toHaveBeenCalled()
    expect(h.notices.listWindow(h.charId, "2026-01-01T00:00:00.000Z", 20)).toEqual([])
  })

  it("落盘失败 → storage", async () => {
    const h = setup({
      write: async () => {
        throw new Error("磁盘满了")
      },
    })
    const result = await h.service.generate(env())

    expect(result).toMatchObject({ ok: false, stage: "storage", message: "磁盘满了" })
    expect(h.notices.listWindow(h.charId, "2026-01-01T00:00:00.000Z", 20)).toEqual([])
  })

  it("模型返回后已切角色 → discarded，不合成、不写表", async () => {
    const h = setup()
    h.providers.stream = () => {
      h.settings.setActiveCharacter(null)
      return textStream("搞定了。")
    }

    const result = await h.service.generate(env())
    expect(result).toMatchObject({ ok: false, stage: "discarded" })
    expect(h.notices.listWindow(h.charId, "2026-01-01T00:00:00.000Z", 20)).toEqual([])
  })

  it("合成期间事件线被清空 → 播放前校验丢弃，不写表不落盘", async () => {
    const h = setup()
    // 合成结束那一刻清空事件线（等价于切角色/删角色）：tts 回调需要拿到服务实例
    const holder: { service: EventNoticeService | null } = { service: null }
    const service = new EventNoticeService({
      notices: h.notices,
      audio: h.audio,
      characters: h.characters,
      settings: h.settings,
      models: { resolveEventModel: () => ({ config: MODEL, label: "模型" }) },
      providers: h.providers,
      voices: { resolveVoice: () => VOICE },
      affinityStage: () => "acquaintance",
      tts: {
        synthesize: async () => {
          holder.service!.clear(h.charId)
          return { bytes: new Uint8Array([0x49, 0x44, 0x33]) }
        },
      },
    })
    holder.service = service

    const result = await service.generate(env())
    expect(result).toMatchObject({ ok: false, stage: "discarded" })
    expect(h.audio.write).not.toHaveBeenCalled()
    expect(h.notices.listWindow(h.charId, "2026-01-01T00:00:00.000Z", 20)).toEqual([])
  })

  it("单条在途：生成中的第二次请求直接丢弃", async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    const h = setup({
      stream: async function* () {
        await gate
        yield { type: "text", text: "搞定了，主人。" }
        yield { type: "done" }
      },
    })

    const first = h.service.generate(env())
    const second = await h.service.generate(env("turn-failure"))

    expect(second).toMatchObject({ ok: false, stage: "discarded" })
    expect(h.service.isBusy()).toBe(true)
    release()
    expect(await first).toMatchObject({ ok: true })
    expect(h.service.isBusy()).toBe(false)
  })

  it("事件线只取窗口内最近 20 轮，当前事件在最后一条 user", async () => {
    const h = setup()
    const rowId = h.notices.add({
      characterId: h.charId,
      event: "turn-complete",
      requestText: "旧事件",
      responseText: "旧通知",
      audioFile: `${h.charId}/old.mp3`,
    })
    // 3 小时前的行不进窗口
    h.db.$client
      .prepare("UPDATE event_notices SET created_at = ? WHERE id = ?")
      .run(new Date(Date.now() - 4 * 60 * 60 * 1000).toISOString(), rowId)

    await h.service.generate(env())

    const messages = h.requests[0].messages
    expect(messages.some((m) => m.content === "旧事件")).toBe(false)
    expect(messages.at(-1)?.content).toContain("【事件】turn-complete")
  })

  it("clear 递增代数并清掉该角色的音频目录", () => {
    const h = setup()
    h.service.clear(h.charId)
    expect(h.audio.removeCharacter).toHaveBeenCalledWith(h.charId)
  })
})
