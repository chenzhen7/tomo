import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type {
  ChatStreamPush,
  MessageSegmentView,
} from "../../../src/shared/chat"
import type { PetBubbleTone } from "../../../src/shared/pet"
import type { AudioOwner } from "../audio/AudioPlayer"
import { PetBubbleBroker } from "./PetBubbleBroker"
import { QuickChatPresenter, type QuickChatAudio } from "./QuickChatPresenter"

const REQUEST = { requestId: "r1", sessionId: 1 }

function makeAudio() {
  const state = {
    playing: false,
    currentOwner: null as AudioOwner | null,
    played: [] as string[],
    stops: 0,
    nextId: 0,
    preempt: null as (() => void) | null,
    play(url: string) {
      state.playing = true
      state.currentOwner = "quick"
      state.played.push(url)
      return ++state.nextId
    },
    stopCurrent() {
      state.playing = false
      state.currentOwner = null
      state.stops++
    },
    setQuickPreemptedHandler(handler: (() => void) | null) {
      state.preempt = handler
    },
  }
  return state
}

function setup(options: { muted?: boolean } = {}) {
  const bubbles: Array<[string | null, boolean, PetBubbleTone]> = []
  const audio = makeAudio()
  const broker = new PetBubbleBroker((text, sticky, tone) =>
    bubbles.push([text, sticky, tone])
  )
  let presentationEnds = 0
  const presenter = new QuickChatPresenter({
    bubble: broker,
    audio: audio as unknown as QuickChatAudio,
    guard: () => ({ muted: options.muted ?? false, volume: 0.8 }),
    onPresentationEnded: () => presentationEnds++,
  })
  return {
    presenter,
    bubbles,
    audio,
    ends: () => presentationEnds,
  }
}

function segment(
  id: string,
  text: string,
  extra: Partial<Extract<MessageSegmentView, { kind: "text" }>> = {}
): ChatStreamPush {
  return {
    type: "segment",
    requestId: REQUEST.requestId,
    sessionId: REQUEST.sessionId,
    messageId: 1,
    segment: { id, kind: "text", text, ...extra },
  }
}

function voice(
  segmentId: string,
  text: string,
  url = "tomo-res://chat-audio/1/a.mp3",
  durationMs?: number
): ChatStreamPush {
  return {
    type: "voice",
    requestId: REQUEST.requestId,
    sessionId: REQUEST.sessionId,
    messageId: 1,
    segmentId,
    segment: { id: segmentId, kind: "text", text, voice: { url, durationMs } },
  }
}

function done(segments?: MessageSegmentView[]): ChatStreamPush {
  return {
    type: "done",
    requestId: REQUEST.requestId,
    sessionId: REQUEST.sessionId,
    messageId: 1,
    ...(segments ? { segments } : {}),
  }
}

describe("QuickChatPresenter", () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it("无语音的文本段按顺序逐段展示，按字数计时", () => {
    const { presenter, bubbles, ends } = setup()
    presenter.start(REQUEST)
    presenter.handle(segment("s1", "你好"))
    presenter.handle(segment("s2", "再见"))
    presenter.handle(done())

    expect(bubbles.at(-1)?.[0]).toBe("你好")
    vi.advanceTimersByTime(2000)
    expect(bubbles.at(-1)?.[0]).toBe("再见")
    vi.advanceTimersByTime(2000)

    expect(presenter.isPresenting()).toBe(false)
    expect(ends()).toBe(1)
    expect(bubbles.at(-1)?.[0]).toBeNull()
  })

  it("等待合成时保持「…」，语音到达后文字与音频同时开始，气泡活到音频结束", () => {
    const { presenter, bubbles, audio, ends } = setup()
    presenter.start(REQUEST)
    presenter.handle(segment("s1", "你好", { voicePending: true }))
    expect(bubbles.at(-1)?.[0]).toBe("…")
    expect(audio.played).toEqual([])

    presenter.handle(voice("s1", "你好", undefined, 3000))
    expect(bubbles.at(-1)?.[0]).toBe("你好")
    expect(audio.played).toHaveLength(1)

    presenter.handle(done())
    expect(presenter.isPresenting()).toBe(true)

    presenter.onAudioEnded(1)
    expect(presenter.isPresenting()).toBe(false)
    expect(ends()).toBe(1)
  })

  it("静音时不播放，但仍按语音时长停留", () => {
    const { presenter, bubbles, audio } = setup({ muted: true })
    presenter.start(REQUEST)
    presenter.handle(segment("s1", "你好", { voicePending: true }))
    presenter.handle(voice("s1", "你好", undefined, 5000))
    presenter.handle(done())

    expect(audio.played).toEqual([])
    expect(bubbles.at(-1)?.[0]).toBe("你好")
    vi.advanceTimersByTime(4999)
    expect(presenter.isPresenting()).toBe(true)
    vi.advanceTimersByTime(1)
    expect(presenter.isPresenting()).toBe(false)
  })

  it("合成失败被释放（不再带 voicePending）时回退纯文字", () => {
    const { presenter, bubbles, audio } = setup()
    presenter.start(REQUEST)
    presenter.handle(segment("s1", "你好", { voicePending: true }))
    presenter.handle(segment("s1", "你好"))
    presenter.handle(done())

    expect(audio.played).toEqual([])
    expect(bubbles.at(-1)?.[0]).toBe("你好")
    vi.advanceTimersByTime(2000)
    expect(presenter.isPresenting()).toBe(false)
  })

  it("生成失败显示 error 气泡并结束", () => {
    const { presenter, bubbles, ends } = setup()
    presenter.start(REQUEST)
    presenter.handle({
      type: "error",
      requestId: REQUEST.requestId,
      sessionId: REQUEST.sessionId,
      messageId: 1,
      code: "network",
      message: "炸了",
    })

    expect(bubbles.at(-1)).toEqual(["炸了", true, "error"])
    expect(presenter.isPresenting()).toBe(false)
    expect(ends()).toBe(1)
    vi.advanceTimersByTime(2000)
    expect(bubbles.at(-1)?.[0]).toBeNull()
  })

  it("忽略上一轮 request 的事件", () => {
    const { presenter, bubbles } = setup()
    presenter.start(REQUEST)
    presenter.handle({
      ...segment("s1", "你好"),
      requestId: "old",
    } as ChatStreamPush)
    expect(bubbles).toEqual([["…", true, "pending"]])
  })

  it("新发送打断旧呈现：停掉旧音频并重置队列", () => {
    const { presenter, bubbles, audio } = setup()
    presenter.start(REQUEST)
    presenter.handle(segment("s1", "你好", { voicePending: true }))
    presenter.handle(voice("s1", "你好"))
    expect(audio.played).toHaveLength(1)

    presenter.start({ requestId: "r2", sessionId: 1 })
    expect(audio.stops).toBe(1)
    expect(bubbles.at(-1)?.[0]).toBe("…")
    expect(presenter.isPresenting()).toBe(true)

    presenter.onAudioEnded(1) // 过期 ended 不得推进新呈现
    expect(presenter.isPresenting()).toBe(true)
  })

  it("单气泡模式：整轮完成时用 done.segments 一次性呈现", () => {
    const { presenter, bubbles, ends } = setup()
    presenter.start(REQUEST)
    presenter.handle(done([{ id: "s1", kind: "text", text: "整段回复" }]))

    expect(bubbles.at(-1)?.[0]).toBe("整段回复")
    vi.advanceTimersByTime(2000)
    expect(presenter.isPresenting()).toBe(false)
    expect(ends()).toBe(1)
  })

  it("等待语音 60 秒超时后回退纯文字", () => {
    const { presenter, bubbles, audio } = setup()
    presenter.start(REQUEST)
    presenter.handle(segment("s1", "你好", { voicePending: true }))
    expect(bubbles.at(-1)?.[0]).toBe("…")

    vi.advanceTimersByTime(60_000)
    expect(bubbles.at(-1)?.[0]).toBe("你好")
    expect(audio.played).toEqual([])
  })

  it("纯贴纸回复直接结束，不残留气泡", () => {
    const { presenter, bubbles, ends } = setup()
    presenter.start(REQUEST)
    presenter.handle({
      type: "segment",
      requestId: REQUEST.requestId,
      sessionId: REQUEST.sessionId,
      messageId: 1,
      segment: {
        id: "st1",
        kind: "sticker",
        sticker: { id: "开心", url: null },
      },
    })
    presenter.handle(done())

    expect(presenter.isPresenting()).toBe(false)
    expect(ends()).toBe(1)
    expect(bubbles.at(-1)?.[0]).toBeNull()
  })

  it("过期 ended 不推进，只认当前段自己的 playId", () => {
    const { presenter } = setup()
    presenter.start(REQUEST)
    presenter.handle(segment("s1", "你好", { voicePending: true }))
    presenter.handle(voice("s1", "你好"))
    presenter.handle(done())

    presenter.onAudioEnded(999)
    expect(presenter.isPresenting()).toBe(true)
    presenter.onAudioEnded(1)
    expect(presenter.isPresenting()).toBe(false)
  })

  it("语音被试听抢占时当前段按阅读时长收尾", () => {
    const { presenter, audio } = setup()
    presenter.start(REQUEST)
    presenter.handle(segment("s1", "你好", { voicePending: true }))
    presenter.handle(voice("s1", "你好"))
    presenter.handle(done())

    audio.preempt?.()
    vi.advanceTimersByTime(2000)
    expect(presenter.isPresenting()).toBe(false)
  })
})
