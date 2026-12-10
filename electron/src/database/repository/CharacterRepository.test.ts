import { describe, expect, it } from "vitest"

import { openDatabase } from "../db"
import { CharacterRepository } from "./CharacterRepository"
import { EventRepository } from "./EventRepository"

function setup() {
  const db = openDatabase(":memory:")
  const characters = new CharacterRepository(db)
  const events = new EventRepository(db)
  /** 把某行打回 2.0 迁移前的样子（last_used_at 为 NULL = 从未露面过的存量行） */
  const asLegacy = (id: number) =>
    db.$client.prepare("UPDATE characters SET last_used_at = NULL WHERE id = ?").run(id)
  const setPersona = (id: number, persona: string) =>
    db.$client.prepare("UPDATE characters SET persona = ? WHERE id = ?").run(persona, id)
  return { characters, events, asLegacy, setPersona }
}

describe("CharacterRepository", () => {
  it("list 按最近露面倒序；从未露面的存量行按创建升序垫底", () => {
    const { characters, asLegacy } = setup()
    const a = characters.create("角色A")
    const b = characters.create("角色B")
    const c = characters.create("角色C")
    asLegacy(a)
    asLegacy(c)
    characters.touch(b, "2026-01-01T00:00:00.000Z")

    // b 有露面时间 → 在最前；a、c 从未露面 → 按创建升序垫底
    expect(characters.list().map((row) => row.id)).toEqual([b, a, c])
  })

  it("list 把使用中的角色置顶，哪怕它的露面时间最旧", () => {
    const { characters } = setup()
    const a = characters.create("角色A")
    const b = characters.create("角色B")
    const c = characters.create("角色C")
    characters.touch(a, "2026-01-01T00:00:00.000Z")
    characters.touch(b, "2026-02-01T00:00:00.000Z")
    characters.touch(c, "2026-03-01T00:00:00.000Z")

    expect(characters.list().map((row) => row.id)).toEqual([c, b, a])
    // 置顶是显式规则：a 时间最旧但正在使用，必须坐在第一行
    expect(characters.list(a).map((row) => row.id)).toEqual([a, c, b])
  })

  it("list 让新建的角色浮到使用中角色下方第一位", () => {
    const { characters } = setup()
    const a = characters.create("角色A")
    const b = characters.create("角色B")
    characters.touch(a, "2026-01-01T00:00:00.000Z")
    characters.touch(b, "2026-02-01T00:00:00.000Z")

    // a 正在使用；新建的 d 诞生即带时间戳（现在），比谁都新
    const d = characters.create("角色D")

    expect(characters.list(a).map((row) => row.id)).toEqual([a, d, b])
  })

  it("list 同刻并列时退到创建顺序", () => {
    const { characters } = setup()
    const a = characters.create("角色A")
    const b = characters.create("角色B")
    const at = "2026-01-01T00:00:00.000Z"
    characters.touch(a, at)
    characters.touch(b, at)

    expect(characters.list().map((row) => row.id)).toEqual([a, b])
  })

  it("copy 出的副本也带露面时间（浮到使用中角色下方）", () => {
    const { characters } = setup()
    const a = characters.create("角色A")
    const b = characters.create("角色B")
    characters.touch(a, "2026-01-01T00:00:00.000Z")
    characters.touch(b, "2026-02-01T00:00:00.000Z")

    const copyId = characters.copy(a)

    expect(characters.get(copyId)?.lastUsedAt).not.toBeNull()
    expect(characters.list(a).map((row) => row.id)).toEqual([a, copyId, b])
  })

  it("rename 生效", () => {
    const { characters } = setup()
    const id = characters.create("旧名")
    characters.rename(id, "新名")
    expect(characters.get(id)?.name).toBe("新名")
  })

  it("uniqueName 全局重名追加 (2)/(3)", () => {
    const { characters } = setup()
    characters.create("芙宁娜")
    expect(characters.uniqueName("芙宁娜")).toBe("芙宁娜 (2)")
    characters.create("芙宁娜 (2)")
    expect(characters.uniqueName("芙宁娜")).toBe("芙宁娜 (3)")
  })

  it("remove 级联删除绑定", () => {
    const { characters, events } = setup()
    const id = characters.create("角色A")
    events.addBinding(id, "turn-complete", "a.mp3", "a.mp3")

    characters.remove(id)

    expect(characters.get(id)).toBeNull()
    expect(events.listBindingsForCharacter(id)).toHaveLength(0)
  })

  it("copy 复制绑定为独立行；删源角色后副本仍完整", () => {
    const { characters, events } = setup()
    const src = characters.create("角色A")
    events.addBinding(src, "turn-complete", "a.mp3", "a.mp3")
    events.addBinding(src, "session-start", "b.mp3", "b.mp3")

    const copyId = characters.copy(src)

    const copy = characters.get(copyId)
    expect(copy?.name).toBe("角色A 副本")
    const copyBindings = events.listBindingsForCharacter(copyId)
    expect(copyBindings.map((b) => b.path).sort()).toEqual(["a.mp3", "b.mp3"])
    expect(copyBindings.map((b) => b.event).sort()).toEqual(["session-start", "turn-complete"])

    // 删源角色：副本绑定（独立行）仍在
    characters.remove(src)
    expect(events.listBindingsForCharacter(copyId)).toHaveLength(2)
  })

  it("copy 连人格一起复制", () => {
    const { characters, setPersona } = setup()
    const src = characters.create("角色A")
    setPersona(src, "角色A的人格")

    const copyId = characters.copy(src)

    expect(characters.get(copyId)?.persona).toBe("角色A的人格")
  })

  it("copy 对不存在的角色抛错", () => {
    const { characters } = setup()
    expect(() => characters.copy(9999)).toThrow("角色不存在")
  })

  it("setPersona / getPersona：整段读写，null 清除，首尾空白不落库", () => {
    const { characters } = setup()
    const id = characters.create("角色A")

    expect(characters.getPersona(id)).toBeNull()
    characters.setPersona(id, "  你是角色A。\n用短句说话。  ")
    expect(characters.getPersona(id)).toBe("你是角色A。\n用短句说话。")
    characters.setPersona(id, "   ")
    expect(characters.getPersona(id)).toBeNull()
    characters.setPersona(id, null)
    expect(characters.getPersona(id)).toBeNull()
  })

  it("setPersona 对不存在的角色抛错", () => {
    const { characters } = setup()
    expect(() => characters.setPersona(9999, null)).toThrow("角色不存在")
  })

  it("setPersona 拒绝超过 10000 字符的人格，且不改动原值", () => {
    const { characters } = setup()
    const id = characters.create("角色A")
    characters.setPersona(id, "原人格")

    expect(() => characters.setPersona(id, "a".repeat(10_001))).toThrow(
      "人格文本不能超过 10000 个字符",
    )
    expect(characters.getPersona(id)).toBe("原人格")
  })
})
