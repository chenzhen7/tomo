/**
 * 聊天门面：会话/消息生命周期与发送编排。
 *
 * 职责边界：
 * - Prompt 取数与组装 → ChatPromptBuilder（槽位/摘要注入/缓存断点仍在 PromptAssembler）
 * - 生成流水线（流式、落库、语音挂回、终态事件）→ ChatGenerationService
 * - 视图投影（消息/会话/段、贴纸与语音解析）→ ChatViewFactory
 *
 * 本文件只做「校验 → 取数 → 建 run → 交给生成服务 → 返回视图」。
 */

import { randomUUID } from "node:crypto"

import {
  buildProactiveInstruction,
  NudgeBudgetExhaustedError,
} from "../../../src/shared/nudge"
import type { PetBodyDescriptor } from "../../../src/shared/pet"

import {
  type ChatBootstrap,
  type ChatCharacter,
  type ChatContextUsage,
  type ChatMessagesView,
  type ChatOpenSessionView,
  type ChatRunResult,
  type ChatSearchResponse,
  type ChatStreamPush,
  type MessageStatus,
  type MessageView,
  type PromptSlotSnapshot,
  type SessionView,
  type SummaryPanelView,
} from "../../../src/shared/chat"
import {
  defaultThinkingState,
  thinkingCapabilityFor,
  thinkingRequestFor,
} from "../../../src/shared/models"
import type {
  ChatModelConfig,
  ThinkingLevel,
  ThinkingRequest,
  ThinkingState,
} from "../../../src/shared/providers"
import type {
  CharacterRepository,
  CharacterRow,
} from "../database/repository/CharacterRepository"
import {
  messagePromptTextOf,
  type MessageRepository,
  type MessageRow,
} from "../database/repository/MessageRepository"
import type {
  SessionRepository,
  SessionRow,
} from "../database/repository/SessionRepository"
import type { SettingsRepository } from "../database/repository/SettingsRepository"
import type { AssembledPrompt } from "./PromptAssembler"
import type { SummaryService } from "./SummaryService"
import type { ChatAudioStore } from "./tts/ChatAudioStore"
import type { VoiceRound } from "./tts/types"
import type { VoiceStyleInput } from "./voice-style"
import type {
  ChatAffinitySource,
  ChatEmotionSource,
  ChatModelSource,
  ChatProviderSource,
  ChatStickerSource,
  ChatVoiceSource,
} from "./chat-sources"
import type { MemoryService } from "./MemoryService"
import { TokenEstimator } from "./TokenEstimator"
import { ChatViewFactory, titleFrom } from "./ChatViewFactory"
import { ChatPromptBuilder } from "./ChatPromptBuilder"
import { ChatGenerationService, type ChatRun } from "./ChatGenerationService"

export type {
  ChatAffinitySource,
  ChatEmotionSource,
  ChatModelSource,
  ChatProviderSource,
  ChatStickerFile,
  ChatStickerSource,
  ChatVoiceSource,
} from "./chat-sources"

const NEW_SESSION_TITLE = "新会话"

export interface ChatServiceDeps {
  sessions: SessionRepository
  messages: MessageRepository
  characters: CharacterRepository
  settings: SettingsRepository
  models: ChatModelSource
  providers: ChatProviderSource
  /** 后台摘要：由生成流水线在每轮成功后喂估算占用，任务本身不阻塞聊天 */
  summaries: SummaryService
  /** 本轮要注入的工作快照（槽位 5）；null = 新鲜度超出窗口 / 无内容 */
  workContext: () => string | null
  /** 后台情绪分类：回复完成时触发，不阻塞聊天 */
  emotions: ChatEmotionSource
  /** 角色身体图集 URL（`tomo-res://`；没有身体或为 WebM 返回 null） */
  characterSheetUrl: (characterId: number) => string | null
  /** 角色统一身体描述符（PetDex / tomo-webm；可选，缺省时从 characterSheetUrl 推导） */
  characterBody?: (characterId: number) => PetBodyDescriptor | null
  /** 角色自带贴纸 */
  stickers: ChatStickerSource
  /** 聊天语音文件：视图解析与生命周期清理 */
  audio: ChatAudioStore
  /** 语音合成队列（骰子、串行合成、取消） */
  voices: ChatVoiceSource
  /** 长期记忆：索引注入、工具执行、撤销 token */
  memories: MemoryService
  /** 亲密度：Prompt 阶段注入、启动数据徽章、成功生成计分 */
  affinity: ChatAffinitySource
  /** 推给聊天窗口；窗口不存在时调用方自行丢弃 */
  emit: (event: ChatStreamPush) => void
  /** 搭话成功后通知装配层刷新侧边栏；窗口不存在时由装配层自行丢弃 */
  onNudgeSent?: (characterId: number, sessionId: number) => void
  now?: () => Date
  random?: () => number
  newId?: () => string
}

/** 门面自身持有的协作者；原始 deps 的拆分与装配由 createChatService 完成 */
interface ChatServiceCollaborators {
  sessions: SessionRepository
  messages: MessageRepository
  characters: CharacterRepository
  settings: SettingsRepository
  models: ChatModelSource
  providers: ChatProviderSource
  summaries: SummaryService
  emotions: ChatEmotionSource
  characterSheetUrl: (characterId: number) => string | null
  characterBody?: (characterId: number) => PetBodyDescriptor | null
  voices: ChatVoiceSource
  prompts: ChatPromptBuilder
  runs: ChatGenerationService
  views: ChatViewFactory
  now: () => Date
  random: () => number
}

/**
 * 组合根：把一份完整依赖拆给三个协作模块，再交给门面。
 * 调用方（main / 测试）只需要提供 ChatServiceDeps。
 */
export function createChatService(deps: ChatServiceDeps): ChatService {
  const views = new ChatViewFactory({
    stickers: deps.stickers,
    audio: deps.audio,
  })
  const estimator = new TokenEstimator(deps.settings)
  const now = deps.now ?? (() => new Date())
  return new ChatService({
    sessions: deps.sessions,
    messages: deps.messages,
    characters: deps.characters,
    settings: deps.settings,
    models: deps.models,
    providers: deps.providers,
    summaries: deps.summaries,
    emotions: deps.emotions,
    characterSheetUrl: deps.characterSheetUrl,
    characterBody: deps.characterBody,
    voices: deps.voices,
    views,
    now,
    random: deps.random ?? Math.random,
    prompts: new ChatPromptBuilder({
      messages: deps.messages,
      characters: deps.characters,
      settings: deps.settings,
      stickers: deps.stickers,
      memories: deps.memories,
      affinity: deps.affinity,
      estimator,
      workContext: deps.workContext,
      now,
    }),
    runs: new ChatGenerationService({
      messages: deps.messages,
      sessions: deps.sessions,
      settings: deps.settings,
      providers: deps.providers,
      summaries: deps.summaries,
      emotions: deps.emotions,
      stickers: deps.stickers,
      voices: deps.voices,
      memories: deps.memories,
      affinity: deps.affinity,
      audio: deps.audio,
      views,
      estimator,
      emit: deps.emit,
      now,
      random: deps.random ?? Math.random,
      newId: deps.newId ?? randomUUID,
      onNudgeSent: deps.onNudgeSent,
    }),
  })
}

export class ChatService {
  private readonly sessions: SessionRepository
  private readonly messages: MessageRepository
  private readonly characters: CharacterRepository
  private readonly settings: SettingsRepository
  private readonly models: ChatModelSource
  private readonly providers: ChatProviderSource
  private readonly summaries: SummaryService
  private readonly emotions: ChatEmotionSource
  private readonly characterSheetUrl: (characterId: number) => string | null
  private readonly characterBody?: (characterId: number) => PetBodyDescriptor | null
  private readonly voices: ChatVoiceSource
  private readonly now: () => Date
  private readonly random: () => number
  private readonly views: ChatViewFactory
  private readonly prompts: ChatPromptBuilder
  private readonly runs: ChatGenerationService

  constructor(deps: ChatServiceCollaborators) {
    this.sessions = deps.sessions
    this.messages = deps.messages
    this.characters = deps.characters
    this.settings = deps.settings
    this.models = deps.models
    this.providers = deps.providers
    this.summaries = deps.summaries
    this.emotions = deps.emotions
    this.characterSheetUrl = deps.characterSheetUrl
    this.characterBody = deps.characterBody
    this.voices = deps.voices
    this.now = deps.now
    this.random = deps.random
    this.views = deps.views
    this.prompts = deps.prompts
    this.runs = deps.runs
  }

  // ---------------------------------------------------------------- 启动数据

  bootstrap(): ChatBootstrap {
    const entries = this.settings.getModels()
    const chatModelId = this.settings.getChatModelId()
    return {
      characters: this.chatCharacters(),
      activeId: this.settings.getActiveCharacter(),
      hasChatModel: entries.some((entry) => entry.id === chatModelId),
      models: entries.map((entry) => ({
        id: entry.id,
        label: entry.label,
        model: entry.model,
        vendor: entry.vendor,
        thinking: thinkingCapabilityFor(entry.model, entry.vendor),
      })),
      chatModelId,
      thinking: this.resolveThinkingState(),
      characterTheme: this.settings.getCharacterThemeEnabled(),
    }
  }

  /**
   * 全部角色 + 各自当前会话，按「最近真正聊过」排序：有消息的会话按会话
   * `updatedAt` 倒序，从没聊过（或只剩空会话）的角色按 `lastUsedAt` 垫底。
   * 点开角色、切换会话、新建空会话都不改变顺序——只有发出消息才算活跃。
   */
  private chatCharacters(): ChatCharacter[] {
    const rows = this.characters.list()
    const activity = this.sessions.lastActivityByCharacter()
    const currentIds = rows
      .map((row) => row.currentSessionId)
      .filter((id): id is number => id !== null)
    const sessionsById = new Map(
      this.sessions.listByIds(currentIds).map((row) => [row.id, row]),
    )
    const lastById = this.messages.lastForSessions(currentIds)
    const characters = rows.map((row) => {
      const candidate =
        row.currentSessionId === null
          ? null
          : sessionsById.get(row.currentSessionId) ?? null
      // 指针必须指向本角色的会话；脏数据按「没有当前会话」处理
      const sessionRow =
        candidate && candidate.characterId === row.id ? candidate : null
      const currentSession = sessionRow
        ? this.views.session(
            sessionRow,
            this.views.previewOf(lastById.get(sessionRow.id)),
          )
        : null
      return this.toChatCharacter(row, currentSession)
    })
    // 从未真正聊过的角色（含只有空会话的）排在后面，组内沿用 characters.list() 的 lastUsedAt 顺序
    return characters.sort((a, b) => {
      const aAt = activity.get(a.id)
      const bAt = activity.get(b.id)
      if (aAt && bAt) {
        if (aAt === bAt) return 0
        return aAt < bAt ? 1 : -1
      }
      if (aAt) return -1
      if (bAt) return 1
      return 0
    })
  }

  /** 快捷聊轻量查询：仅 2 次主键查询，不扫描全部角色/身体/会话 */
  activeCharacterInfo(): { id: number; name: string } | null {
    const id = this.settings.getActiveCharacter()
    if (id === null) return null
    const row = this.characters.get(id)
    return row ? { id: row.id, name: row.name } : null
  }

  private toChatCharacter(
    character: CharacterRow,
    currentSession: SessionView | null,
  ): ChatCharacter {
    let petBody: PetBodyDescriptor | null
    let petSheetUrl: string | null
    if (this.characterBody) {
      petBody = this.characterBody(character.id)
      petSheetUrl = petBody?.kind === "petdex" ? petBody.sheetUrl : null
    } else {
      petSheetUrl = this.characterSheetUrl(character.id)
      petBody = petSheetUrl ? { kind: "petdex" as const, sheetUrl: petSheetUrl } : null
    }
    return {
      id: character.id,
      name: character.name,
      petSheetUrl,
      petBody,
      hasBody: petBody !== null,
      hasPersona: character.persona !== null,
      currentSession,
    }
  }

  /** 全局思考状态；模型未配置/不支持时 null；模型切换后的旧状态按默认值读，不回写 */
  private resolveThinkingState(): ThinkingState | null {
    const chatModelId = this.settings.getChatModelId()
    if (chatModelId === null) return null
    const entry = this.settings.getModels().find((m) => m.id === chatModelId)
    if (!entry) return null
    const capability = thinkingCapabilityFor(entry.model, entry.vendor)
    if (capability.mode === "none") return null
    const state = this.settings.getThinkingState()
    if (state && state.modelId === chatModelId) return state
    return defaultThinkingState(chatModelId, capability)
  }

  /** 聊天窗口修改全局思考状态；按当前模型能力校验，返回新的启动数据 */
  setThinking(enabled: boolean, level: ThinkingLevel | null): ChatBootstrap {
    const chatModelId = this.settings.getChatModelId()
    if (chatModelId === null) throw new Error("尚未配置聊天模型")
    const entry = this.settings.getModels().find((m) => m.id === chatModelId)
    if (!entry) throw new Error("当前聊天模型不存在")
    const capability = thinkingCapabilityFor(entry.model, entry.vendor)
    if (capability.mode === "none") throw new Error("当前模型不支持思考")

    if (capability.mode === "always" && !enabled) {
      throw new Error("该模型不能关闭思考")
    }
    if (enabled && capability.levels.length > 0) {
      if (level === null || !capability.levels.includes(level)) {
        throw new Error("该模型不支持这个思考档位")
      }
    }
    const nextLevel =
      capability.levels.length > 0 ? (enabled ? level : null) : null
    this.settings.setThinkingState({
      modelId: chatModelId,
      enabled: capability.mode === "always" ? true : enabled,
      level: nextLevel,
    })
    return this.bootstrap()
  }

  listSessions(characterId: number): SessionView[] {
    this.requireCharacter(characterId)
    const rows = this.sessions.list(characterId)
    const lastById = this.messages.lastForSessions(rows.map((row) => row.id))
    return rows.map((row) =>
      this.views.session(row, this.views.previewOf(lastById.get(row.id))),
    )
  }

  // ---------------------------------------------------------------- 会话

  createSession(characterId: number): SessionView {
    this.requireCharacter(characterId)
    const sessionId = this.sessions.create(characterId, NEW_SESSION_TITLE, this.nowIso())
    // 新建会话就是进入它：当前指针同步落库，侧边栏与快速聊天立刻跟随
    this.characters.setCurrentSession(characterId, sessionId)
    return this.singleSessionView(this.requireSession(sessionId))
  }

  /** 单条会话视图：只取最后一条消息做预览，不为了一个预览把整段历史读一遍 */
  private singleSessionView(row: SessionRow): SessionView {
    return this.views.session(
      row,
      this.views.previewOf(this.messages.lastForSession(row.id) ?? undefined),
    )
  }

  /**
   * 某角色的「当前进行的会话」。
   * 指针缺失或指向别的角色（含会话已被删、FK 置 NULL）时回退到最近更新的一条，
   * 并顺手把指针修好——侧边栏不该因为一次脏数据就退化成「没有会话」。
   */
  currentSession(characterId: number): SessionView | null {
    this.requireCharacter(characterId)
    const currentId =
      this.characters.get(characterId)?.currentSessionId ?? null
    if (currentId !== null) {
      const session = this.sessions.get(currentId)
      if (session && session.characterId === characterId) {
        return this.singleSessionView(session)
      }
    }
    const fallback = this.sessions.mostRecent(characterId)
    if (!fallback) return null
    this.characters.setCurrentSession(characterId, fallback.id)
    return this.singleSessionView(fallback)
  }

  /** 快速聊天入口：并进当前会话；没有才新建（首句照常自动改名） */
  ensureCurrentSession(characterId: number): SessionView {
    return this.currentSession(characterId) ?? this.createSession(characterId)
  }

  /** 打开会话：读消息并把该角色的当前指针指向它（历史 / 搜索 / 侧边栏共用） */
  openSession(sessionId: number): ChatOpenSessionView {
    const session = this.requireSession(sessionId)
    this.characters.setCurrentSession(session.characterId, sessionId)
    // 打开即已读：未读圆点在进入会话时消失
    if (session.unread) this.sessions.setUnread(sessionId, false)
    return {
      ...this.getMessages(sessionId),
      session: this.singleSessionView(session),
    }
  }

  /** 用户正看着该会话时清除未读（窗口可见由渲染层判断并回报） */
  markRead(sessionId: number) {
    const session = this.requireSession(sessionId)
    if (session.unread) this.sessions.setUnread(sessionId, false)
  }

  /** 全局搜索：角色名命中与会话标题命中分开返回，渲染层各自渲染 */
  searchSessions(query: string): ChatSearchResponse {
    const q = query.trim()
    if (!q) return { characterMatches: [], sessionMatches: [] }
    const characters = this.chatCharacters()
    const byId = new Map(characters.map((character) => [character.id, character]))
    const lower = q.toLowerCase()
    const characterMatches = characters.filter((character) =>
      character.name.toLowerCase().includes(lower),
    )
    const rows = this.sessions.searchByTitle(q)
    const lastById = this.messages.lastForSessions(rows.map((row) => row.id))
    const sessionMatches = rows.flatMap((row) => {
      const character = byId.get(row.characterId)
      if (!character) return []
      return [
        {
          character,
          session: this.views.session(
            row,
            this.views.previewOf(lastById.get(row.id)),
          ),
        },
      ]
    })
    return { characterMatches, sessionMatches }
  }

  renameSession(sessionId: number, title: string): SessionView {
    this.requireSession(sessionId)
    const clean = title.replace(/\s+/g, " ").trim()
    if (!clean) throw new Error("会话标题不能为空")
    if (Array.from(clean).length > 60) throw new Error("会话标题不能超过 60 个字符")
    this.sessions.rename(sessionId, clean)
    return this.singleSessionView(this.requireSession(sessionId))
  }

  deleteSession(sessionId: number) {
    const session = this.requireSession(sessionId)
    if (this.runs.isGenerating(sessionId)) {
      throw new Error("该会话正在生成，请先停止")
    }
    // 外键 ON DELETE SET NULL 会在删行时清掉指针，所以先记住「删的是不是当前会话」
    const wasCurrent =
      this.characters.get(session.characterId)?.currentSessionId === sessionId
    // 先中止后台摘要再删行，避免任务结束时往一个不存在的会话写 meta
    this.summaries.forget(sessionId)
    this.emotions.forget(sessionId)
    this.sessions.remove(sessionId)
    // 删的是当前会话：回退到最近更新的剩余会话；一条不剩则清空指针
    if (wasCurrent) {
      const fallback = this.sessions.mostRecent(session.characterId)
      this.characters.setCurrentSession(
        session.characterId,
        fallback?.id ?? null,
      )
    }
    // 音频是派生数据：DB 删成功后再清文件，失败只 warn
    this.voices.removeSession(session.characterId, sessionId)
  }

  // ---------------------------------------------------------------- 读取

  getMessages(sessionId: number): ChatMessagesView {
    this.requireSession(sessionId)
    return {
      messages: this.messagesOf(sessionId),
      activeRequestId: this.runs.activeRequestFor(sessionId),
      emotion: this.emotions.get(sessionId),
    }
  }

  /** Prompt 检查器按需取快照：消息视图不再携带它，避免每次列表读取都搬运大块数据 */
  promptOf(messageId: number): PromptSlotSnapshot[] | null {
    if (this.messages.get(messageId) === null) {
      throw new Error(`消息不存在：${messageId}`)
    }
    return this.messages.promptOf(messageId)
  }

  activeRequestFor(sessionId: number): string | null {
    return this.runs.activeRequestFor(sessionId)
  }

  /**
   * 输入框旁的「上下文占用」：下一轮请求的估算输入 / 当前模型窗口。
   * 未配置聊天模型时返回 null（输入框此时显示「添加模型」引导，不展示占用）。
   */
  contextUsage(sessionId: number): ChatContextUsage | null {
    const session = this.requireSession(sessionId)
    if (this.settings.getChatModelId() === null) return null
    const model = this.models.resolveChatModel()
    const character = this.requireCharacter(session.characterId)
    return {
      usedTokens: this.prompts.estimateUsage(session.id, character, model),
      contextWindow: model.contextWindow,
    }
  }

  /** 调度器用：该会话是否已有生成（用户发送或搭话）在跑 */
  isGenerating(sessionId: number): boolean {
    return this.runs.isGenerating(sessionId)
  }

  /** 窗口节流判断：是否有任意会话正在流式生成 */
  hasActiveRuns(): boolean {
    return this.runs.hasActiveRuns()
  }

  // ---------------------------------------------------------------- 摘要面板

  getSummary(sessionId: number): SummaryPanelView {
    this.requireSession(sessionId)
    return this.summaries.view(sessionId)
  }

  absorbSummary(sessionId: number): Promise<SummaryPanelView> {
    this.requireSession(sessionId)
    return this.summaries.absorb(sessionId)
  }

  rebuildSummary(sessionId: number): Promise<SummaryPanelView> {
    this.requireSession(sessionId)
    return this.summaries.rebuild(sessionId)
  }

  editSummary(sessionId: number, text: string): SummaryPanelView {
    this.requireSession(sessionId)
    return this.summaries.edit(sessionId, text)
  }

  // ---------------------------------------------------------------- 发送 / 重答

  send(
    sessionId: number,
    text: string,
    options: { call?: boolean } = {},
  ): ChatRunResult {
    const session = this.requireSession(sessionId)
    const content = text.trim()
    if (!content) throw new Error("消息不能为空")
    this.assertNotGenerating(sessionId)
    // 发消息即进入该会话：快速聊天/侧边栏下次都落在这里
    this.characters.setCurrentSession(session.characterId, sessionId)
    // 用户已经在会话里说话：未读圆点没有意义
    this.sessions.setUnread(sessionId, false)

    const model = this.models.resolveChatModel()
    const provider = this.providers.config(model.providerId)
    const character = this.requireCharacter(session.characterId)

    const userId = this.messages.create(
      session.id,
      "user",
      "complete",
      { content, ...(options.call ? { channel: "call" as const } : {}) },
      { createdAt: this.nowIso() },
    )
    // 先掷语音骰子：Prompt 要不要教模型写语气标记取决于这一轮出不出语音。
    // 通话模式不走聊天语音气泡那条路（音频由 CallService 直接流给通话界面）
    const voiceRound = options.call
      ? null
      : this.voices.prepareRound(character.id, this.random)
    let prompt: AssembledPrompt
    try {
      prompt = this.prompts.build(session.id, character, model, {
        voiceStyle: this.voiceStyleFor(voiceRound),
        callMode: options.call === true,
      })
    } catch (e) {
      // 组装失败：撤销刚插入的用户消息，别留下一条永远没人回的话
      this.messages.remove(userId)
      throw e
    }

    const title =
      session.title === NEW_SESSION_TITLE ? titleFrom(content) : session.title
    if (title !== session.title) this.sessions.rename(session.id, title)
    this.sessions.touch(session.id, this.nowIso())

    const run = this.runs.start({
      sessionId: session.id,
      characterId: session.characterId,
      model,
      provider,
      prompt,
      thinking: this.thinkingFor(model),
      sourceExcerpt: this.latestUserText(session.id),
      voiceRound,
      ...(options.call ? { channel: "call" as const, callMode: true } : {}),
    })
    this.runs.appendPlaceholder(run)
    this.runs.launch(run)
    return this.runResult(run)
  }

  /**
   * 主动搭话：与 send 共用生成流水线，但没有新的用户消息，尾部改为一条系统指令。
   * 预检（模型 / Provider / Prompt）全部通过后才扣额度——配置缺失不算一次发送；
   * 额度一旦扣掉，之后的 Provider 失败或空输出都不退还。
   */
  proactive(sessionId: number): ChatRunResult {
    const session = this.requireSession(sessionId)
    this.assertNotGenerating(sessionId)

    const model = this.models.resolveChatModel()
    const provider = this.providers.config(model.providerId)
    const character = this.requireCharacter(session.characterId)
    const lastUser = this.messages.lastUser(sessionId)
    if (!lastUser?.createdAt) {
      throw new Error("没有可用于搭话的用户消息")
    }
    const voiceRound = this.voices.prepareRound(character.id, this.random)
    const prompt = this.prompts.buildProactive(
      sessionId,
      character,
      model,
      buildProactiveInstruction({
        now: this.now(),
        lastUserAt: lastUser.createdAt,
      }),
      this.voiceStyleFor(voiceRound),
    )
    if (!this.settings.consumeNudgeBudget(this.now())) {
      throw new NudgeBudgetExhaustedError()
    }

    const run = this.runs.start({
      sessionId,
      characterId: session.characterId,
      model,
      provider,
      prompt,
      thinking: this.thinkingFor(model),
      sourceExcerpt: this.latestUserText(sessionId),
      voiceRound,
      proactive: true,
    })
    this.runs.appendPlaceholder(run)
    this.runs.launch(run)
    return this.runResult(run)
  }

  regenerate(messageId: number): ChatRunResult {
    const row = this.requireMessage(messageId)
    const session = this.requireSession(row.sessionId)
    if (row.role !== "assistant") throw new Error("只能重答角色消息")
    const last = this.messages.lastForSession(row.sessionId)
    if (!last || last.id !== row.id) throw new Error("只能重答最后一条角色消息")
    this.assertNotGenerating(row.sessionId)
    this.characters.setCurrentSession(session.characterId, row.sessionId)

    const model = this.models.resolveChatModel()
    const provider = this.providers.config(model.providerId)
    const character = this.requireCharacter(session.characterId)
    const voiceRound = this.voices.prepareRound(character.id, this.random)
    const prompt = this.prompts.build(row.sessionId, character, model, {
      excludeMessageId: row.id,
      voiceStyle: this.voiceStyleFor(voiceRound),
    })

    const run = this.runs.start({
      sessionId: row.sessionId,
      characterId: session.characterId,
      model,
      provider,
      prompt,
      thinking: this.thinkingFor(model),
      sourceExcerpt: this.latestUserText(row.sessionId),
      voiceRound,
    })
    run.messageId = row.id
    // 旧回复的语音随旧正文一起作废，别把无引用的 mp3 留在消息目录里
    this.voices.removeMessage(session.characterId, row.sessionId, row.id)
    this.messages.update(row.id, {
      status: "streaming",
      createdAt: this.nowIso(),
      // 书签可能正好落在这一条上：重写正文时摘要必须原样保留
      data: {
        content: "",
        ...(row.data.summary ? { summary: row.data.summary } : {}),
        // 通话记录挂在这条消息上：重答换正文，不换这通电话的记录
        ...(row.data.call ? { call: row.data.call } : {}),
        generation: run.generation,
      },
    })
    // 同一消息换了新一次生成，Prompt 快照跟着换（列表视图不携带，检查器按需取）
    this.messages.setPrompt(row.id, prompt.slots)
    this.sessions.touch(row.sessionId, this.nowIso())
    this.runs.launch(run)
    return this.runResult(run, row.id)
  }

  // ---------------------------------------------------------------- 消息操作

  /**
   * 编辑用户消息 = 从这一刻重新开始：删掉目标之后的所有消息，
   * 更新正文，然后立即以它作为最后一条 user 消息生成回复。
   */
  editMessage(messageId: number, content: string): ChatRunResult {
    const row = this.requireMessage(messageId)
    const session = this.requireSession(row.sessionId)
    if (row.role !== "user") throw new Error("只能编辑用户消息")
    this.assertNotGenerating(row.sessionId)
    const clean = content.trim()
    if (!clean) throw new Error("消息内容不能为空")
    this.characters.setCurrentSession(session.characterId, row.sessionId)

    this.truncateAfter(row.sessionId, row.seq)
    this.messages.update(row.id, {
      data: { ...row.data, content: clean },
      status: "complete",
      createdAt: this.nowIso(),
    })
    this.sessions.touch(row.sessionId, this.nowIso())

    const model = this.models.resolveChatModel()
    const provider = this.providers.config(model.providerId)
    const character = this.requireCharacter(session.characterId)
    const voiceRound = this.voices.prepareRound(character.id, this.random)
    const prompt = this.prompts.build(row.sessionId, character, model, {
      voiceStyle: this.voiceStyleFor(voiceRound),
    })
    const run = this.runs.start({
      sessionId: row.sessionId,
      characterId: session.characterId,
      model,
      provider,
      prompt,
      thinking: this.thinkingFor(model),
      sourceExcerpt: this.latestUserText(row.sessionId),
      voiceRound,
    })
    this.runs.appendPlaceholder(run)
    this.runs.launch(run)
    return this.runResult(run)
  }

  /** 本轮语音标记指令的风格；没有语音轮次返回 undefined（不注入） */
  private voiceStyleFor(
    voiceRound: VoiceRound | null,
  ): VoiceStyleInput | undefined {
    if (!voiceRound) return undefined
    return {
      mode: this.settings.getMultiBubbleEnabled() ? "multi" : "single",
      model: voiceRound.model,
    }
  }

  /** 删除目标及之后的所有消息（单分支下后续内容已失去上下文） */
  deleteMessage(messageId: number): MessageView[] {
    const row = this.requireMessage(messageId)
    this.assertNotGenerating(row.sessionId)
    this.truncateBefore(row.sessionId, row.seq)
    this.sessions.touch(row.sessionId, this.nowIso())
    return this.messagesOf(row.sessionId)
  }

  /** 删除 seq 严格大于 `seq` 的消息，并清理语音与摘要任务 */
  private truncateAfter(sessionId: number, seq: number) {
    const rows = this.messages.list(sessionId).filter((row) => row.seq > seq)
    this.removeRows(sessionId, rows)
  }

  /** 删除 seq 大于等于 `seq` 的消息 */
  private truncateBefore(sessionId: number, seq: number) {
    const rows = this.messages.list(sessionId).filter((row) => row.seq >= seq)
    this.removeRows(sessionId, rows)
  }

  private removeRows(sessionId: number, rows: MessageRow[]) {
    if (rows.length === 0) return
    const session = this.requireSession(sessionId)
    const ids = rows.map((row) => row.id)
    for (const row of rows) {
      this.messages.remove(row.id)
      this.voices.removeMessage(session.characterId, sessionId, row.id)
    }
    this.summaries.noteMessagesDeleted(sessionId, ids)
  }

  cancel(requestId: string) {
    this.runs.cancel(requestId)
  }

  // ---------------------------------------------------------------- 恢复 / 退出

  /** 启动时把遗留 streaming 标记为 failed（崩溃/强退留下的），保留已生成内容 */
  recoverInterrupted(): number {
    return this.runs.recoverInterrupted()
  }

  shutdown() {
    this.runs.shutdown()
  }

  // ---------------------------------------------------------------- 数据辅助

  /**
   * 会话消息视图。流式期间以内存里的 run.text 覆盖 DB 内容：
   * 落库是节流的，窗口关闭/切换会话后重新拉取时若只读库，会倒退到最后一次落库的位置，
   * 而后续 delta 是增量的，补不回来。终态仍以 DB 为准。
   */
  private messagesOf(sessionId: number): MessageView[] {
    const characterId = this.requireSession(sessionId).characterId
    const override = this.runs.streamingOverride(sessionId)
    return this.messages.list(sessionId).map((row) => {
      if (!override || row.id !== override.messageId) {
        return this.views.message(row, characterId)
      }
      return this.views.message(
        {
          ...row,
          status: "streaming" as MessageStatus,
          data: {
            ...row.data,
            content: override.content,
            ...(override.segments.length > 0
              ? { segments: override.segments }
              : {}),
            ...(override.reasoning ? { reasoning: override.reasoning } : {}),
          },
        },
        characterId,
        override.voicePending,
      )
    })
  }

  private runResult(run: ChatRun, messageId?: number): ChatRunResult {
    if (messageId !== undefined) run.messageId = messageId
    const session = this.requireSession(run.sessionId)
    return {
      requestId: run.requestId,
      session: this.views.session(session, this.previewOf(run.sessionId)),
      messages: this.messagesOf(run.sessionId),
    }
  }

  private previewOf(sessionId: number): string {
    return this.views.preview(this.messages.list(sessionId))
  }

  /** 会话里最后一条用户消息的正文（记忆写入的来源摘录取自这里） */
  private latestUserText(sessionId: number): string {
    const row = this.messages.lastUser(sessionId)
    return row ? messagePromptTextOf(row) : ""
  }

  private thinkingFor(model: ChatModelConfig): ThinkingRequest | undefined {
    return thinkingRequestFor(
      this.resolveThinkingState(),
      thinkingCapabilityFor(model.model, model.vendor),
      "chat",
    )
  }

  private assertNotGenerating(sessionId: number) {
    if (this.runs.isGenerating(sessionId)) {
      throw new Error("当前会话正在生成，请先停止或等待完成")
    }
  }

  private requireSession(sessionId: number) {
    const session = this.sessions.get(sessionId)
    if (!session) throw new Error(`会话不存在：${sessionId}`)
    return session
  }

  private requireMessage(messageId: number) {
    const message = this.messages.get(messageId)
    if (!message) throw new Error(`消息不存在：${messageId}`)
    return message
  }

  private requireCharacter(characterId: number) {
    const character = this.characters.get(characterId)
    if (!character) throw new Error(`角色不存在：${characterId}`)
    return character
  }

  private nowIso(): string {
    return this.now().toISOString()
  }
}
