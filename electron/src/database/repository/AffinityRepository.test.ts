import { describe, expect, it } from "vitest"

import { openDatabase } from "../db"
import { AffinityRepository } from "./AffinityRepository"
import { CharacterRepository } from "./CharacterRepository"

const NOW = "2026-01-01T00:00:00.000Z"

function setup() {
  const db = openDatabase(":memory:")
  const characters = new CharacterRepository(db)
  const affinity = new AffinityRepository(db)
  const characterId = characters.create("角色A")
  return { db, characters, affinity, characterId }
}

describe("AffinityRepository", () => {
  it("惰性建行：默认 0 分，重复调用不覆盖已有值", () => {
    const { affinity, characterId } = setup()
    expect(affinity.get(characterId)).toBeNull()

    const first = affinity.getOrCreate(characterId, NOW)
    expect(first).toMatchObject({
      characterId,
      score: 0,
      chatRounds: 0,
      activeDays: 0,
      lastActiveDay: null,
    })

    affinity.commit(characterId, {
      score: 42,
      chatRounds: 3,
      activeDays: 2,
      lastActiveDay: "2026-01-01",
      updatedAt: NOW,
      unlocked: [],
    })
    const again = affinity.getOrCreate(characterId, NOW)
    expect(again.score).toBe(42)
    expect(again.chatRounds).toBe(3)
    expect(again.activeDays).toBe(2)
  })

  it("一次 commit 里写累计值并插入新里程碑；重复插入幂等", () => {
    const { affinity, characterId } = setup()
    affinity.getOrCreate(characterId, NOW)
    affinity.commit(characterId, {
      score: 100,
      chatRounds: 1,
      activeDays: 1,
      lastActiveDay: "2026-01-01",
      updatedAt: NOW,
      unlocked: [
        { key: "first-chat", achievedAt: NOW },
        { key: "first-sticker", achievedAt: NOW },
      ],
    })
    affinity.commit(characterId, {
      score: 110,
      chatRounds: 2,
      activeDays: 1,
      lastActiveDay: "2026-01-01",
      updatedAt: NOW,
      unlocked: [{ key: "first-chat", achievedAt: NOW }],
    })

    expect(affinity.get(characterId)?.score).toBe(110)
    expect([...affinity.milestones(characterId).keys()].sort()).toEqual([
      "first-chat",
      "first-sticker",
    ])
  })

  it("删除角色级联删除亲密度与里程碑", () => {
    const { affinity, characters, characterId } = setup()
    affinity.getOrCreate(characterId, NOW)
    affinity.commit(characterId, {
      score: 10,
      chatRounds: 1,
      activeDays: 1,
      lastActiveDay: "2026-01-01",
      updatedAt: NOW,
      unlocked: [{ key: "first-chat", achievedAt: NOW }],
    })

    characters.remove(characterId)
    expect(affinity.get(characterId)).toBeNull()
    expect(affinity.milestones(characterId).size).toBe(0)
  })

  it("未知里程碑 / 非法分值：报错而不是静默忽略", () => {
    const { affinity, db, characterId } = setup()
    affinity.getOrCreate(characterId, NOW)
    db.$client
      .prepare(
        "INSERT INTO character_milestones (character_id, key, achieved_at) VALUES (?, ?, ?)",
      )
      .run(characterId, "not-a-milestone", NOW)
    expect(() => affinity.milestones(characterId)).toThrow("未知的亲密度里程碑")

    db.$client
      .prepare("UPDATE character_affinity SET score = -1 WHERE character_id = ?")
      .run(characterId)
    expect(() => affinity.get(characterId)).toThrow("亲密度分值非法")
  })
})
