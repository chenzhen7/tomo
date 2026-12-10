import { describe, expect, it } from "vitest"

import { bubbleDurationMs } from "./bubble-duration"

describe("bubbleDurationMs", () => {
  it("短台词至少停留 2 秒", () => {
    expect(bubbleDurationMs("完成！")).toBe(2000)
    expect(bubbleDurationMs("")).toBe(2000)
  })

  it("按字数延长，每字 250 毫秒", () => {
    expect(bubbleDurationMs("字".repeat(20))).toBe(5000)
    expect(bubbleDurationMs("字".repeat(40))).toBe(10000)
  })

  it("长台词最多停留 15 秒", () => {
    expect(bubbleDurationMs("字".repeat(60))).toBe(15000)
    expect(bubbleDurationMs("字".repeat(200))).toBe(15000)
  })

  it("空格、换行不增加停留时间", () => {
    expect(bubbleDurationMs(" 字 \n".repeat(20))).toBe(5000)
  })

  it("组合 emoji 和组合字母各按一个可见字符计数", () => {
    expect(bubbleDurationMs("👩‍💻".repeat(12))).toBe(3000)
    expect(bubbleDurationMs("e\u0301".repeat(12))).toBe(3000)
  })
})
