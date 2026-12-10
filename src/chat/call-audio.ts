/**
 * 通话的渲染进程音频引擎：麦克风采集（16k PCM + RMS）、本地 VAD、角色语音播放队列。
 *
 * 打断完全在本地完成：麦克风一直开着（角色说话时也开），VAD 一判定开口就立刻停播，
 * 再把「已听到的进度」交给主进程裁剪消息。
 */

import {
  CALL_VAD_END_MS,
  CALL_VAD_ONSET_MS,
  type CallPlaybackProgress,
} from "@/shared/call"

import workletUrl from "./call-vad-worklet.js?url"

/** 采集块大小固定 100ms（worklet 与 VAD 的公共节拍） */
export const CHUNK_MS = 100
export function callChunksFor(ms: number): number {
  return Math.ceil(ms / CHUNK_MS)
}
const ONSET_CHUNKS = callChunksFor(CALL_VAD_ONSET_MS)
const END_CHUNKS = callChunksFor(CALL_VAD_END_MS)
/** 触发判定的最低能量，避免安静房间里把底噪当人声 */
const MIN_THRESHOLD = 0.02

export interface VadDecision {
  speakStarted: boolean
  speakEnded: boolean
}

/** 能量阈值 + 持续时间的本地 VAD；底噪缓慢自适应，避免空调/风扇长期误触发 */
export class VoiceActivityDetector {
  private above = 0
  private below = 0
  private speaking = false
  private noise = 0.004

  feed(rms: number): VadDecision {
    const threshold = Math.max(MIN_THRESHOLD, this.noise * 3)
    if (!this.speaking) {
      this.noise = this.noise * 0.99 + Math.min(rms, threshold) * 0.01
      if (rms >= threshold) {
        this.above += 1
        if (this.above >= ONSET_CHUNKS) {
          this.speaking = true
          this.below = 0
          return { speakStarted: true, speakEnded: false }
        }
      } else {
        this.above = 0
      }
      return { speakStarted: false, speakEnded: false }
    }

    if (rms < threshold) {
      this.below += 1
      if (this.below >= END_CHUNKS) {
        this.speaking = false
        this.above = 0
        return { speakStarted: false, speakEnded: true }
      }
    } else {
      this.below = 0
    }
    return { speakStarted: false, speakEnded: false }
  }

  get isSpeaking(): boolean {
    return this.speaking
  }

  reset(): void {
    this.above = 0
    this.below = 0
    this.speaking = false
  }
}

export class MicCapture {
  private ctx: AudioContext | null = null
  private stream: MediaStream | null = null
  private source: MediaStreamAudioSourceNode | null = null
  private node: AudioWorkletNode | null = null
  private sink: GainNode | null = null

  async start(onChunk: (rms: number, pcm: ArrayBuffer) => void): Promise<void> {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    })
    const ctx = new AudioContext({ sampleRate: 16000 })
    try {
      await ctx.audioWorklet.addModule(workletUrl)
      const source = ctx.createMediaStreamSource(stream)
      const node = new AudioWorkletNode(ctx, "call-vad")
      node.port.onmessage = (event: MessageEvent) => {
        const data = event.data as { rms: number; pcm: ArrayBuffer }
        onChunk(data.rms, data.pcm)
      }
      // worklet 需要有下游才会被拉取；零增益接 destination，避免把麦克风回放出来
      const sink = ctx.createGain()
      sink.gain.value = 0
      source.connect(node)
      node.connect(sink)
      sink.connect(ctx.destination)
      this.ctx = ctx
      this.stream = stream
      this.source = source
      this.node = node
      this.sink = sink
    } catch (err) {
      stream.getTracks().forEach((track) => track.stop())
      await ctx.close()
      throw err
    }
  }

  stop(): void {
    if (this.node) this.node.port.onmessage = null
    this.node?.disconnect()
    this.source?.disconnect()
    this.sink?.disconnect()
    this.stream?.getTracks().forEach((track) => track.stop())
    void this.ctx?.close()
    this.ctx = null
    this.stream = null
    this.source = null
    this.node = null
    this.sink = null
  }
}

interface PlaybackItem {
  segmentId: string
  url: string
  audio: HTMLAudioElement
}

/** 角色语音的播放队列：按到达顺序播，能随时停并给出「已听到的进度」 */
export class CallPlayback {
  private queue: PlaybackItem[] = []
  private current: PlaybackItem | null = null
  private readonly played = new Set<string>()
  private outputEnabled = true
  private volume = 1
  private readonly onActiveChange: (
    active: boolean,
    /** 刚开口的那一段；没有在播时为 null。字幕据此上屏，与声音同步 */
    segmentId: string | null,
  ) => void
  private readonly onError: (message: string) => void

  constructor(callbacks: {
    onActiveChange: (active: boolean, segmentId: string | null) => void
    onError: (message: string) => void
  }) {
    this.onActiveChange = callbacks.onActiveChange
    this.onError = callbacks.onError
  }

  enqueue(segmentId: string, bytes: Uint8Array): void {
    if (!this.outputEnabled) {
      // 关掉角色声音时，字幕就是「听到」的内容
      this.played.add(segmentId)
      return
    }
    const url = URL.createObjectURL(
      new Blob([bytes as BlobPart], { type: "audio/mpeg" }),
    )
    const audio = new Audio(url)
    audio.preload = "auto"
    this.queue.push({ segmentId, url, audio })
    if (!this.current) this.playNext()
  }

  isActive(): boolean {
    return this.current !== null || this.queue.length > 0
  }

  /** 已听到的进度（含正在播的那段） */
  progress(): CallPlaybackProgress {
    const playedSegments = [...this.played]
    const current = this.current
    if (!current) return { playedSegments }
    const { audio } = current
    const durationMs = Number.isFinite(audio.duration)
      ? Math.round(audio.duration * 1000)
      : 0
    if (durationMs <= 0) return { playedSegments }
    return {
      playedSegments,
      current: {
        segmentId: current.segmentId,
        playedMs: Math.min(Math.round(audio.currentTime * 1000), durationMs),
        durationMs,
      },
    }
  }

  /** 立刻停播并返回进度；队列里的剩余段丢弃 */
  stop(): CallPlaybackProgress {
    const progress = this.progress()
    this.clearQueue()
    return progress
  }

  /** 0–1；正在播的段立即生效，排队中的段开始时套用 */
  setVolume(volume: number): void {
    this.volume = Math.min(1, Math.max(0, volume))
    if (this.current) this.current.audio.volume = this.volume
  }

  /** 关掉角色声音：停掉正在播的，当前段按已显示处理 */
  setOutputEnabled(enabled: boolean): void {
    if (enabled === this.outputEnabled) return
    this.outputEnabled = enabled
    if (!enabled && this.current) {
      this.played.add(this.current.segmentId)
      this.clearQueue()
    }
  }

  reset(): void {
    this.clearQueue()
    this.played.clear()
    // 每通电话的「角色声音」都从 INITIAL 的开状态开始，播放器要跟着复位
    this.outputEnabled = true
  }

  private playNext(): void {
    const item = this.queue.shift()
    if (!item) {
      this.current = null
      this.onActiveChange(false, null)
      return
    }
    this.current = item
    item.audio.volume = this.volume
    item.audio.onended = () => {
      this.played.add(item.segmentId)
      URL.revokeObjectURL(item.url)
      this.current = null
      this.playNext()
    }
    item.audio.onerror = () => {
      this.onError("语音播放失败")
      URL.revokeObjectURL(item.url)
      this.current = null
      this.playNext()
    }
    void item.audio.play().then(
      () => {
        // 排队等待期间可能已被 stop / 关声音换掉 current，只有仍是当前段才算真的开口
        if (this.current === item) this.onActiveChange(true, item.segmentId)
      },
      (err: unknown) => {
        this.onError(err instanceof Error ? err.message : String(err))
        URL.revokeObjectURL(item.url)
        this.current = null
        this.playNext()
      },
    )
  }

  private clearQueue(): void {
    if (this.current) {
      this.current.audio.pause()
      this.current.audio.onended = null
      this.current.audio.onerror = null
      URL.revokeObjectURL(this.current.url)
      this.current = null
    }
    for (const item of this.queue) URL.revokeObjectURL(item.url)
    this.queue = []
    this.onActiveChange(false, null)
  }
}
