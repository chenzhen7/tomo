import { describe, expect, it } from "vitest"

import type { EmotionView } from "@/shared/chat"

import { emotionChangeOf } from "./emotion-change"

const at = (label: EmotionView["label"]): EmotionView => ({
  label,
  at: "2026-12-07T10:00:00.000Z",
})

describe("emotionChangeOf", () => {
  it("首次分类没有上一情绪", () => {
    expect(emotionChangeOf(null, at("joy"), 12)).toEqual({
      afterMessageId: 12,
      from: null,
      to: "joy",
    })
  })

  it("标签没变时不产生变化", () => {
    expect(emotionChangeOf(at("joy"), at("joy"), 12)).toBeNull()
  })

  it("标签变化时带上前后值", () => {
    expect(emotionChangeOf(at("neutral"), at("shyness"), 7)).toEqual({
      afterMessageId: 7,
      from: "neutral",
      to: "shyness",
    })
  })
})
