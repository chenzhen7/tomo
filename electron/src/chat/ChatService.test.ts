import fs from "node:fs"
import os from "node:os"
import path from "node:path"

import { describe, expect, it } from "vitest"

import { makeAffinityView } from "../../../src/shared/affinity"
import {
  type ChatStreamPush,
  type EmotionView,
  type MessageSegmentView,
} from "../../../src/shared/chat"
import type { ChatModelConfig, ProviderConfig } from "../../../src/shared/providers"
import { NudgeBudgetExhaustedError } from "../../../src/shared/nudge"
import { openDatabase } from "../database/db"
import { CharacterRepository } from "../database/repository/CharacterRepository"
import { MemoryRepository } from "../database/repository/MemoryRepository"
import { MessageRepository } from "../database/repository/MessageRepository"
import { SessionRepository } from "../database/repository/SessionRepository"
import { SettingsRepository } from "../database/repository/SettingsRepository"
import { MemoryService } from "./MemoryService"
import {
  createChatService,
  type ChatService,
  type ChatAffinitySource,
  type ChatEmotionSource,
  type ChatProviderSource,
  type ChatStickerSource,
  type ChatVoiceSource,
} from "./ChatService"
import type { ProviderStreamRequest } from "./provider/ProviderRegistry"
import type { ChatStreamEvent } from "./provider/types"
import { SummaryService } from "./SummaryService"
import { TokenEstimator } from "./TokenEstimator"
import { ChatAudioStore } from "./tts/ChatAudioStore"
import { TtsError } from "./tts/errors"
import type { VoiceJob, VoiceRound } from "./tts/types"

const PROVIDER: ProviderConfig = {
  id: "p1",
  kind: "openai-compatible",
  label: "测试",
  baseURL: "https://example.com/v1",
}

const MODEL: ChatModelConfig = {
  providerId: "p1",
  vendor: "custom",
  model: "fake",
  maxTokens: 256,
  contextWindow: 128_000,
}

function setup(options: {
  stream: (
    signal: AbortSignal,
    request: ProviderStreamRequest,
  ) => AsyncIterable<ChatStreamEvent>
  /** null = 模拟「尚未配置聊天模型」；省略 = 用默认模型 */
  model?: ChatModelConfig | null
  /** 工作快照正文（槽位 5）；省略 = 不注入 */
  workContext?: string | null
  /** 贴纸门控掷骰；省略 = 恒为 0（必过） */
  random?: () => number
  /** 本轮冻结的语音配置；省略/null = 纯文字 */
  voiceRound?: VoiceRound | null
}) {
  const db = openDatabase(":memory:")
  const characters = new CharacterRepository(db)
  const sessions = new SessionRepository(db)
  const messages = new MessageRepository(db)
  const settings = new SettingsRepository(db)
  const memoryRepo = new MemoryRepository(db)
  const characterId = characters.create("角色A")
  settings.setActiveCharacter(characterId)

  const emitted: ChatStreamEvent[] = []
  const chatEvents: unknown[] = []
  let sequence = 0

  const providers: ChatProviderSource = {
    config: () => PROVIDER,
    stream: (_providerId, request) => options.stream(request.signal, request),
  }

  const emit = (event: ChatStreamPush) => {
    chatEvents.push(event)
    if (event.type === "delta") {
      emitted.push({ type: "text", text: event.text })
    } else if (event.type === "done") {
      emitted.push({ type: "done", finishReason: event.finishReason })
    } else if (event.type === "error") {
      emitted.push({ type: "error", code: event.code, message: event.message })
    }
  }
  const summaries = new SummaryService({
    sessions,
    messages,
    settings,
    models: {
      resolveSummaryModelConfig: () =>
        options.model === null ? null : (options.model ?? MODEL),
    },
    providers,
    estimator: new TokenEstimator(settings),
    emit,
  })

  const emotionStore = new Map<number, EmotionView>()
  const emotionObserves: Array<{
    sessionId: number
    userText: string
    replyText: string
  }> = []
  const emotions: ChatEmotionSource = {
    get: (sessionId) => emotionStore.get(sessionId) ?? null,
    observe: (sessionId, userText, replyText) => {
      emotionObserves.push({ sessionId, userText, replyText })
    },
    forget: (sessionId) => {
      emotionStore.delete(sessionId)
    },
    shutdown: () => {
      emotionStore.clear()
    },
  }

  const stickerState = {
    characterIds: [] as string[],
    character: new Map<string, { file: string }>(),
    characterFileExists: true,
  }
  const stickers: ChatStickerSource = {
    characterIds: () => stickerState.characterIds,
    characterSticker: (_characterId, id) =>
      stickerState.character.get(id) ?? null,
    characterFileExists: () => stickerState.characterFileExists,
    characterUrl: (id, file) => `tomo-res://char/${id}/${file}`,
  }

  const memories = new MemoryService({
    memories: memoryRepo,
    sessions,
    settings,
    emit,
  })

  const audio = new ChatAudioStore(
    fs.mkdtempSync(path.join(os.tmpdir(), "tomo-chat-audio-")),
  )
  const voiceJobs: VoiceJob[] = []
  const voiceCalls: string[] = []
  const voices: ChatVoiceSource = {
    prepareRound: () => options.voiceRound ?? null,
    enqueue: (job) => voiceJobs.push(job),
    removeMessage: () => voiceCalls.push("message"),
    removeSession: () => voiceCalls.push("session"),
    removeCharacter: () => voiceCalls.push("character"),
    shutdown: () => voiceCalls.push("shutdown"),
  }

  const affinityCalls: { characterId: number; stickerSent: boolean }[] = []
  const affinity: ChatAffinitySource = {
    stage: () => "acquaintance",
    view: (characterId) =>
      makeAffinityView({ characterId, score: 0, chatRounds: 0, activeDays: 0 }),
    observeGeneration: (characterId, stickerSent) =>
      affinityCalls.push({ characterId, stickerSent }),
  }

  const chat = createChatService({
    sessions,
    messages,
    characters,
    settings,
    models: {
      resolveChatModel: () => {
        if (options.model === null) throw new Error("尚未配置聊天模型")
        return options.model ?? MODEL
      },
    },
    providers,
    summaries,
    workContext: () => options.workContext ?? null,
    emotions,
    characterSheetUrl: (id) => `tomo-res://char/${id}/sheet.png`,
    stickers,
    audio,
    voices,
    memories,
    affinity,
    emit,
    random: options.random ?? (() => 0),
    newId: () => `id-${++sequence}`,
  })

  return {
    db,
    characters,
    sessions,
    messages,
    settings,
    characterId,
    chat,
    memories,
    memoryRepo,
    emitted,
    chatEvents,
    emotionStore,
    emotionObserves,
    stickerState,
    voiceJobs,
    voiceCalls,
    audio,
    affinityCalls,
  }
}


function configureModel(settings: SettingsRepository, model: ChatModelConfig) {
  settings.setModels([
    {
      id: model.providerId,
      vendor: model.vendor,
      label: "测试",
      model: model.model,
      baseURL: "https://example.com/v1",
      contextWindow: model.contextWindow,
    },
  ])
  settings.setChatModelId(model.providerId)
}

async function waitIdle(chat: ChatService, sessionId: number) {
  for (let i = 0; i < 200; i++) {
    if (chat.activeRequestFor(sessionId) === null) return
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error("生成任务没有结束")
}

async function waitForAbort(signal: AbortSignal) {
  if (signal.aborted) return
  await new Promise<void>((resolve) => {
    signal.addEventListener("abort", () => resolve(), { once: true })
  })
}

function textStream(parts: string[], finishReason = "stop") {
  return async function* (): AsyncIterable<ChatStreamEvent> {
    for (const text of parts) yield { type: "text", text }
    yield {
      type: "usage",
      usage: { inputTokens: 20, outputTokens: 5 },
    }
    yield { type: "done", finishReason }
  }
}

function deltaText(events: unknown[]): string {
  return events
    .filter(
      (event): event is Extract<ChatStreamPush, { type: "delta" }> =>
        typeof event === "object" &&
        event !== null &&
        (event as { type?: unknown }).type === "delta",
    )
    .map((event) => event.text)
    .join("")
}

describe("ChatService", () => {
  it("新建会话不自动发消息，标题为「新会话」", () => {
    const { chat, characterId } = setup({ stream: textStream(["hi"]) })
    const bootstrap = chat.bootstrap()
    expect(bootstrap.characters[0]).toMatchObject({
      id: characterId,
      name: "角色A",
      petSheetUrl: `tomo-res://char/${characterId}/sheet.png`,
      hasBody: true,
      hasPersona: false,
    })

    const session = chat.createSession(characterId)
    expect(session.title).toBe("新会话")

    const view = chat.getMessages(session.id)
    expect(view.activeRequestId).toBeNull()
    expect(view.messages).toHaveLength(0)
  })

  it("有人格时 bootstrap 标 hasPersona，人格文本进入 Prompt 槽位 1", async () => {
    const { chat, characters, characterId, messages } = setup({
      stream: textStream(["hi"]),
    })
    characters.setPersona(characterId, "你是角色A，用短句说话。")

    expect(chat.bootstrap().characters[0].hasPersona).toBe(true)
    const session = chat.createSession(characterId)
    chat.send(session.id, "你好")
    await waitIdle(chat, session.id)

    const assistant = chat.getMessages(session.id).messages.at(-1)
    if (!assistant) throw new Error("缺少 assistant 消息")
    const slot = messages
      .promptOf(assistant.id)
      ?.find((item) => item.key === "main_prompt")
    expect(slot).toMatchObject({ slot: 1, content: "你是角色A，用短句说话。" })
    // 门面按需取快照：存在性校验走消息表，不存在的 id 明确报错
    expect(chat.promptOf(assistant.id)).toEqual(messages.promptOf(assistant.id))
    expect(() => chat.promptOf(99999)).toThrow("消息不存在")
  })

  it("上下文占用：未配置模型为 null；配置后随历史增长，窗口取自当前模型", async () => {
    const model = { ...MODEL, contextWindow: 8192 }
    const { chat, settings, characterId } = setup({
      // 不报 usage：避免真实数值把估算系数校准到别处，占用对比才单调
      stream: async function* () {
        yield { type: "text", text: "好" }
        yield { type: "done" }
      },
      model,
    })
    const session = chat.createSession(characterId)
    expect(chat.contextUsage(session.id)).toBeNull()

    configureModel(settings, model)
    const empty = chat.contextUsage(session.id)
    expect(empty?.contextWindow).toBe(8192)
    expect(empty?.usedTokens).toBeGreaterThan(0)

    chat.send(session.id, "今天天气不错")
    await waitIdle(chat, session.id)
    const after = chat.contextUsage(session.id)
    expect(after?.usedTokens).toBeGreaterThan(empty?.usedTokens ?? 0)
  })

  it("发送后追加 user + 流式 assistant，完成后落库 usage 与 generation", async () => {
    const { chat, characterId, messages, affinityCalls } = setup({
      stream: textStream(["你", "好"]),
    })
    const session = chat.createSession(characterId)
    const result = chat.send(session.id, "  你好呀  ")

    expect(result.messages).toHaveLength(2)
    expect(result.messages[0]).toMatchObject({ role: "user", content: "你好呀" })
    expect(result.messages[1]).toMatchObject({
      role: "assistant",
      status: "streaming",
      content: "",
    })
    expect(result.session.title).toBe("你好呀")

    await waitIdle(chat, session.id)

    const done = chat.getMessages(session.id)
    const assistant = done.messages[1]
    expect(assistant.status).toBe("complete")
    expect(assistant.content).toBe("你好")
    expect(assistant.generation).toMatchObject({
      providerId: "p1",
      model: "fake",
      inputTokens: 20,
      outputTokens: 5,
      finishReason: "stop",
    })
    const prompt = messages.promptOf(assistant.id)
    expect(prompt?.some((s) => s.key === "kernel")).toBe(true)
    expect(
      prompt?.some((s) => s.key === "user_input" && s.content === "你好呀"),
    ).toBe(true)

    // 落库的文档与视图一致（关窗重开依赖它）
    const rows = messages.list(session.id)
    expect(rows).toHaveLength(2)
    expect(rows[1].data.content).toBe("你好")
    // 成功生成计一次亲密度；没有贴纸
    expect(affinityCalls).toEqual([{ characterId, stickerSent: false }])
  })

  it("会话列表预览：新建为空，生成中取用户消息，完成后取角色回复", async () => {
    const { chat, characterId } = setup({ stream: textStream(["你", "好"]) })
    const session = chat.createSession(characterId)
    expect(session.preview).toBe("")

    const result = chat.send(session.id, "今天的雨好大")
    // 流式占位还没有正文：预览退回上一条用户消息，整轮生成期间不会空着
    expect(result.session.preview).toBe("今天的雨好大")

    await waitIdle(chat, session.id)
    const listed = chat.listSessions(characterId).find((s) => s.id === session.id)
    expect(listed?.preview).toBe("你好")
  })

  it("估算占用达到阈值后后台摘要写到书签消息，并推送 summary 事件", async () => {
    const { chat, characterId, messages, chatEvents } = setup({
      stream: textStream(["摘要"]),
      model: { ...MODEL, maxTokens: 512, contextWindow: 1792 },
    })
    const session = chat.createSession(characterId)
    for (let i = 0; i < 12; i++) {
      messages.create(session.id, i % 2 === 0 ? "user" : "assistant", "complete", {
        content: `${"字".repeat(100)}${i}`,
      })
    }

    chat.send(session.id, "最后一条")
    await waitIdle(chat, session.id)

    for (let i = 0; i < 200; i++) {
      if (chat.getSummary(session.id).summary !== null) break
      await new Promise((resolve) => setTimeout(resolve, 5))
    }

    const view = chat.getSummary(session.id)
    expect(view.summary?.text).toBe("摘要")
    expect(view.anchorMessageId).not.toBeNull()
    expect(view.coveredCount).toBeGreaterThan(0)
    expect(chatEvents).toContainEqual({ type: "summary", sessionId: session.id })
  })

  it("未配置模型时明确报错，不留下半条消息", () => {
    const { chat, characterId, messages } = setup({
      stream: textStream(["hi"]),
      model: null,
    })
    const session = chat.createSession(characterId)
    const before = messages.list(session.id).length
    expect(() => chat.send(session.id, "你好")).toThrow("尚未配置聊天模型")
    expect(messages.list(session.id)).toHaveLength(before)
  })

  it("同一会话同时只允许一个生成", async () => {
    const { chat, characterId } = setup({
      stream: async function* (signal) {
        yield { type: "text", text: "半" }
        await waitForAbort(signal)
        throw new Error("aborted")
      },
    })
    const session = chat.createSession(characterId)
    chat.send(session.id, "第一条")
    expect(() => chat.send(session.id, "第二条")).toThrow("正在生成")

    const requestId = chat.activeRequestFor(session.id)
    if (requestId) chat.cancel(requestId)
    await waitIdle(chat, session.id)
  })

  it("流式期间读取消息用内存文本，不倒退到上次落库", async () => {
    const { chat, characterId, settings } = setup({
      stream: async function* (signal) {
        yield { type: "text", text: "还没落库的部分" }
        await waitForAbort(signal)
        throw new Error("aborted")
      },
    })
    // 单气泡模式才有未定稿的流式正文；多气泡模式下未说完的尾巴不进 content
    settings.setMultiBubbleEnabled(false)
    const session = chat.createSession(characterId)
    const result = chat.send(session.id, "问题")

    let content = ""
    for (let i = 0; i < 100; i++) {
      content = chat.getMessages(session.id).messages.at(-1)?.content ?? ""
      if (content) break
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    expect(content).toBe("还没落库的部分")
    expect(chat.getMessages(session.id).activeRequestId).toBe(result.requestId)

    chat.cancel(result.requestId)
    await waitIdle(chat, session.id)
  })

  it("停止保留已生成内容，状态为 cancelled", async () => {
    const { chat, characterId, affinityCalls } = setup({
      stream: async function* (signal) {
        yield { type: "text", text: "说到一半" }
        await waitForAbort(signal)
        throw new Error("aborted")
      },
    })
    const session = chat.createSession(characterId)
    const result = chat.send(session.id, "讲个故事")
    const requestId = result.requestId
    chat.cancel(requestId)
    await waitIdle(chat, session.id)

    const assistant = chat.getMessages(session.id).messages.at(-1)
    expect(assistant).toMatchObject({
      role: "assistant",
      status: "cancelled",
      content: "说到一半",
    })
    expect(assistant?.generation?.error).toBe("已停止生成")
    // 取消不是成功生成，不计亲密度
    expect(affinityCalls).toEqual([])
  })

  it("重答覆盖最后一条助手正文，不产生候选，并刷新 created_at", async () => {
    let run = 0
    const { chat, characterId, messages, db } = setup({
      stream: async function* () {
        run++
        yield { type: "text", text: `回答${run}` }
        yield { type: "done", finishReason: "stop" }
      },
    })
    const session = chat.createSession(characterId)
    const first = chat.send(session.id, "问题")
    await waitIdle(chat, session.id)
    const assistantId = first.messages[1].id
    db.$client
      .prepare("UPDATE messages SET created_at = '2000-01-01T00:00:00.000Z' WHERE id = ?")
      .run(assistantId)

    // 旧快照先清空：重答必须把同一条消息的 Prompt 快照换成新一轮的
    messages.setPrompt(assistantId, [])
    const second = chat.regenerate(assistantId)
    expect(second.messages[1]).toMatchObject({
      role: "assistant",
      status: "streaming",
      content: "",
    })
    await waitIdle(chat, session.id)

    const after = chat.getMessages(session.id).messages[1]
    expect(after.content).toBe("回答2")
    const row = messages.get(assistantId)!
    expect(row.data.content).toBe("回答2")
    expect((row.data as unknown as Record<string, unknown>).variants).toBeUndefined()
    expect(row.createdAt).not.toBe("2000-01-01T00:00:00.000Z")
    expect(
      messages.promptOf(assistantId)?.some((slot) => slot.key === "user_input"),
    ).toBe(true)
  })

  it("只允许重答最后一条助手消息", async () => {
    let run = 0
    const { chat, characterId } = setup({
      stream: async function* () {
        run++
        yield { type: "text", text: `回答${run}` }
        yield { type: "done" }
      },
    })
    const session = chat.createSession(characterId)
    const first = chat.send(session.id, "问题")
    await waitIdle(chat, session.id)
    const oldAssistantId = first.messages[1].id

    chat.send(session.id, "第二个问题")
    await waitIdle(chat, session.id)

    expect(() => chat.regenerate(oldAssistantId)).toThrow("最后一条")
  })

  it("编辑旧消息删除后续并立即重新生成；删除目标及之后", async () => {
    const { chat, characterId } = setup({ stream: textStream(["回答"]) })
    const session = chat.createSession(characterId)

    chat.send(session.id, "问题")
    await waitIdle(chat, session.id)
    const view = chat.getMessages(session.id)
    const user = view.messages[0]

    const afterEdit = chat.editMessage(user.id, "改过的问题")
    expect(afterEdit.messages).toHaveLength(2)
    expect(afterEdit.messages[0].content).toBe("改过的问题")
    expect(afterEdit.messages[1]).toMatchObject({ status: "streaming" })
    await waitIdle(chat, session.id)
    expect(chat.getMessages(session.id).messages.at(-1)?.content).toBe("回答")

    const assistant = chat.getMessages(session.id).messages.at(-1)!
    expect(() => chat.editMessage(assistant.id, "改答")).toThrow("只能编辑用户消息")

    const afterDelete = chat.deleteMessage(assistant.id)
    expect(afterDelete).toHaveLength(1)
    expect(afterDelete[0].content).toBe("改过的问题")
    expect(() => chat.deleteMessage(99999)).toThrow("消息不存在")
  })

  it("工作快照进入 Prompt 槽位 5，并记录在生成快照里", async () => {
    const { chat, characterId, messages } = setup({
      stream: textStream(["嗯"]),
      workContext: "project: tomo\ntool_category: edit",
    })
    const session = chat.createSession(characterId)
    chat.send(session.id, "在忙什么")
    await waitIdle(chat, session.id)

    const assistant = chat.getMessages(session.id).messages.at(-1)
    if (!assistant) throw new Error("缺少 assistant 消息")
    const slot = messages
      .promptOf(assistant.id)
      ?.find((item) => item.key === "work_context")
    expect(slot).toMatchObject({ slot: 5, placement: "tail" })
    expect(slot?.content).toContain("project: tomo")
  })

  it("回复完成后用最后一条用户消息触发情绪分类", async () => {
    const { chat, characterId, emotionObserves } = setup({
      stream: textStream(["有点", "累"]),
    })
    const session = chat.createSession(characterId)
    chat.send(session.id, "今天加班到十点")
    await waitIdle(chat, session.id)

    expect(emotionObserves).toEqual([
      {
        sessionId: session.id,
        userText: "今天加班到十点",
        replyText: "有点累",
      },
    ])
  })

  it("getMessages 返回该会话当前情绪", () => {
    const { chat, characterId, emotionStore } = setup({
      stream: textStream(["嗯"]),
    })
    const session = chat.createSession(characterId)
    expect(chat.getMessages(session.id).emotion).toBeNull()

    emotionStore.set(session.id, {
      label: "joy",
      at: "2026-10-31T10:00:00.000Z",
    })
    expect(chat.getMessages(session.id).emotion).toEqual({
      label: "joy",
      at: "2026-10-31T10:00:00.000Z",
    })
  })

  it("Provider 上下文错误原样展示，不触发摘要", async () => {
    const { chat, characterId, chatEvents } = setup({
      stream: async function* () {
        yield {
          type: "error",
          code: "context_overflow",
          message: "maximum context length exceeded",
        }
      },
    })
    const session = chat.createSession(characterId)
    chat.send(session.id, "你好")
    await waitIdle(chat, session.id)

    const assistant = chat.getMessages(session.id).messages.at(-1)
    expect(assistant).toMatchObject({ status: "failed" })
    expect(assistant?.generation?.error).toBe("maximum context length exceeded")
    expect(chatEvents).toContainEqual(
      expect.objectContaining({
        type: "error",
        code: "context_overflow",
        message: "maximum context length exceeded",
      }),
    )
    expect(chat.getSummary(session.id).summary).toBeNull()
  })

  it("启动恢复把遗留 streaming 标记为 failed 并保留内容", () => {
    const { chat, characterId, messages } = setup({ stream: textStream(["hi"]) })
    const session = chat.createSession(characterId)
    const id = messages.create(session.id, "assistant", "streaming", {
      content: "未完成内容",
    })

    expect(chat.recoverInterrupted()).toBe(1)
    const row = messages.get(id)
    expect(row?.status).toBe("failed")
    expect(row?.data.content).toBe("未完成内容")
  })

  it("正常退出时同步落库并标记 cancelled", async () => {
    const { chat, characterId } = setup({
      stream: async function* (signal) {
        yield { type: "text", text: "退出前" }
        await waitForAbort(signal)
        throw new Error("aborted")
      },
    })
    const session = chat.createSession(characterId)
    chat.send(session.id, "问题")
    await new Promise((resolve) => setTimeout(resolve, 10))
    chat.shutdown()
    await new Promise((resolve) => setTimeout(resolve, 10))

    const assistant = chat.getMessages(session.id).messages.at(-1)
    expect(assistant).toMatchObject({ status: "cancelled", content: "退出前" })
    expect(chat.activeRequestFor(session.id)).toBeNull()
  })

  it("bootstrap 暴露当前模型的思考能力与全局状态", () => {
    const model: ChatModelConfig = {
      ...MODEL,
      vendor: "deepseek",
      model: "deepseek-flash",
    }
    const { chat, settings } = setup({ stream: textStream(["hi"]), model })
    configureModel(settings, model)

    const bootstrap = chat.bootstrap()
    expect(bootstrap.models[0].thinking).toMatchObject({
      mode: "switchable",
      levels: ["low", "high", "max"],
    })
    expect(bootstrap.thinking).toEqual({
      modelId: "p1",
      enabled: false,
      level: null,
    })
  })

  it("setThinking 按模型能力校验并写全局状态", () => {
    const model: ChatModelConfig = {
      ...MODEL,
      vendor: "deepseek",
      model: "deepseek-flash",
    }
    const { chat, settings } = setup({ stream: textStream(["hi"]), model })
    configureModel(settings, model)

    expect(chat.setThinking(true, "high").thinking).toEqual({
      modelId: "p1",
      enabled: true,
      level: "high",
    })
    expect(() => chat.setThinking(true, "medium")).toThrow("不支持")

    settings.setModels([
      {
        id: "p1",
        vendor: "glm",
        label: "测试",
        model: "glm-5.3",
        baseURL: "https://example.com/v1",
        contextWindow: 128_000,
      },
    ])
    settings.setThinkingState(null)
    expect(chat.setThinking(true, "max").thinking).toEqual({
      modelId: "p1",
      enabled: true,
      level: "max",
    })
    expect(() => chat.setThinking(false, null)).toThrow("不能关闭")
  })

  it("开启思考时请求带档位，reasoning 单独推送并落库", async () => {
    const requests: ProviderStreamRequest[] = []
    const model: ChatModelConfig = {
      ...MODEL,
      vendor: "deepseek",
      model: "deepseek-flash",
    }
    const { chat, characterId, settings, chatEvents } = setup({
      model,
      stream: async function* (_signal, request) {
        requests.push(request)
        yield { type: "reasoning", text: "先想" }
        yield { type: "reasoning", text: "再想" }
        yield { type: "text", text: "答" }
        yield { type: "done" }
      },
    })
    configureModel(settings, model)
    settings.setThinkingState({
      modelId: "p1",
      enabled: true,
      level: "high",
    })

    const session = chat.createSession(characterId)
    chat.send(session.id, "问")
    // 生成中改滑块只影响下一轮：本轮请求在发送瞬间已经冻结
    chat.setThinking(false, null)
    await waitIdle(chat, session.id)

    expect(requests[0].thinking).toEqual({ mode: "on", level: "high" })
    const assistant = chat.getMessages(session.id).messages.at(-1)
    expect(assistant?.content).toBe("答")
    expect(assistant?.reasoning?.text).toBe("先想再想")
    expect(assistant?.reasoning?.durationMs).toBeTypeOf("number")
    expect(chatEvents).toContainEqual(
      expect.objectContaining({ type: "reasoningDelta", text: "先想再想" }),
    )
    expect(chatEvents).toContainEqual(
      expect.objectContaining({
        type: "reasoningDone",
        durationMs: expect.any(Number),
      }),
    )
  })

  it("常思考但不返回文本的模型落一个隐藏思考块", async () => {
    const requests: ProviderStreamRequest[] = []
    const model: ChatModelConfig = {
      ...MODEL,
      vendor: "openai",
      model: "gpt-6-astra",
    }
    const { chat, characterId, settings, chatEvents } = setup({
      model,
      stream: async function* (_signal, request) {
        requests.push(request)
        yield { type: "text", text: "答" }
        yield { type: "done" }
      },
    })
    configureModel(settings, model)

    const session = chat.createSession(characterId)
    chat.send(session.id, "问")
    await waitIdle(chat, session.id)

    expect(requests[0].thinking).toEqual({ mode: "on", level: "medium" })
    expect(chatEvents).toContainEqual(
      expect.objectContaining({ type: "reasoningDone", hidden: true }),
    )
    const assistant = chat.getMessages(session.id).messages.at(-1)
    expect(assistant?.reasoning).toMatchObject({ text: "", hidden: true })
    expect(assistant?.reasoning?.durationMs).toBeTypeOf("number")
  })

  it("自定义兼容网关不控制思考，但返回的 reasoning 仍显示", async () => {
    const requests: ProviderStreamRequest[] = []
    const { chat, characterId } = setup({
      model: { ...MODEL, vendor: "custom" },
      stream: async function* (_signal, request) {
        requests.push(request)
        yield { type: "reasoning", text: "网关自己的思考" }
        yield { type: "text", text: "答" }
        yield { type: "done" }
      },
    })

    const session = chat.createSession(characterId)
    chat.send(session.id, "问")
    await waitIdle(chat, session.id)

    expect(requests[0].thinking).toBeUndefined()
    const assistant = chat.getMessages(session.id).messages.at(-1)
    expect(assistant?.reasoning?.text).toBe("网关自己的思考")
  })

  // ---------------------------------------------------------------- 贴纸

  it("角色贴纸：标记剥出正文，落成独立 sticker 段；流式不闪现标记", async () => {
    const { chat, characterId, chatEvents, stickerState } = setup({
      stream: textStream(["好呀", "[sticker:开心]"]),
    })
    stickerState.characterIds = ["开心"]
    stickerState.character.set("开心", { file: "c.png" })
    const session = chat.createSession(characterId)
    chat.send(session.id, "在吗")
    await waitIdle(chat, session.id)

    const assistant = chat.getMessages(session.id).messages.at(-1)
    expect(assistant?.content).toBe("好呀")
    expect(assistant?.segments).toEqual([
      expect.objectContaining({ kind: "text", text: "好呀" }),
      {
        id: expect.any(String),
        kind: "sticker",
        sticker: {
          id: "开心",
          url: `tomo-res://char/${characterId}/c.png`,
        },
      },
    ])
    // 多气泡模式不推 delta；标记不会作为文字出现在任何段里
    expect(deltaText(chatEvents)).toBe("")
    expect(chatEvents).toContainEqual(
      expect.objectContaining({
        type: "segment",
        segment: expect.objectContaining({ kind: "text", text: "好呀" }),
      }),
    )
    const done = chatEvents.find(
      (event) =>
        typeof event === "object" &&
        event !== null &&
        (event as { type?: unknown }).type === "done",
    ) as { segments?: MessageSegmentView[] } | undefined
    expect(
      done?.segments?.some((segment) => segment.kind === "sticker"),
    ).toBe(true)
  })

  it("未知 ID 剥离标记但不落贴纸；文件缺失时 URL 为 null", async () => {
    const unknown = setup({ stream: textStream(["好呀[sticker:未知]"]) })
    unknown.stickerState.characterIds = ["开心"]
    unknown.stickerState.character.set("开心", { file: "c.png" })
    const session = unknown.chat.createSession(unknown.characterId)
    unknown.chat.send(session.id, "在吗")
    await waitIdle(unknown.chat, session.id)
    const assistant = unknown.chat.getMessages(session.id).messages.at(-1)
    expect(assistant?.content).toBe("好呀")
    expect(
      assistant?.segments?.some((segment) => segment.kind === "sticker"),
    ).toBe(false)

    const missing = setup({ stream: textStream(["好呀[sticker:开心]"]) })
    missing.stickerState.characterIds = ["开心"]
    missing.stickerState.character.set("开心", { file: "c.png" })
    missing.stickerState.characterFileExists = false
    const s2 = missing.chat.createSession(missing.characterId)
    missing.chat.send(s2.id, "在吗")
    await waitIdle(missing.chat, s2.id)
    expect(
      missing.chat
        .getMessages(s2.id)
        .messages.at(-1)
        ?.segments?.find((segment) => segment.kind === "sticker"),
    ).toEqual({
      id: expect.any(String),
      kind: "sticker",
      sticker: { id: "开心", url: null },
    })
  })

  it("频率门控拒绝时只剥标记；纯贴纸回复跳过门控且跳过情绪分类", async () => {
    const rejected = setup({
      stream: textStream(["好呀[sticker:开心]"]),
      random: () => 0.99,
    })
    rejected.stickerState.characterIds = ["开心"]
    rejected.stickerState.character.set("开心", { file: "c.png" })
    const s1 = rejected.chat.createSession(rejected.characterId)
    rejected.chat.send(s1.id, "在吗")
    await waitIdle(rejected.chat, s1.id)
    expect(
      rejected.chat
        .getMessages(s1.id)
        .messages.at(-1)
        ?.segments?.some((segment) => segment.kind === "sticker"),
    ).toBe(false)

    const pure = setup({
      stream: textStream(["[sticker:开心]"]),
      random: () => 0.99,
    })
    pure.stickerState.characterIds = ["开心"]
    pure.stickerState.character.set("开心", { file: "c.png" })
    const s2 = pure.chat.createSession(pure.characterId)
    pure.chat.send(s2.id, "在吗")
    await waitIdle(pure.chat, s2.id)
    const assistant = pure.chat.getMessages(s2.id).messages.at(-1)
    expect(assistant?.content).toBe("")
    expect(
      assistant?.segments?.find((segment) => segment.kind === "sticker"),
    ).toMatchObject({ sticker: { id: "开心" } })
    expect(pure.emotionObserves).toHaveLength(0)
  })

  it("频率开启且角色有贴纸：Prompt 槽位 3 注入可用的 ID", async () => {
    const requests: ProviderStreamRequest[] = []
    const { chat, characterId, settings, stickerState } = setup({
      stream: (_signal, request) => {
        requests.push(request)
        return textStream(["好呀"])()
      },
    })
    settings.setCharacterStickerFrequency(characterId, "frequent")
    stickerState.characterIds = ["开心"]
    stickerState.character.set("开心", { file: "c.png" })

    const session = chat.createSession(characterId)
    chat.send(session.id, "在吗")
    await waitIdle(chat, session.id)

    expect(requests[0].system).toContain("【可用表情包】")
    expect(requests[0].system).toContain("- 开心")
  })

  it("频率为关：Prompt 不注入目录，模型写了标记也不落贴纸", async () => {
    const requests: ProviderStreamRequest[] = []
    const { chat, characterId, settings, stickerState } = setup({
      stream: (_signal, request) => {
        requests.push(request)
        return textStream(["好呀[sticker:开心]"])()
      },
    })
    stickerState.characterIds = ["开心"]
    stickerState.character.set("开心", { file: "c.png" })
    settings.setCharacterStickerFrequency(characterId, "off")

    const session = chat.createSession(characterId)
    chat.send(session.id, "在吗")
    await waitIdle(chat, session.id)

    expect(requests[0].system).not.toContain("【可用表情包】")
    const assistant = chat.getMessages(session.id).messages.at(-1)
    expect(assistant?.content).toBe("好呀")
    expect(
      assistant?.segments?.some((segment) => segment.kind === "sticker"),
    ).toBe(false)
  })

  // ---------------------------------------------------------------- 多气泡

  it("多气泡：按句末标点切段，content 是文本段拼接，逐段推送", async () => {
    const { chat, characterId, messages, chatEvents } = setup({
      stream: textStream(["第一句。第二句！", "第三句没有标点"]),
    })
    const session = chat.createSession(characterId)
    chat.send(session.id, "开聊")
    await waitIdle(chat, session.id)

    const assistant = chat.getMessages(session.id).messages.at(-1)
    expect(
      assistant?.segments?.map((segment) =>
        segment.kind === "text" ? segment.text : "[sticker]",
      ),
    ).toEqual(["第一句", "第二句！", "第三句没有标点"])
    expect(assistant?.content).toBe("第一句第二句！第三句没有标点")
    expect(deltaText(chatEvents)).toBe("")

    const pushed = chatEvents.filter(
      (event) =>
        typeof event === "object" &&
        event !== null &&
        (event as { type?: unknown }).type === "segment",
    ) as Array<{ segment: MessageSegmentView }>
    expect(
      pushed.map((event) =>
        event.segment.kind === "text" ? event.segment.text : "[sticker]",
      ),
    ).toEqual(["第一句", "第二句！", "第三句没有标点"])

    // 终态整份文档也带了同样的段
    const row = messages.get(assistant!.id)
    expect(row?.data.content).toBe("第一句第二句！第三句没有标点")
    expect(row?.data.segments).toHaveLength(3)
  })

  it("关闭多气泡：正文不切分、贴纸归末尾，流式仍推 delta", async () => {
    const { chat, characterId, settings, chatEvents, stickerState } = setup({
      stream: textStream(["第一句。", "第二句！[sticker:开心]"]),
    })
    settings.setMultiBubbleEnabled(false)
    stickerState.characterIds = ["开心"]
    stickerState.character.set("开心", { file: "c.png" })
    const session = chat.createSession(characterId)
    chat.send(session.id, "开聊")
    await waitIdle(chat, session.id)

    const assistant = chat.getMessages(session.id).messages.at(-1)
    expect(assistant?.content).toBe("第一句。第二句！")
    expect(assistant?.segments).toEqual([
      expect.objectContaining({ kind: "text", text: "第一句。第二句！" }),
      expect.objectContaining({ kind: "sticker" }),
    ])
    expect(deltaText(chatEvents)).toBe("第一句。第二句！")
  })

  // ---------------------------------------------------------------- 长期记忆

  it("工具调用：执行记忆写入后继续生成，只落一条 assistant 消息", async () => {
    const requests: ProviderStreamRequest[] = []
    const { chat, characterId, memoryRepo, chatEvents } = setup({
      stream: async function* (_signal, request) {
        requests.push(request)
        if (requests.length === 1) {
          yield {
            type: "tool_call",
            call: {
              id: "call_1",
              name: "memory_write",
              arguments: { description: "偏好", content: "不喜欢被夸" },
              argumentsText: '{"description":"偏好","content":"不喜欢被夸"}',
            },
          }
          yield {
            type: "usage",
            usage: { inputTokens: 10, outputTokens: 2 },
          }
          yield { type: "done", finishReason: "tool_calls" }
          return
        }
        yield { type: "text", text: "记住啦" }
        yield { type: "usage", usage: { inputTokens: 20, outputTokens: 3 } }
        yield { type: "done", finishReason: "stop" }
      },
    })
    const session = chat.createSession(characterId)
    chat.send(session.id, "请记住我不喜欢被夸")
    await waitIdle(chat, session.id)

    expect(requests).toHaveLength(2)
    expect(requests[0]?.tools?.map((tool) => tool.name)).toContain(
      "memory_write",
    )
    expect(requests[1]?.messages.at(-1)).toMatchObject({
      role: "tool",
      toolCallId: "call_1",
      isError: false,
    })

    const messages = chat.getMessages(session.id).messages
    // 用户 + 一条合并后的 assistant
    expect(messages).toHaveLength(2)
    expect(messages.at(-1)).toMatchObject({
      role: "assistant",
      content: "记住啦",
      status: "complete",
    })
    expect(messages.at(-1)?.generation?.inputTokens).toBe(30)
    expect(messages.at(-1)?.generation?.outputTokens).toBe(5)

    const stored = memoryRepo.list(characterId)
    expect(stored).toHaveLength(1)
    expect(stored[0]?.description).toBe("偏好")
    expect(stored[0]?.sourceExcerpt).toBe("请记住我不喜欢被夸")
    expect(
      chatEvents.some(
        (event) =>
          typeof event === "object" &&
          event !== null &&
          (event as { type?: unknown }).type === "memoryChanged",
      ),
    ).toBe(true)
  })

  it("工具业务错误作为结果回填，模型可继续", async () => {
    const requests: ProviderStreamRequest[] = []
    const { chat, characterId } = setup({
      stream: async function* (_signal, request) {
        requests.push(request)
        if (requests.length === 1) {
          yield {
            type: "tool_call",
            call: {
              id: "call_1",
              name: "memory_read",
              arguments: { id: 999 },
              argumentsText: '{"id":999}',
            },
          }
          yield { type: "done", finishReason: "tool_calls" }
          return
        }
        yield { type: "text", text: "没找到这条记忆" }
        yield { type: "done", finishReason: "stop" }
      },
    })
    const session = chat.createSession(characterId)
    chat.send(session.id, "查一下")
    await waitIdle(chat, session.id)

    const toolMessage = requests[1]?.messages.at(-1)
    expect(toolMessage).toMatchObject({ role: "tool", isError: true })
    expect(toolMessage?.content).toContain("记忆不存在")
    expect(chat.getMessages(session.id).messages.at(-1)?.content).toBe(
      "没找到这条记忆",
    )
  })

  it("工具轮次达到上限后终止并给出可见错误", async () => {
    const requests: ProviderStreamRequest[] = []
    const { chat, characterId } = setup({
      stream: async function* (_signal, request) {
        requests.push(request)
        yield {
          type: "tool_call",
          call: {
            id: `call_${requests.length}`,
            name: "memory_read",
            arguments: { id: 1 },
            argumentsText: '{"id":1}',
          },
        }
        yield { type: "done", finishReason: "tool_calls" }
      },
    })
    const session = chat.createSession(characterId)
    chat.send(session.id, "查")
    await waitIdle(chat, session.id)

    expect(requests).toHaveLength(4)
    expect(chat.getMessages(session.id).messages.at(-1)).toMatchObject({
      status: "failed",
    })
    expect(
      chat.getMessages(session.id).messages.at(-1)?.generation?.error,
    ).toContain("上限")
  })

  it("全局暂停时不发 tools、不注入记忆槽位", async () => {
    const requests: ProviderStreamRequest[] = []
    const { chat, characterId, settings, messages } = setup({
      stream: async function* (_signal, request) {
        requests.push(request)
        yield { type: "text", text: "嗯" }
        yield { type: "done", finishReason: "stop" }
      },
    })
    settings.setMemoryToolsPaused(true)
    const session = chat.createSession(characterId)
    chat.send(session.id, "你好")
    await waitIdle(chat, session.id)

    expect(requests[0]?.tools).toBeUndefined()
    const assistant = chat.getMessages(session.id).messages.at(-1)
    if (!assistant) throw new Error("缺少 assistant 消息")
    const prompt = messages.promptOf(assistant.id)
    expect(prompt?.some((slot) => slot.key === "memory_tools")).toBe(false)
    expect(prompt?.some((slot) => slot.key === "memory_index")).toBe(false)
  })

  describe("聊天语音", () => {
    const VOICE_ROUND: VoiceRound = {
      entryId: "tts-1",
      voiceId: "v1",
      model: "s3-pro",
    }
    const VOICE_MP3 = new Uint8Array([0x49, 0x44, 0x33, 0x00])

    it("多气泡每段都能发言，且按段顺序入队", async () => {
      // MAX_TEXT_SEGMENTS = 5，低于 VOICE_MAX_PER_ROUND(6)：本轮全部分段都应入队，
      // 不再出现尾段只能留文字的情况
      const { chat, characterId, voiceJobs } = setup({
        stream: textStream([
          "第一句话呀。第二句话呀。第三句话呀。第四句话呀。第五句话呀。",
        ]),
        voiceRound: VOICE_ROUND,
      })
      const session = chat.createSession(characterId)
      chat.send(session.id, "你好")
      await waitIdle(chat, session.id)

      expect(voiceJobs.map((job) => job.text)).toEqual([
        "第一句话呀",
        "第二句话呀",
        "第三句话呀",
        "第四句话呀",
        "第五句话呀",
      ])
    })

    it("同一段只推一次 segment 事件，占位标记不重复下发", async () => {
      const { chat, characterId, chatEvents } = setup({
        stream: textStream(["第一句话呀。"]),
        voiceRound: VOICE_ROUND,
      })
      const session = chat.createSession(characterId)
      chat.send(session.id, "你好")
      await waitIdle(chat, session.id)

      const segmentEvents = chatEvents.filter(
        (event): event is Extract<ChatStreamPush, { type: "segment" }> =>
          typeof event === "object" &&
          event !== null &&
          (event as { type?: unknown }).type === "segment",
      )
      expect(segmentEvents).toHaveLength(1)
      expect(segmentEvents[0].segment).toMatchObject({ voicePending: true })
    })

    it("单气泡整轮只入队一条；不合格段不入队", async () => {
      const single = setup({
        stream: textStream(["第一句话呀。第二句话呀。"]),
        voiceRound: VOICE_ROUND,
      })
      single.settings.setMultiBubbleEnabled(false)
      const firstSession = single.chat.createSession(single.characterId)
      single.chat.send(firstSession.id, "你好")
      await waitIdle(single.chat, firstSession.id)
      expect(single.voiceJobs).toHaveLength(1)
      // 单气泡模式不推分段：占位标记随终态 done 的 segments 一起下发
      expect(
        single.chatEvents.filter(
          (event) =>
            typeof event === "object" &&
            event !== null &&
            (event as { type?: unknown }).type === "segment",
        ),
      ).toHaveLength(0)
      const done = single.chatEvents.find(
        (event) =>
          typeof event === "object" &&
          event !== null &&
          (event as { type?: unknown }).type === "done",
      ) as { segments?: MessageSegmentView[] } | undefined
      expect(done?.segments?.[0]).toMatchObject({ voicePending: true })

      const unqualified = setup({
        stream: textStream(["打开 https://example.com 看看。"]),
        voiceRound: VOICE_ROUND,
      })
      const secondSession = unqualified.chat.createSession(
        unqualified.characterId,
      )
      unqualified.chat.send(secondSession.id, "你好")
      await waitIdle(unqualified.chat, secondSession.id)
      expect(unqualified.voiceJobs).toHaveLength(0)
    })

    it("语音失败只发一次 voiceError，段落文字不受影响", async () => {
      const { chat, characterId, voiceJobs, chatEvents } = setup({
        stream: textStream(["第一句话呀。"]),
        voiceRound: VOICE_ROUND,
      })
      const session = chat.createSession(characterId)
      chat.send(session.id, "你好")
      await waitIdle(chat, session.id)

      const job = voiceJobs[0]
      expect(job).toBeDefined()
      job.onError(new TtsError("server", "boom"), job.segmentId)
      job.onError(new TtsError("server", "boom again"), job.segmentId)

      const errors = chatEvents.filter(
        (event): event is Extract<ChatStreamPush, { type: "voiceError" }> =>
          typeof event === "object" &&
          event !== null &&
          (event as { type?: unknown }).type === "voiceError",
      )
      expect(errors).toHaveLength(1)
      const assistant = chat.getMessages(session.id).messages[1]
      expect(assistant.content).toContain("第一句话呀")
      const segment = assistant.segments[0]
      expect(segment?.kind).toBe("text")
      if (segment?.kind === "text") expect(segment.voice).toBeUndefined()
    })

    it("语音段先按 voicePending 占位推送，失败后回退成文字段", async () => {
      const { chat, characterId, voiceJobs, chatEvents } = setup({
        stream: textStream(["第一句话呀。"]),
        voiceRound: VOICE_ROUND,
      })
      const session = chat.createSession(characterId)
      chat.send(session.id, "你好")
      await waitIdle(chat, session.id)

      const segmentEvents = () =>
        chatEvents.filter(
          (event): event is Extract<ChatStreamPush, { type: "segment" }> =>
            typeof event === "object" &&
            event !== null &&
            (event as { type?: unknown }).type === "segment",
        )
      // 合成未完成：段事件带占位标记，渲染层据此先画语音气泡
      expect(segmentEvents().at(-1)?.segment).toMatchObject({
        kind: "text",
        text: "第一句话呀",
        voicePending: true,
      })

      const job = voiceJobs[0]
      expect(job).toBeDefined()
      job.onError(new TtsError("server", "boom"), job.segmentId)

      // 失败：撤掉占位，推一次不带语音的段
      expect(segmentEvents().at(-1)?.segment).not.toHaveProperty(
        "voicePending",
      )
    })

    it("合成成功挂回消息、落库并推送 voice 事件", async () => {
      const { chat, characterId, voiceJobs, chatEvents, audio } = setup({
        stream: textStream(["第一句话呀。"]),
        voiceRound: VOICE_ROUND,
      })
      const session = chat.createSession(characterId)
      chat.send(session.id, "你好")
      await waitIdle(chat, session.id)

      const assistant = chat.getMessages(session.id).messages[1]
      const written = await audio.write(
        {
          characterId,
          sessionId: session.id,
          messageId: assistant.id,
        },
        VOICE_MP3,
      )
      const job = voiceJobs[0]
      job.onDone({ file: written.file })

      const updated = chat.getMessages(session.id).messages[1]
      expect(updated.segments[0]).toMatchObject({
        kind: "text",
        text: "第一句话呀",
        voice: { url: audio.url(written.file) },
      })
      const voiceEvent = chatEvents.find(
        (event): event is Extract<ChatStreamPush, { type: "voice" }> =>
          typeof event === "object" &&
          event !== null &&
          (event as { type?: unknown }).type === "voice" &&
          (event as { segmentId?: unknown }).segmentId === job.segmentId,
      )
      expect(voiceEvent?.segment).toMatchObject({
        kind: "text",
        text: "第一句话呀",
        voice: { url: audio.url(written.file) },
      })
      expect(voiceEvent?.segment).not.toHaveProperty("voicePending")
    })

    it("删消息调用语音清理；退出 shutdown 一并关闭队列", async () => {
      const { chat, characterId, voiceCalls } = setup({
        stream: textStream(["第一句话呀。"]),
        voiceRound: VOICE_ROUND,
      })
      const session = chat.createSession(characterId)
      chat.send(session.id, "你好")
      await waitIdle(chat, session.id)

      const assistant = chat.getMessages(session.id).messages[1]
      chat.deleteMessage(assistant.id)
      expect(voiceCalls).toContain("message")

      chat.shutdown()
      expect(voiceCalls).toContain("shutdown")
    })

    it("语音开启时注入语音标记指令，关闭时不注入", async () => {
      const withoutVoice = setup({
        stream: textStream(["第一句话呀。"]),
      })
      const withVoice = setup({
        stream: textStream(["第一句话呀。"]),
        voiceRound: VOICE_ROUND,
      })
      const a = withoutVoice.chat.createSession(withoutVoice.characterId)
      withoutVoice.chat.send(a.id, "你好")
      await waitIdle(withoutVoice.chat, a.id)

      const b = withVoice.chat.createSession(withVoice.characterId)
      withVoice.chat.send(b.id, "你好")
      await waitIdle(withVoice.chat, b.id)

      const assistantA = withoutVoice.chat.getMessages(a.id).messages.at(-1)
      const assistantB = withVoice.chat.getMessages(b.id).messages.at(-1)
      if (!assistantA || !assistantB) throw new Error("缺少 assistant 消息")
      const promptA = withoutVoice.messages.promptOf(assistantA.id)
      const promptB = withVoice.messages.promptOf(assistantB.id)

      expect(promptA?.some((slot) => slot.key === "voice_style")).toBe(false)
      const voiceSlot = promptB?.find((slot) => slot.key === "voice_style")
      expect(voiceSlot).toMatchObject({
        slot: 7,
        placement: "tail",
        role: "user",
      })
      expect(voiceSlot?.content).toContain("没写标记的句子会按正常语气朗读")
      // 除了语音指令，其余槽位与纯文字轮完全一致
      expect(promptB?.filter((slot) => slot.key !== "voice_style")).toEqual(
        promptA,
      )
    })

    it("单气泡轮次的语音指令不要求每句都写", async () => {
      const { chat, characterId, messages, settings } = setup({
        stream: textStream(["第一句话呀。"]),
        voiceRound: VOICE_ROUND,
      })
      settings.setMultiBubbleEnabled(false)
      const session = chat.createSession(characterId)
      chat.send(session.id, "你好")
      await waitIdle(chat, session.id)
      const assistant = chat.getMessages(session.id).messages.at(-1)
      if (!assistant) throw new Error("缺少 assistant 消息")
      const slot = messages
        .promptOf(assistant.id)
        ?.find((item) => item.key === "voice_style")
      expect(slot?.content).toContain("每个自然段最多两个语气提示")
    })

    it("drama-3 轮次注入导演指令风格的语音标记指令", async () => {
      const { chat, characterId, messages } = setup({
        stream: textStream(["第一句话呀。"]),
        voiceRound: { ...VOICE_ROUND, model: "drama-3" },
      })
      const session = chat.createSession(characterId)
      chat.send(session.id, "你好")
      await waitIdle(chat, session.id)
      const assistant = chat.getMessages(session.id).messages.at(-1)
      if (!assistant) throw new Error("缺少 assistant 消息")
      const slot = messages
        .promptOf(assistant.id)
        ?.find((item) => item.key === "voice_style")
      expect(slot?.content).toContain("像给配音演员讲戏一样")
    })

    it("语音标记只进 TTS，展示正文与落库都不含标记", async () => {
      const { chat, characterId, voiceJobs } = setup({
        stream: textStream(["[sad]第一句话呀。[gentle]第二句话呀。"]),
        voiceRound: VOICE_ROUND,
      })
      const session = chat.createSession(characterId)
      chat.send(session.id, "你好")
      await waitIdle(chat, session.id)

      expect(voiceJobs.map((job) => job.text)).toEqual([
        "[sad]第一句话呀",
        "[gentle]第二句话呀",
      ])
      const assistant = chat.getMessages(session.id).messages[1]
      expect(assistant.content).toBe("第一句话呀第二句话呀")
      expect(assistant.content).not.toContain("[")
    })

    it("drama-3 成对标签只进 TTS，展示正文与落库都剥离", async () => {
      const { chat, characterId, voiceJobs } = setup({
        stream: textStream(["<whisper>第一句话</whisper>呀。"]),
        voiceRound: { ...VOICE_ROUND, model: "drama-3" },
      })
      const session = chat.createSession(characterId)
      chat.send(session.id, "你好")
      await waitIdle(chat, session.id)

      expect(voiceJobs.map((job) => job.text)).toEqual([
        "<whisper>第一句话</whisper>呀",
      ])
      const assistant = chat.getMessages(session.id).messages[1]
      expect(assistant.content).toBe("第一句话呀")
      expect(assistant.content).not.toContain("<whisper>")
    })

    it("没有语音的轮次不解析方括号", async () => {
      const { chat, characterId } = setup({
        stream: textStream(["[sad]第一句话呀。"]),
      })
      const session = chat.createSession(characterId)
      chat.send(session.id, "你好")
      await waitIdle(chat, session.id)
      const assistant = chat.getMessages(session.id).messages[1]
      expect(assistant.content).toBe("[sad]第一句话呀")
    })
  })
})

describe("角色当前会话指针", () => {
  it("没有会话时新建一条「新会话」，并把指针指向它", () => {
    const { chat, characterId } = setup({ stream: textStream(["hi"]) })
    expect(chat.currentSession(characterId)).toBeNull()

    const session = chat.ensureCurrentSession(characterId)
    expect(session.title).toBe("新会话")
    expect(chat.listSessions(characterId)).toHaveLength(1)
    expect(chat.currentSession(characterId)?.id).toBe(session.id)
  })

  it("并入当前会话，而不是 updatedAt 最新的一条", () => {
    const { chat, sessions, characterId } = setup({ stream: textStream(["hi"]) })
    const older = chat.createSession(characterId)
    const newer = chat.createSession(characterId)
    // 新建会话即设为当前：最后建的那条胜出
    expect(chat.currentSession(characterId)?.id).toBe(newer.id)

    // 另一条会话更晚更新，也不会抢走当前指针
    sessions.touch(older.id, "2027-01-01T00:00:00.000Z")
    expect(chat.currentSession(characterId)?.id).toBe(newer.id)
    expect(chat.ensureCurrentSession(characterId).id).toBe(newer.id)

    // 打开旧会话才改写当前指针
    chat.openSession(older.id)
    expect(chat.currentSession(characterId)?.id).toBe(older.id)
    expect(chat.ensureCurrentSession(characterId).id).toBe(older.id)
  })

  it("删除当前会话时回退到最近更新的剩余会话", () => {
    const { chat, characters, sessions, characterId } = setup({
      stream: textStream(["hi"]),
    })
    const older = chat.createSession(characterId)
    const newer = chat.createSession(characterId)
    sessions.touch(older.id, "2027-01-01T00:00:00.000Z")

    chat.deleteSession(newer.id)
    // 指针在删除当下就已回退，而不是等下一次读取才惰性修复
    expect(characters.get(characterId)?.currentSessionId).toBe(older.id)
    expect(chat.currentSession(characterId)?.id).toBe(older.id)
  })

  it("删除最后一条会话时清空指针", () => {
    const { chat, characterId } = setup({ stream: textStream(["hi"]) })
    const session = chat.createSession(characterId)
    chat.deleteSession(session.id)
    expect(chat.currentSession(characterId)).toBeNull()
  })

  it("按角色隔离，别的角色的当前会话不参与", () => {
    const { chat, characters, characterId } = setup({
      stream: textStream(["hi"]),
    })
    const other = characters.create("角色B")
    chat.createSession(other)

    expect(chat.ensureCurrentSession(characterId).characterId).toBe(characterId)
    expect(chat.listSessions(characterId)).toHaveLength(1)
  })

  it("发送时按普通新会话的规则用首句改名", async () => {
    const { chat, sessions, characterId } = setup({
      stream: textStream(["回答"]),
    })
    const session = chat.ensureCurrentSession(characterId)
    chat.send(session.id, "你好呀今天吃什么")
    await waitIdle(chat, session.id)
    expect(sessions.get(session.id)?.title).toBe("你好呀今天吃什么")
  })
})

describe("聊天启动数据与全局搜索", () => {
  it("按真实消息活动排序：点开角色或新建空会话都不改变顺序", () => {
    const { chat, characters, sessions, messages, settings, characterId } =
      setup({
        stream: textStream(["hi"]),
      })
    const b = characters.create("角色B")
    const aSession = chat.createSession(characterId)
    const bSession = chat.createSession(b)
    messages.create(aSession.id, "user", "complete", { content: "早" })
    messages.create(bSession.id, "user", "complete", { content: "早" })
    sessions.touch(aSession.id, "2026-01-01T00:00:00.000Z")
    sessions.touch(bSession.id, "2026-02-01T00:00:00.000Z")
    const c = characters.create("角色C")
    settings.setActiveCharacter(characterId)

    const order = () => chat.bootstrap().characters.map((item) => item.id)

    // 激活角色不置顶：最近聊过的角色B在前
    expect(order()).toEqual([b, characterId, c])
    expect(chat.bootstrap().characters[0].currentSession?.id).toBe(bSession.id)
    expect(chat.bootstrap().characters[1].currentSession?.id).toBe(aSession.id)
    expect(chat.bootstrap().characters[2].currentSession).toBeNull()

    // 点开没有会话的角色会自动建空会话，但这不算活跃
    const emptySession = chat.createSession(c)
    expect(order()).toEqual([b, characterId, c])

    // 打开旧会话只是浏览，同样不该重排
    chat.openSession(aSession.id)
    expect(order()).toEqual([b, characterId, c])

    // 往空会话里发了消息，才移动到最前
    messages.create(emptySession.id, "user", "complete", { content: "在吗" })
    sessions.touch(emptySession.id, "2026-03-01T00:00:00.000Z")
    expect(order()).toEqual([c, b, characterId])
  })

  it("搜索同时匹配角色名与会话标题，并带上所属角色", () => {
    const { chat, characters } = setup({
      stream: textStream(["hi"]),
    })
    const b = characters.create("阿雪")
    const session = chat.createSession(b)
    chat.renameSession(session.id, "报错排查")

    expect(
      chat.searchSessions("阿雪").characterMatches.map((c) => c.id),
    ).toEqual([b])
    const byTitle = chat.searchSessions("报错")
    expect(byTitle.sessionMatches.map((m) => m.session.id)).toEqual([
      session.id,
    ])
    expect(byTitle.sessionMatches[0].character.id).toBe(b)
    expect(chat.searchSessions("   ")).toEqual({
      characterMatches: [],
      sessionMatches: [],
    })
  })

  it("openSession 返回会话视图并把当前指针指向它", () => {
    const { chat, characterId } = setup({ stream: textStream(["hi"]) })
    const first = chat.createSession(characterId)
    const second = chat.createSession(characterId)
    expect(chat.currentSession(characterId)?.id).toBe(second.id)

    const view = chat.openSession(first.id)
    expect(view.session.id).toBe(first.id)
    expect(view.session.characterId).toBe(characterId)
    expect(chat.currentSession(characterId)?.id).toBe(first.id)
  })

  describe("主动搭话", () => {
    /** 造一段「聊过一轮」的历史；返回会话 id */
    function seededSession(
      ctx: ReturnType<typeof setup>,
    ): { sessionId: number; lastAssistantId: number } {
      const session = ctx.chat.createSession(ctx.characterId)
      ctx.messages.create(
        session.id,
        "user",
        "complete",
        { content: "你好" },
        { createdAt: new Date().toISOString() },
      )
      const lastAssistantId = ctx.messages.create(
        session.id,
        "assistant",
        "complete",
        { content: "在的" },
        { createdAt: new Date().toISOString() },
      )
      return { sessionId: session.id, lastAssistantId }
    }

    it("成功时写一条带 proactive 标记的消息、置未读、消耗额度、不计亲密度", async () => {
      const ctx = setup({ stream: textStream(["在吗？"]) })
      const { sessionId } = seededSession(ctx)

      ctx.chat.proactive(sessionId)
      await waitIdle(ctx.chat, sessionId)

      const messages = ctx.chat.getMessages(sessionId).messages
      const nudge = messages.at(-1)
      expect(nudge?.role).toBe("assistant")
      expect(nudge?.content).toBe("在吗？")
      expect(ctx.messages.get(nudge!.id)?.data.proactive).toBe(true)
      expect(ctx.sessions.get(sessionId)?.unread).toBe(true)
      expect(ctx.settings.getNudgeBudget().count).toBe(1)
      expect(ctx.affinityCalls).toEqual([])
      expect(
        ctx.chat
          .promptOf(nudge!.id)
          ?.some((slot) => slot.key === "proactive_instruction"),
      ).toBe(true)
      expect(
        ctx.chatEvents.some(
          (event) =>
            typeof event === "object" &&
            event !== null &&
            (event as { type?: unknown }).type === "messageStart",
        ),
      ).toBe(true)
    })

    it("失败时整条丢弃、额度不退还、不置未读", async () => {
      const ctx = setup({
        stream: async function* () {
          yield { type: "error" as const, code: "unknown" as const, message: "boom" }
        },
      })
      const { sessionId } = seededSession(ctx)
      const before = ctx.chat.getMessages(sessionId).messages.length

      ctx.chat.proactive(sessionId)
      await waitIdle(ctx.chat, sessionId)

      expect(ctx.chat.getMessages(sessionId).messages).toHaveLength(before)
      expect(ctx.settings.getNudgeBudget().count).toBe(1)
      expect(ctx.sessions.get(sessionId)?.unread).toBe(false)
      expect(
        ctx.chatEvents.some(
          (event) =>
            typeof event === "object" &&
            event !== null &&
            (event as { type?: unknown }).type === "messageRemoved",
        ),
      ).toBe(true)
    })

    it("输出为空时按失败丢弃", async () => {
      const ctx = setup({ stream: textStream([]) })
      const { sessionId } = seededSession(ctx)
      const before = ctx.chat.getMessages(sessionId).messages.length

      ctx.chat.proactive(sessionId)
      await waitIdle(ctx.chat, sessionId)

      expect(ctx.chat.getMessages(sessionId).messages).toHaveLength(before)
      expect(ctx.settings.getNudgeBudget().count).toBe(1)
      expect(ctx.sessions.get(sessionId)?.unread).toBe(false)
    })

    it("纯贴纸搭话不算空输出", async () => {
      const ctx = setup({ stream: textStream(["[sticker:hi]"]) })
      ctx.stickerState.characterIds = ["hi"]
      ctx.stickerState.character.set("hi", { file: "stickers/x.png" })
      const { sessionId } = seededSession(ctx)

      ctx.chat.proactive(sessionId)
      await waitIdle(ctx.chat, sessionId)

      const messages = ctx.chat.getMessages(sessionId).messages
      expect(messages.at(-1)?.segments.some((s) => s.kind === "sticker")).toBe(
        true,
      )
      expect(ctx.sessions.get(sessionId)?.unread).toBe(true)
    })

    it("预检失败（未配置模型）不消耗额度", () => {
      const ctx = setup({ model: null, stream: textStream(["x"]) })
      const { sessionId } = seededSession(ctx)

      expect(() => ctx.chat.proactive(sessionId)).toThrow("尚未配置聊天模型")
      expect(ctx.settings.getNudgeBudget().count).toBe(0)
    })

    it("额度用完时拒绝搭话且不建消息", () => {
      const ctx = setup({ stream: textStream(["x"]) })
      const { sessionId } = seededSession(ctx)
      const before = ctx.chat.getMessages(sessionId).messages.length
      for (let i = 0; i < 3; i += 1) ctx.settings.consumeNudgeBudget()

      expect(() => ctx.chat.proactive(sessionId)).toThrow(
        NudgeBudgetExhaustedError,
      )
      expect(ctx.chat.getMessages(sessionId).messages).toHaveLength(before)
    })
  })
})
