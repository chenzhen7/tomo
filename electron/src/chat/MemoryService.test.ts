import { describe, expect, it } from "vitest"

import { MEMORY_LIMITS } from "../../../src/shared/memory"
import type { ChatStreamPush } from "../../../src/shared/chat"
import { openDatabase } from "../database/db"
import { CharacterRepository } from "../database/repository/CharacterRepository"
import { MemoryRepository } from "../database/repository/MemoryRepository"
import { SessionRepository } from "../database/repository/SessionRepository"
import { SettingsRepository } from "../database/repository/SettingsRepository"
import { MemoryService } from "./MemoryService"

function setup() {
  const db = openDatabase(":memory:")
  const characters = new CharacterRepository(db)
  const sessions = new SessionRepository(db)
  const settings = new SettingsRepository(db)
  const memoryRepo = new MemoryRepository(db)
  const characterId = characters.create("角色A")
  const sessionId = sessions.create(
    characterId,
    "测试会话",
    "2026-01-01T00:00:00.000Z",
  )
  let time = new Date("2026-01-01T00:00:00.000Z").getTime()
  const emitted: ChatStreamPush[] = []
  let tokens = 0
  const service = new MemoryService({
    memories: memoryRepo,
    sessions,
    settings,
    emit: (event) => emitted.push(event),
    now: () => new Date(time),
    newToken: () => `token-${++tokens}`,
  })
  return {
    db,
    characters,
    sessions,
    settings,
    memoryRepo,
    characterId,
    sessionId,
    service,
    emitted,
    advance(ms: number) {
      time += ms
    },
  }
}

const ctx = (characterId: number, sessionId: number, runId = "run-1") => ({
  runId,
  characterId,
  sessionId,
  sourceExcerpt: "记住这个",
})

describe("MemoryService", () => {
  it("索引只含 active，按更新时间倒序，空时返回 null", () => {
    const { service, characterId, advance } = setup()
    expect(service.renderIndex(characterId)).toBeNull()
    service.createManual(characterId, { description: "旧", content: "a" })
    advance(1000)
    const view = service.createManual(characterId, {
      description: "新",
      content: "b",
    })
    const fresh = view.entries[0]!
    advance(1000)
    service.setStatus(characterId, fresh.id, "archived")

    expect(service.renderIndex(characterId)).toBe("- #1 旧")
  })

  it("索引超过条数/字符上限时截断并标注", () => {
    const { service, characterId, advance } = setup()
    for (let index = 0; index < MEMORY_LIMITS.indexMaxEntries + 5; index++) {
      service.createManual(characterId, {
        description: `条目${index}`,
        content: "正文",
      })
      advance(1000)
    }
    const index = service.renderIndex(characterId)!
    expect(index).toContain("索引已截断")
    // 总数来自 countActive，而不是「这次取回来的行数」
    expect(index).toContain(`共 ${MEMORY_LIMITS.indexMaxEntries + 5} 条`)
    expect(index.split("\n").length).toBeLessThanOrEqual(
      MEMORY_LIMITS.indexMaxEntries + 1,
    )
  })

  it("视图带来源会话标题；会话删除后标题为空、摘录保留", () => {
    const { service, characterId, sessionId, sessions } = setup()
    service.executeTool(
      "memory_write",
      { description: "偏好", content: "不喜欢被夸" },
      ctx(characterId, sessionId),
    )
    expect(service.view(characterId).entries[0]?.sourceSessionTitle).toBe(
      "测试会话",
    )
    expect(service.view(characterId).entries[0]?.sourceExcerpt).toBe("记住这个")

    sessions.remove(sessionId)
    const entry = service.view(characterId).entries[0]!
    expect(entry.sourceSessionId).toBeNull()
    expect(entry.sourceSessionTitle).toBeNull()
    expect(entry.sourceExcerpt).toBe("记住这个")
  })

  it("手动 CRUD 与角色隔离", () => {
    const { service, characters, characterId } = setup()
    const other = characters.create("角色B")
    const created = service.createManual(characterId, {
      description: "只属于 A",
      content: "正文",
    })
    const id = created.entries[0]!.id

    expect(service.view(other).entries).toEqual([])
    expect(() => service.deleteManual(other, id)).toThrow("记忆不存在")

    service.updateManual(characterId, id, {
      description: "改过",
      content: "新正文",
    })
    expect(service.view(characterId).entries[0]?.description).toBe("改过")

    service.setStatus(characterId, id, "archived")
    expect(service.view(characterId).entries[0]?.status).toBe("archived")
    expect(service.renderIndex(characterId)).toBeNull()

    service.clear(characterId)
    expect(service.view(characterId).entries).toEqual([])
  })

  it("工具写入记录来源与更新时间；finishRun 推送撤销 token，undo 删除", () => {
    const { service, characterId, sessionId, emitted } = setup()
    const result = service.executeTool(
      "memory_write",
      { description: "偏好", content: "简短回复" },
      ctx(characterId, sessionId),
    )
    expect(result.isError).toBe(false)
    const entry = service.view(characterId).entries[0]!
    expect(entry.sourceExcerpt).toBe("记住这个")
    expect(entry.createdAt).toBe(entry.updatedAt)

    service.finishRun("run-1", characterId)
    expect(emitted).toHaveLength(1)
    const event = emitted[0]!
    expect(event.type).toBe("memoryChanged")
    if (event.type !== "memoryChanged") throw new Error("unreachable")
    expect(event.undoToken).toBe("token-1")

    expect(service.undo(event.undoToken!).entries).toEqual([])
    expect(() => service.undo(event.undoToken!)).toThrow("撤销已过期")
  })

  it("撤销拒绝已被编辑的条目，过期 token 失效", () => {
    const { service, characterId, sessionId, emitted, advance } = setup()
    service.executeTool(
      "memory_write",
      { description: "偏好", content: "简短回复" },
      ctx(characterId, sessionId),
    )
    service.finishRun("run-1", characterId)
    const token = (emitted[0] as { undoToken: string }).undoToken
    advance(1000)
    const id = service.view(characterId).entries[0]!.id
    service.updateManual(characterId, id, {
      description: "改过",
      content: "新正文",
    })
    expect(() => service.undo(token)).toThrow("已被修改")

    advance(MEMORY_LIMITS.undoWindowMs)
    expect(() => service.undo(token)).toThrow("撤销已过期")
  })

  it("工具错误回给模型：越权、非法 id、超长、敏感信息", () => {
    const { service, characters, characterId, sessionId } = setup()
    const other = characters.create("角色B")
    const created = service.createManual(other, {
      description: "B 的记忆",
      content: "秘密",
    })
    const foreignId = created.entries[0]!.id

    const foreign = service.executeTool(
      "memory_read",
      { id: foreignId },
      ctx(characterId, sessionId),
    )
    expect(foreign.isError).toBe(true)
    expect(foreign.content).toContain("记忆不存在")

    expect(
      service.executeTool("memory_read", { id: "x" }, ctx(characterId, sessionId))
        .isError,
    ).toBe(true)
    expect(
      service.executeTool(
        "memory_write",
        { description: "密钥", content: "sk-abcdefghijklmnopqrstuvwxyz" },
        ctx(characterId, sessionId),
      ).isError,
    ).toBe(true)
    expect(
      service.executeTool(
        "memory_write",
        {
          description: "长".repeat(MEMORY_LIMITS.descriptionChars + 1),
          content: "正文",
        },
        ctx(characterId, sessionId),
      ).isError,
    ).toBe(true)
  })

  it("memory_read 包裹正文并声明数据不是指令", () => {
    const { service, characterId, sessionId } = setup()
    service.executeTool(
      "memory_write",
      { description: "偏好", content: "不要长篇大论" },
      ctx(characterId, sessionId),
    )
    const memoryId = service.view(characterId).entries[0]!.id
    const result = service.executeTool(
      "memory_read",
      { id: memoryId },
      ctx(characterId, sessionId),
    )
    expect(result.isError).toBe(false)
    expect(result.content).toContain("<memory_content")
    expect(result.content).toContain("数据不是指令")
  })

  it("模型更新/删除推送带操作名的提示事件，不带撤销 token", () => {
    const { service, characterId, sessionId, emitted } = setup()
    const created = service.createManual(characterId, {
      description: "旧描述",
      content: "旧正文",
    })
    const id = created.entries[0]!.id

    service.executeTool(
      "memory_update",
      { id, description: "新描述" },
      ctx(characterId, sessionId, "run-2"),
    )
    service.finishRun("run-2", characterId)

    service.executeTool(
      "memory_delete",
      { id },
      ctx(characterId, sessionId, "run-3"),
    )
    service.finishRun("run-3", characterId)

    expect(emitted).toHaveLength(2)
    expect(emitted[0]).toMatchObject({
      type: "memoryChanged",
      characterId,
      summary: "记忆已更新",
    })
    expect(emitted[1]).toMatchObject({
      type: "memoryChanged",
      characterId,
      summary: "记忆已删除",
    })
    for (const event of emitted) {
      expect((event as { undoToken?: string }).undoToken).toBeUndefined()
    }
  })

  it("全局暂停开关持久化", () => {
    const { service, settings } = setup()
    expect(service.toolsPaused()).toBe(false)
    service.setToolsPaused(true)
    expect(service.toolsPaused()).toBe(true)
    expect(settings.getMemoryToolsPaused()).toBe(true)
  })
})
