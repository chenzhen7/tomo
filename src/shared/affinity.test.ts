import { describe, expect, it } from "vitest"

import {
  AFFINITY_MILESTONES,
  AFFINITY_STAGE_META,
  affinityStageOf,
  affinityUnlockedMilestones,
  makeAffinityView,
  relationshipPrompt,
  type AffinityMilestoneContext,
} from "./affinity"

function context(
  patch: Partial<AffinityMilestoneContext> = {},
): AffinityMilestoneContext {
  return {
    chatRounds: 0,
    activeDays: 0,
    daysSinceCreated: 0,
    firstTaskCompleted: false,
    firstSessionStarted: false,
    firstVoice: false,
    firstSticker: false,
    firstFailure: false,
    firstLateNight: false,
    achieved: new Set(),
    ...patch,
  }
}

describe("affinityStageOf", () => {
  it("按阈值派生阶段，边界值归属更高阶段", () => {
    expect(affinityStageOf(0)).toBe("acquaintance")
    expect(affinityStageOf(99)).toBe("acquaintance")
    expect(affinityStageOf(100)).toBe("familiar")
    expect(affinityStageOf(299)).toBe("familiar")
    expect(affinityStageOf(300)).toBe("close")
    expect(affinityStageOf(700)).toBe("trusted")
    expect(affinityStageOf(1500)).toBe("intimate")
    expect(affinityStageOf(2999)).toBe("intimate")
    expect(affinityStageOf(3000)).toBe("bonded")
    expect(affinityStageOf(99_999)).toBe("bonded")
  })
})

describe("makeAffinityView", () => {
  it("算出到下一阶段的分差与阶段内进度", () => {
    const view = makeAffinityView({
      characterId: 1,
      score: 200,
      chatRounds: 12,
      activeDays: 3,
    })
    expect(view.stage).toBe("familiar")
    expect(view.nextThreshold).toBe(300)
    expect(view.toNext).toBe(100)
    // 熟悉档 100–300，200 正好一半
    expect(view.progressPercent).toBe(50)
  })

  it("最高阶段：没有下一档，进度 100", () => {
    const view = makeAffinityView({
      characterId: 1,
      score: 5000,
      chatRounds: 1,
      activeDays: 1,
    })
    expect(view.stage).toBe("bonded")
    expect(view.nextThreshold).toBeNull()
    expect(view.toNext).toBe(0)
    expect(view.progressPercent).toBe(100)
  })
})

describe("relationshipPrompt", () => {
  it("只包含阶段名与该阶段的行为提示", () => {
    const text = relationshipPrompt("close")
    expect(text).toContain("【关系阶段】")
    expect(text).toContain(AFFINITY_STAGE_META.close.prompt)
    expect(text).not.toContain("300")
  })
})

describe("affinityUnlockedMilestones", () => {
  it("轮次 / 活跃日 / 天数按阈值解锁", () => {
    expect(
      affinityUnlockedMilestones(
        context({ chatRounds: 100, activeDays: 7, daysSinceCreated: 30 }),
      ),
    ).toEqual(["first-chat", "chat-100", "active-7", "days-30"])
    expect(
      affinityUnlockedMilestones(
        context({
          chatRounds: 1000,
          activeDays: 30,
          daysSinceCreated: 100,
        }),
      ),
    ).toEqual([
      "first-chat",
      "chat-100",
      "chat-500",
      "chat-1000",
      "active-7",
      "active-30",
      "days-30",
      "days-100",
    ])
  })

  it("首次标记只在本次观察成立时解锁", () => {
    expect(
      affinityUnlockedMilestones(
        context({
          firstTaskCompleted: true,
          firstSessionStarted: true,
          firstVoice: true,
          firstSticker: true,
          firstFailure: true,
          firstLateNight: true,
        }),
      ),
    ).toEqual([
      "first-task-completed",
      "first-session",
      "first-voice",
      "first-sticker",
      "first-failure",
      "first-late-night",
    ])
  })

  it("已达成的里程碑不会重复解锁", () => {
    const unlocked = affinityUnlockedMilestones(
      context({
        chatRounds: 100,
        achieved: new Set(["first-chat", "chat-100"]),
      }),
    )
    expect(unlocked).toEqual([])
  })

  it("里程碑定义完整：14 项、分值合计 635", () => {
    expect(AFFINITY_MILESTONES).toHaveLength(14)
    expect(
      AFFINITY_MILESTONES.reduce((sum, milestone) => sum + milestone.points, 0),
    ).toBe(635)
  })
})
