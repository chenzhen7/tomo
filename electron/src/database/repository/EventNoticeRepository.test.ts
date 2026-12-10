import { describe, expect, it } from "vitest"

import { openDatabase, type Db } from "../db"
import { CharacterRepository } from "./CharacterRepository"
import { EventNoticeRepository } from "./EventNoticeRepository"

function setup() {
  const db = openDatabase(":memory:")
  const repo = new EventNoticeRepository(db)
  const characters = new CharacterRepository(db)
  const charA = characters.create("角色A")
  const charB = characters.create("角色B")
  return { db, repo, charA, charB }
}

/** 仓储内部用 now 写时间；测试直接改行来固定时间轴 */
function setCreatedAt(db: Db, id: number, iso: string) {
  db.$client
    .prepare("UPDATE event_notices SET created_at = ? WHERE id = ?")
    .run(iso, id)
}

const EARLY = "2026-01-01T00:00:00.000Z"

function add(repo: EventNoticeRepository, characterId: number, label: string): number {
  return repo.add({
    characterId,
    event: "turn-complete",
    requestText: `事件 ${label}`,
    responseText: `通知 ${label}`,
    audioFile: `${characterId}/uuid-${label}.mp3`,
  })
}

describe("EventNoticeRepository", () => {
  it("按角色隔离，窗口内按时间升序返回", () => {
    const { repo, charA, charB } = setup()
    add(repo, charA, "a1")
    add(repo, charB, "b1")
    add(repo, charA, "a2")

    expect(repo.listWindow(charA, EARLY, 20).map((r) => r.responseText)).toEqual([
      "通知 a1",
      "通知 a2",
    ])
    expect(repo.listWindow(charB, EARLY, 20).map((r) => r.responseText)).toEqual([
      "通知 b1",
    ])
  })

  it("limit 只保留最新的 N 轮（仍按时间升序）", () => {
    const { db, repo, charA } = setup()
    const ids = [add(repo, charA, "1"), add(repo, charA, "2"), add(repo, charA, "3")]
    setCreatedAt(db, ids[0], "2026-01-01T10:00:00.000Z")
    setCreatedAt(db, ids[1], "2026-01-01T10:01:00.000Z")
    setCreatedAt(db, ids[2], "2026-01-01T10:02:00.000Z")

    expect(repo.listWindow(charA, EARLY, 2).map((r) => r.responseText)).toEqual([
      "通知 2",
      "通知 3",
    ])
    expect(repo.listWindow(charA, EARLY, 0)).toEqual([])
  })

  it("修剪：时间窗外的行被删，返回被删行供清理音频", () => {
    const { db, repo, charA } = setup()
    const oldId = add(repo, charA, "old")
    const freshId = add(repo, charA, "fresh")
    setCreatedAt(db, oldId, "2026-01-01T08:00:00.000Z")
    setCreatedAt(db, freshId, "2026-01-01T10:00:00.000Z")

    const removed = repo.prune(charA, "2026-01-01T09:00:00.000Z", 20)
    expect(removed.map((r) => r.responseText)).toEqual(["通知 old"])
    expect(repo.listWindow(charA, EARLY, 20).map((r) => r.responseText)).toEqual([
      "通知 fresh",
    ])
  })

  it("修剪：存活行超过 keep 时压到最新 keep 条", () => {
    const { db, repo, charA } = setup()
    const ids = Array.from({ length: 25 }, (_, i) => add(repo, charA, String(i)))
    ids.forEach((id, i) => {
      setCreatedAt(db, id, `2026-01-01T10:${String(i).padStart(2, "0")}:00.000Z`)
    })

    const removed = repo.prune(charA, EARLY, 20)
    expect(removed).toHaveLength(5)
    // 删除顺序是内部实现细节；这里只关心被删的是哪 5 条
    expect(removed.map((r) => r.responseText).sort()).toEqual([
      "通知 0",
      "通知 1",
      "通知 2",
      "通知 3",
      "通知 4",
    ])
    const kept = repo.listWindow(charA, EARLY, 20)
    expect(kept).toHaveLength(20)
    expect(kept[0].responseText).toBe("通知 5")
    expect(kept[19].responseText).toBe("通知 24")
  })

  it("清空某角色的整条事件线，返回被删行", () => {
    const { repo, charA, charB } = setup()
    add(repo, charA, "a1")
    add(repo, charA, "a2")
    add(repo, charB, "b1")

    const removed = repo.clear(charA)
    expect(removed).toHaveLength(2)
    expect(repo.listWindow(charA, EARLY, 20)).toEqual([])
    expect(repo.listWindow(charB, EARLY, 20)).toHaveLength(1)
  })

  it("keep 为负数时拒绝（防止把存活行全删光）", () => {
    const { repo, charA } = setup()
    add(repo, charA, "a1")
    expect(() => repo.prune(charA, EARLY, -1)).toThrow("保留轮次不能为负数")
  })
})
