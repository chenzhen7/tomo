import { describe, expect, it } from "vitest"

import type { AffinityStage } from "../../../src/shared/affinity"
import { NUDGE_JITTER_MAX_MS } from "../../../src/shared/nudge"
import { openDatabase } from "../database/db"
import { CharacterRepository } from "../database/repository/CharacterRepository"
import { MessageRepository } from "../database/repository/MessageRepository"
import { SessionRepository } from "../database/repository/SessionRepository"
import { SettingsRepository } from "../database/repository/SettingsRepository"
import { NudgeScheduler, type NudgeChat } from "./NudgeScheduler"

const HOUR = 60 * 60 * 1000
const NOW = new Date(2026, 11, 4, 10, 0, 0)

function setup(options: { random?: () => number } = {}) {
  const db = openDatabase(":memory:")
  const characters = new CharacterRepository(db)
  const sessions = new SessionRepository(db)
  const messages = new MessageRepository(db)
  const settings = new SettingsRepository(db)
  const stages = new Map<number, AffinityStage>()
  const generating = new Set<number>()
  const calls: number[] = []
  const timers: Array<{ id: number; fn: () => void; ms: number }> = []
  let nextTimerId = 1
  let now = NOW

  const chat: NudgeChat = {
    isGenerating: (sessionId) => generating.has(sessionId),
    proactive: (sessionId) => {
      calls.push(sessionId)
      return {}
    },
  }
  const scheduler = new NudgeScheduler({
    characters,
    sessions,
    messages,
    settings,
    affinity: { stage: (characterId) => stages.get(characterId) ?? "acquaintance" },
    chat,
    now: () => now,
    random: options.random ?? (() => 0),
    setTimer: (fn, ms) => {
      const id = nextTimerId
      nextTimerId += 1
      timers.push({ id, fn, ms })
      return id
    },
    clearTimer: (handle) => {
      const index = timers.findIndex((timer) => timer.id === handle)
      if (index >= 0) timers.splice(index, 1)
    },
    setInterval: () => 1,
    clearInterval: () => {},
  })

  /** 造一个「聊过」的角色；返回会话 id */
  const seed = (options: {
    stage?: AffinityStage
    lastUserAt: Date
    lastRole?: "user" | "assistant"
    lastProactive?: boolean
    completeRound?: boolean
  }): { characterId: number; sessionId: number } => {
    const characterId = characters.create(`角色${characters.list().length + 1}`)
    const sessionId = sessions.create(
      characterId,
      "会话",
      options.lastUserAt.toISOString(),
    )
    characters.setCurrentSession(characterId, sessionId)
    messages.create(
      sessionId,
      "user",
      "complete",
      { content: "在吗" },
      { createdAt: options.lastUserAt.toISOString() },
    )
    if (options.completeRound !== false) {
      messages.create(
        sessionId,
        "assistant",
        "complete",
        {
          content: "在的",
          ...(options.lastProactive ? { proactive: true } : {}),
        },
        { createdAt: new Date(options.lastUserAt.getTime() + 60_000).toISOString() },
      )
    }
    if (options.lastRole === "user") {
      messages.create(
        sessionId,
        "user",
        "complete",
        { content: "还没回我" },
        { createdAt: options.lastUserAt.toISOString() },
      )
    }
    if (options.stage) stages.set(characterId, options.stage)
    return { characterId, sessionId }
  }

  return {
    characters,
    sessions,
    messages,
    settings,
    scheduler,
    timers,
    calls,
    generating,
    seed,
    setNow: (value: Date) => {
      now = value
    },
    fireAll: () => {
      for (const timer of [...timers]) {
        const index = timers.indexOf(timer)
        if (index >= 0) timers.splice(index, 1)
        timer.fn()
      }
    },
  }
}

describe("NudgeScheduler", () => {
  it("到期角色挂一个 0–15 分钟的随机定时器", () => {
    const ctx = setup({ random: () => 0.5 })
    ctx.seed({
      stage: "acquaintance",
      lastUserAt: new Date(NOW.getTime() - 49 * HOUR),
    })

    ctx.scheduler.tick(NOW)

    expect(ctx.timers).toHaveLength(1)
    expect(ctx.timers[0].ms).toBe(Math.floor(0.5 * NUDGE_JITTER_MAX_MS))
    expect(ctx.calls).toEqual([])
  })

  it("静默期 00:00–08:00 不调度（连候选都不查）", () => {
    const ctx = setup()
    ctx.seed({
      stage: "acquaintance",
      lastUserAt: new Date(NOW.getTime() - 49 * HOUR),
    })
    ctx.scheduler.tick(new Date(2026, 11, 4, 3, 0, 0))
    expect(ctx.timers).toEqual([])
  })

  it("开关关闭时不调度", () => {
    const ctx = setup()
    ctx.seed({
      stage: "acquaintance",
      lastUserAt: new Date(NOW.getTime() - 49 * HOUR),
    })
    ctx.settings.setNudgeEnabled(false)
    ctx.scheduler.tick(NOW)
    expect(ctx.timers).toEqual([])
  })

  it("每日额度用完时不调度", () => {
    const ctx = setup()
    ctx.seed({
      stage: "acquaintance",
      lastUserAt: new Date(NOW.getTime() - 49 * HOUR),
    })
    for (let i = 0; i < 3; i += 1) ctx.settings.consumeNudgeBudget(NOW)
    ctx.scheduler.tick(NOW)
    expect(ctx.timers).toEqual([])
  })

  it("沉默未满挡位间隔时不调度", () => {
    const ctx = setup()
    ctx.seed({
      stage: "bonded",
      lastUserAt: new Date(NOW.getTime() - 5 * HOUR),
    })
    ctx.scheduler.tick(NOW)
    expect(ctx.timers).toEqual([])
  })

  it("没聊过一轮 / 最后一条是 user / 上一条搭话未回 都跳过", () => {
    const noRound = setup()
    noRound.seed({
      stage: "acquaintance",
      lastUserAt: new Date(NOW.getTime() - 49 * HOUR),
      completeRound: false,
    })
    noRound.scheduler.tick(NOW)
    expect(noRound.timers).toEqual([])

    const lastUser = setup()
    lastUser.seed({
      stage: "acquaintance",
      lastUserAt: new Date(NOW.getTime() - 49 * HOUR),
      lastRole: "user",
    })
    lastUser.scheduler.tick(NOW)
    expect(lastUser.timers).toEqual([])

    const unanswered = setup()
    unanswered.seed({
      stage: "acquaintance",
      lastUserAt: new Date(NOW.getTime() - 49 * HOUR),
      lastProactive: true,
    })
    unanswered.scheduler.tick(NOW)
    expect(unanswered.timers).toEqual([])
  })

  it("会话正在生成时跳过", () => {
    const ctx = setup()
    const { sessionId } = ctx.seed({
      stage: "acquaintance",
      lastUserAt: new Date(NOW.getTime() - 49 * HOUR),
    })
    ctx.generating.add(sessionId)
    ctx.scheduler.tick(NOW)
    expect(ctx.timers).toEqual([])
  })

  it("定时器到点且条件仍成立时调用 proactive", () => {
    const ctx = setup()
    const { sessionId } = ctx.seed({
      stage: "acquaintance",
      lastUserAt: new Date(NOW.getTime() - 49 * HOUR),
    })
    ctx.scheduler.tick(NOW)
    ctx.fireAll()
    expect(ctx.calls).toEqual([sessionId])
  })

  it("定时器到点前用户回了消息：重新校验后放弃", () => {
    const ctx = setup()
    const { sessionId, characterId } = ctx.seed({
      stage: "acquaintance",
      lastUserAt: new Date(NOW.getTime() - 49 * HOUR),
    })
    ctx.scheduler.tick(NOW)
    // 用户在抖动窗口内回了一句：沉默重置，最后一条变成 user
    const justNow = new Date(NOW.getTime() + 60_000)
    ctx.messages.create(
      sessionId,
      "user",
      "complete",
      { content: "我回来了" },
      { createdAt: justNow.toISOString() },
    )
    ctx.characters.setCurrentSession(characterId, sessionId)
    ctx.fireAll()
    expect(ctx.calls).toEqual([])
  })

  it("多个到期时按超期比例排序，额度只够一个就先发比例最高的", () => {
    const ctx = setup()
    const a = ctx.seed({
      stage: "acquaintance",
      lastUserAt: new Date(NOW.getTime() - 60 * HOUR),
    })
    const b = ctx.seed({
      stage: "bonded",
      lastUserAt: new Date(NOW.getTime() - 8 * HOUR),
    })
    // 只剩一次额度：A 比例 60/48=1.25，B 比例 8/6≈1.33
    ctx.settings.consumeNudgeBudget(NOW)
    ctx.settings.consumeNudgeBudget(NOW)

    ctx.scheduler.tick(NOW)
    expect(ctx.timers).toHaveLength(1)
    ctx.fireAll()
    expect(ctx.calls).toEqual([b.sessionId])
    expect(ctx.calls).not.toContain(a.sessionId)
  })

  it("同一角色在一轮里不会重复挂定时器", () => {
    const ctx = setup()
    ctx.seed({
      stage: "acquaintance",
      lastUserAt: new Date(NOW.getTime() - 49 * HOUR),
    })
    ctx.scheduler.tick(NOW)
    ctx.scheduler.tick(NOW)
    expect(ctx.timers).toHaveLength(1)
  })

  it("stop() 清掉所有待触发的定时器", () => {
    const ctx = setup()
    ctx.seed({
      stage: "acquaintance",
      lastUserAt: new Date(NOW.getTime() - 49 * HOUR),
    })
    ctx.scheduler.tick(NOW)
    expect(ctx.timers).toHaveLength(1)
    ctx.scheduler.stop()
    expect(ctx.timers).toEqual([])
  })
})
