import { describe, expect, it } from "vitest"

import { openDatabase } from "../db"
import { CharacterRepository } from "./CharacterRepository"
import { MemoryRepository } from "./MemoryRepository"

function setup() {
  const db = openDatabase(":memory:")
  const characters = new CharacterRepository(db)
  const memories = new MemoryRepository(db)
  const characterId = characters.create("角色A")
  return { db, characters, memories, characterId }
}

function create(
  memories: MemoryRepository,
  characterId: number,
  description: string,
  updatedAt = "2026-01-01T00:00:00.000Z",
  status: "active" | "archived" = "active",
) {
  return memories.create(characterId, {
    description,
    content: `正文：${description}`,
    sourceSessionId: null,
    sourceExcerpt: null,
    status,
    createdAt: updatedAt,
    updatedAt,
  })
}

describe("MemoryRepository", () => {
  it("列表按 updatedAt 倒序；索引只取 active", () => {
    const { memories, characterId } = setup()
    const old = create(memories, characterId, "旧", "2026-01-01T00:00:00.000Z")
    const fresh = create(
      memories,
      characterId,
      "新",
      "2026-02-01T00:00:00.000Z",
    )
    const archived = create(
      memories,
      characterId,
      "停用",
      "2026-03-01T00:00:00.000Z",
      "archived",
    )

    expect(memories.list(characterId).map((m) => m.id)).toEqual([
      archived,
      fresh,
      old,
    ])
    expect(memories.listActiveIndex(characterId, 10)).toEqual([
      { id: fresh, description: "新" },
      { id: old, description: "旧" },
    ])
    // 只投影 id/description，正文列不参与查询
    expect(Object.keys(memories.listActiveIndex(characterId, 10)[0]!)).toEqual([
      "id",
      "description",
    ])
    expect(memories.listActiveIndex(characterId, 1).map((m) => m.id)).toEqual([
      fresh,
    ])
    expect(memories.countActive(characterId)).toBe(2)
  })

  it("get / update / remove 都按角色隔离", () => {
    const { characters, memories, characterId } = setup()
    const other = characters.create("角色B")
    const id = create(memories, characterId, "只属于 A")

    expect(memories.get(characterId, id)?.description).toBe("只属于 A")
    expect(memories.get(other, id)).toBeNull()

    memories.update(other, id, {
      description: "越权修改",
      updatedAt: "2026-05-01T00:00:00.000Z",
    })
    expect(memories.get(characterId, id)?.description).toBe("只属于 A")

    memories.update(characterId, id, {
      description: "新描述",
      updatedAt: "2026-04-01T00:00:00.000Z",
    })
    expect(memories.get(characterId, id)?.description).toBe("新描述")

    memories.remove(other, id)
    expect(memories.get(characterId, id)).not.toBeNull()

    memories.remove(characterId, id)
    expect(memories.get(characterId, id)).toBeNull()
  })

  it("clear 只清当前角色；count 按角色统计", () => {
    const { characters, memories, characterId } = setup()
    const other = characters.create("角色B")
    create(memories, characterId, "A1")
    create(memories, characterId, "A2", "2026-01-02T00:00:00.000Z")
    create(memories, other, "B1")

    expect(memories.count(characterId)).toBe(2)
    memories.clear(characterId)
    expect(memories.count(characterId)).toBe(0)
    expect(memories.count(other)).toBe(1)
  })

  it("status 只接受 active / archived", () => {
    const { db, memories, characterId } = setup()
    const id = create(memories, characterId, "状态")
    db.$client
      .prepare("UPDATE memories SET status = 'deleted' WHERE id = ?")
      .run(id)
    expect(() => memories.get(characterId, id)).toThrow("status")
  })
})
