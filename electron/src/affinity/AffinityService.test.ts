import { describe, expect, it } from "vitest"

import type { AffinityChange } from "../../../src/shared/affinity"
import { openDatabase } from "../database/db"
import { AffinityRepository } from "../database/repository/AffinityRepository"
import { CharacterRepository } from "../database/repository/CharacterRepository"
import { AffinityService } from "./AffinityService"

const CREATED_AT = "2026-01-01T00:00:00.000Z"

function setup(options: { now?: () => Date } = {}) {
  const db = openDatabase(":memory:")
  const characters = new CharacterRepository(db)
  const repo = new AffinityRepository(db)
  const characterId = characters.create("角色A")
  db.$client
    .prepare("UPDATE characters SET created_at = ? WHERE id = ?")
    .run(CREATED_AT, characterId)
  const changes: AffinityChange[] = []
  const service = new AffinityService({
    affinity: repo,
    characters,
    onChange: (change) => changes.push(change),
    now:
      options.now ??
      (() => new Date("2026-01-01T12:00:00")),
  })
  return { db, characters, repo, service, changes, characterId }
}

describe("AffinityService", () => {
  it("一次成功生成：+1 分、轮次与活跃日各 +1，并解锁初次对话", () => {
    const { service, changes, characterId } = setup()
    service.observeGeneration(characterId, false)

    expect(service.view(characterId)).toMatchObject({
      score: 11,
      chatRounds: 1,
      activeDays: 1,
      stage: "acquaintance",
    })
    expect(changes).toHaveLength(1)
    expect(changes[0].unlocked).toEqual(["first-chat"])
    expect(changes[0].previousStage).toBe("acquaintance")
  })

  it("同一天多次生成：轮次累加，活跃日不重复", () => {
    const { service, characterId } = setup()
    service.observeGeneration(characterId, false)
    service.observeGeneration(characterId, false)
    service.observeGeneration(characterId, false)
    expect(service.view(characterId)).toMatchObject({
      score: 13,
      chatRounds: 3,
      activeDays: 1,
    })
  })

  it("跨天再互动：活跃日 +1", () => {
    let now = new Date("2026-01-01T12:00:00")
    const { service, characterId } = setup({ now: () => now })
    service.observeGeneration(characterId, false)
    now = new Date("2026-01-02T12:00:00")
    service.observeGeneration(characterId, false)
    expect(service.view(characterId).activeDays).toBe(2)
  })

  it("首次贴纸与首次语音各只奖励一次", () => {
    const { service, changes, characterId } = setup()
    service.observeGeneration(characterId, true)
    service.observeVoice(characterId)
    service.observeGeneration(characterId, true)

    expect(service.panel(characterId).milestones).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: "first-sticker", achievedAt: expect.any(String) }),
        expect.objectContaining({ key: "first-voice", achievedAt: expect.any(String) }),
      ]),
    )
    const unlocked = changes.flatMap((change) => change.unlocked)
    expect(unlocked.filter((key) => key === "first-sticker")).toHaveLength(1)
    expect(unlocked.filter((key) => key === "first-voice")).toHaveLength(1)
  })

  it("事件：只对陪伴语义事件计分，首次标记各自解锁", () => {
    const { service, characterId } = setup()
    service.observeEvent(characterId, "task-completed")
    service.observeEvent(characterId, "session-start")
    service.observeEvent(characterId, "turn-failure")
    const before = service.view(characterId).score
    service.observeEvent(characterId, "post-tool-use")
    service.observeEvent(characterId, "file-edited")
    expect(service.view(characterId).score).toBe(before)

    const keys = service
      .panel(characterId)
      .milestones.filter((milestone) => milestone.achievedAt !== null)
      .map((milestone) => milestone.key)
    expect(keys).toEqual(
      expect.arrayContaining([
        "first-task-completed",
        "first-session",
        "first-failure",
      ]),
    )
  })

  it("累计 100 轮解锁里程碑并在同一事务里加分", () => {
    const { service, repo, characterId } = setup()
    repo.getOrCreate(characterId, "2026-01-01T00:00:00.000Z")
    repo.commit(characterId, {
      score: 99,
      chatRounds: 99,
      activeDays: 1,
      lastActiveDay: "2026-01-01",
      updatedAt: "2026-01-01T00:00:00.000Z",
      unlocked: [{ key: "first-chat", achievedAt: "2026-01-01T00:00:00.000Z" }],
    })

    service.observeGeneration(characterId, false)
    expect(service.view(characterId).score).toBe(130) // 99 + 1 + 30
    expect(service.view(characterId).chatRounds).toBe(100)
  })

  it("满 30 天：查看时惰性补发，但不把查看算作活跃", () => {
    const now = new Date("2026-02-15T12:00:00")
    const { service, characterId } = setup({ now: () => now })
    const view = service.view(characterId)
    expect(view.score).toBe(20)
    expect(view.activeDays).toBe(0)
    expect(view.chatRounds).toBe(0)

    // 再查看不会重复发
    expect(service.view(characterId).score).toBe(20)
  })

  it("阶段跃迁带回 previousStage", () => {
    const { service, repo, changes, characterId } = setup()
    repo.getOrCreate(characterId, "2026-01-01T00:00:00.000Z")
    repo.commit(characterId, {
      score: 299,
      chatRounds: 299,
      activeDays: 1,
      lastActiveDay: "2026-01-01",
      updatedAt: "2026-01-01T00:00:00.000Z",
      unlocked: [
        { key: "first-chat", achievedAt: "2026-01-01T00:00:00.000Z" },
        { key: "chat-100", achievedAt: "2026-01-01T00:00:00.000Z" },
      ],
    })

    service.observeGeneration(characterId, false)
    const change = changes.at(-1)!
    expect(change.previousStage).toBe("familiar")
    expect(change.view.stage).toBe("close")
    expect(change.view.score).toBe(300)
  })

  it("本地 0–5 点互动解锁首次熬夜", () => {
    const now = new Date("2026-01-01T02:30:00")
    const { service, changes, characterId } = setup({ now: () => now })
    service.observeGeneration(characterId, false)
    expect(changes.at(-1)!.unlocked).toContain("first-late-night")
  })

  it("view 不创建活跃日；stage 只读", () => {
    const { service, characterId } = setup()
    expect(service.stage(characterId)).toBe("acquaintance")
    const view = service.view(characterId)
    expect(view.activeDays).toBe(0)
    expect(view.chatRounds).toBe(0)
  })
})
