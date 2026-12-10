import { describe, expect, it } from "vitest"

import { openDatabase } from "../db"
import { CharacterRepository } from "./CharacterRepository"
import { MessageRepository } from "./MessageRepository"
import { SessionRepository } from "./SessionRepository"

function setup() {
  const db = openDatabase(":memory:")
  const characters = new CharacterRepository(db)
  const sessions = new SessionRepository(db)
  const messages = new MessageRepository(db)
  const characterId = characters.create("角色A")
  const sessionId = sessions.create(characterId, "会话")
  return { db, sessions, messages, characterId, sessionId }
}

const data = (content: string) => ({ content })

describe("MessageRepository", () => {
  it("自动分配递增 seq，list 按 seq 升序", () => {
    const { messages, sessionId } = setup()
    const a = messages.create(sessionId, "user", "complete", data("a"))
    const b = messages.create(sessionId, "assistant", "complete", data("b"))

    expect(messages.get(a)?.seq).toBe(1)
    expect(messages.get(b)?.seq).toBe(2)
    expect(messages.list(sessionId).map((m) => m.id)).toEqual([a, b])
  })

  it("可以指定 seq（导入/重排场景）", () => {
    const { messages, sessionId } = setup()
    const id = messages.create(sessionId, "user", "complete", data("a"), {
      seq: 7,
    })
    expect(messages.get(id)?.seq).toBe(7)
  })

  it("同一会话 seq 唯一", () => {
    const { messages, sessionId } = setup()
    messages.create(sessionId, "user", "complete", data("a"), { seq: 1 })
    expect(() =>
      messages.create(sessionId, "user", "complete", data("b"), { seq: 1 }),
    ).toThrow()
  })

  it("lastForSessions 一次取回每个会话各自的最后一条", () => {
    const { sessions, messages, characterId, sessionId } = setup()
    const otherId = sessions.create(characterId, "另一个会话")
    messages.create(sessionId, "user", "complete", data("a"))
    const lastA = messages.create(sessionId, "assistant", "complete", data("b"))
    const lastB = messages.create(otherId, "user", "complete", data("c"))

    const lastById = messages.lastForSessions([sessionId, otherId])
    expect(lastById.get(sessionId)?.id).toBe(lastA)
    expect(lastById.get(otherId)?.id).toBe(lastB)
    expect(messages.lastForSessions([]).size).toBe(0)
  })

  it("lastUser 取最后一条用户消息，可按 id 限定在它之前", () => {
    const { messages, sessionId } = setup()
    const first = messages.create(sessionId, "user", "complete", data("问一"))
    messages.create(sessionId, "assistant", "complete", data("答一"))
    const second = messages.create(sessionId, "user", "complete", data("问二"))

    expect(messages.lastUser(sessionId)?.id).toBe(second)
    expect(messages.lastUser(sessionId, second)?.id).toBe(first)
    expect(messages.lastUser(sessionId, first)).toBeNull()
  })

  it("update 改 data 与 status", () => {
    const { messages, sessionId } = setup()
    const id = messages.create(sessionId, "assistant", "streaming", data("部分"))

    messages.update(id, { data: data("完整"), status: "complete" })

    const row = messages.get(id)
    expect(row?.status).toBe("complete")
    expect(row?.data.content).toBe("完整")
  })

  it("create 写入调用方给的 created_at", () => {
    const { messages, sessionId } = setup()
    const id = messages.create(sessionId, "assistant", "complete", data("a"), {
      createdAt: "2026-11-02T08:00:00.000Z",
    })
    expect(messages.get(id)?.createdAt).toBe("2026-11-02T08:00:00.000Z")
  })

  it("update 可显式刷新 created_at（重答/编辑改写正文时间）", () => {
    const { messages, sessionId } = setup()
    const id = messages.create(sessionId, "assistant", "complete", data("第一版"), {
      createdAt: "2026-11-02T08:00:00.000Z",
    })

    messages.update(id, {
      data: data("重答"),
      createdAt: "2026-11-09T08:00:00.000Z",
    })

    expect(messages.get(id)?.createdAt).toBe("2026-11-09T08:00:00.000Z")
    expect(messages.get(id)?.data.content).toBe("重答")
  })

  it("data 损坏时报错，不静默回退", () => {
    const { db, messages, sessionId } = setup()
    const id = messages.create(sessionId, "user", "complete", data("a"))
    db.$client.prepare("UPDATE messages SET data = '{\"x\":1}' WHERE id = ?").run(id)
    expect(() => messages.get(id)).toThrow("形状非法")
  })

  it("summaryAnchor 从后往前找书签，setSummary 保证只有一个", () => {
    const { messages, sessionId } = setup()
    const first = messages.create(sessionId, "user", "complete", data("a"))
    const second = messages.create(sessionId, "assistant", "complete", data("b"))
    const summary = { text: "旧摘要", model: "p/m", updatedAt: "2026-12-02T00:00:00Z" }

    messages.setSummary(second, summary)
    expect(messages.summaryAnchor(sessionId)?.id).toBe(second)
    expect(messages.get(second)?.data.summary?.text).toBe("旧摘要")

    messages.setSummary(first, { ...summary, text: "新摘要" })
    expect(messages.summaryAnchor(sessionId)?.id).toBe(first)
    expect(messages.get(second)?.data.summary).toBeUndefined()
    expect(messages.get(first)?.data.summary?.text).toBe("新摘要")
  })

  it("clearSummary 清掉会话内所有书签", () => {
    const { messages, sessionId } = setup()
    const id = messages.create(sessionId, "user", "complete", data("a"))
    messages.setSummary(id, {
      text: "摘要",
      model: "p/m",
      updatedAt: "2026-12-02T00:00:00Z",
    })

    messages.clearSummary(sessionId)

    expect(messages.summaryAnchor(sessionId)).toBeNull()
    expect(messages.get(id)?.data.summary).toBeUndefined()
  })

  it("Prompt 快照单独存表，不随消息文档落库", () => {
    const { messages, sessionId } = setup()
    const prompt = [
      {
        slot: 1,
        key: "main_prompt",
        placement: "system" as const,
        role: "system" as const,
        content: "人格",
        tokens: 2,
      },
    ]
    const id = messages.create(sessionId, "assistant", "streaming", data(""), {
      prompt,
    })

    expect(messages.promptOf(id)).toEqual(prompt)
    expect(messages.get(id)?.data.generation).toBeUndefined()
  })

  it("Prompt 快照随消息删除级联消失", () => {
    const { messages, sessionId } = setup()
    const id = messages.create(sessionId, "assistant", "complete", data("a"), {
      prompt: [],
    })
    expect(messages.promptOf(id)).toEqual([])

    messages.remove(id)
    expect(messages.promptOf(id)).toBeNull()
  })

  it("没有快照的消息返回 null", () => {
    const { messages, sessionId } = setup()
    const id = messages.create(sessionId, "user", "complete", data("a"))
    expect(messages.promptOf(id)).toBeNull()
  })

  it("删除角色级联删除会话与消息", () => {
    const { db, messages, sessionId } = setup()
    messages.create(sessionId, "user", "complete", data("a"))
    db.$client.prepare("DELETE FROM characters WHERE id = 1").run()
    expect(messages.list(sessionId)).toHaveLength(0)
  })

  describe("hasCompletedRound", () => {
    it("空会话 / 只有用户消息 / 只有失败回复都不算完整一轮", () => {
      const { messages, sessionId } = setup()
      expect(messages.hasCompletedRound(sessionId)).toBe(false)

      messages.create(sessionId, "user", "complete", data("a"))
      expect(messages.hasCompletedRound(sessionId)).toBe(false)

      messages.create(sessionId, "assistant", "failed", data("b"))
      expect(messages.hasCompletedRound(sessionId)).toBe(false)
    })

    it("有一条 complete 的 assistant 就算聊过", () => {
      const { messages, sessionId } = setup()
      messages.create(sessionId, "user", "complete", data("a"))
      messages.create(sessionId, "assistant", "complete", data("b"))
      expect(messages.hasCompletedRound(sessionId)).toBe(true)
    })
  })
})
