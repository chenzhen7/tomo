import { bubbleDurationMs } from "../../../src/shared/bubble-duration"
import type {
  ChatStreamPush,
  MessageSegmentView,
  MessageVoiceView,
} from "../../../src/shared/chat"
import type { GuardInternal } from "../../../src/shared/types"
import type { AudioOwner } from "../audio/AudioPlayer"
import { TTS_SYNTH_TIMEOUT_MS } from "../chat/tts/http"
import type { PetBubbleBroker } from "./PetBubbleBroker"

/** 快速聊天用到的播放器能力（单测注入存根） */
export interface QuickChatAudio {
  readonly playing: boolean
  readonly currentOwner: AudioOwner | null
  play(url: string, volume: number, owner: "quick"): number
  stopCurrent(): void
  setQuickPreemptedHandler(handler: (() => void) | null): void
}

export interface QuickChatPresenterDeps {
  bubble: PetBubbleBroker
  audio: QuickChatAudio
  guard: () => Pick<GuardInternal, "muted" | "volume">
  /** 一轮呈现结束（正常排空或失败）；装配层据此恢复事件队列与输入窗 */
  onPresentationEnded?: () => void
}

interface ActiveSegment {
  id: string
  text: string
  voiceUrl?: string
  durationMs?: number
  /** 已入队合成但音频未就绪：保持「…」严格等待 */
  awaitingVoice: boolean
  /** 已经开始呈现的段不再接受文本回填（第 5 段生成中可能变长） */
  started: boolean
}

/**
 * 快速聊天呈现器：消费 ChatStreamPush，把文本段串行写到桌宠气泡上。
 *
 * 气泡与语音同生共死：有语音 → 文字与音频同时开始、气泡活到音频结束；
 * 等合成 → 保持「…」；无语音 / 静音 → 按语音时长或字数计时。
 * 段可以落后于生成；生成终态 + 队列排空才算呈现结束（事件播报在此期间整段让路）。
 */
export class QuickChatPresenter {
  private requestId: string | null = null
  private sessionId: number | null = null
  private queue: ActiveSegment[] = []
  private active: ActiveSegment | null = null
  private activePlayId: number | null = null
  private activeTimer: ReturnType<typeof setTimeout> | null = null
  private voiceTimer: ReturnType<typeof setTimeout> | null = null
  private errorTimer: ReturnType<typeof setTimeout> | null = null
  private finished = false
  private presenting = false
  private readonly deps: QuickChatPresenterDeps

  constructor(deps: QuickChatPresenterDeps) {
    this.deps = deps
    this.deps.audio.setQuickPreemptedHandler(() => this.onPreempted())
  }

  isPresenting(): boolean {
    return this.presenting
  }

  /** 新一轮发送：打断上一轮仍未播完的呈现 */
  start(request: { requestId: string; sessionId: number }) {
    this.interrupt()
    this.requestId = request.requestId
    this.sessionId = request.sessionId
    this.presenting = true
    this.finished = false
    // 先置 presenting，事件语音的 ended 回来时才会被路由层忽略
    if (this.deps.audio.playing && this.deps.audio.currentOwner === "event") {
      this.deps.audio.stopCurrent()
    }
    this.deps.bubble.show("quick", "…", true, "pending")
  }

  handle(event: ChatStreamPush) {
    if (!("requestId" in event)) return
    if (event.requestId !== this.requestId) return
    if (event.sessionId !== this.sessionId) return

    switch (event.type) {
      case "segment":
        this.upsert(event.segment)
        break
      case "voice":
        this.applyVoice(event.segmentId, event.segment)
        break
      case "done":
        this.finished = true
        for (const segment of event.segments ?? []) this.upsert(segment)
        this.pump()
        break
      case "error":
        this.fail(event.message)
        break
      case "voiceError":
        console.warn(
          `[tomo] 快速聊天语音合成失败（${event.code}）：${event.message}`
        )
        break
      default:
        break
    }
  }

  /** 播放器回报的 ended；只认当前段自己的 playId（stopCurrent 不会递增 currentId） */
  onAudioEnded(playId: number) {
    if (this.active === null || this.activePlayId !== playId) return
    this.completeSegment()
  }

  interrupt() {
    this.clearTimers()
    this.stopOwnAudio()
    this.queue = []
    this.active = null
    this.finished = false
    this.requestId = null
    this.sessionId = null
    this.presenting = false
    this.deps.bubble.clear("quick")
  }

  // ---------------------------------------------------------------- 段队列

  private upsert(view: MessageSegmentView) {
    if (view.kind !== "text") return
    const existing = this.findSegment(view.id)
    // 已开始呈现的段不再回改：第 5 段可能随生成变长，重复上屏会闪
    if (existing?.started) return
    const segment: ActiveSegment = existing ?? {
      id: view.id,
      text: "",
      awaitingVoice: false,
      started: false,
    }
    segment.text = view.text
    this.applyVoiceView(segment, view.voice, view.voicePending === true)
    if (!existing) this.queue.push(segment)
    this.pump()
  }

  private applyVoice(segmentId: string, view: MessageSegmentView) {
    if (view.kind !== "text" || !view.voice) return
    const segment = this.findSegment(segmentId)
    if (!segment || segment.started) return
    this.applyVoiceView(segment, view.voice, false)
    this.pump()
  }

  private applyVoiceView(
    segment: ActiveSegment,
    voice: MessageVoiceView | undefined,
    pending: boolean
  ) {
    if (voice) {
      segment.voiceUrl = voice.url
      segment.durationMs = voice.durationMs
      segment.awaitingVoice = false
      return
    }
    // 没有 voice 且不再是 pending = 合成失败被释放，回退纯文字
    segment.awaitingVoice = pending
  }

  private findSegment(id: string): ActiveSegment | undefined {
    if (this.active?.id === id) return this.active
    return this.queue.find((segment) => segment.id === id)
  }

  // ---------------------------------------------------------------- 串行呈现

  private pump() {
    if (this.active !== null) return
    const head = this.queue[0]
    if (!head) {
      this.maybeFinish()
      return
    }
    if (head.awaitingVoice && !head.voiceUrl) {
      this.deps.bubble.show("quick", "…", true, "pending")
      this.armVoiceTimeout(head)
      return
    }
    this.clearVoiceTimer()
    this.queue.shift()
    head.started = true
    this.active = head

    const guard = this.deps.guard()
    if (head.voiceUrl && !guard.muted) {
      this.deps.bubble.show("quick", head.text, true, "normal")
      this.activePlayId = this.deps.audio.play(
        head.voiceUrl,
        guard.volume,
        "quick"
      )
      return
    }

    // 静音 / 无语音 / 合成失败：气泡按语音时长（若有）或字数停留
    const ms = head.voiceUrl
      ? (head.durationMs ?? bubbleDurationMs(head.text))
      : bubbleDurationMs(head.text)
    this.deps.bubble.show("quick", head.text, true, "normal")
    this.activeTimer = setTimeout(() => this.completeSegment(), ms)
  }

  private completeSegment() {
    if (this.active === null) return
    if (this.activeTimer !== null) {
      clearTimeout(this.activeTimer)
      this.activeTimer = null
    }
    this.active = null
    this.activePlayId = null
    this.pump()
  }

  private armVoiceTimeout(segment: ActiveSegment) {
    if (this.voiceTimer !== null) return
    this.voiceTimer = setTimeout(() => {
      this.voiceTimer = null
      // 合成被取消/会话被删时可能永远没有回调；到点按纯文字继续
      console.warn(`[tomo] 快速聊天等待语音超时：${segment.id}`)
      segment.awaitingVoice = false
      this.pump()
    }, TTS_SYNTH_TIMEOUT_MS)
  }

  private maybeFinish() {
    if (!this.finished || !this.presenting) return
    this.presenting = false
    this.deps.bubble.clear("quick")
    this.deps.onPresentationEnded?.()
  }

  private fail(message: string) {
    this.clearTimers()
    this.stopOwnAudio()
    this.queue = []
    this.active = null
    this.finished = true
    this.presenting = false
    this.requestId = null
    this.sessionId = null
    const text = message.trim() || "回复失败"
    this.deps.bubble.show("quick", text, true, "error")
    this.errorTimer = setTimeout(() => {
      this.errorTimer = null
      this.deps.bubble.clear("quick")
    }, bubbleDurationMs(text))
    this.deps.onPresentationEnded?.()
  }

  /** 试听等外部播放抢走了单声道播放器：当前段按阅读时长收尾，不让呈现卡死 */
  private onPreempted() {
    if (this.active === null || this.activePlayId === null) return
    console.warn("[tomo] 快速聊天语音被其他播放抢占，当前段改按阅读时长收尾")
    const text = this.active.text
    this.activePlayId = null
    this.activeTimer = setTimeout(
      () => this.completeSegment(),
      bubbleDurationMs(text)
    )
  }

  // ---------------------------------------------------------------- 清理

  private stopOwnAudio() {
    if (
      this.activePlayId !== null &&
      this.deps.audio.currentOwner === "quick"
    ) {
      this.deps.audio.stopCurrent()
    }
    this.activePlayId = null
  }

  private clearVoiceTimer() {
    if (this.voiceTimer === null) return
    clearTimeout(this.voiceTimer)
    this.voiceTimer = null
  }

  private clearTimers() {
    this.clearVoiceTimer()
    if (this.activeTimer !== null) {
      clearTimeout(this.activeTimer)
      this.activeTimer = null
    }
    if (this.errorTimer !== null) {
      clearTimeout(this.errorTimer)
      this.errorTimer = null
    }
  }
}
