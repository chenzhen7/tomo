import { describe, expect, it } from "vitest"

import {
  addLocalDays,
  computeStreak,
  dailyBuckets,
  dayKeyToDate,
  isStatsRange,
  localDayKey,
  localMonthKey,
  monthlyBuckets,
  outcomeToStat,
  pickBusiestHourWindow,
  rangeDays,
} from "./stats"

describe("stats 日期纯函数", () => {
  it("本地日/月 key 补零", () => {
    expect(localDayKey(new Date(2026, 0, 5))).toBe("2026-01-05")
    expect(localMonthKey(new Date(2026, 10, 11))).toBe("2026-11")
  })

  it("addLocalDays 跨月/跨年", () => {
    expect(localDayKey(addLocalDays(new Date(2026, 0, 31), 1))).toBe("2026-02-01")
    expect(localDayKey(addLocalDays(new Date(2026, 11, 31), 1))).toBe("2027-01-01")
    expect(localDayKey(addLocalDays(new Date(2026, 2, 1), -1))).toBe("2026-02-28")
  })

  it("dayKeyToDate 拒绝非法/不存在的日期", () => {
    expect(localDayKey(dayKeyToDate("2026-02-28"))).toBe("2026-02-28")
    expect(() => dayKeyToDate("2026-02-30")).toThrow("非法的本地日期")
    expect(() => dayKeyToDate("2026/02/28")).toThrow("非法的本地日期")
  })

  it("dailyBuckets 含今天、最早在前，7 天用星期标签", () => {
    const buckets = dailyBuckets(7, new Date(2026, 10, 11), "weekday")
    expect(buckets).toHaveLength(7)
    expect(buckets[6].key).toBe("2026-11-11")
    expect(buckets[0].key).toBe("2026-11-05")
    expect(buckets[6].label).toBe("周三")
    expect(dailyBuckets(30, new Date(2026, 10, 11), "date")[0].label).toBe("10/13")
  })

  it("monthlyBuckets 覆盖首尾月份", () => {
    expect(monthlyBuckets("2025-12-20", "2026-02-03")).toEqual([
      { key: "2025-12", label: "2025/12" },
      { key: "2026-01", label: "2026/1" },
      { key: "2026-02", label: "2026/2" },
    ])
    expect(monthlyBuckets("2026-03-01", "2026-02-01")).toEqual([])
  })

  it("rangeDays", () => {
    expect(rangeDays("7d")).toBe(7)
    expect(rangeDays("30d")).toBe(30)
    expect(rangeDays("all")).toBeNull()
    expect(isStatsRange("7d")).toBe(true)
    expect(isStatsRange("year")).toBe(false)
  })
})

describe("computeStreak", () => {
  it("今天有消息：从今天倒推", () => {
    expect(
      computeStreak(["2026-11-11", "2026-11-10", "2026-11-09", "2026-11-07"], "2026-11-11"),
    ).toBe(3)
  })

  it("今天没消息：从昨天倒推，不算断档", () => {
    expect(
      computeStreak(["2026-11-10", "2026-11-09", "2026-11-08"], "2026-11-11"),
    ).toBe(3)
  })

  it("昨天也没消息则为 0；空集为 0", () => {
    expect(computeStreak(["2026-11-09", "2026-11-08"], "2026-11-11")).toBe(0)
    expect(computeStreak([], "2026-11-11")).toBe(0)
  })
})

describe("pickBusiestHourWindow", () => {
  it("找连续 3 小时最大和", () => {
    const hourly = new Array(24).fill(0)
    hourly[8] = 5
    hourly[13] = 9
    hourly[14] = 8
    hourly[15] = 7
    hourly[20] = 10
    expect(pickBusiestHourWindow(hourly)).toEqual({ startHour: 13, endHour: 16 })
  })

  it("全 0 返回 null", () => {
    expect(pickBusiestHourWindow(new Array(24).fill(0))).toBeNull()
    expect(pickBusiestHourWindow([1, 2])).toBeNull()
  })
})

describe("outcomeToStat", () => {
  it("queued 与 non-voice 不记；其余映射到统计 kind", () => {
    expect(outcomeToStat({ kind: "queued" })).toBeNull()
    expect(outcomeToStat({ kind: "non-voice" })).toBeNull()
    expect(outcomeToStat({ kind: "played", clipName: "a" })).toEqual({
      kind: "played",
      reason: null,
    })
    expect(outcomeToStat({ kind: "ai-played", text: "b" })).toEqual({
      kind: "ai-played",
      reason: null,
    })
    expect(outcomeToStat({ kind: "ai-error", stage: "tts" })).toEqual({
      kind: "ai-error",
      reason: null,
    })
    expect(outcomeToStat({ kind: "skipped", reason: "debounce" })).toEqual({
      kind: "skipped",
      reason: "debounce",
    })
  })
})
