import { describe, expect, it } from "vitest"

import type { ChatRunResult, ChatStreamPush } from "../../../../src/shared/chat"
import type { CallEvent } from "../../../../src/shared/call"
import { openDatabase } from "../../database/db"
import { CharacterRepository } from "../../database/repository/CharacterRepository"
import { MessageRepository } from "../../database/repository/MessageRepository"
import { SessionRepository } from "../../database/repository/SessionRepository"
import type { AsrRegistry } from "../asr/AsrRegistry"
import type { AsrSettingsService } from "../asr/AsrSettingsService"
import type { AsrSessionCallbacks, AsrUtterance } from "../asr/types"
import type { ChatService } from "../ChatService"
import type { ModelSettingsService } from "../ModelSettingsService"
import type { TtsRegistry } from "../tts/TtsRegistry"
import type { TtsSettingsService } from "../tts/TtsSettingsService"
import { CallService } from "./CallService"

interface FakeChat {
  sent: { sessionId: number; text: string; params: unknown }[]
  cancelled: string[]
  assistantId: number
  send: (sessionId: number, text: string, params: unknown) => ChatRunResult
  cancel: (requestId: string) => void
  isGenerating: (sessionId: number) => boolean
}

function setup() {
  const db = openDatabase(":memory:")
  const characters = new CharacterRepository(db)
  const messages = new MessageRepository(db)
  const sessions = new SessionRepository(db)
  const characterId = characters.create("小桃")
  const sessionId = sessions.create(characterId, "测试会话")

  let clock = new Date("2026-12-06T10:00:00Z")
  const advance = (ms: number) => {
    clock = new Date(clock.getTime() + ms)
  }

  const emitted: CallEvent[] = []
  const chat: FakeChat = {
    sent: [],
    cancelled: [],
    assistantId: 0,
    send(sentSession, text, params) {
      chat.sent.push({ sessionId: sentSession, text, params })
      return {
        requestId: "req-1",
        session: { id: sentSession },
        messages: [{ id: chat.assistantId, role: "assistant" }],
      } as unknown as ChatRunResult
    },
    cancel(requestId) {
      chat.cancelled.push(requestId)
    },
    isGenerating() {
      return false
    },
  }

  const asr = {
    callbacks: null as AsrSessionCallbacks | null,
    pushed: [] as Buffer[],
    finished: false,
    start(_config: unknown, callbacks: AsrSessionCallbacks): AsrUtterance {
      asr.callbacks = callbacks
      return {
        push(chunk) {
          asr.pushed.push(chunk)
        },
        finish() {
          asr.finished = true
        },
        cancel() {},
      }
    },
  }

  const tts = {
    calls: [] as string[],
    synthesize(_entry: unknown, _key: string, _voice: string, text: string) {
      tts.calls.push(text)
      return Promise.resolve({ bytes: new Uint8Array([1, 2, 3]) })
    },
  }

  const service = new CallService({
    chat: chat as unknown as ChatService,
    messages,
    sessions,
    characters,
    models: {
      resolveChatModel: () => ({ providerId: "openai", model: "gpt" }),
    } as unknown as ModelSettingsService,
    asrSettings: {
      resolveDefault: () => ({
        vendor: "volcengine",
        model: "seed-asr-realtime-2.0",
        endpoint: "wss://example.com/asr",
        apiKey: "asr-key",
      }),
    } as unknown as AsrSettingsService,
    asr: asr as unknown as AsrRegistry,
    ttsSettings: {
      resolveVoice: () => ({
        entry: {
          id: "e1",
          vendor: "fish",
          label: "Fish",
          model: "s3",
          baseURL: "https://api.fish.audio",
        },
        voice: { entryId: "e1", voiceId: "v1" },
        apiKey: "tts-key",
      }),
    } as unknown as TtsSettingsService,
    tts: tts as unknown as TtsRegistry,
    emit: (event) => emitted.push(event),
    now: () => clock,
  })

  return {
    db,
    characters,
    messages,
    sessions,
    characterId,
    sessionId,
    chat,
    asr,
    tts,
    emitted,
    advance,
    service,
  }
}

function assistantDoc(messages: MessageRepository, sessionId: number): number {
  return messages.create(
    sessionId,
    "assistant",
    "complete",
    {
      content: "第一句第二句",
      segments: [
        { id: "s1", kind: "text", text: "第一句" },
        { id: "s2", kind: "text", text: "第二句" },
      ],
    },
    { createdAt: "2026-12-06T10:00:00Z" },
  )
}

describe("CallService", () => {
  it("前置检查按模型/音色/识别三项报缺失", () => {
    const ctx = setup()
    expect(ctx.service.preflight(ctx.characterId)).toEqual({ ok: true, missing: [] })

    const bare = new CallService({
      chat: {} as ChatService,
      messages: ctx.messages,
      sessions: ctx.sessions,
      characters: ctx.characters,
      models: {
        resolveChatModel: () => {
          throw new Error("未配置")
        },
      } as unknown as ModelSettingsService,
      asrSettings: { resolveDefault: () => null } as unknown as AsrSettingsService,
      asr: {} as AsrRegistry,
      ttsSettings: { resolveVoice: () => null } as unknown as TtsSettingsService,
      tts: {} as TtsRegistry,
      emit: () => {},
    })
    expect(bare.preflight(ctx.characterId)).toEqual({
      ok: false,
      missing: ["model", "voice", "asr"],
    })
  })

  it("开始通话后：开口→识别终稿→走聊天轮次，音频字节送进识别", () => {
    const ctx = setup()
    ctx.service.start(ctx.characterId, ctx.sessionId)
    ctx.service.speechStart()
    ctx.service.pushAudio(new Uint8Array([1, 2, 3]))
    ctx.service.speechEnd()

    expect(ctx.asr.pushed[0].equals(Buffer.from([1, 2, 3]))).toBe(true)
    expect(ctx.asr.finished).toBe(true)

    ctx.asr.callbacks?.onFinal("你好")
    expect(ctx.chat.sent).toEqual([
      {
        sessionId: ctx.sessionId,
        text: "你好",
        params: { call: true },
      },
    ])
    expect(ctx.emitted).toContainEqual({ type: "userFinal", text: "你好" })
  })

  it("角色段落：先出字幕，再异步合成音频", async () => {
    const ctx = setup()
    const assistantId = assistantDoc(ctx.messages, ctx.sessionId)
    ctx.chat.assistantId = assistantId
    ctx.service.start(ctx.characterId, ctx.sessionId)
    ctx.service.speechStart()
    ctx.asr.callbacks?.onFinal("你好") // 启动一轮聊天
    ctx.service.handleChatEvent({
      type: "segment",
      requestId: "req-1",
      sessionId: ctx.sessionId,
      messageId: assistantId,
      segment: { id: "s1", kind: "text", text: "第一句" },
    } as ChatStreamPush)

    expect(ctx.emitted).toContainEqual({
      type: "assistantText",
      segmentId: "s1",
      text: "第一句",
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(ctx.tts.calls).toEqual(["第一句"])
    expect(ctx.emitted).toContainEqual({
      type: "assistantAudio",
      segmentId: "s1",
      audio: new Uint8Array([1, 2, 3]),
    })
  })

  it("挂断按已听到的部分裁剪，未播出的段丢弃", () => {
    const ctx = setup()
    const assistantId = assistantDoc(ctx.messages, ctx.sessionId)
    ctx.chat.assistantId = assistantId
    ctx.service.start(ctx.characterId, ctx.sessionId)
    ctx.service.speechStart()
    ctx.asr.callbacks?.onFinal("你好")
    ctx.service.handleChatEvent({
      type: "done",
      requestId: "req-1",
      sessionId: ctx.sessionId,
      messageId: assistantId,
    } as ChatStreamPush)

    ctx.service.hangup({
      playedSegments: ["s1"],
      current: { segmentId: "s2", playedMs: 1000, durationMs: 2000 },
    })

    const row = ctx.messages.get(assistantId)
    expect(row?.data.content).toBe("第一句第")
    expect(row?.data.segments?.map((segment) => segment.id)).toEqual([
      "s1",
      "s2",
    ])
    expect(ctx.emitted).toContainEqual({ type: "ended", reason: "user" })
  })

  it("被打断时取消生成，并在终态到达后裁剪", () => {
    const ctx = setup()
    const assistantId = assistantDoc(ctx.messages, ctx.sessionId)
    ctx.chat.assistantId = assistantId
    ctx.service.start(ctx.characterId, ctx.sessionId)
    ctx.service.speechStart()
    ctx.asr.callbacks?.onFinal("你好")

    ctx.service.interrupt({
      playedSegments: ["s1"],
      current: { segmentId: "s2", playedMs: 1000, durationMs: 2000 },
    })
    expect(ctx.chat.cancelled).toEqual(["req-1"])

    ctx.service.handleChatEvent({
      type: "error",
      requestId: "req-1",
      sessionId: ctx.sessionId,
      messageId: assistantId,
      code: "cancelled",
      message: "已停止生成",
    } as ChatStreamPush)

    expect(ctx.messages.get(assistantId)?.data.content).toBe("第一句第")
    expect(ctx.emitted).toContainEqual({ type: "interrupted" })
  })

  it("挂断后把通话时长挂到最后一条消息上，并通知聊天页重拉", () => {
    const ctx = setup()
    const assistantId = assistantDoc(ctx.messages, ctx.sessionId)
    ctx.chat.assistantId = assistantId
    ctx.service.start(ctx.characterId, ctx.sessionId)
    ctx.service.speechStart()
    ctx.asr.callbacks?.onFinal("你好")
    ctx.service.handleChatEvent({
      type: "done",
      requestId: "req-1",
      sessionId: ctx.sessionId,
      messageId: assistantId,
    } as ChatStreamPush)

    ctx.advance(65_000)
    ctx.service.hangup({ playedSegments: ["s1"] })

    expect(ctx.messages.get(assistantId)?.data.call).toEqual({
      durationMs: 65_000,
    })
    expect(ctx.emitted).toContainEqual({ type: "callRecorded" })
  })

  it("挂断时生成还没收敛：等终态裁剪完再记通话时长", () => {
    const ctx = setup()
    const assistantId = assistantDoc(ctx.messages, ctx.sessionId)
    ctx.chat.assistantId = assistantId
    ctx.service.start(ctx.characterId, ctx.sessionId)
    ctx.service.speechStart()
    ctx.asr.callbacks?.onFinal("你好")

    ctx.advance(30_000)
    ctx.service.hangup({ playedSegments: ["s1"] })
    expect(ctx.messages.get(assistantId)?.data.call).toBeUndefined()

    ctx.service.handleChatEvent({
      type: "error",
      requestId: "req-1",
      sessionId: ctx.sessionId,
      messageId: assistantId,
      code: "cancelled",
      message: "已停止生成",
    } as ChatStreamPush)

    expect(ctx.messages.get(assistantId)?.data.content).toBe("第一句")
    expect(ctx.messages.get(assistantId)?.data.call).toEqual({
      durationMs: 30_000,
    })
    expect(ctx.emitted).toContainEqual({ type: "callRecorded" })
  })

  it("多段 TTS 并发预取（上限 3）且按段序发出音频", async () => {
    const ctx = setup()
    const assistantId = assistantDoc(ctx.messages, ctx.sessionId)
    ctx.chat.assistantId = assistantId

    let active = 0
    let maxActive = 0
    const resolvers = new Map<string, () => void>()
    ctx.tts.synthesize = (_entry, _key, _voice, text) => {
      ctx.tts.calls.push(text)
      active += 1
      maxActive = Math.max(maxActive, active)
      return new Promise((resolve) => {
        resolvers.set(text, () => {
          active -= 1
          resolve({ bytes: new Uint8Array([text.charCodeAt(0)]) })
        })
      })
    }

    ctx.service.start(ctx.characterId, ctx.sessionId)
    ctx.service.speechStart()
    ctx.asr.callbacks?.onFinal("你好")

    for (const seg of ["一", "二", "三", "四"]) {
      ctx.service.handleChatEvent({
        type: "segment",
        requestId: "req-1",
        sessionId: ctx.sessionId,
        messageId: assistantId,
        segment: { id: `s-${seg}`, kind: "text", text: seg },
      } as ChatStreamPush)
    }

    expect(ctx.tts.calls).toEqual(["一", "二", "三"])
    expect(maxActive).toBe(3)

    // 先完成第 2、3 段，不能越过第 1 段提前 emit
    resolvers.get("二")?.()
    resolvers.get("三")?.()
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(ctx.emitted.filter((e) => e.type === "assistantAudio")).toEqual([])
    expect(ctx.tts.calls).toEqual(["一", "二", "三", "四"])

    resolvers.get("一")?.()
    resolvers.get("四")?.()
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(
      ctx.emitted
        .filter((e) => e.type === "assistantAudio")
        .map((e) => e.segmentId),
    ).toEqual(["s-一", "s-二", "s-三", "s-四"])
  })
})
