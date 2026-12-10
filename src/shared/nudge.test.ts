import { describe, expect, it } from "vitest"

import type { AffinityStage } from "./affinity"
import {
  buildChatTimeContext,
  buildProactiveInstruction,
  buildTimeContext,
  formatGapDuration,
  formatLocalDateTime,
  isNudgeQuietAt,
  localDayKey,
  NUDGE_DAILY_LIMIT,
  NUDGE_INTERVAL_HOURS,
  NudgeBudgetExhaustedError,
  nudgeIntervalMs,
  nudgeOverdueRatio,
  nudgeStageIndex,
} from "./nudge"

const at = (hour: number, minute = 0, day = 4) =>
  new Date(2026, 11, day, hour, minute, 0, 0)

describe("搭话间隔表", () => {
  it("关系越近间隔越短，六个挡位都有值", () => {
    const stages: AffinityStage[] = [
      "acquaintance",
      "familiar",
      "close",
      "trusted",
      "intimate",
      "bonded",
    ]
    const hours = stages.map((stage) => NUDGE_INTERVAL_HOURS[stage])
    expect(hours).toEqual([48, 36, 24, 12, 8, 6])
    for (let i = 1; i < hours.length; i += 1) {
      expect(hours[i]).toBeLessThan(hours[i - 1])
    }
    expect(nudgeIntervalMs("bonded")).toBe(6 * 60 * 60 * 1000)
    expect(NUDGE_DAILY_LIMIT).toBe(3)
  })

  it("挡位序号用于同分排序", () => {
    expect(nudgeStageIndex("acquaintance")).toBe(0)
    expect(nudgeStageIndex("bonded")).toBe(5)
  })
})

describe("静默窗口", () => {
  it("本地 00:00–08:00 为静默期，含起点不含终点", () => {
    expect(isNudgeQuietAt(at(0, 0))).toBe(true)
    expect(isNudgeQuietAt(at(3, 30))).toBe(true)
    expect(isNudgeQuietAt(at(7, 59))).toBe(true)
    expect(isNudgeQuietAt(at(8, 0))).toBe(false)
    expect(isNudgeQuietAt(at(23, 59))).toBe(false)
  })
})

describe("本地日期与时间格式化", () => {
  it("本地日期键按本地时区", () => {
    expect(localDayKey(at(0, 5, 4))).toBe("2026-12-04")
    expect(localDayKey(at(23, 59, 4))).toBe("2026-12-04")
  })

  it("时间格式为 YYYY-MM-DD HH:mm", () => {
    expect(formatLocalDateTime(at(21, 30))).toBe("2026-12-04 21:30")
    expect(formatLocalDateTime(at(8, 5))).toBe("2026-12-04 08:05")
  })

  it("间隔不足 1 小时按分钟，48 小时内按小时，之后按天", () => {
    expect(formatGapDuration(30_000)).toBe("1 分钟")
    expect(formatGapDuration(5 * 60_000)).toBe("5 分钟")
    expect(formatGapDuration(59 * 60_000)).toBe("59 分钟")
    expect(formatGapDuration(6 * 3_600_000)).toBe("6 小时")
    expect(formatGapDuration(36 * 3_600_000)).toBe("36 小时")
    expect(formatGapDuration(48 * 3_600_000)).toBe("2 天")
    expect(formatGapDuration(72 * 3_600_000)).toBe("3 天")
  })
})

describe("超期比例", () => {
  it("还没到期返回 null，到期后按沉默时长 ÷ 间隔", () => {
    const lastUserAt = at(10).toISOString()
    expect(
      nudgeOverdueRatio({
        lastUserAt,
        stage: "bonded",
        now: at(15, 59),
      }),
    ).toBeNull()
    expect(
      nudgeOverdueRatio({
        lastUserAt,
        stage: "bonded",
        now: at(22),
      }),
    ).toBe(2)
  })

  it("非法时间返回 null", () => {
    expect(
      nudgeOverdueRatio({
        lastUserAt: "not-a-date",
        stage: "close",
        now: at(10),
      }),
    ).toBeNull()
  })
})

describe("时间上下文", () => {
  it("给出当前时间与上次用户开口的间隔", () => {
    expect(
      buildTimeContext({
        now: at(21, 30),
        lastUserAt: new Date(2026, 11, 3, 9, 12).toISOString(),
      }),
    ).toBe(
      "【系统指令】\n现在是 2026-12-04 21:30。\n上次和用户说话是 2026-12-03 09:12，（隔了约 36 小时）。",
    )
  })

  it("没有上一条用户消息时只给当前时间", () => {
    expect(buildTimeContext({ now: at(8, 5) })).toBe(
      "【系统指令】\n现在是 2026-12-04 08:05。",
    )
    expect(buildTimeContext({ now: at(8, 5), lastUserAt: null })).toBe(
      "【系统指令】\n现在是 2026-12-04 08:05。",
    )
  })

  it("上一条用户消息时间非法时抛错，不生成含 NaN 的上下文", () => {
    expect(() =>
      buildTimeContext({ now: at(21), lastUserAt: "bad" }),
    ).toThrow()
  })
})

describe("普通聊天的时间上下文", () => {
  const lastUserAt = new Date(2026, 11, 4, 8, 0).toISOString()

  it("间隔达到 6 小时才注入", () => {
    expect(
      buildChatTimeContext({ now: at(13, 59), lastUserAt }),
    ).toBeNull()
    expect(
      buildChatTimeContext({ now: at(14, 0), lastUserAt }),
    ).toContain("上次和用户说话是 2026-12-04 08:00，（隔了约 6 小时）。")
  })

  it("首轮没有上一条用户消息时不注入", () => {
    expect(buildChatTimeContext({ now: at(14) })).toBeNull()
    expect(
      buildChatTimeContext({ now: at(14), lastUserAt: null }),
    ).toBeNull()
  })

  it("上一条用户消息时间非法时抛错", () => {
    expect(() =>
      buildChatTimeContext({ now: at(14), lastUserAt: "bad" }),
    ).toThrow()
  })
})

describe("主动搭话指令", () => {
  it("在时间上下文之上追加主动开口要求", () => {
    const instruction = buildProactiveInstruction({
      now: at(21, 30),
      lastUserAt: new Date(2026, 11, 3, 9, 12).toISOString(),
    })
    expect(instruction).toBe(
      "【系统指令】\n" +
        "现在是 2026-12-04 21:30。\n" +
        "上次和用户说话是 2026-12-03 09:12，（隔了约 36 小时）。\n" +
        "请主动发起一次对话：像真人一样自然开口，一到两句话，符合你的人格；\n" +
        "可以提到记忆或之前聊过的事；",
    )
  })

  it("最后一条用户消息时间非法时抛错，不生成含 NaN 的指令", () => {
    expect(() =>
      buildProactiveInstruction({ now: at(21), lastUserAt: "bad" }),
    ).toThrow()
  })
})

describe("额度用完哨兵", () => {
  it("带稳定的 name，便于日志与判断", () => {
    const error = new NudgeBudgetExhaustedError()
    expect(error.name).toBe("NudgeBudgetExhaustedError")
    expect(error.message).toContain("今日搭话次数已用完")
  })
})
