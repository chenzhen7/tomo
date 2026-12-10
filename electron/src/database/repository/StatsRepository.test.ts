import { describe, expect, it } from "vitest"

import type { MessageData, MessageSegment } from "../../../../src/shared/chat"
import { openDatabase } from "../db"
import { CharacterRepository } from "./CharacterRepository"
import { MessageRepository } from "./MessageRepository"
import { SessionRepository } from "./SessionRepository"
import { StatsRepository } from "./StatsRepository"

/** 本地正午，避免 date(..., 'localtime') 在任何时区跨日 */
const at = (day: number, hour = 12): string =>
  new Date(2026, 10, day, hour, 0, 0).toISOString()

function setup() {
  const db = openDatabase(":memory:")
  const characters = new CharacterRepository(db)
  const sessions = new SessionRepository(db)
  const messages = new MessageRepository(db)
  const stats = new StatsRepository(db)
  const characterId = characters.create("角色A")
  const sessionId = sessions.create(characterId, "会话")
  return { db, characters, sessions, messages, stats, characterId, sessionId }
}

const voiceSegment = (
  id: string,
  text: string,
  durationMs?: number,
): MessageSegment => ({
  id,
  kind: "text",
  text,
  voice: durationMs === undefined ? { file: `${id}.mp3` } : { file: `${id}.mp3`, durationMs },
})

const stickerSegment = (id: string, stickerId: string): MessageSegment => ({
  id,
  kind: "sticker",
  sticker: { id: stickerId },
})

describe("StatsRepository 明细表", () => {
  it("事件/桌宠按日聚合，保留清理只删旧日", () => {
    const { stats } = setup()
    stats.insertEvent({
      day: "2026-11-05",
      hour: 9,
      agent: "claude-code",
      event: "turn-complete",
      kind: "played",
      reason: null,
    })
    stats.insertEvent({
      day: "2026-11-05",
      hour: 9,
      agent: "claude-code",
      event: "turn-complete",
      kind: "skipped",
      reason: "debounce",
    })
    stats.insertEvent({
      day: "2026-11-06",
      hour: 14,
      agent: "claude-code",
      event: "post-tool-use",
      kind: "played",
      reason: null,
    })
    stats.insertPetInteraction("2026-11-05", "click")
    stats.insertPetInteraction("2026-11-05", "bubble")

    expect(stats.eventDays(null)).toEqual(
      expect.arrayContaining([
        { day: "2026-11-05", kind: "played", reason: null, count: 1 },
        { day: "2026-11-05", kind: "skipped", reason: "debounce", count: 1 },
        { day: "2026-11-06", kind: "played", reason: null, count: 1 },
      ]),
    )
    expect(stats.eventDays("2026-11-06")).toEqual([
      { day: "2026-11-06", kind: "played", reason: null, count: 1 },
    ])
    expect(stats.eventHours(null)).toEqual(
      expect.arrayContaining([
        { hour: 9, count: 2 },
        { hour: 14, count: 1 },
      ]),
    )
    expect(stats.eventTypes(null)).toEqual([
      { event: "turn-complete", count: 2 },
      { event: "post-tool-use", count: 1 },
    ])
    expect(stats.petDays(null)).toEqual(
      expect.arrayContaining([
        { day: "2026-11-05", kind: "click", count: 1 },
        { day: "2026-11-05", kind: "bubble", count: 1 },
      ]),
    )
    expect(stats.minStatDay()).toBe("2026-11-05")

    stats.pruneBefore("2026-11-06")
    expect(stats.eventDays(null)).toEqual([
      { day: "2026-11-06", kind: "played", reason: null, count: 1 },
    ])
    expect(stats.petDays(null)).toEqual([])
  })
})

describe("StatsRepository 聊天聚合", () => {
  it("只统计 complete 且 created_at 非空的消息；坏 JSON 不抛错", () => {
    const { db, messages, stats, sessionId } = setup()
    messages.create(
      sessionId,
      "user",
      "complete",
      { content: "正常消息" },
      { createdAt: at(5) },
    )
    // v8 之前的老消息：没有 created_at
    db.$client
      .prepare(
        `INSERT INTO messages (session_id, seq, role, status, data, created_at)
         VALUES (?, 2, 'user', 'complete', ?, NULL)`,
      )
      .run(sessionId, JSON.stringify({ content: "老消息" }))
    // 坏 JSON
    db.$client
      .prepare(
        `INSERT INTO messages (session_id, seq, role, status, data, created_at)
         VALUES (?, 3, 'user', 'complete', 'not json', ?)`,
      )
      .run(sessionId, at(5))

    expect(stats.messageDays(null)).toEqual([
      { day: "2026-11-05", characterId: 1, role: "user", count: 1 },
    ])
    expect(stats.messageSpan()).toEqual({ firstDay: "2026-11-05", lastDay: "2026-11-05" })
  })

  it("内容/语音/贴纸/思考耗时都取消息文档", () => {
    const { sessions, messages, stats, characterId, sessionId } = setup()
    const otherSession = sessions.create(characterId, "会话二")
    const data: MessageData = {
      content: "12345",
      reasoning: { text: "想了想", durationMs: 500 },
      segments: [
        voiceSegment("seg1", "你好", 1200),
        voiceSegment("seg2", "世界啊"), // 旧数据：没有时长
        voiceSegment("seg3", "  空格  "),
        stickerSegment("s2", "歪头"),
      ],
    }
    messages.create(sessionId, "assistant", "complete", data, {
      createdAt: at(6),
    })
    messages.create(
      sessionId,
      "user",
      "complete",
      { content: "123" },
      { createdAt: at(6) },
    )
    messages.create(
      otherSession,
      "assistant",
      "complete",
      { content: "1234567890" },
      { createdAt: at(7) },
    )

    expect(stats.messageDays(null)).toEqual(
      expect.arrayContaining([
        { day: "2026-11-06", characterId: 1, role: "assistant", count: 1 },
        { day: "2026-11-06", characterId: 1, role: "user", count: 1 },
        { day: "2026-11-07", characterId: 1, role: "assistant", count: 1 },
      ]),
    )

    expect(stats.characterTotals(null)).toEqual([
      {
        characterId: 1,
        name: "角色A",
        messages: 3,
        assistant: 2,
        sessions: 2,
        lastActiveAt: at(7),
      },
    ])
    expect(stats.sessionCount(null)).toBe(2)
    expect(stats.messageActiveDays()).toEqual(["2026-11-07", "2026-11-06"])

    // 只取 active 的语音段（v1 没有语音）
    expect(stats.voiceSegments(null)).toEqual([
      { messageId: 1, characterId: 1, day: "2026-11-06", text: "你好", durationMs: 1200 },
      { messageId: 1, characterId: 1, day: "2026-11-06", text: "世界啊", durationMs: null },
      { messageId: 1, characterId: 1, day: "2026-11-06", text: "  空格  ", durationMs: null },
    ])

    expect(stats.stickerCounts(null)).toEqual([{ id: "歪头", count: 1 }])

    // assistant 平均长度 = (5 + 10) / 2；思考耗时只有一条 500
    expect(stats.replyAverages(null)).toEqual({
      avgReplyLength: 7.5,
      avgReasoningMs: 500,
    })
  })

  it("记忆统计：active 总数 + 范围内新增", () => {
    const { db, stats, characterId } = setup()
    const insert = db.$client.prepare(
      `INSERT INTO memories
         (character_id, description, content, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    insert.run(characterId, "a", "内容", "active", at(5), at(5))
    insert.run(characterId, "b", "内容", "active", at(7), at(7))
    insert.run(characterId, "c", "内容", "archived", at(7), at(7))

    expect(stats.memoryCounts(null)).toEqual({ total: 2, created: 2 })
    expect(stats.memoryCounts(at(6))).toEqual({ total: 2, created: 1 })
  })

  it("空库返回零/空，不抛错", () => {
    const { stats } = setup()
    expect(stats.messageDays(at(1))).toEqual([])
    expect(stats.characterTotals(at(1))).toEqual([])
    expect(stats.voiceSegments(at(1))).toEqual([])
    expect(stats.stickerCounts(at(1))).toEqual([])
    expect(stats.replyAverages(at(1))).toEqual({
      avgReplyLength: null,
      avgReasoningMs: null,
    })
    expect(stats.memoryCounts(at(1))).toEqual({ total: 0, created: 0 })
    expect(stats.messageSpan()).toEqual({ firstDay: null, lastDay: null })
    expect(stats.minStatDay()).toBeNull()
  })
})
