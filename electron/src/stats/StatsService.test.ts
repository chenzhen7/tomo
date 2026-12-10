import { describe, expect, it } from "vitest"

import type { RecentEvent } from "../../../src/shared/types"
import { openDatabase } from "../database/db"
import { CharacterRepository } from "../database/repository/CharacterRepository"
import { MessageRepository } from "../database/repository/MessageRepository"
import { SessionRepository } from "../database/repository/SessionRepository"
import { StatsRepository } from "../database/repository/StatsRepository"
import { StatsService } from "./StatsService"

/** 固定「现在」：2026-11-11 12:00 本地 */
const NOW = new Date(2026, 10, 11, 12, 0, 0)
const at = (month: number, day: number, hour = 10): string =>
  new Date(2026, month - 1, day, hour, 0, 0).toISOString()

function setup(agent: "claude-code" | "codex" = "claude-code") {
  const db = openDatabase(":memory:")
  const settings = { currentAgent: agent }
  const repo = new StatsRepository(db)
  const service = new StatsService({
    repo,
    currentAgent: () => settings.currentAgent,
    now: () => NOW,
  })
  const characters = new CharacterRepository(db)
  const sessions = new SessionRepository(db)
  const messages = new MessageRepository(db)
  return { db, repo, service, settings, characters, sessions, messages }
}

const event = (
  outcome: RecentEvent["outcome"],
  overrides: Partial<RecentEvent> = {},
): RecentEvent => ({
  at: at(11, 11),
  agent: "claude-code",
  event: "turn-complete",
  outcome,
  ...overrides,
})

describe("StatsService.recordEvent", () => {
  it("只记终态；queued 与非当前 Agent 被忽略", () => {
    const { service } = setup()
    service.recordEvent(event({ kind: "played", clipName: "a" }))
    service.recordEvent(event({ kind: "skipped", reason: "debounce" }))
    service.recordEvent(event({ kind: "ai-played", text: "好" }))
    service.recordEvent(event({ kind: "ai-error", stage: "tts" }))
    service.recordEvent(event({ kind: "queued" }))
    service.recordEvent(event({ kind: "played", clipName: "b" }, { agent: "codex" }))

    const view = service.getView("7d")
    expect(view.events.total).toBe(4)
    expect(view.events.played).toBe(2)
    expect(view.events.skipped).toBe(2)
    expect(view.events.hourly[10]).toBe(4)
    expect(view.events.skipReasons).toEqual([
      { reason: "ai-error", count: 1 },
      { reason: "debounce", count: 1 },
    ])
    expect(view.kpi.todayEvents).toBe(4)
    expect(view.kpi.todayPlayed).toBe(2)
    expect(view.kpi.todayAiVoice).toBe(1)
  })

  it("写库失败只告警，不抛出（统计是非关键旁路）", () => {
    const { service, db } = setup()
    db.$client.exec("DROP TABLE stat_events")
    expect(() =>
      service.recordEvent(event({ kind: "played", clipName: "a" })),
    ).not.toThrow()
  })
})

describe("StatsService.getView", () => {
  it("空库：零填充、empty、没有 NaN/Infinity", () => {
    const { service } = setup()
    const view = service.getView("7d")

    expect(view.empty).toBe(true)
    expect(view.events.buckets).toHaveLength(7)
    expect(view.events.buckets.every((b) => b.played === 0 && b.skipped === 0)).toBe(true)
    expect(view.events.hourly).toEqual(new Array(24).fill(0))
    expect(view.chat.buckets).toHaveLength(7)
    expect(view.chat.voice).toEqual({
      segments: 0,
      chars: 0,
      durationMs: 0,
      replyShare: 0,
    })
    expect(view.chat.expression.avgReplyLength).toBeNull()
    expect(view.chat.expression.avgReasoningMs).toBeNull()
    expect(view.chat.streak).toBe(0)
    expect(view.weekly.characters).toEqual([])
    expect(view.pet.total).toBe(0)
  })

  it("周报固定最近 7 天，与范围切换无关", () => {
    const { service, characters, sessions, messages } = setup()
    const characterId = characters.create("角色A")
    const sessionId = sessions.create(characterId, "会话")
    messages.create(
      sessionId,
      "assistant",
      "complete",
      { content: "上周" },
      { createdAt: at(10, 20) },
    )
    messages.create(
      sessionId,
      "assistant",
      "complete",
      { content: "本周" },
      { createdAt: at(11, 6) },
    )

    const monthView = service.getView("30d")
    expect(monthView.chat.messages).toBe(2)
    expect(monthView.weekly.startDay).toBe("2026-11-05")
    expect(monthView.weekly.endDay).toBe("2026-11-11")
    expect(monthView.weekly.messages).toBe(1)
    expect(monthView.weekly.assistant).toBe(1)
    expect(monthView.weekly.characters[0]).toMatchObject({
      characterId,
      name: "角色A",
      messages: 1,
    })
    expect(monthView.weekly.characters[0].sparkline).toHaveLength(7)
    expect(monthView.weekly.characters[0].sparkline[1]).toBe(1) // 11-06 是窗口第 2 天

    // 范围不同不能改变周报
    expect(service.getView("all").weekly.messages).toBe(1)
    expect(service.getView("7d").weekly.messages).toBe(1)
  })

  it("「全部」按月起桶，起点取最早数据", () => {
    const { service, characters, sessions, messages } = setup()
    const characterId = characters.create("角色A")
    const sessionId = sessions.create(characterId, "会话")
    messages.create(
      sessionId,
      "user",
      "complete",
      { content: "十月" },
      { createdAt: at(10, 20) },
    )
    messages.create(
      sessionId,
      "user",
      "complete",
      { content: "十一月" },
      { createdAt: at(11, 11) },
    )

    const view = service.getView("all")
    expect(view.chat.buckets).toEqual([
      { key: "2026-10", label: "2026/10", messages: 1, assistant: 0, voiceMessages: 0 },
      { key: "2026-11", label: "2026/11", messages: 1, assistant: 0, voiceMessages: 0 },
    ])
    expect(view.events.buckets).toHaveLength(2)
  })

  it("聊天/语音/KPI：消息文档、时长缺失不算、角色与会话", () => {
    const { service, characters, sessions, messages } = setup()
    const characterId = characters.create("角色A")
    const otherCharacter = characters.create("角色B")
    const sessionId = sessions.create(characterId, "会话")
    const otherSession = sessions.create(characterId, "会话二")
    const otherCharacterSession = sessions.create(otherCharacter, "会话三")

    messages.create(
      sessionId,
      "user",
      "complete",
      { content: "你好" },
      { createdAt: at(11, 6) },
    )
    messages.create(
      sessionId,
      "assistant",
      "complete",
      {
        content: "12345",
        reasoning: { text: "想了想", durationMs: 600 },
        segments: [
          { id: "s1", kind: "text", text: "你好呀", voice: { file: "a.mp3", durationMs: 1200 } },
          { id: "s2", kind: "text", text: " 再来 ", voice: { file: "b.mp3" } },
        ],
      },
      { createdAt: at(11, 6) },
    )
    messages.create(
      otherSession,
      "assistant",
      "complete",
      { content: "1234567890" },
      { createdAt: at(11, 7) },
    )
    // 范围外（10 月）的一条
    messages.create(
      otherCharacterSession,
      "user",
      "complete",
      { content: "旧" },
      { createdAt: at(10, 20) },
    )

    const view = service.getView("7d")
    expect(view.chat.messages).toBe(3)
    expect(view.chat.user).toBe(1)
    expect(view.chat.assistant).toBe(2)
    expect(view.chat.sessions).toBe(2)
    expect(view.chat.voice.segments).toBe(2)
    expect(view.chat.voice.chars).toBe(5) // 你好呀 + 再来
    expect(view.chat.voice.durationMs).toBe(1200) // 缺时长的段忽略
    expect(view.chat.voice.replyShare).toBe(0.5) // 1 条有语音 / 2 条回复
    expect(view.chat.expression.avgReplyLength).toBe(7.5)
    expect(view.chat.expression.avgReasoningMs).toBe(600)
    expect(view.chat.characters[0]).toMatchObject({
      characterId,
      messages: 3,
      sessions: 2,
      voiceMessages: 1,
    })
    expect(view.kpi.weekMessages).toBe(3)
    expect(view.kpi.weekCharacters).toBe(1)
    expect(view.kpi.weekSessions).toBe(2)
    expect(view.kpi.weekActiveDays).toBe(2)
    expect(view.weekly.voiceDurationMs).toBe(1200)
  })

  it("构造时清理保留窗口外的事件/桌宠流水", () => {
    const { db, repo, settings } = setup()
    repo.insertEvent({
      day: "2026-05-01",
      hour: 9,
      agent: "claude-code",
      event: "turn-complete",
      kind: "played",
      reason: null,
    })
    repo.insertEvent({
      day: "2026-06-01",
      hour: 9,
      agent: "claude-code",
      event: "turn-complete",
      kind: "played",
      reason: null,
    })
    repo.insertPetInteraction("2026-05-01", "click")
    repo.insertPetInteraction("2026-06-01", "click")

    // 重新构造一次：启动清理在这里发生（180 天前 = 2026-05-15）
    new StatsService({
      repo,
      currentAgent: () => settings.currentAgent,
      now: () => NOW,
    })

    expect(repo.eventDays(null)).toEqual([
      { day: "2026-06-01", kind: "played", reason: null, count: 1 },
    ])
    expect(repo.petDays(null)).toEqual([
      { day: "2026-06-01", kind: "click", count: 1 },
    ])
    db.$client.close()
  })
})
