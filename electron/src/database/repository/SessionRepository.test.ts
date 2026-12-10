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
  return { db, characters, sessions, messages, characterId }
}

const messageData = { content: "hi" }

describe("SessionRepository", () => {
  it("list 按最近更新倒序，可按角色过滤", () => {
    const { sessions, characterId, characters } = setup()
    const other = characters.create("角色B")
    const a = sessions.create(characterId, "A", "2026-01-01T00:00:00.000Z")
    const b = sessions.create(characterId, "B", "2026-02-01T00:00:00.000Z")
    const c = sessions.create(other, "C")

    expect(sessions.list().map((s) => s.id)).toEqual([c, b, a])
    expect(sessions.list(characterId).map((s) => s.id)).toEqual([b, a])
  })

  it("touch 刷新最近使用时间", () => {
    const { sessions, characterId } = setup()
    const a = sessions.create(characterId, "A", "2026-01-01T00:00:00.000Z")
    sessions.touch(a, "2026-03-01T00:00:00.000Z")
    expect(sessions.get(a)?.updatedAt).toBe("2026-03-01T00:00:00.000Z")
  })

  it("rename 生效", () => {
    const { sessions, characterId } = setup()
    const id = sessions.create(characterId, "旧标题")
    sessions.rename(id, "新标题")
    expect(sessions.get(id)?.title).toBe("新标题")
  })

  it("titlesByIds 批量取标题，忽略不存在的 id；空数组不查库", () => {
    const { sessions, characterId } = setup()
    const a = sessions.create(characterId, "A")
    const b = sessions.create(characterId, "B")

    expect(sessions.titlesByIds([a, b, 9999])).toEqual(
      new Map([
        [a, "A"],
        [b, "B"],
      ]),
    )
    expect(sessions.titlesByIds([])).toEqual(new Map())
  })

  it("meta 默认 {}，set/get 往返", () => {
    const { sessions, characterId } = setup()
    const id = sessions.create(characterId, "A")
    expect(sessions.getMeta(id)).toEqual({})

    const meta = { summaryError: "模型未配置" }
    sessions.setMeta(id, meta)
    expect(sessions.getMeta(id)).toEqual(meta)
  })

  it("meta 损坏时报错，不静默回退", () => {
    const { db, sessions, characterId } = setup()
    const id = sessions.create(characterId, "A")
    db.$client.prepare("UPDATE sessions SET meta = 'not json' WHERE id = ?").run(id)
    expect(() => sessions.getMeta(id)).toThrow("不是合法 JSON")
  })

  it("countByCharacter 按角色分组，没有会话的角色不出现", () => {
    const { sessions, characterId, characters } = setup()
    const other = characters.create("角色B")
    const empty = characters.create("角色C")
    sessions.create(characterId, "A")
    sessions.create(characterId, "B")
    sessions.create(other, "C")

    const counts = sessions.countByCharacter()
    expect(counts.get(characterId)).toBe(2)
    expect(counts.get(other)).toBe(1)
    expect(counts.has(empty)).toBe(false)
  })

  it("删除会话级联删除消息", () => {
    const { sessions, messages, characterId } = setup()
    const id = sessions.create(characterId, "A")
    messages.create(id, "user", "complete", messageData)

    sessions.remove(id)

    expect(messages.list(id)).toHaveLength(0)
  })

  it("未读标记默认 false，setUnread 往返", () => {
    const { sessions, characterId } = setup()
    const id = sessions.create(characterId, "A")

    expect(sessions.get(id)?.unread).toBe(false)
    sessions.setUnread(id, true)
    expect(sessions.get(id)?.unread).toBe(true)
    sessions.setUnread(id, false)
    expect(sessions.get(id)?.unread).toBe(false)
  })
})
