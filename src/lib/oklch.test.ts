import { describe, expect, it } from "vitest"

import { maxChroma, oklchToSrgb, srgbToOklch } from "./oklch"

describe("srgbToOklch", () => {
  it("把纯红换算成已知的 OKLCH 三元组", () => {
    const { l, c, h } = srgbToOklch(1, 0, 0)
    expect(l).toBeCloseTo(0.628, 3)
    expect(c).toBeCloseTo(0.2577, 3)
    expect(h).toBeCloseTo(29.23, 1)
  })

  it("白色没有彩度，色相无意义但仍是有限值", () => {
    const { l, c, h } = srgbToOklch(1, 1, 1)
    expect(l).toBeCloseTo(1, 5)
    expect(c).toBeCloseTo(0, 5)
    expect(Number.isFinite(h)).toBe(true)
  })

  it("返回的色相总在 0–360", () => {
    const { h } = srgbToOklch(0.2, 0.4, 1)
    expect(h).toBeGreaterThanOrEqual(0)
    expect(h).toBeLessThan(360)
  })
})

describe("oklchToSrgb", () => {
  it("极坐标再转回直角坐标能还原原色", () => {
    const { l, c, h } = srgbToOklch(0.2, 0.7, 0.35)
    const [r, g, b] = oklchToSrgb(l, c, h)
    expect(r).toBeCloseTo(0.2, 4)
    expect(g).toBeCloseTo(0.7, 4)
    expect(b).toBeCloseTo(0.35, 4)
  })
})

describe("maxChroma", () => {
  it("给出的彩度刚好落在 sRGB 色域内", () => {
    const chroma = maxChroma(0.72, 350)
    expect(chroma).toBeGreaterThan(0.05)
    for (const channel of oklchToSrgb(0.72, chroma, 350)) {
      expect(channel).toBeGreaterThanOrEqual(-1e-3)
      expect(channel).toBeLessThanOrEqual(1 + 1e-3)
    }
  })

  it("再高一档就出界", () => {
    const chroma = maxChroma(0.72, 350)
    const channels = oklchToSrgb(0.72, chroma * 1.15, 350)
    expect(
      channels.some((channel) => channel > 1.002 || channel < -0.002)
    ).toBe(true)
  })
})
