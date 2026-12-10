import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { AbstractEvent, BindableEvent } from "../../../src/shared/events"
import {
  DEFAULT_GUARD,
  type GuardInternal,
  type HookEnvelope,
} from "../../../src/shared/types"
import type { AudioPlayer } from "../audio/AudioPlayer"
import { openDatabase } from "../database/db"
import { CharacterRepository } from "../database/repository/CharacterRepository"
import { EventRepository } from "../database/repository/EventRepository"
import { SettingsRepository } from "../database/repository/SettingsRepository"
import type { PetBubbleTone } from "../../../src/shared/pet"
import type { RecentEvent } from "../../../src/shared/types"
import type { EventAiRunner, EventNoticeResult } from "./ai/types"
import { AudioMatcher } from "./AudioMatcher"
import { EventProcessor } from "./EventProcessor"

/** AudioPlayer 存根：只记录播放 URL，playing 标志由测试手动控制 */
function makePlayer() {
  const player = {
    playing: false,
    played: [] as string[],
    stops: 0,
    // 只声明用得到的两个参数：调用方多传的音量参数对存根无意义，不必占位
    play(url: string) {
      player.playing = true
      player.played.push(url)
    },
    stopCurrent() {
      player.playing = false
      player.stops++
    },
  }
  return player as unknown as AudioPlayer & {
    played: string[]
    stops: number
  }
}

function setup(options: {
  ai?: EventAiRunner | null
  bubble?: (
    text: string | null,
    sticky?: boolean,
    tone?: PetBubbleTone,
  ) => void
  onRecord?: (entry: RecentEvent) => void
  isQuickPresenting?: () => boolean
} = {}) {
  const db = openDatabase(":memory:")
  const events = new EventRepository(db)
  const characters = new CharacterRepository(db)
  const settings = new SettingsRepository(db)
  settings.seedDefaults()
  const matcher = new AudioMatcher(events)
  const player = makePlayer()
  const processor = new EventProcessor(
    settings,
    matcher,
    player,
    () => {},
    options.ai ?? null,
    options.bubble,
    options.onRecord,
    options.isQuickPresenting,
  )
  return { events, characters, settings, player, processor }
}

/**
 * 在给定 ctx 上建激活角色，并给每个事件绑一条同名音频（能播什么 = 有哪些绑定）。
 * 事件类型是白名单的 8 个——绑定只可能建立在这 8 个上（见 VOICE_EVENTS）。
 */
function addActiveCharacter(
  ctx: ReturnType<typeof setup>,
  eventNames: BindableEvent[],
): number {
  const charId = ctx.characters.create("角色")
  for (const event of eventNames) {
    ctx.events.addBinding(charId, event, `${event}.mp3`, event)
  }
  ctx.settings.setActiveCharacter(charId)
  return charId
}

const env = (agent: HookEnvelope["agent"], event: AbstractEvent): HookEnvelope => ({
  agent,
  event,
  cwd: null,
})

const GUARD: GuardInternal = { ...DEFAULT_GUARD, cooldownSec: 10 }
/** 播放间隔关闭的守卫：间隔检查与丢弃全部失效，退化为不打断入队 */
const NO_COOLDOWN_GUARD: GuardInternal = { ...GUARD, cooldownSec: 0 }

describe("EventProcessor 播放间隔", () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date("2026-09-01T12:00:00Z"))
  })
  afterEach(() => vi.useRealTimers())

  it("语音播完后间隔窗口内，该 Agent 的所有事件被丢弃（reason=cooldown）", () => {
    const ctx = setup()
    addActiveCharacter(ctx, ["turn-complete", "session-end"])

    ctx.processor.handle(env("claude-code", "turn-complete"), GUARD)
    expect(ctx.player.played).toHaveLength(1)
    ctx.processor.onEnded(GUARD) // 播完 → 间隔起点

    vi.setSystemTime(new Date("2026-09-01T12:00:05Z")) // 5s 后，仍在 10s 间隔内
    ctx.processor.handle(env("claude-code", "session-end"), GUARD) // 不同事件也被压

    expect(ctx.player.played).toHaveLength(1)
    expect(ctx.processor.getRecentEvents()[0].outcome).toEqual({
      kind: "skipped",
      reason: "cooldown",
    })
  })

  it("间隔期外事件正常播放", () => {
    const ctx = setup()
    addActiveCharacter(ctx, ["turn-complete", "session-end"])

    ctx.processor.handle(env("claude-code", "turn-complete"), GUARD)
    ctx.processor.onEnded(GUARD)

    vi.setSystemTime(new Date("2026-09-01T12:00:11Z")) // 11s 后，间隔已过
    ctx.player.playing = false
    ctx.processor.handle(env("claude-code", "session-end"), GUARD)

    expect(ctx.player.played).toHaveLength(2)
    expect(ctx.processor.getRecentEvents()[0].outcome.kind).toBe("played")
  })

  it("cooldownSec=0 关闭间隔", () => {
    const ctx = setup()
    addActiveCharacter(ctx, ["turn-complete", "session-end"])

    ctx.processor.handle(env("claude-code", "turn-complete"), NO_COOLDOWN_GUARD)
    ctx.processor.onEnded(NO_COOLDOWN_GUARD)
    ctx.player.playing = false
    ctx.processor.handle(env("claude-code", "session-end"), NO_COOLDOWN_GUARD)

    expect(ctx.player.played).toHaveLength(2)
  })

  it("播放间隔按 Agent 隔离：claude-code 的间隔不影响 codex", () => {
    const ctx = setup()
    // 角色全局，同一只角色可同时接收多个 Agent 的事件；间隔计时仍按来源 Agent 分键
    addActiveCharacter(ctx, ["turn-complete"])

    ctx.processor.handle(env("claude-code", "turn-complete"), GUARD)
    ctx.processor.onEnded(GUARD) // claude-code 进入间隔
    ctx.player.playing = false
    ctx.processor.handle(env("codex", "turn-complete"), GUARD) // codex 不受影响

    expect(ctx.player.played).toHaveLength(2)
  })

  it("播放间隔开启时，播放中到达的事件直接丢弃不入队（reason=cooldown）", () => {
    const ctx = setup()
    addActiveCharacter(ctx, ["turn-complete", "session-end"])

    ctx.processor.handle(env("claude-code", "turn-complete"), GUARD) // 播放中
    ctx.processor.handle(env("claude-code", "session-end"), GUARD) // 播放中到达 → 丢弃
    ctx.processor.onEnded(GUARD)

    expect(ctx.player.played).toHaveLength(1) // 只播了第一条
    expect(ctx.processor.getRecentEvents()[0].outcome).toEqual({
      kind: "skipped",
      reason: "cooldown",
    })
  })

  it("播放间隔为 0 时，播放中事件照旧入队并首尾相接播出", () => {
    const ctx = setup()
    addActiveCharacter(ctx, ["turn-complete", "session-end"])

    ctx.processor.handle(env("claude-code", "turn-complete"), NO_COOLDOWN_GUARD) // 播放中
    ctx.processor.handle(env("claude-code", "session-end"), NO_COOLDOWN_GUARD) // 入队
    ctx.processor.onEnded(NO_COOLDOWN_GUARD) // 第一条播完 → 立即出队第二条

    expect(ctx.player.played).toHaveLength(2)
    expect(ctx.processor.getRecentEvents()[0].outcome).toEqual({ kind: "queued" })
  })

  it("入队后播放间隔被调大，播完时队列残留丢弃并补记 cooldown", () => {
    const ctx = setup()
    addActiveCharacter(ctx, ["turn-complete", "session-end"])

    ctx.processor.handle(env("claude-code", "turn-complete"), NO_COOLDOWN_GUARD)
    ctx.processor.handle(env("claude-code", "session-end"), NO_COOLDOWN_GUARD) // 入队
    ctx.processor.onEnded(GUARD) // 播完时间隔已开启 → 残留丢弃

    expect(ctx.player.played).toHaveLength(1)
    expect(ctx.processor.getRecentEvents()[0].outcome).toEqual({
      kind: "skipped",
      reason: "cooldown",
    })
  })

  it("试听播完不触发间隔", () => {
    const ctx = setup()
    const charId = addActiveCharacter(ctx, ["turn-complete"])

    ctx.processor.preview(charId, "turn-complete.mp3", GUARD)
    ctx.processor.onEnded(GUARD) // 试听结束，不应记录间隔起点
    ctx.player.playing = false
    ctx.processor.handle(env("claude-code", "turn-complete"), GUARD)

    expect(ctx.player.played).toHaveLength(2) // preview + 事件各一次
    expect(ctx.processor.getRecentEvents()[0].outcome.kind).toBe("played")
  })

  it("与同事件防抖叠加：同事件在防抖窗口内仍报 debounce 而非 cooldown", () => {
    const ctx = setup()
    addActiveCharacter(ctx, ["turn-complete"])

    ctx.processor.handle(env("claude-code", "turn-complete"), GUARD)
    ctx.processor.onEnded(GUARD) // 间隔起点，同时 lastPlayedAt 也是此刻
    ctx.player.playing = false

    vi.setSystemTime(new Date("2026-09-01T12:00:03Z")) // 3s：同事件防抖(5s)与播放间隔(10s)都在窗口内
    ctx.processor.handle(env("claude-code", "turn-complete"), GUARD)

    expect(ctx.processor.getRecentEvents()[0].outcome).toEqual({
      kind: "skipped",
      reason: "debounce",
    })
  })

  it("preselected 绑定被直接播放，不再二次抽取（气泡与语音共用同一次抽取）", () => {
    const ctx = setup()
    const charId = addActiveCharacter(ctx, ["turn-complete"])
    ctx.events.addBinding(charId, "turn-complete", "second.mp3", "第二条")
    const chosen = ctx.events
      .listBindingsForEvent(charId, "turn-complete")
      .find((b) => b.path === "second.mp3")!

    ctx.processor.handle(env("claude-code", "turn-complete"), GUARD, chosen)

    expect(ctx.player.played).toEqual([
      `tomo-res://char/${charId}/second.mp3`,
    ])
  })

  it("固定音频的台词气泡与语音同生共灭：开播挂粘性气泡，播完清掉", () => {
    const bubbles: Array<[
      string | null,
      boolean | undefined,
      PetBubbleTone | undefined,
    ]> = []
    const ctx = setup({
      bubble: (text, sticky, tone) => bubbles.push([text, sticky, tone]),
    })
    addActiveCharacter(ctx, ["turn-complete"])

    ctx.processor.handle(env("claude-code", "turn-complete"), GUARD)
    expect(bubbles).toEqual([["turn-complete", true, "normal"]])

    ctx.player.playing = false
    ctx.processor.onEnded(GUARD)
    expect(bubbles.at(-1)).toEqual([null, undefined, undefined])
  })

  it("台词气泡的语气跟随事件：失败 → error、权限 → ask、其余 → normal", () => {
    const bubbles: Array<[
      string | null,
      boolean | undefined,
      PetBubbleTone | undefined,
    ]> = []
    const ctx = setup({
      bubble: (text, sticky, tone) => bubbles.push([text, sticky, tone]),
    })
    addActiveCharacter(ctx, [
      "post-tool-use-failure",
      "permission-request",
      "turn-complete",
    ])

    for (const event of [
      "post-tool-use-failure",
      "permission-request",
      "turn-complete",
    ] as const) {
      ctx.processor.handle(env("claude-code", event), NO_COOLDOWN_GUARD)
      ctx.player.playing = false
      ctx.processor.onEnded(NO_COOLDOWN_GUARD)
    }

    expect(bubbles.filter((b) => b[0] !== null)).toEqual([
      ["post-tool-use-failure", true, "error"],
      ["permission-request", true, "ask"],
      ["turn-complete", true, "normal"],
    ])
  })
})

// ------------------------------------------------------------ 快速聊天让路

describe("EventProcessor 与快速聊天呈现", () => {
  it("快速呈现中即使 noInterrupt=false 也入队，不打断", () => {
    const ctx = setup({ isQuickPresenting: () => true })
    addActiveCharacter(ctx, ["turn-complete"])
    const guard = { ...NO_COOLDOWN_GUARD, noInterrupt: false }

    ctx.processor.handle(env("claude-code", "turn-complete"), guard)

    expect(ctx.player.played).toEqual([])
    expect(ctx.player.stops).toBe(0)
    expect(ctx.processor.getRecentEvents()[0].outcome).toEqual({ kind: "queued" })
  })

  it("快速呈现中冷却开启时事件直接丢弃", () => {
    const ctx = setup({ isQuickPresenting: () => true })
    addActiveCharacter(ctx, ["turn-complete"])

    ctx.processor.handle(env("claude-code", "turn-complete"), GUARD)

    expect(ctx.player.played).toEqual([])
    expect(ctx.processor.getRecentEvents()[0].outcome).toEqual({
      kind: "skipped",
      reason: "cooldown",
    })
  })

  it("快速呈现期间的播放结束回报不续播事件队列", () => {
    let quick = true
    const ctx = setup({ isQuickPresenting: () => quick })
    addActiveCharacter(ctx, ["turn-complete", "session-end"])

    ctx.processor.handle(env("claude-code", "turn-complete"), NO_COOLDOWN_GUARD)
    ctx.processor.handle(env("claude-code", "session-end"), NO_COOLDOWN_GUARD)

    ctx.processor.onEnded(NO_COOLDOWN_GUARD)
    expect(ctx.player.played).toEqual([])

    quick = false
    ctx.processor.onQuickPresentationEnded(NO_COOLDOWN_GUARD)
    expect(ctx.player.played).toHaveLength(1)
  })

  it("快速呈现结束：冷却开启时丢弃队列，不补播", () => {
    let quick = true
    const ctx = setup({ isQuickPresenting: () => quick })
    addActiveCharacter(ctx, ["turn-complete"])

    ctx.processor.handle(env("claude-code", "turn-complete"), NO_COOLDOWN_GUARD)
    quick = false
    ctx.processor.onQuickPresentationEnded(GUARD)

    expect(ctx.player.played).toEqual([])
    expect(ctx.processor.getRecentEvents()[0].outcome).toEqual({
      kind: "skipped",
      reason: "cooldown",
    })
  })

  it("生成完成时快速聊天已开始：丢弃结果，不发声", async () => {
    let quick = false
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    const ai = aiStub(async () => {
      await gate
      return OK_RESULT
    })
    const ctx = setup({ ai, isQuickPresenting: () => quick })
    const charId = addActiveCharacter(ctx, ["turn-complete"])
    ctx.settings.setCharacterEventAi(charId, true)

    ctx.processor.handle(env("claude-code", "turn-complete"), GUARD)
    quick = true
    release()
    await flush()

    expect(ctx.player.played).toEqual([])
    expect(ctx.processor.getRecentEvents()[0].outcome).toEqual({
      kind: "skipped",
      reason: "cooldown",
    })
  })
})

// ------------------------------------------------------------ AI 模式

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

const OK_RESULT: EventNoticeResult = {
  ok: true,
  url: "tomo-res://event-audio/1/a.mp3",
  text: "好的，主人。",
}

function aiStub(
  result: EventNoticeResult | (() => Promise<EventNoticeResult>),
) {
  const stub = {
    busy: false,
    calls: 0,
    isBusy() {
      return stub.busy
    },
    async generate() {
      stub.calls++
      stub.busy = true
      try {
        return typeof result === "function" ? await result() : result
      } finally {
        stub.busy = false
      }
    },
  }
  return stub
}

describe("EventProcessor AI 模式", () => {
  it("开关开启后不再播放固定音频：生成成功播放事件音频并替换气泡", async () => {
    const bubbles: Array<[
      string | null,
      boolean | undefined,
      PetBubbleTone | undefined,
    ]> = []
    const ai = aiStub(OK_RESULT)
    const ctx = setup({
      ai,
      bubble: (text, sticky, tone) => bubbles.push([text, sticky, tone]),
    })
    // 固定音频存在也不会被使用
    const charId = addActiveCharacter(ctx, ["turn-complete"])
    ctx.settings.setCharacterEventAi(charId, true)

    ctx.processor.handle(env("claude-code", "turn-complete"), GUARD)
    await flush()

    expect(ctx.player.played).toEqual(["tomo-res://event-audio/1/a.mp3"])
    expect(ctx.processor.getRecentEvents()[0].outcome).toEqual({
      kind: "ai-played",
      text: "好的，主人。",
    })
    // 生成中「…」与成句都不自动淡出：成句持续到播放结束
    expect(bubbles).toEqual([
      ["…", true, "pending"],
      ["好的，主人。", true, "normal"],
    ])

    ctx.player.playing = false
    ctx.processor.onEnded(GUARD)
    expect(bubbles.at(-1)).toEqual([null, undefined, undefined])
  })

  it("生成失败：不发声、清空气泡、流水记 ai-error(stage)", async () => {
    const bubbles: Array<[
      string | null,
      boolean | undefined,
      PetBubbleTone | undefined,
    ]> = []
    const ai = aiStub({ ok: false, stage: "tts", message: "合成炸了" })
    const ctx = setup({
      ai,
      bubble: (text, sticky, tone) => bubbles.push([text, sticky, tone]),
    })
    const charId = addActiveCharacter(ctx, ["turn-complete"])
    ctx.settings.setCharacterEventAi(charId, true)

    ctx.processor.handle(env("claude-code", "turn-complete"), GUARD)
    await flush()

    expect(ctx.player.played).toEqual([])
    expect(ctx.processor.getRecentEvents()[0].outcome).toEqual({
      kind: "ai-error",
      stage: "tts",
    })
    expect(bubbles.at(-1)).toEqual([null, undefined, undefined])
  })

  it("生成期间视为占用：冷却 > 0 时后续事件丢弃（reason=cooldown）", async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    const ai = aiStub(async () => {
      await gate
      return OK_RESULT
    })
    const ctx = setup({ ai })
    const charId = addActiveCharacter(ctx, ["turn-complete", "session-end"])
    ctx.settings.setCharacterEventAi(charId, true)

    ctx.processor.handle(env("claude-code", "turn-complete"), GUARD)
    ctx.processor.handle(env("claude-code", "session-end"), GUARD)

    expect(ai.calls).toBe(1)
    expect(ctx.processor.getRecentEvents()[0].outcome).toEqual({
      kind: "skipped",
      reason: "cooldown",
    })

    release()
    await flush()
    expect(ctx.player.played).toHaveLength(1)
  })

  it("冷却 = 0 时生成中的事件入队，播完后出队再生成", async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    const ai = aiStub(async () => {
      await gate
      return OK_RESULT
    })
    const ctx = setup({ ai })
    const charId = addActiveCharacter(ctx, ["turn-complete", "session-end"])
    ctx.settings.setCharacterEventAi(charId, true)

    ctx.processor.handle(env("claude-code", "turn-complete"), NO_COOLDOWN_GUARD)
    ctx.processor.handle(env("claude-code", "session-end"), NO_COOLDOWN_GUARD)

    expect(ctx.processor.getRecentEvents()[0].outcome).toEqual({ kind: "queued" })
    release()
    await flush()
    expect(ai.calls).toBe(1)

    ctx.processor.onEnded(NO_COOLDOWN_GUARD)
    await flush()

    expect(ai.calls).toBe(2)
    expect(ctx.player.played).toHaveLength(2)
  })

  it("不可绑语音的事件记为非语音事件，不进入音频匹配或 AI", async () => {
    const ai = aiStub(OK_RESULT)
    const ctx = setup({ ai })
    const charId = addActiveCharacter(ctx, [])
    ctx.settings.setCharacterEventAi(charId, true)

    ctx.processor.handle(env("claude-code", "post-tool-use"), GUARD)

    expect(ai.calls).toBe(0)
    expect(ctx.player.played).toHaveLength(0)
    expect(ctx.processor.getRecentEvents()[0].outcome).toEqual({
      kind: "non-voice",
    })
  })

  it("零激活角色：可绑事件记 no-character，而不是 no-audio", () => {
    const ctx = setup()

    ctx.processor.handle(env("claude-code", "turn-complete"), GUARD)

    expect(ctx.processor.getRecentEvents()[0].outcome).toEqual({
      kind: "skipped",
      reason: "no-character",
    })
  })
})

// ------------------------------------------------------------ 统计旁路

describe("EventProcessor 统计记录", () => {
  it("只记终态：queued 不记，队列续播补记一条 played", () => {
    const records: RecentEvent["outcome"][] = []
    const ctx = setup({ onRecord: (entry) => records.push(entry.outcome) })
    addActiveCharacter(ctx, ["turn-complete", "session-end"])

    ctx.processor.handle(env("claude-code", "turn-complete"), NO_COOLDOWN_GUARD)
    ctx.processor.handle(env("claude-code", "session-end"), NO_COOLDOWN_GUARD) // 入队
    ctx.processor.onEnded(NO_COOLDOWN_GUARD) // 出队续播

    expect(records).toEqual([
      { kind: "played", clipName: "turn-complete" },
      { kind: "played", clipName: "session-end" },
    ])
  })

  it("跳过与无音频各记一次；试听不记", () => {
    const records: RecentEvent["outcome"][] = []
    const ctx = setup({ onRecord: (entry) => records.push(entry.outcome) })
    const charId = addActiveCharacter(ctx, [])

    ctx.processor.handle(env("claude-code", "turn-complete"), GUARD) // 可绑但无绑定 → no-audio
    ctx.processor.handle(env("claude-code", "session-end"), { ...GUARD, muted: true })
    ctx.processor.preview(charId, "turn-complete.mp3", GUARD)

    expect(records).toEqual([
      { kind: "skipped", reason: "no-audio" },
      { kind: "skipped", reason: "muted" },
    ])
  })

  it("AI 成功/失败各记一次终态，生成中不记", async () => {
    const records: RecentEvent["outcome"][] = []
    const ai = aiStub(OK_RESULT)
    const ctx = setup({ ai, onRecord: (entry) => records.push(entry.outcome) })
    const charId = addActiveCharacter(ctx, ["turn-complete"])
    ctx.settings.setCharacterEventAi(charId, true)

    ctx.processor.handle(env("claude-code", "turn-complete"), GUARD)
    await flush()

    expect(records).toEqual([{ kind: "ai-played", text: "好的，主人。" }])

    records.length = 0
    const failing = setup({
      ai: aiStub({ ok: false, stage: "storage", message: "炸了" }),
      onRecord: (entry) => records.push(entry.outcome),
    })
    const failingChar = addActiveCharacter(failing, ["turn-complete"])
    failing.settings.setCharacterEventAi(failingChar, true)
    failing.processor.handle(env("claude-code", "turn-complete"), GUARD)
    await flush()

    expect(records).toEqual([{ kind: "ai-error", stage: "storage" }])
  })
})
