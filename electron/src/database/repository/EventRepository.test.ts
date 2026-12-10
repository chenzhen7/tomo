import { describe, expect, it } from "vitest"

import { openDatabase } from "../db"
import { CharacterRepository } from "./CharacterRepository"
import { EventRepository } from "./EventRepository"

function setup() {
  const db = openDatabase(":memory:")
  const repo = new EventRepository(db)
  const characters = new CharacterRepository(db)
  const charA = characters.create("角色A")
  const charB = characters.create("角色B")
  return { repo, characters, charA, charB }
}

describe("EventRepository", () => {
  describe("音频绑定", () => {
    it("listBindingsForEvent 按 (characterId, event) 隔离", () => {
      const { repo, charA, charB } = setup()
      repo.addBinding(charA, "turn-complete", "a1.mp3", "a1.mp3")
      repo.addBinding(charB, "turn-complete", "a2.mp3", "a2.mp3")
      repo.addBinding(charA, "session-end", "a3.mp3", "a3.mp3")

      expect(repo.listBindingsForEvent(charA, "turn-complete").map((b) => b.path)).toEqual([
        "a1.mp3",
      ])
      expect(repo.listBindingsForEvent(charA, "turn-complete").map((b) => b.label)).toEqual([
        "a1.mp3",
      ])
      expect(repo.listBindingsForEvent(charB, "turn-complete").map((b) => b.path)).toEqual([
        "a2.mp3",
      ])
      expect(repo.listBindingsForCharacter(charA)).toHaveLength(2)
      expect(repo.listBindingsForCharacter(charB)).toHaveLength(1)
    })

    it("removeBinding 只删 DB 行（文件不动：内嵌/外链统一，孤儿随角色删除清理）", () => {
      const { repo, charA } = setup()
      const bindingId = repo.addBinding(charA, "turn-complete", "a.mp3", "a.mp3")

      expect(repo.removeBinding(bindingId)).toBe(true)
      expect(repo.listBindingsForCharacter(charA)).toHaveLength(0)
    })

    it("removeBinding 对不存在的 id 返回 false", () => {
      const { repo } = setup()
      expect(repo.removeBinding(9999)).toBe(false)
    })

    it("updateLabel 改台词", () => {
      const { repo, charA } = setup()
      const bindingId = repo.addBinding(charA, "turn-complete", "a.mp3", "a")
      repo.updateLabel(bindingId, "むぅ……失敗したようじゃな")
      expect(repo.getBinding(bindingId)?.label).toBe("むぅ……失敗したようじゃな")
    })

    it("updateLabel 拒绝空台词与超长台词", () => {
      const { repo, charA } = setup()
      const bindingId = repo.addBinding(charA, "turn-complete", "a.mp3", "a")
      expect(() => repo.updateLabel(bindingId, "")).toThrow("台词不能为空")
      expect(() => repo.updateLabel(bindingId, "x".repeat(101))).toThrow(
        "台词不能超过 100 字符",
      )
      // 拒绝后不落库
      expect(repo.getBinding(bindingId)?.label).toBe("a")
    })

    it("updateLabel 对不存在的 id 抛错", () => {
      const { repo } = setup()
      expect(() => repo.updateLabel(9999, "x")).toThrow("绑定不存在")
    })

    it("countVoiceEventsByCharacter 按事件去重，没绑定的角色不出现", () => {
      const { repo, characters, charA, charB } = setup()
      // 同一事件两条音频只算一个事件
      repo.addBinding(charA, "turn-complete", "a1.mp3", "a1")
      repo.addBinding(charA, "turn-complete", "a2.mp3", "a2")
      repo.addBinding(charA, "session-end", "a3.mp3", "a3")
      repo.addBinding(charB, "turn-complete", "b1.mp3", "b1")
      const empty = characters.create("角色C")

      const counts = repo.countVoiceEventsByCharacter()
      expect(counts.get(charA)).toBe(2)
      expect(counts.get(charB)).toBe(1)
      expect(counts.has(empty)).toBe(false)
    })
  })
})
