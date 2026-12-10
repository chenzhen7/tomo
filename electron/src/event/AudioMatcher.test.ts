import { describe, expect, it } from "vitest"

import { openDatabase } from "../database/db"
import { CharacterRepository } from "../database/repository/CharacterRepository"
import { EventRepository } from "../database/repository/EventRepository"
import { AudioMatcher } from "./AudioMatcher"

function setup() {
  const db = openDatabase(":memory:")
  const events = new EventRepository(db)
  const characters = new CharacterRepository(db)
  const matcher = new AudioMatcher(events)
  const charA = characters.create("角色A")
  const charB = characters.create("角色B")
  return { events, matcher, charA, charB }
}

/** 各用例池内只放一条音频，避开池内随机抽取的非确定性 */
describe("AudioMatcher", () => {
  it("命中激活角色的绑定池（path=定位符，label=原台词）", () => {
    const { events, matcher, charA } = setup()
    events.addBinding(charA, "turn-complete", "a.mp3", "a.mp3")

    const hit = matcher.pick(charA, "turn-complete")

    expect(hit?.path).toBe("a.mp3")
    expect(hit?.label).toBe("a.mp3")
    expect(hit?.characterId).toBe(charA)
  })

  it("跨角色隔离：角色B 的绑定不出现在角色A 的池中", () => {
    const { events, matcher, charA, charB } = setup()
    events.addBinding(charB, "turn-complete", "b.mp3", "b.mp3")

    expect(matcher.pick(charA, "turn-complete")).toBeNull()
  })

  it("跨事件隔离：其他事件的绑定不串扰", () => {
    const { events, matcher, charA } = setup()
    events.addBinding(charA, "session-end", "n.mp3", "n.mp3")

    expect(matcher.pick(charA, "turn-complete")).toBeNull()
  })

  it("空池返回 null", () => {
    const { matcher, charA } = setup()
    expect(matcher.pick(charA, "turn-complete")).toBeNull()
  })
})
