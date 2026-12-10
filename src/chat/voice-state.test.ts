import { afterAll, afterEach, describe, expect, it, vi } from "vitest"

import {
  appendVoiceKeys,
  loadVoiceState,
  saveVoiceState,
} from "./voice-state"

const memory = new Map<string, string>()
vi.stubGlobal("localStorage", {
  getItem: (key: string) => memory.get(key) ?? null,
  setItem: (key: string, value: string) => {
    memory.set(key, value)
  },
  removeItem: (key: string) => {
    memory.delete(key)
  },
})

afterEach(() => {
  memory.clear()
})

afterAll(() => {
  vi.unstubAllGlobals()
})

describe("语音本地状态", () => {
  it("按会话隔离保存与读取", () => {
    saveVoiceState(1, { played: ["1:a"], expanded: ["1:a", "1:b"] })
    saveVoiceState(2, { played: ["2:a"], expanded: [] })
    expect(loadVoiceState(1)).toEqual({
      played: ["1:a"],
      expanded: ["1:a", "1:b"],
    })
    expect(loadVoiceState(2)).toEqual({ played: ["2:a"], expanded: [] })
  })

  it("坏 JSON 重置为空并留 warn", () => {
    memory.set("tomo.chat.voice:3", "{bad")
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    expect(loadVoiceState(3)).toEqual({ played: [], expanded: [] })
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
  })

  it("并集去重，保留插入顺序", () => {
    expect(appendVoiceKeys(["a", "b"], ["b", "c"])).toEqual(["a", "b", "c"])
  })

  it("最多保留 500 个 key", () => {
    const keys = Array.from({ length: 600 }, (_, index) => `k${index}`)
    const next = appendVoiceKeys([], keys)
    expect(next).toHaveLength(500)
    expect(next[0]).toBe("k100")
    expect(next.at(-1)).toBe("k599")
  })
})
