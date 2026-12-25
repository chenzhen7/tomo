/**
 * 一通电话的主进程编排：本地 VAD 驱动的「一轮识别」→ ChatService 通话轮次 →
 * 逐段 TTS 直流通话界面；不落通话音频，消息只保留真正播出过的部分。
 *
 * 打断/挂断的裁剪规则见 truncate.ts；Key 只在主进程流转。
 */

import type {
  CallEvent,
  CallMissing,
  CallPlaybackProgress,
  CallPreflight,
  CallStartView,
  ResolvedAsrConfig,
} from "../../../../src/shared/call"
import type { ChatStreamPush } from "../../../../src/shared/chat"
import type { TtsEntry } from "../../../../src/shared/tts"
import type { CharacterRepository } from "../../database/repository/CharacterRepository"
import type { MessageRepository } from "../../database/repository/MessageRepository"
import type { SessionRepository } from "../../database/repository/SessionRepository"
import type { ChatService } from "../ChatService"
import type { ModelSettingsService } from "../ModelSettingsService"
import { AsrError, type AsrUtterance } from "../asr/types"
import type { AsrRegistry } from "../asr/AsrRegistry"
import type { AsrSettingsService } from "../asr/AsrSettingsService"
import type { TtsRegistry } from "../tts/TtsRegistry"
import type { TtsSettingsService } from "../tts/TtsSettingsService"
import { truncateToPlayed } from "./truncate"

/** 连续两轮识别失败就结束通话：一次失败可由用户再说一遍来恢复 */
const MAX_CONSECUTIVE_ASR_FAILURES = 2
/** 取消生成后等终态落库的兜底；到点仍没等到就直接按进度裁剪 */
const TRUNCATION_FALLBACK_MS = 3_000
/** 单轮并发预取的 TTS 请求上限，兼顾低延迟与服务商限流 */
const MAX_TTS_CONCURRENCY = 3

type TtsPrefetchResult =
  | { ok: true; bytes: Uint8Array }
  | { ok: false; err: unknown }

interface TtsPool {
  inFlight: number
  queue: Array<() => void>
}

function createTtsPool(): TtsPool {
  return { inFlight: 0, queue: [] }
}

function runWithTtsPool<T>(
  pool: TtsPool,
  signal: AbortSignal,
  task: () => Promise<T>,
): Promise<T | null> {
  return new Promise((resolve, reject) => {
    const start = () => {
      if (signal.aborted) {
        drain()
        resolve(null)
        return
      }
      pool.inFlight += 1
      void task()
        .then(resolve, reject)
        .finally(() => {
          pool.inFlight -= 1
          drain()
        })
    }
    const drain = () => {
      while (pool.inFlight < MAX_TTS_CONCURRENCY && pool.queue.length > 0) {
        const next = pool.queue.shift()
        next?.()
      }
    }
    pool.queue.push(start)
    drain()
  })
}

interface CallVoice {
  entry: TtsEntry
  voiceId: string
  apiKey: string
}

interface ActiveCall {
  characterId: number
  sessionId: number
  startedAt: string
  asrConfig: ResolvedAsrConfig
  voice: CallVoice
  utterance: AsrUtterance | null
  asrFailures: number
  requestId: string | null
  assistantMessageId: number | null
  /** 本轮已提交合成的段；防止同一段重复合成 */
  spoken: Set<string>
  ttsAbort: AbortController
  ttsPool: TtsPool
  ttsChain: Promise<void>
  /** 打断/挂断时记录的播放进度、目标消息与所属轮次，等生成终态到达后再裁剪 */
  pending: {
    requestId: string
    messageId: number | null
    progress: CallPlaybackProgress
  } | null
  truncationTimer: NodeJS.Timeout | null
  closed: boolean
  /** 通话时长已写进最后一条消息；收尾只记一次 */
  recorded: boolean
}

export interface CallServiceDeps {
  chat: ChatService
  messages: MessageRepository
  sessions: SessionRepository
  characters: CharacterRepository
  models: ModelSettingsService
  asrSettings: AsrSettingsService
  asr: AsrRegistry
  ttsSettings: TtsSettingsService
  tts: TtsRegistry
  /** 推给聊天窗口的通话事件 */
  emit: (event: CallEvent) => void
  now?: () => Date
}

export class CallService {
  private readonly chat: ChatService
  private readonly messages: MessageRepository
  private readonly sessions: SessionRepository
  private readonly characters: CharacterRepository
  private readonly models: ModelSettingsService
  private readonly asrSettings: AsrSettingsService
  private readonly asr: AsrRegistry
  private readonly ttsSettings: TtsSettingsService
  private readonly tts: TtsRegistry
  private readonly emit: (event: CallEvent) => void
  private readonly now: () => Date

  private active: ActiveCall | null = null
  /** 已挂断、但生成终态还没到：还需要按播放进度裁剪最后一条回复 */
  private readonly closing = new Map<string, ActiveCall>()

  constructor(deps: CallServiceDeps) {
    this.chat = deps.chat
    this.messages = deps.messages
    this.sessions = deps.sessions
    this.characters = deps.characters
    this.models = deps.models
    this.asrSettings = deps.asrSettings
    this.asr = deps.asr
    this.ttsSettings = deps.ttsSettings
    this.tts = deps.tts
    this.emit = deps.emit
    this.now = deps.now ?? (() => new Date())
  }

  /** 拨号前检查：缺什么就报什么，不静默换配置 */
  preflight(characterId: number): CallPreflight {
    const missing: CallMissing[] = []
    if (!this.characters.get(characterId)) {
      throw new Error("角色不存在")
    }
    try {
      this.models.resolveChatModel()
    } catch {
      missing.push("model")
    }
    const voice = this.ttsSettings.resolveVoice(characterId)
    if (!voice || !voice.apiKey) missing.push("voice")
    if (!this.asrSettings.resolveDefault()) missing.push("asr")
    return { ok: missing.length === 0, missing }
  }

  start(characterId: number, sessionId: number): CallStartView {
    if (this.active) throw new Error("当前已有通话在进行中")
    const session = this.sessions.get(sessionId)
    if (!session || session.characterId !== characterId) {
      throw new Error("会话不属于该角色")
    }

    const preflight = this.preflight(characterId)
    if (!preflight.ok) throw new Error(missingMessage(preflight.missing))

    const resolvedVoice = this.ttsSettings.resolveVoice(characterId)
    const asrConfig = this.asrSettings.resolveDefault()
    if (!resolvedVoice?.apiKey || !asrConfig) {
      throw new Error(missingMessage(preflight.missing))
    }

    const call: ActiveCall = {
      characterId,
      sessionId,
      startedAt: this.now().toISOString(),
      asrConfig,
      voice: {
        entry: resolvedVoice.entry,
        voiceId: resolvedVoice.voice.voiceId,
        apiKey: resolvedVoice.apiKey,
      },
      utterance: null,
      asrFailures: 0,
      requestId: null,
      assistantMessageId: null,
      spoken: new Set(),
      ttsAbort: new AbortController(),
      ttsPool: createTtsPool(),
      ttsChain: Promise.resolve(),
      pending: null,
      truncationTimer: null,
      closed: false,
      recorded: false,
    }
    this.active = call
    return {
      characterId,
      sessionId,
      phase: "connected",
      startedAt: call.startedAt,
    }
  }

  /** 窗口节流判断：是否正处于活跃通话中 */
  isActive(): boolean {
    return this.active !== null && !this.active.closed
  }

  /** 本地 VAD 判定「你开始说话了」：开一轮识别，音频随后的 pushAudio 进入 */
  speechStart(): void {
    const call = this.active
    if (!call || call.closed || call.utterance) return
    try {
      call.utterance = this.asr.start(call.asrConfig, {
        onPartial: (text) => {
          if (call.closed) return
          this.emit({ type: "partial", text })
        },
        onFinal: (text) => {
          call.utterance = null
          if (call.closed) return
          this.handleUserFinal(call, text)
        },
        onError: (error) => {
          call.utterance = null
          this.handleAsrError(call, error)
        },
      })
    } catch (err) {
      call.utterance = null
      this.handleAsrError(
        call,
        err instanceof AsrError
          ? err
          : new AsrError("unknown", err instanceof Error ? err.message : String(err)),
      )
    }
  }

  pushAudio(chunk: Uint8Array): void {
    this.active?.utterance?.push(
      Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength),
    )
  }

  /** 本地 VAD 判定「你说完了」：提交最终结果 */
  speechEnd(): void {
    const call = this.active
    if (!call || call.closed) return
    const utterance = call.utterance
    call.utterance = null
    utterance?.finish()
  }

  /** 角色说话时你开口：立刻停播，并按已听到的部分裁剪这条回复 */
  interrupt(progress: CallPlaybackProgress): void {
    const call = this.active
    if (!call || call.closed) return
    const messageId = call.assistantMessageId
    call.ttsAbort.abort()
    if (call.requestId) {
      call.pending = {
        requestId: call.requestId,
        messageId,
        progress,
      }
      this.chat.cancel(call.requestId)
      this.armTruncationFallback(call)
    } else {
      this.applyTruncation(messageId, progress)
    }
    this.emit({ type: "interrupted" })
  }

  hangup(progress: CallPlaybackProgress): void {
    const call = this.active
    if (!call) return
    call.closed = true
    this.active = null
    call.ttsAbort.abort()
    call.utterance?.cancel()
    call.utterance = null

    if (call.requestId) {
      // 取消后等终态落库，再按进度裁剪；期间允许立即拨下一通
      this.closing.set(call.requestId, call)
      call.pending = {
        requestId: call.requestId,
        messageId: call.assistantMessageId,
        progress,
      }
      this.chat.cancel(call.requestId)
      this.armTruncationFallback(call)
    } else {
      // 没有正在生成的回复：现在就能裁剪完，顺手记下通话时长
      if (call.assistantMessageId) {
        this.applyTruncation(call.assistantMessageId, progress)
      }
      this.recordCall(call)
    }
    this.emit({ type: "ended", reason: "user" })
  }

  /** 聊天流事件入口：只处理当前通话（含已挂断待收尾）的那一轮 */
  handleChatEvent(event: ChatStreamPush): void {
    if (!("requestId" in event) || typeof event.requestId !== "string") return
    const call = this.callFor(event.requestId)
    if (!call) return

    switch (event.type) {
      case "segment": {
        if (call.closed) return
        call.assistantMessageId = event.messageId
        const segment = event.segment
        if (segment.kind !== "text") return
        const text = segment.text.trim()
        if (!text) return
        console.log(`[call] 角色原文：${text}`)
        this.emit({ type: "assistantText", segmentId: segment.id, text: segment.text })
        this.queueSpeech(call, segment.id, text)
        return
      }
      case "done":
        call.assistantMessageId = event.messageId
        this.finishTurn(call, event.requestId)
        return
      case "error": {
        call.assistantMessageId = event.messageId
        if (event.code === "cancelled") {
          this.finishTurn(call, event.requestId)
          return
        }
        if (call.closed) {
          this.finishTurn(call, event.requestId)
          return
        }
        this.emit({
          type: "error",
          stage: "model",
          message: event.message,
          recoverable: false,
        })
        this.finishCall(call, "error", event.message)
        return
      }
      default:
        return
    }
  }

  /** 进程退出：不落任何裁剪（正常退出时消息已按最后一拍落库） */
  shutdown(): void {
    const call = this.active
    if (!call) return
    call.closed = true
    this.active = null
    this.clearTruncationTimer(call)
    call.ttsAbort.abort()
    call.utterance?.cancel()
    call.utterance = null
    if (call.requestId) this.chat.cancel(call.requestId)
  }

  private handleUserFinal(call: ActiveCall, raw: string): void {
    const text = raw.trim()
    if (!text) return
    console.log(`[call] 用户原文：${text}`)
    call.asrFailures = 0
    this.emit({ type: "userFinal", text })

    // 上一轮如果还没收敛（被打断后你说得很快），先把它的裁剪结清，
    // 否则新轮的段落会挂到上一条消息上
    if (call.pending) {
      this.clearTruncationTimer(call)
      this.applyTruncation(call.pending.messageId, call.pending.progress)
      call.pending = null
    }
    if (this.chat.isGenerating(call.sessionId)) {
      // 取消还没落地：这一句没法安全开新轮，明确告诉用户重说一遍
      this.emit({
        type: "error",
        stage: "model",
        message: "上一条回复还在收尾，请再说一遍",
        recoverable: true,
      })
      return
    }

    // 新一轮开始：上一轮残留的合成作废
    call.ttsAbort.abort()
    call.ttsAbort = new AbortController()
    call.ttsPool = createTtsPool()
    call.ttsChain = Promise.resolve()
    call.spoken.clear()
    call.requestId = null

    try {
      const run = this.chat.send(call.sessionId, text, { call: true })
      call.requestId = run.requestId
      const assistant = [...run.messages]
        .reverse()
        .find((message) => message.role === "assistant")
      call.assistantMessageId = assistant?.id ?? null
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      this.emit({
        type: "error",
        stage: "model",
        message,
        recoverable: false,
      })
      this.finishCall(call, "error", message)
    }
  }

  private handleAsrError(call: ActiveCall, error: AsrError): void {
    if (call.closed) return
    call.asrFailures += 1
    const recoverable = call.asrFailures < MAX_CONSECUTIVE_ASR_FAILURES
    this.emit({
      type: "error",
      stage: "asr",
      message: error.message,
      recoverable,
    })
    if (!recoverable) {
      this.finishCall(call, "error", "语音识别连续失败，通话已结束")
    }
  }

  private queueSpeech(call: ActiveCall, segmentId: string, text: string): void {
    if (call.spoken.has(segmentId)) return
    call.spoken.add(segmentId)
    const signal = call.ttsAbort.signal
    const pool = call.ttsPool

    const synthPromise: Promise<TtsPrefetchResult | null> = runWithTtsPool(
      pool,
      signal,
      () =>
        this.tts.synthesize(
          call.voice.entry,
          call.voice.apiKey,
          call.voice.voiceId,
          text,
          signal,
        ),
    ).then(
      (result) => (result ? { ok: true, bytes: result.bytes } : null),
      (err: unknown) => ({ ok: false, err }),
    )

    // 合成并发预取（最多 MAX_TTS_CONCURRENCY 路），仅 emit 串行按段序输出
    call.ttsChain = call.ttsChain.then(async () => {
      if (call.closed || signal.aborted) return
      const outcome = await synthPromise
      if (!outcome || call.closed || signal.aborted) return
      if (outcome.ok) {
        this.emit({ type: "assistantAudio", segmentId, audio: outcome.bytes })
      } else {
        const message =
          outcome.err instanceof Error ? outcome.err.message : String(outcome.err)
        console.error(`[call-tts] 段 ${segmentId} 合成失败：`, outcome.err)
        this.emit({ type: "assistantAudioError", segmentId, message })
      }
    })
  }

  private finishTurn(call: ActiveCall, requestId: string): void {
    this.clearTruncationTimer(call)
    if (call.pending?.requestId === requestId) {
      this.applyTruncation(call.pending.messageId, call.pending.progress)
      call.pending = null
    }
    if (call.requestId === requestId) call.requestId = null
    this.closing.delete(requestId)
    if (call.closed) {
      // 挂断后终态才到：裁剪完再把通话时长挂到最后一条消息上
      this.recordCall(call)
      return
    }
    this.emit({ type: "assistantDone" })
  }

  /**
   * 通话结束的收尾：把时长挂到本次通话最后一条消息上，聊天记录在它下方显示「通话时长」。
   * 一句没说就挂断（会话里没有任何消息）时没有可挂的消息，不写。
   */
  private recordCall(call: ActiveCall): void {
    if (call.recorded) return
    call.recorded = true
    const last = this.messages.lastForSession(call.sessionId)
    if (!last) return
    const durationMs = Math.max(
      0,
      this.now().getTime() - new Date(call.startedAt).getTime(),
    )
    this.messages.update(last.id, {
      data: { ...last.data, call: { durationMs } },
    })
    this.emit({ type: "callRecorded" })
  }

  private finishCall(
    call: ActiveCall,
    reason: "user" | "error",
    message?: string,
  ): void {
    if (call.closed) return
    call.closed = true
    if (this.active === call) this.active = null
    this.clearTruncationTimer(call)
    call.ttsAbort.abort()
    call.utterance?.cancel()
    call.utterance = null
    if (call.requestId) {
      this.closing.delete(call.requestId)
      this.chat.cancel(call.requestId)
      call.requestId = null
    }
    this.recordCall(call)
    this.emit({
      type: "ended",
      reason,
      ...(message ? { message } : {}),
    })
  }

  private callFor(requestId: string): ActiveCall | null {
    if (this.active?.requestId === requestId) return this.active
    return this.closing.get(requestId) ?? null
  }

  private applyTruncation(
    messageId: number | null,
    progress: CallPlaybackProgress,
  ): void {
    if (!messageId) return
    const row = this.messages.get(messageId)
    if (!row) return
    const played = truncateToPlayed(row.data, progress)
    // 一句都没听到：这条回复不该在记录里留下空壳
    if (played.content.trim() === "" && played.segments.length === 0) {
      this.messages.remove(messageId)
      return
    }
    const data = { ...row.data, content: played.content }
    delete data.segments
    if (played.segments.length > 0) data.segments = played.segments
    this.messages.update(messageId, { status: row.status, data })
  }

  private armTruncationFallback(call: ActiveCall): void {
    this.clearTruncationTimer(call)
    call.truncationTimer = setTimeout(() => {
      const pending = call.pending
      if (!pending) return
      this.applyTruncation(pending.messageId, pending.progress)
      call.pending = null
      if (call.requestId === pending.requestId) call.requestId = null
      this.recordCall(call)
    }, TRUNCATION_FALLBACK_MS)
  }

  private clearTruncationTimer(call: ActiveCall): void {
    if (call.truncationTimer) clearTimeout(call.truncationTimer)
    call.truncationTimer = null
  }
}

function missingMessage(missing: CallMissing[]): string {
  const labels: Record<CallMissing, string> = {
    model: "还没有配置聊天模型",
    voice: "角色还没有配置语音",
    asr: "还没有配置语音识别",
  }
  return `${missing.map((item) => labels[item]).join("；")}，请先在设置里补上。`
}
