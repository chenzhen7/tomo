import { describe, expect, it } from "vitest"

import { clearLowAlpha, isPetAlpha, outlineOffsets, outlineWidth, PET_ALPHA_MIN } from "./outline"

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

  it("低 alpha 底噪不算宠物像素", () => {
    expect(isPetAlpha(0)).toBe(false)
    expect(isPetAlpha(PET_ALPHA_MIN)).toBe(false)
    expect(isPetAlpha(PET_ALPHA_MIN + 1)).toBe(true)
  })

  it("清除低 alpha 像素时连同颜色一起归零，高 alpha 像素保持不变", () => {
    const pixels = new Uint8ClampedArray([
      10, 20, 30, 1, // 底噪
      40, 50, 60, PET_ALPHA_MIN, // 底噪
      70, 80, 90, PET_ALPHA_MIN + 1, // 本体
    ])
    clearLowAlpha(pixels)
    expect(Array.from(pixels.slice(0, 8))).toEqual([0, 0, 0, 0, 0, 0, 0, 0])
    expect(Array.from(pixels.slice(8))).toEqual([70, 80, 90, PET_ALPHA_MIN + 1])
  })

  it("每个偏移都不超出半径的方框（主画布的留白足够装下描边）", () => {
    for (const radius of [1, 2, 3, 4]) {
      for (const [x, y] of outlineOffsets(radius)) {
        expect(Math.max(Math.abs(x), Math.abs(y))).toBeLessThanOrEqual(radius)
      }
    }
  })

  it("相同半径复用缓存数组，避免每帧重复分配", () => {
    expect(outlineOffsets(2)).toBe(outlineOffsets(2))
    expect(outlineOffsets(2)).not.toBe(outlineOffsets(3))
  })
})
