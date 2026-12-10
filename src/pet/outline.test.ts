import { describe, expect, it } from "vitest"

import { outlineOffsets, outlineWidth } from "./outline"

describe("outlineWidth", () => {
  it("按 CSS px 换算成设备像素", () => {
    expect(outlineWidth(1)).toBe(1)
    expect(outlineWidth(1.5)).toBe(2)
    expect(outlineWidth(2)).toBe(2)
  })

  it("至少 1 设备像素（低 DPR 下不能算出 0）", () => {
    expect(outlineWidth(0.5)).toBe(1)
  })
})

describe("outlineOffsets", () => {
  it("8 个互不重复的方向", () => {
    const offsets = outlineOffsets(2)
    expect(offsets).toHaveLength(8)
    expect(new Set(offsets.map(([x, y]) => `${x},${y}`)).size).toBe(8)
  })

  it("每个偏移都不超出半径的方框（主画布的留白足够装下描边）", () => {
    for (const radius of [1, 2, 3, 4]) {
      for (const [x, y] of outlineOffsets(radius)) {
        expect(Math.max(Math.abs(x), Math.abs(y))).toBeLessThanOrEqual(radius)
      }
    }
  })
})
