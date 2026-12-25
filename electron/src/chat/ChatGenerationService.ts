/**
 * 聊天生成流水线：一轮运行的状态、Provider 多轮流式、节流落库、终态事件、语音挂回。
 *
 * ChatService 负责「建 run 之前」的取数与编排；本文件不碰 Prompt 组装，
 * 只消费已组装好的 AssembledPrompt。窗口关掉/崩溃后恢复到最近一次落库位置，
 * 进程正常退出时由 shutdown() 同步落库并标记 cancelled。
 */

import {
  type ChatStreamPush,
  type ChatUsage,
  type GenerationSnapshot,
  type MessageReasoning,
  type MessageSegment,
  type MessageStatus,
  type MessageVoice,
  STICKER_FREQUENCY_PROBABILITY,
  type StickerFrequency,
  segmentsOf,
} from "../../../src/shared/chat"
import type {
  ChatModelConfig,
  ProviderConfig,
  ProviderErrorCode,
  ThinkingRequest,
} from "../../../src/shared/providers"
import type { VoiceErrorCode } from "../../../src/shared/tts"
import { normalizeSourceExcerpt } from "../../../src/shared/memory"
import {
  messagePromptTextOf,
  type MessageRepository,
} from "../database/repository/MessageRepository"
import type { SettingsRepository } from "../database/repository/SettingsRepository"
import type { SessionRepository } from "../database/repository/SessionRepository"
import { isDramaTtsModel } from "../../../src/shared/tts"
import type { AssembledPrompt } from "./PromptAssembler"
import type { SummaryService } from "./SummaryService"
import { SegmentSplitter } from "./segment-splitter"
import { RunVoiceState } from "./tts/RunVoiceState"
import type { ChatAudioStore } from "./tts/ChatAudioStore"
import type { VoiceRound } from "./tts/types"
import { StickerTagFilter } from "./sticker-tag"
import { VoiceTagFilter } from "./voice-tag"
import type {
  ChatMessage,
  ProviderUsage,
  ToolCall,
} from "./provider/types"
import type { ProviderStreamRequest } from "./provider/ProviderRegistry"
import type { MemoryService } from "./MemoryService"
import {
  calibrationKey,
  TokenEstimator,
  usableInputTokens,
} from "./TokenEstimator"
import type {
  ChatAffinitySource,
  ChatEmotionSource,
  ChatProviderSource,
  ChatStickerSource,
  ChatVoiceSource,
} from "./chat-sources"
import {
  ChatViewFactory,
  type StreamingMessageOverride,
} from "./ChatViewFactory"

const PERSIST_DELAY_MS = 400
/** 流式 delta 批量合并窗口：将 50–150/s 的逐 token IPC 压到 ~30Hz */
const STREAM_FLUSH_MS = 32
/** 一次发送最多请求几轮（首轮 + 最多 3 次工具续轮） */
const MAX_TOOL_ROUNDS = 4

/** 一轮的贴纸门控状态：频率骰只掷一次，接受一张后不再接受 */
interface StickerGate {
  characterId: number
  rolled: boolean
  passed: boolean
  accepted: boolean
}

interface ActiveRun {
  requestId: string
  sessionId: number
  characterId: number
  messageId: number
  controller: AbortController
  /** 发送时冻结：是否注入记忆工具策略/发送 tools */
  memoryToolsEnabled: boolean
  /** 角色主动搭话：失败要整条丢弃，成功要置未读、不计亲密度 */
  proactive: boolean
  /** 通话轮次：消息带 channel=call、强制多气泡以尽早出句子、禁贴纸 */
  callMode: boolean
  /** 落库的消息通道标记（目前只有通话） */
  channel: "call" | undefined
  /** 本轮用户消息摘录，作为模型写入记忆的来源 */
  sourceExcerpt: string
  /** 已对外可见的正文（贴纸标记及其未完成前缀都已压掉） */
  text: string
  /** 模型原始输出（含贴纸标记）；单气泡模式据此算可见正文 */
  rawText: string
  /** 单气泡模式增量过滤器：O(L) 总量，避免逐 token 重扫 */
  stickerFilter: StickerTagFilter
  voiceFilter: VoiceTagFilter | null
  /** 流式 delta 批合并缓冲 */
  pendingDelta: string
  pendingReasoningDelta: string
  flushTimer: ReturnType<typeof setTimeout> | null
  /** 本轮是否多气泡（发送瞬间读取开关；改设置只影响下一轮） */
  multiBubble: boolean
  /** 文本切段 + 贴纸解析；segments/content 都由它产出 */
  splitter: SegmentSplitter
  /** 本轮语音记账：冻结配置、入队/占位段、上限与失败提示 */
  voice: RunVoiceState
  /** 发送瞬间冻结的思考意图；生成中改滑块只影响下一轮 */
  thinking: ThinkingRequest | undefined
  /** 本轮收到的思考文本（只在内存；结束才落库） */
  reasoning: string
  /** 本轮请求是否真的要求了思考（决定结束时是否显示思考块） */
  thinkingRequested: boolean
  startedAtMs: number
  reasoningStartedAtMs: number | null
  reasoningDurationMs: number | undefined
  generation: GenerationSnapshot
  persistTimer: ReturnType<typeof setTimeout> | null
  prompt: AssembledPrompt
  model: ChatModelConfig
}

/** 一次生成的全部 Provider 轮次结束后的事实；终态处理由 finalizeGeneration 负责 */
interface StreamOutcome {
  completed: boolean
  failure: { code: ProviderErrorCode; message: string } | null
  usage: ProviderUsage | undefined
  finishReason: string | undefined
  firstRoundInput: number | undefined
}

/** 交给 ChatService 的运行句柄：只暴露编排需要的字段 */
export interface ChatRun {
  readonly requestId: string
  readonly sessionId: number
  messageId: number
  readonly generation: GenerationSnapshot
}

export interface StartRunInput {
  sessionId: number
  characterId: number
  model: ChatModelConfig
  provider: ProviderConfig
  prompt: AssembledPrompt
  /** 发送瞬间冻结的思考意图 */
  thinking: ThinkingRequest | undefined
  /** 本轮用户消息原文；落库前会被标准化成来源摘录 */
  sourceExcerpt: string
  /** 发送前冻结的语音轮次；null = 本轮纯文字（骰子已由 ChatService 掷过） */
  voiceRound: VoiceRound | null
  /** 主动搭话（没有本轮用户输入） */
  proactive?: boolean
  /** 通话轮次：消息标记为通话、强制多气泡、禁贴纸 */
  callMode?: boolean
  /** 落库的通道标记；目前只有通话 */
  channel?: "call"
}

export interface ChatGenerationDeps {
  messages: MessageRepository
  sessions: SessionRepository
  settings: SettingsRepository
  providers: ChatProviderSource
  summaries: SummaryService
  emotions: ChatEmotionSource
  stickers: ChatStickerSource
  voices: ChatVoiceSource
  memories: MemoryService
  affinity: ChatAffinitySource
  audio: ChatAudioStore
  views: ChatViewFactory
  estimator: TokenEstimator
  emit: (event: ChatStreamPush) => void
  now: () => Date
  random: () => number
  newId: () => string
  /** 搭话成功后通知装配层刷新侧边栏（窗口在不在都调用，由 ChatWindow 自己丢弃） */
  onNudgeSent?: (characterId: number, sessionId: number) => void
}

export class ChatGenerationService {
  private readonly messages: MessageRepository
  private readonly sessions: SessionRepository
  private readonly settings: SettingsRepository
  private readonly providers: ChatProviderSource
  private readonly summaries: SummaryService
  private readonly emotions: ChatEmotionSource
  private readonly stickers: ChatStickerSource
  private readonly voices: ChatVoiceSource
  private readonly memories: MemoryService
  private readonly affinity: ChatAffinitySource
  private readonly audio: ChatAudioStore
  private readonly views: ChatViewFactory
  private readonly estimator: TokenEstimator
  private readonly emit: (event: ChatStreamPush) => void
  private readonly now: () => Date
  private readonly random: () => number
  private readonly newId: () => string
  private readonly onNudgeSent: (characterId: number, sessionId: number) => void

  private readonly runsByRequest = new Map<string, ActiveRun>()
  private readonly requestBySession = new Map<number, string>()

  constructor(deps: ChatGenerationDeps) {
    this.messages = deps.messages
    this.sessions = deps.sessions
    this.settings = deps.settings
    this.providers = deps.providers
    this.summaries = deps.summaries
    this.emotions = deps.emotions
    this.stickers = deps.stickers
    this.voices = deps.voices
    this.memories = deps.memories
    this.affinity = deps.affinity
    this.audio = deps.audio
    this.views = deps.views
    this.estimator = deps.estimator
    this.emit = deps.emit
    this.now = deps.now
    this.random = deps.random
    this.newId = deps.newId
    this.onNudgeSent = deps.onNudgeSent ?? (() => {})
  }

  start(input: StartRunInput): ChatRun {
    const requestId = this.newId()
    const startedAt = this.nowIso()
    const startedAtMs = this.now().getTime()
    // 有摘要槽位且摘要任务还在跑 = 本轮实际用的是旧摘要
    const summaryPending =
      input.prompt.slots.some((slot) => slot.key === "session_summary") &&
      this.summaries.isRunning(input.sessionId)
    // 通话轮次强制多气泡：句子一完成就推段，TTS 与字幕都能更早开始
    const multiBubble = input.callMode || this.settings.getMultiBubbleEnabled()
    const stickerGate: StickerGate = {
      characterId: input.characterId,
      rolled: false,
      passed: false,
      accepted: false,
    }
    const splitter = new SegmentSplitter({
      multiBubble,
      // 通话没有聊天语音轮次，但 TTS 仍需要剥掉语气标记
      voiceTags: input.callMode || input.voiceRound !== null,
      pairedTags:
        !input.callMode &&
        input.voiceRound !== null &&
        isDramaTtsModel(input.voiceRound.model),
      acceptSticker: (id, hasText) =>
        !input.callMode && this.acceptSticker(stickerGate, id, hasText),
      onStickerDropped: (id) => {
        console.warn(
          `[chat] 忽略不可用的角色贴纸标记：${id}（request=${requestId}）`,
        )
      },
      newId: () => this.newId(),
    })
    const run: ActiveRun = {
      requestId,
      sessionId: input.sessionId,
      characterId: input.characterId,
      messageId: 0,
      controller: new AbortController(),
      // 与 Prompt 注入保持一致：注入了策略才发 tools
      memoryToolsEnabled: input.prompt.slots.some(
        (slot) => slot.key === "memory_tools",
      ),
      proactive: input.proactive === true,
      callMode: input.callMode === true,
      channel: input.channel,
      sourceExcerpt: normalizeSourceExcerpt(input.sourceExcerpt),
      text: "",
      rawText: "",
      stickerFilter: new StickerTagFilter(),
      voiceFilter: input.voiceRound
        ? new VoiceTagFilter({ paired: isDramaTtsModel(input.voiceRound.model) })
        : null,
      pendingDelta: "",
      pendingReasoningDelta: "",
      flushTimer: null,
      multiBubble,
      splitter,
      voice: new RunVoiceState(input.voiceRound, multiBubble),
      thinking: input.thinking,
      reasoning: "",
      thinkingRequested: false,
      startedAtMs,
      reasoningStartedAtMs: null,
      reasoningDurationMs: undefined,
      generation: {
        providerId: input.provider.id,
        model: input.model.model,
        ...(summaryPending ? { summaryPending: true } : {}),
        startedAt,
      },
      persistTimer: null,
      prompt: input.prompt,
      model: input.model,
    }
    this.runsByRequest.set(requestId, run)
    this.requestBySession.set(input.sessionId, requestId)
    return run
  }

  /** 发送路径：先建流式 assistant 占位，再启动网络请求 */
  appendPlaceholder(runHandle: ChatRun) {
    const run = runHandle as ActiveRun
    run.messageId = this.messages.create(
      run.sessionId,
      "assistant",
      "streaming",
      {
        content: "",
        generation: run.generation,
        ...(run.proactive ? { proactive: true } : {}),
        ...(run.channel ? { channel: run.channel } : {}),
      },
      { createdAt: run.generation.startedAt, prompt: run.prompt.slots },
    )
    if (!run.proactive) return
    // 用户没发起这次生成，渲染层只能靠事件知道占位出现了
    const row = this.messages.get(run.messageId)
    if (!row) throw new Error(`搭话占位消息不存在：${run.messageId}`)
    this.emit({
      type: "messageStart",
      requestId: run.requestId,
      sessionId: run.sessionId,
      message: this.views.message(row, run.characterId),
    })
  }

  /** 让 send/regenerate 的 IPC 先返回，再开始推 delta（渲染进程先拿到消息 id） */
  launch(runHandle: ChatRun) {
    const run = runHandle as ActiveRun
    setImmediate(() => {
      void this.runGeneration(run)
        .catch((err) => {
          console.error(`[chat] 生成任务异常（request=${run.requestId}）：`, err)
          // 未预期异常也必须落到 failed，否则库里留一条 streaming 只能等下次启动恢复
          this.clearPersistTimer(run)
          run.generation = {
            ...run.generation,
            error: err instanceof Error ? err.message : String(err),
            finishedAt: this.nowIso(),
          }
          try {
            this.persistRun(run, "failed")
          } catch (e) {
            console.error(`[chat] 异常后保存消息 ${run.messageId} 失败：`, e)
          }
        })
        .finally(() => {
          this.runsByRequest.delete(run.requestId)
          this.requestBySession.delete(run.sessionId)
        })
    })
  }

  cancel(requestId: string) {
    const run = this.runsByRequest.get(requestId)
    if (!run) return
    run.controller.abort()
  }

  activeRequestFor(sessionId: number): string | null {
    return this.requestBySession.get(sessionId) ?? null
  }

  isGenerating(sessionId: number): boolean {
    return this.requestBySession.has(sessionId)
  }

  hasActiveRuns(): boolean {
    return this.runsByRequest.size > 0
  }

  /** 流式期间读取消息用的内存覆盖；终态仍以 DB 为准 */
  streamingOverride(
    sessionId: number,
  ): StreamingMessageOverride | null {
    const requestId = this.requestBySession.get(sessionId)
    const run = requestId ? this.runsByRequest.get(requestId) : undefined
    if (!run) return null
    const reasoningText = run.reasoning.trim()
    const reasoning: MessageReasoning | undefined = reasoningText
      ? {
          text: run.reasoning,
          ...(run.reasoningDurationMs !== undefined
            ? { durationMs: run.reasoningDurationMs }
            : {}),
        }
      : undefined
    return {
      messageId: run.messageId,
      content: run.text,
      segments: run.splitter.segments,
      ...(reasoning ? { reasoning } : {}),
      voicePending: run.voice.pending,
    }
  }

  /**
   * 启动时把遗留 streaming 标记为 failed（崩溃/强退留下的），保留已生成内容。
   * 遗留的搭话占位直接删除：失败/中断的搭话本来就不该留在历史里。
   * 正常退出走 shutdown()，不会留下 streaming。
   */
  recoverInterrupted(): number {
    const rows = this.messages.listByStatus("streaming")
    let failed = 0
    let discarded = 0
    for (const row of rows) {
      if (row.data.proactive) {
        const session = this.sessions.get(row.sessionId)
        try {
          this.messages.remove(row.id)
        } catch (e) {
          console.error(`[chat][nudge] 清理遗留搭话消息失败（${row.id}）：`, e)
        }
        if (session) {
          this.voices.removeMessage(session.characterId, row.sessionId, row.id)
        }
        discarded += 1
        continue
      }
      const finishedAt = this.nowIso()
      this.messages.update(row.id, {
        status: "failed",
        data: {
          ...row.data,
          generation: row.data.generation
            ? {
                ...row.data.generation,
                error: "应用上次退出时仍在生成",
                finishedAt,
              }
            : undefined,
        },
      })
      failed += 1
    }
    if (discarded > 0) {
      console.warn(`[chat][nudge] 启动时清理了 ${discarded} 条中断的搭话`)
    }
    return failed
  }

  /** 退出：同步保存当前内容并标记 cancelled，再中止网络请求，避免重启后误报失败 */
  shutdown() {
    for (const run of [...this.runsByRequest.values()]) {
      this.clearFlushTimer(run)
      if (run.persistTimer) {
        clearTimeout(run.persistTimer)
        run.persistTimer = null
      }
      // 搭话中断不算一次成功的主动开口：整条丢弃，下次启动重新调度
      if (run.proactive) {
        this.discardProactiveRun(run, {
          code: "cancelled",
          message: "应用退出，生成已中止",
        })
        run.controller.abort()
        continue
      }
      run.generation = {
        ...run.generation,
        error: "应用退出，生成已中止",
        finishedAt: this.nowIso(),
      }
      try {
        this.persistRun(run, "cancelled")
      } catch (e) {
        console.error(`[chat] 退出时保存消息 ${run.messageId} 失败：`, e)
      }
      run.controller.abort()
    }
    this.runsByRequest.clear()
    this.requestBySession.clear()
    this.summaries.shutdown()
    this.emotions.shutdown()
    this.voices.shutdown()
  }

  private async runGeneration(run: ActiveRun): Promise<void> {
    run.thinkingRequested = run.thinking?.mode === "on"

    const handleText = (text: string): void => {
      let reasoningJustFinished: number | null = null
      if (run.thinkingRequested && run.reasoningDurationMs === undefined) {
        const durationMs = Math.max(
          0,
          this.now().getTime() - (run.reasoningStartedAtMs ?? run.startedAtMs),
        )
        run.reasoningDurationMs = durationMs
        reasoningJustFinished = durationMs
      }
      if (reasoningJustFinished !== null) {
        this.flushStream(run)
        this.emit({
          type: "reasoningDone",
          requestId: run.requestId,
          sessionId: run.sessionId,
          messageId: run.messageId,
          durationMs: reasoningJustFinished,
          ...(run.reasoning.trim() ? {} : { hidden: true }),
        })
      }
      run.rawText += text
      if (run.multiBubble) {
        // 每完成一段就推送并立即落库：窗口关掉/重启也能恢复到已完成的段
        const update = run.splitter.push(text)
        run.text = update.content
        if (update.changed.length > 0) {
          // 先入队语音再推段：段事件带上 voicePending，渲染层直接占位，
          // 不会先冒一句文字再原地变成语音气泡。最后一段可能继续被合并，留到 finish 再入队
          this.enqueueFinalizedVoices(run, update.segments, update.changed, false)
          this.emitSegments(run, update.changed)
          try {
            this.persistRun(run, "streaming")
          } catch (e) {
            console.error(
              `[chat] 流式内容落库失败（message=${run.messageId}）：`,
              e,
            )
          }
        }
        return
      }

      // 单气泡模式只在结束时统一切段；流式期间用增量过滤器推正文
      run.splitter.push(text)
      const stickerDelta = run.stickerFilter.push(text)
      const delta = run.voiceFilter
        ? run.voiceFilter.push(stickerDelta)
        : stickerDelta
      if (delta) {
        run.text += delta
        run.pendingDelta += delta
        this.scheduleFlush(run)
        this.schedulePersist(run)
      }
    }

    const handleReasoning = (text: string): void => {
      // 自定义网关即使没请求也可能返回思考，一律接收
      if (run.reasoningStartedAtMs === null) {
        run.reasoningStartedAtMs = this.now().getTime()
      }
      run.thinkingRequested = true
      run.reasoning += text
      run.pendingReasoningDelta += text
      this.scheduleFlush(run)
    }

    const outcome = await this.streamRounds(
      run,
      handleText,
      handleReasoning,
    )

    try {
      this.memories.finishRun(run.requestId, run.characterId)
    } catch (e) {
      console.error("[chat] 生成记忆变更事件失败：", e)
    }

    this.finalizeGeneration(run, outcome)
  }

  /** 定稿：状态判定、思考块、落库、语音入队与终态事件（含摘要/情绪触发） */
  private finalizeGeneration(run: ActiveRun, outcome: StreamOutcome): void {
    this.flushStream(run)
    const prompt = run.prompt
    const model = run.model
    const { completed, usage, finishReason, firstRoundInput } = outcome
    let failure = outcome.failure

    // done 已经到达就是完成：此时用户再点停止不该把一条完整回复改写成 cancelled
    if (!completed && (run.controller.signal.aborted || failure?.code === "cancelled")) {
      failure = { code: "cancelled", message: "已停止生成" }
    }

    const status: MessageStatus = failure
      ? failure.code === "cancelled"
        ? "cancelled"
        : "failed"
      : completed
        ? "complete"
        : "failed"
    if (!failure && !completed) {
      failure = { code: "unknown", message: "生成意外结束" }
    }

    // 搭话失败不留在历史里：整条丢弃，用户不该看到「她想找你但模型挂了」
    if (run.proactive && failure) {
      this.clearPersistTimer(run)
      this.discardProactiveRun(run, failure)
      return
    }

    // 定稿：把尾巴切成最后一段；失败/取消也保留已完成的段
    const finalUpdate = run.splitter.finish()
    run.text = finalUpdate.content

    // 搭话什么都没说（不是纯贴纸）＝ 失败：不留下一条空消息
    if (
      run.proactive &&
      run.text.trim() === "" &&
      !finalUpdate.segments.some((segment) => segment.kind === "sticker")
    ) {
      this.clearPersistTimer(run)
      this.discardProactiveRun(run, {
        code: "unknown",
        message: "搭话没有产生任何内容",
      })
      return
    }

    if (run.thinkingRequested && run.reasoningDurationMs === undefined) {
      run.reasoningDurationMs = Math.max(
        0,
        this.now().getTime() - (run.reasoningStartedAtMs ?? run.startedAtMs),
      )
    }
    const reasoning = this.finalReasoning(run)

    run.generation = {
      ...run.generation,
      ...usageFields(usage ?? {}),
      ...(finishReason !== undefined ? { finishReason } : {}),
      ...(failure ? { error: failure.message } : {}),
      finishedAt: this.nowIso(),
    }

    this.clearPersistTimer(run)
    try {
      this.persistRun(run, status)
    } catch (e) {
      console.error(`[chat] 保存消息 ${run.messageId} 失败：`, e)
    }

    // 定稿并落库后再入队：合成完成时能按 message/segment 找到目标
    this.enqueueFinalizedVoices(
      run,
      finalUpdate.segments,
      finalUpdate.changed,
      true,
    )
    if (run.multiBubble && finalUpdate.changed.length > 0) {
      // 最后一段（或超出上限时被并入的段）仍在揭示队列里，按正常节奏出现；
      // 放在入队之后推，段事件才带得上 voicePending
      this.emitSegments(run, finalUpdate.changed)
    }

    if (firstRoundInput && prompt.estimatedInput > 0) {
      try {
        this.estimator.calibrate(
          calibrationKey(run.generation.providerId, model.model),
          prompt.estimatedInput,
          firstRoundInput,
        )
      } catch (e) {
        console.error("[chat] 更新 token 校准失败：", e)
      }
    }

    const finalSegments = this.views.segments(
      run.characterId,
      finalUpdate.segments,
      run.voice.pending,
    )
    if (failure) {
      this.emit({
        type: "error",
        requestId: run.requestId,
        sessionId: run.sessionId,
        messageId: run.messageId,
        code: failure.code,
        message: failure.message,
        ...(reasoning ? { reasoning } : {}),
        ...(finalSegments.length > 0 ? { segments: finalSegments } : {}),
      })
    } else {
      // 未读先落库再推 done：渲染层的 done 处理器会立刻重拉侧边栏
      if (run.proactive) {
        try {
          this.sessions.setUnread(run.sessionId, true)
          this.sessions.touch(run.sessionId, this.nowIso())
        } catch (e) {
          console.error("[chat][nudge] 保存搭话未读标记失败：", e)
        }
      }
      const chatUsage: ChatUsage | undefined = usage
        ? usageFields(usage)
        : undefined
      this.emit({
        type: "done",
        requestId: run.requestId,
        sessionId: run.sessionId,
        messageId: run.messageId,
        ...(chatUsage ? { usage: chatUsage } : {}),
        ...(finishReason !== undefined ? { finishReason } : {}),
        ...(reasoning ? { reasoning } : {}),
        ...(finalSegments.length > 0 ? { segments: finalSegments } : {}),
      })
      if (run.proactive) {
        // 搭话是角色单方面的动作：不计亲密度、不推进活跃日
        try {
          this.onNudgeSent(run.characterId, run.sessionId)
        } catch (e) {
          console.error("[chat][nudge] 通知搭话完成失败：", e)
        }
      } else {
        // 成功生成 = 一轮互动。失败/取消不进这里，不伪造陪伴
        try {
          this.affinity.observeGeneration(
            run.characterId,
            finalUpdate.segments.some((segment) => segment.kind === "sticker"),
          )
        } catch (e) {
          console.error("[chat] 亲密度计分失败：", e)
        }
      }
      // 估算需求（本轮实际 Prompt + 这条回复进入历史后的开销）达到阈值就后台摘要；
      // 估算只用于触发，真实超限由 Provider 报错
      try {
        const modelKey = calibrationKey(run.generation.providerId, model.model)
        const assistantTokens = this.estimator.estimateMessages(
          [
            {
              role: "assistant",
              content: run.text,
            },
          ],
          modelKey,
        )
        this.summaries.afterTurn(
          run.sessionId,
          prompt.estimatedInput + assistantTokens,
          usableInputTokens(model.contextWindow, model.maxTokens),
        )
      } catch (e) {
        console.error("[chat] 触发摘要判断失败：", e)
      }
      // 情绪标签：读最后一条用户消息作为语境；失败只保留上一情绪，不影响聊天。
      // 纯贴纸回复没有可分类的正文，跳过并沿用上一情绪。
      if (run.text.trim()) {
        this.emotions.observe(
          run.sessionId,
          this.lastUserTextBefore(run.sessionId, run.messageId),
          run.text,
        )
      }
    }
  }

  /**
   * 搭话失败：整条丢弃（删除占位与语音文件），不置未读、不计亲密度。
   * 渲染层如果正看着这个会话，靠 messageRemoved 把气泡撤掉。
   */
  private discardProactiveRun(
    run: ActiveRun,
    failure: { code: ProviderErrorCode; message: string },
  ) {
    if (failure.code !== "cancelled") {
      console.warn(
        `[chat][nudge] 搭话生成失败，已丢弃（character=${run.characterId} session=${run.sessionId}）：${failure.code} ${failure.message}`,
      )
    }
    try {
      this.messages.remove(run.messageId)
    } catch (e) {
      console.error(
        `[chat][nudge] 删除搭话占位失败（message=${run.messageId}）：`,
        e,
      )
    }
    this.voices.removeMessage(run.characterId, run.sessionId, run.messageId)
    this.emit({
      type: "messageRemoved",
      requestId: run.requestId,
      sessionId: run.sessionId,
      messageId: run.messageId,
    })
  }

  /**
   * 跑完一次生成的所有 Provider 轮次（含记忆工具续轮），正文/思考经回调实时推给 run。
   * 只返回结果，不做落库与终态事件——那部分在 finalizeGeneration。
   */
  private async streamRounds(
    run: ActiveRun,
    handleText: (text: string) => void,
    handleReasoning: (text: string) => void,
  ): Promise<StreamOutcome> {
    const providerId = run.generation.providerId
    const model = run.model
    const thinking = run.thinking
    const toolDefinitions = run.memoryToolsEnabled
      ? this.memories.toolDefinitions()
      : undefined
    const messages: ChatMessage[] = [...run.prompt.messages]

    let usage: ProviderUsage | undefined
    /** 校准只看首轮 input；续轮的 input 含工具往返，会污染估算 */
    let firstRoundInput: number | undefined
    let finishReason: string | undefined
    let failure: { code: ProviderErrorCode; message: string } | null = null
    let completed = false
    let round = 0

    try {
      while (true) {
        round += 1
        if (round > MAX_TOOL_ROUNDS) {
          failure = {
            code: "unknown",
            message: "记忆工具调用轮次达到上限，已停止",
          }
          break
        }
        if (round > 1 && run.controller.signal.aborted) {
          failure = { code: "cancelled", message: "已停止生成" }
          break
        }

        const roundCalls: ToolCall[] = []
        const roundTextStart = run.rawText.length
        let roundDone = false
        let roundUsage: ProviderUsage | undefined
        let roundFailure: { code: ProviderErrorCode; message: string } | null =
          null
        const request: ProviderStreamRequest = {
          model: model.model,
          system: run.prompt.system,
          messages: [...messages],
          maxTokens: model.maxTokens,
          contextWindow: model.contextWindow,
          ...(model.temperature !== undefined
            ? { temperature: model.temperature }
            : {}),
          ...(thinking ? { thinking } : {}),
          ...(toolDefinitions ? { tools: toolDefinitions } : {}),
          signal: run.controller.signal,
        }

        try {
          for await (const event of this.providers.stream(providerId, request)) {
            if (event.type === "text") {
              handleText(event.text)
              continue
            }
            if (event.type === "reasoning") {
              handleReasoning(event.text)
              continue
            }
            if (event.type === "usage") {
              roundUsage = mergeUsage(roundUsage, event.usage)
              continue
            }
            if (event.type === "tool_call") {
              roundCalls.push(event.call)
              continue
            }
            if (event.type === "done") {
              finishReason = event.finishReason
              roundDone = true
              break
            }
            if (event.type === "error") {
              roundFailure = { code: event.code, message: event.message }
              break
            }
          }
        } catch (e) {
          roundFailure = run.controller.signal.aborted
            ? { code: "cancelled", message: "已停止生成" }
            : {
                code: "unknown",
                message: e instanceof Error ? e.message : String(e),
              }
        }

        if (roundUsage) usage = mergeUsage(usage, roundUsage)
        if (round === 1 && roundUsage?.inputTokens !== undefined) {
          firstRoundInput = roundUsage.inputTokens
        }
        if (roundFailure) {
          failure = roundFailure
          break
        }
        if (!roundDone) {
          failure = { code: "unknown", message: "生成意外结束" }
          break
        }
        if (roundCalls.length === 0) {
          completed = true
          break
        }
        if (round === MAX_TOOL_ROUNDS) {
          failure = {
            code: "unknown",
            message: "记忆工具调用轮次达到上限，已停止",
          }
          break
        }

        // 工具调用只在本轮成功后执行：上面任何 error/取消都已 break
        if (run.controller.signal.aborted) {
          failure = { code: "cancelled", message: "已停止生成" }
          break
        }
        messages.push({
          role: "assistant",
          content: run.rawText.slice(roundTextStart),
          toolCalls: roundCalls,
        })
        for (const call of roundCalls) {
          const result = call.argumentsError
            ? {
                content: JSON.stringify({
                  ok: false,
                  error: `工具参数解析失败：${call.argumentsError}`,
                }),
                isError: true,
              }
            : this.memories.executeTool(call.name, call.arguments, {
                runId: run.requestId,
                characterId: run.characterId,
                sessionId: run.sessionId,
                sourceExcerpt: run.sourceExcerpt,
              })
          messages.push({
            role: "tool",
            toolCallId: call.id,
            toolName: call.name,
            content: result.content,
            isError: result.isError,
          })
        }
      }
    } catch (e) {
      failure = run.controller.signal.aborted
        ? { code: "cancelled", message: "已停止生成" }
        : {
            code: "unknown",
            message: e instanceof Error ? e.message : String(e),
          }
    }

    return { completed, failure, usage, finishReason, firstRoundInput }
  }

  private scheduleFlush(run: ActiveRun) {
    if (run.flushTimer) return
    run.flushTimer = setTimeout(() => {
      run.flushTimer = null
      if (!this.runsByRequest.has(run.requestId)) return
      this.flushStream(run)
    }, STREAM_FLUSH_MS)
  }

  private flushStream(run: ActiveRun) {
    this.clearFlushTimer(run)
    if (run.pendingReasoningDelta) {
      const text = run.pendingReasoningDelta
      run.pendingReasoningDelta = ""
      this.emit({
        type: "reasoningDelta",
        requestId: run.requestId,
        sessionId: run.sessionId,
        messageId: run.messageId,
        text,
      })
    }
    if (run.pendingDelta) {
      const text = run.pendingDelta
      run.pendingDelta = ""
      this.emit({
        type: "delta",
        requestId: run.requestId,
        sessionId: run.sessionId,
        messageId: run.messageId,
        text,
      })
    }
  }

  private clearFlushTimer(run: ActiveRun) {
    if (!run.flushTimer) return
    clearTimeout(run.flushTimer)
    run.flushTimer = null
  }

  private schedulePersist(run: ActiveRun) {
    if (run.persistTimer) return
    run.persistTimer = setTimeout(() => {
      run.persistTimer = null
      if (!this.runsByRequest.has(run.requestId)) return
      try {
        this.persistRun(run, "streaming")
      } catch (e) {
        // 落库失败不静默：至少主进程日志可见；最终落库在完成时仍会再试一次
        console.error(`[chat] 流式内容落库失败（message=${run.messageId}）：`, e)
      }
    }, PERSIST_DELAY_MS)
  }

  private clearPersistTimer(run: ActiveRun) {
    if (!run.persistTimer) return
    clearTimeout(run.persistTimer)
    run.persistTimer = null
  }

  /**
   * 角色贴纸门控：ID 必须属于当前角色；正文非空时再按该角色的频率掷一次（一轮只掷一次）。
   * 纯贴纸回复（标记之前还没有正文）跳过频率门控，否则只写标记的回复会变成空消息。
   */
  private acceptSticker(
    gate: StickerGate,
    id: string,
    hasText: boolean,
  ): boolean {
    if (gate.accepted) return false
    const frequency: StickerFrequency =
      this.settings.getCharacterStickerFrequency(gate.characterId)
    if (frequency === "off") return false
    if (!this.stickers.characterSticker(gate.characterId, id)) return false
    if (!gate.rolled) {
      gate.rolled = true
      gate.passed =
        !hasText ||
        this.random() < STICKER_FREQUENCY_PROBABILITY[frequency]
    }
    if (!gate.passed) return false
    gate.accepted = true
    return true
  }

  /**
   * 把已定稿的合格文本段入队。段数到上限后最后一段还会被后续文本合并，
   * 那一段留到 finish 再入队；其余段一出现就入队（尽早合成，也避免先冒文字）。
   * `changed` 是调用方紧接着要推给渲染层的段：它们已经会带上占位标记，不重复推。
   */
  private enqueueFinalizedVoices(
    run: ActiveRun,
    segments: MessageSegment[],
    changed: MessageSegment[],
    final: boolean,
  ): void {
    const round = run.voice.config
    if (!round) return
    const pendingNow = run.voice.claim(
      segments,
      final,
      run.splitter.lastTextExpandable,
    )
    for (const segment of pendingNow) {
      this.voices.enqueue({
        round,
        characterId: run.characterId,
        sessionId: run.sessionId,
        messageId: run.messageId,
        segmentId: segment.id,
        // 展示正文已剥离标记；TTS 要带回标记的原文
        text: run.splitter.ttsTextOf(segment.id) ?? segment.text,
        proactive: run.proactive,
        onDone: (voice) => this.attachVoice(run, segment.id, voice),
        onError: (error) => this.onVoiceError(run, segment.id, error),
        onSkip: (reason) => {
          console.warn(
            `[chat-tts] 段 ${segment.id} 合成后丢弃：${reason}（message=${run.messageId}）`,
          )
          this.releaseVoicePending(run, segment.id)
        },
      })
    }
    // 已显示的段也要补一次带 voicePending 的更新（它可能不在本次 changed 里）。
    // 单气泡模式不下发分段：终态 done 会整份下发，提前推段会挡住贴纸等其余段
    if (run.multiBubble && pendingNow.length > 0) {
      const changedIds = new Set(changed.map((segment) => segment.id))
      this.emitSegments(
        run,
        pendingNow.filter((segment) => !changedIds.has(segment.id)),
      )
    }
  }

  /**
   * 合成完成：把 voice 挂到落库的段上，并同步内存 splitter（否则后续 persistRun 会覆盖掉）。
   * 消息/变体/段已不存在时删掉刚写的文件，不提示（用户已经删了它）。
   */
  private attachVoice(
    run: ActiveRun,
    segmentId: string,
    voice: MessageVoice,
  ): void {
    const row = this.messages.get(run.messageId)
    if (!row) {
      run.voice.settle(segmentId)
      this.audio.removeFile(voice.file)
      return
    }
    let updated: Extract<MessageSegment, { kind: "text" }> | null = null
    const segments = segmentsOf(row.data).map((segment) => {
      if (segment.id !== segmentId || segment.kind !== "text") return segment
      updated = { ...segment, voice }
      return updated
    })
    if (!updated) {
      this.audio.removeFile(voice.file)
      this.releaseVoicePending(run, segmentId)
      return
    }

    try {
      this.messages.update(run.messageId, {
        data: { ...row.data, segments },
      })
    } catch (err) {
      this.audio.removeFile(voice.file)
      console.error(
        `[chat-tts] 保存语音引用失败（message=${run.messageId}）：`,
        err,
      )
      this.releaseVoicePending(run, segmentId)
      return
    }

    const inMemory = run.splitter.segments.find(
      (segment) => segment.id === segmentId,
    )
    if (inMemory && inMemory.kind === "text") inMemory.voice = voice

    run.voice.settle(segmentId)
    this.emit({
      type: "voice",
      requestId: run.requestId,
      sessionId: run.sessionId,
      messageId: run.messageId,
      segmentId,
      segment: this.views.segment(
        run.characterId,
        updated,
        run.voice.pending,
      ),
    })
  }

  /** 合成放弃/失败：撤掉占位并推一次文字段，避免气泡永远停在合成中 */
  private releaseVoicePending(run: ActiveRun, segmentId: string): void {
    if (!run.voice.settle(segmentId)) return
    const segment = run.splitter.segments.find((item) => item.id === segmentId)
    if (!segment) return
    this.emit({
      type: "segment",
      requestId: run.requestId,
      sessionId: run.sessionId,
      messageId: run.messageId,
      segment: this.views.segment(
        run.characterId,
        segment,
        run.voice.pending,
      ),
    })
  }

  private onVoiceError(
    run: ActiveRun,
    segmentId: string,
    error: { code: VoiceErrorCode; message: string },
  ): void {
    // 每段失败都要撤占位；toast 每轮只发一次
    this.releaseVoicePending(run, segmentId)
    if (!run.voice.claimErrorNotice()) return
    this.emit({
      type: "voiceError",
      requestId: run.requestId,
      sessionId: run.sessionId,
      messageId: run.messageId,
      segmentId,
      code: error.code,
      message: error.message,
    })
  }

  private emitSegments(run: ActiveRun, segments: MessageSegment[]) {
    for (const segment of segments) {
      this.emit({
        type: "segment",
        requestId: run.requestId,
        sessionId: run.sessionId,
        messageId: run.messageId,
        segment: this.views.segment(
          run.characterId,
          segment,
          run.voice.pending,
        ),
      })
    }
  }

  /** 把内存里的 run.text / 思考写回该消息 */
  private persistRun(run: ActiveRun, status: MessageStatus) {
    const row = this.messages.get(run.messageId)
    if (!row) throw new Error(`消息不存在：${run.messageId}`)
    const reasoning = this.finalReasoning(run)
    // segments 里只存贴纸引用；URL 是视图层按文件解析出来的，不落库（换文件/删除后会过期）
    const segments = run.splitter.segments
    this.messages.update(run.messageId, {
      status,
      data: {
        ...row.data,
        content: run.text,
        generation: run.generation,
        ...(segments.length > 0 ? { segments } : {}),
        ...(reasoning ? { reasoning } : {}),
      },
    })
  }

  /** 结束时的思考块：没有思考请求返回 undefined；请求了但没文本 → 隐藏块 */
  private finalReasoning(run: ActiveRun): MessageReasoning | undefined {
    if (!run.thinkingRequested) return undefined
    const text = run.reasoning.trim()
    return {
      text,
      ...(run.reasoningDurationMs !== undefined
        ? { durationMs: run.reasoningDurationMs }
        : {}),
      ...(text ? {} : { hidden: true }),
    }
  }

  private lastUserTextBefore(sessionId: number, messageId: number): string {
    const row = this.messages.lastUser(sessionId, messageId)
    return row ? messagePromptTextOf(row) : ""
  }

  private nowIso(): string {
    return this.now().toISOString()
  }
}

/** 用量字段的视图投影：落库快照与 done 事件共用，避免两处各写一遍条件展开 */
function usageFields(usage: ProviderUsage): ChatUsage {
  return {
    ...(usage.inputTokens !== undefined ? { inputTokens: usage.inputTokens } : {}),
    ...(usage.outputTokens !== undefined
      ? { outputTokens: usage.outputTokens }
      : {}),
    ...(usage.cacheReadTokens !== undefined
      ? { cacheReadTokens: usage.cacheReadTokens }
      : {}),
    ...(usage.cacheWriteTokens !== undefined
      ? { cacheWriteTokens: usage.cacheWriteTokens }
      : {}),
  }
}

/** 多轮工具调用的 usage 逐轮累加；缺失字段不覆盖已有值 */
function mergeUsage(
  total: ProviderUsage | undefined,
  next: ProviderUsage,
): ProviderUsage {
  const sum = (a: number | undefined, b: number | undefined) =>
    a === undefined && b === undefined ? undefined : (a ?? 0) + (b ?? 0)
  return {
    inputTokens: sum(total?.inputTokens, next.inputTokens),
    outputTokens: sum(total?.outputTokens, next.outputTokens),
    cacheReadTokens: sum(total?.cacheReadTokens, next.cacheReadTokens),
    cacheWriteTokens: sum(total?.cacheWriteTokens, next.cacheWriteTokens),
  }
}
