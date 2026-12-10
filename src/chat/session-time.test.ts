import { describe, expect, it } from "vitest"

import {
  formatMessageTime,
  formatUpdated,
  groupOf,
  MESSAGE_TIME_GAP_MS,
  shouldShowMessageTime,
} from "./session-time"

const now = new Date(2026, 9, 27, 14, 30) // 本地时间 2026-10-27 14:30

const at = (year: number, month: number, day: number, hour = 12, minute = 0) =>
  new Date(year, month - 1, day, hour, minute).toISOString()

describe("groupOf", () => {
  it("同一本地日历日算今天，哪怕只差几分钟", () => {
    expect(groupOf(at(2026, 10, 27, 0, 0), now)).toBe("今天")
    expect(groupOf(at(2026, 10, 27, 14, 29), now)).toBe("今天")
  })

  it("上一个日历日算昨天，不按 24 小时切", () => {
    expect(groupOf(at(2026, 10, 26, 23, 55), now)).toBe("昨天")
  })

  it("更早的日期归更早", () => {
    expect(groupOf(at(2026, 10, 25, 23, 59), now)).toBe("更早")
  })

  it("非法日期归更早，不抛错", () => {
    expect(groupOf("not-a-date", now)).toBe("更早")
  })
})

describe("formatUpdated", () => {
  it("今天和昨天只显示时刻", () => {
    expect(formatUpdated(at(2026, 10, 27, 9, 5), now)).toBe("09:05")
    expect(formatUpdated(at(2026, 10, 26, 23, 55), now)).toBe("23:55")
  })

  it("更早显示月/日", () => {
    expect(formatUpdated(at(2026, 10, 5, 8, 0), now)).toBe("10/05")
  })

  it("非法日期给空串", () => {
    expect(formatUpdated("not-a-date", now)).toBe("")
  })
})

describe("formatMessageTime", () => {
  it("今天只显示时刻", () => {
    expect(formatMessageTime(at(2026, 10, 27, 9, 5), now)).toBe("09:05")
  })

  it("昨天加「昨天」，同年更早给月/日", () => {
    expect(formatMessageTime(at(2026, 10, 26, 23, 55), now)).toBe(
      "昨天 23:55",
    )
    expect(formatMessageTime(at(2026, 10, 5, 8, 0), now)).toBe("10月5日 08:00")
  })

  it("跨年补年份", () => {
    expect(formatMessageTime(at(2025, 12, 31, 23, 59), now)).toBe(
      "2025年12月31日 23:59",
    )
  })

  it("非法日期给空串", () => {
    expect(formatMessageTime("not-a-date", now)).toBe("")
  })
})

describe("shouldShowMessageTime", () => {
  it("首条一定显示", () => {
    expect(shouldShowMessageTime(at(2026, 10, 27, 9, 5), null)).toBe(true)
  })

  it("同一天间隔不足 5 分钟不显示，达到 5 分钟显示", () => {
    const previous = at(2026, 10, 27, 9, 5)
    expect(
      shouldShowMessageTime(
        new Date(Date.parse(previous) + MESSAGE_TIME_GAP_MS - 1).toISOString(),
        previous,
      ),
    ).toBe(false)
    expect(
      shouldShowMessageTime(
        new Date(Date.parse(previous) + MESSAGE_TIME_GAP_MS).toISOString(),
        previous,
      ),
    ).toBe(true)
  })

  it("跨天即使间隔很短也显示", () => {
    expect(
      shouldShowMessageTime(
        at(2026, 10, 27, 0, 1),
        at(2026, 10, 26, 23, 59),
      ),
    ).toBe(true)
  })

  it("坏日期不显示；上一条坏掉时显示", () => {
    expect(shouldShowMessageTime("not-a-date", null)).toBe(false)
    expect(shouldShowMessageTime(at(2026, 10, 27, 9, 5), "not-a-date")).toBe(
      true,
    )
  })
})
