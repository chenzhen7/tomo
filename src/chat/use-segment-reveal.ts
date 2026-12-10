import * as React from "react"

import type { MessageSegmentView } from "@/shared/chat"

/** 逐条揭示的「打字」节奏：按下一段非空白字符数估算，带 0.85–1.2 抖动 */
const PACING_BASE = 350
const PACING_PER_CHAR = 110
const PACING_MIN = 700
const PACING_MAX = 4000
const JITTER_MIN = 0.85
const JITTER_RANGE = 0.35

interface RevealOptions {
  /** 这个消息当前是否已经有可见段（用来判断「首段立即出现」） */
  hasSegments: (messageId: number) => boolean
  /** 某个段是否已经显示过（更新类事件原地刷新，不排队） */
  isVisible: (messageId: number, segmentId: string) => boolean
  apply: (messageId: number, segment: MessageSegmentView) => void
}

export interface SegmentReveal {
  enqueue: (messageId: number, segment: MessageSegmentView) => void
  /** 立即显示所有排队中的段（发送前快进） */
  flush: () => void
  /** 清空队列（切会话/重开消息） */
  reset: () => void
  hasPending: (messageId: number) => boolean
  /** 正在揭示（显示 typing 指示器）的消息 id */
  pending: ReadonlySet<number>
}

interface RevealState {
  queue: MessageSegmentView[]
  timer: ReturnType<typeof setTimeout> | null
  /** 本轮已经揭示过几段：首段用来判定「立即出现」，也挡住同一 tick 的第二个事件 */
  revealed: number
}

const EMPTY_STATE: RevealState = { queue: [], timer: null, revealed: 0 }

function delayFor(segment: MessageSegmentView): number {
  if (segment.kind === "sticker") return 0
  const chars = segment.text.replace(/\s/g, "").length
  const base = Math.min(
    PACING_MAX,
    Math.max(PACING_MIN, PACING_BASE + PACING_PER_CHAR * chars),
  )
  return Math.round(base * (JITTER_MIN + Math.random() * JITTER_RANGE))
}

/** 同一个 id 的段更新时替换排队项，而不是排两个 */
function upsertQueue(
  queue: MessageSegmentView[],
  segment: MessageSegmentView,
): MessageSegmentView[] {
  const index = queue.findIndex((item) => item.id === segment.id)
  if (index < 0) return [...queue, segment]
  const next = [...queue]
  next[index] = segment
  return next
}

export function useSegmentReveal(options: RevealOptions): SegmentReveal {
  const optionsRef = React.useRef(options)
  // 只读 ref：回调里永远用最新的一份，避免把回调依赖带上 options
  React.useEffect(() => {
    optionsRef.current = options
  })

  // 揭示状态只在事件/定时器里读写；用不可变更新，避免 lint 把 map 内容当可变状态
  const statesRef = React.useRef<Map<number, RevealState>>(new Map())
  const [pending, setPending] = React.useState<ReadonlySet<number>>(
    () => new Set(),
  )

  const markPending = React.useCallback((messageId: number, on: boolean) => {
    setPending((prev) => {
      if (prev.has(messageId) === on) return prev
      const next = new Set(prev)
      if (on) next.add(messageId)
      else next.delete(messageId)
      return next
    })
  }, [])

  const revealNext = React.useCallback((messageId: number) => {
    const states = statesRef.current
    const state = states.get(messageId)
    const segment = state?.queue[0]
    if (!state || !segment) return false
    states.set(messageId, {
      queue: state.queue.slice(1),
      timer: state.timer,
      revealed: state.revealed + 1,
    })
    optionsRef.current.apply(messageId, segment)
    return true
  }, [])

  const schedule = React.useCallback(
    (messageId: number) => {
      const states = statesRef.current
      // 用局部递归而不是自引用 useCallback：同一轮里可能连续放行多段
      const run = (): void => {
        const state = states.get(messageId)
        if (!state || state.timer) return
        if (state.queue.length === 0) {
          states.delete(messageId)
          markPending(messageId, false)
          return
        }
        const delay = delayFor(state.queue[0])
        if (delay <= 0) {
          revealNext(messageId)
          run()
          return
        }
        markPending(messageId, true)
        const timer = setTimeout(() => {
          const current = states.get(messageId)
          if (current) states.set(messageId, { ...current, timer: null })
          revealNext(messageId)
          run()
        }, delay)
        states.set(messageId, { ...state, timer })
      }
      run()
    },
    [markPending, revealNext],
  )

  const enqueue = React.useCallback(
    (messageId: number, segment: MessageSegmentView) => {
      if (optionsRef.current.isVisible(messageId, segment.id)) {
        optionsRef.current.apply(messageId, segment)
        return
      }
      const states = statesRef.current
      const state = states.get(messageId) ?? EMPTY_STATE
      const next: RevealState = {
        ...state,
        queue: upsertQueue(state.queue, segment),
      }
      states.set(messageId, next)
      // 首段立即出现；后续段按字数模拟打字
      if (
        !next.timer &&
        next.queue.length === 1 &&
        next.revealed === 0 &&
        !optionsRef.current.hasSegments(messageId)
      ) {
        revealNext(messageId)
        states.delete(messageId)
        markPending(messageId, false)
        return
      }
      schedule(messageId)
    },
    [markPending, revealNext, schedule],
  )

  const flush = React.useCallback(() => {
    const states = statesRef.current
    for (const [messageId, state] of [...states.entries()]) {
      if (state.timer) clearTimeout(state.timer)
      states.set(messageId, { ...state, timer: null })
      while (states.get(messageId)?.queue.length) revealNext(messageId)
    }
    states.clear()
    setPending(new Set())
  }, [revealNext])

  const reset = React.useCallback(() => {
    const states = statesRef.current
    for (const state of states.values()) {
      if (state.timer) clearTimeout(state.timer)
    }
    states.clear()
    setPending(new Set())
  }, [])

  const hasPending = React.useCallback((messageId: number) => {
    const state = statesRef.current.get(messageId)
    return state !== undefined && (state.timer !== null || state.queue.length > 0)
  }, [])

  // 卸载时别留下定时器往已卸载的组件里写状态
  React.useEffect(() => reset, [reset])

  return { enqueue, flush, reset, hasPending, pending }
}
