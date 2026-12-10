import { describe, expect, it } from "vitest"

import { srgbToOklch } from "@/lib/oklch"

import { characterThemeVars, dominantCharacterColor } from "./character-theme"

function rgba(colors: Array<[number, number, number, number?]>, repeat = 1) {
  const out: number[] = []
  for (const [r, g, b, a = 255] of colors) {
    for (let i = 0; i < repeat; i += 1) out.push(r, g, b, a)
  }
  return new Uint8ClampedArray(out)
}

/** 色相是环形的，直接用差值判断会在大约 0° / 360° 交界处误判 */
function hueDistance(a: number, b: number) {
  return Math.abs(((a - b + 540) % 360) - 180)
}

describe("dominantCharacterColor", () => {
  it("面积占多数的肤色不会压过彩度更高的头发", () => {
    const skin: [number, number, number] = [245, 208, 176]
    const hair: [number, number, number] = [255, 90, 170]
    const colors = [
      ...Array.from({ length: 50 }, () => skin),
      ...Array.from({ length: 10 }, () => hair),
    ]
    const theme = dominantCharacterColor(rgba(colors))

    expect(theme).not.toBeNull()
    const hairHue = srgbToOklch(1, 90 / 255, 170 / 255).h
    expect(hueDistance(theme!.hue, hairHue)).toBeLessThan(10)
  })

  it("跳过透明像素：只有透明高彩度像素时没有结论", () => {
    const theme = dominantCharacterColor(rgba([[255, 0, 128, 0]], 100))
    expect(theme).toBeNull()
  })

  it("纯黑白角色取不到彩色", () => {
    const theme = dominantCharacterColor(
      rgba([
        [255, 255, 255],
        [0, 0, 0],
        [128, 128, 128],
      ])
    )
    expect(theme).toBeNull()
  })

  it("返回的彩度取的是获胜颜色的平均", () => {
    const hair: [number, number, number] = [255, 90, 170]
    const theme = dominantCharacterColor(rgba([hair], 10))
    expect(theme!.chroma).toBeCloseTo(srgbToOklch(1, 90 / 255, 170 / 255).c, 2)
  })
})

describe("characterThemeVars", () => {
  it("彩度收在淡彩区间", () => {
    const vars = characterThemeVars({ hue: 350, chroma: 0.5 })
    expect(Number(vars["--chat-c"])).toBeLessThanOrEqual(0.16)
    expect(Number(vars["--chat-c"])).toBeGreaterThanOrEqual(0.09)
  })

  it("彩度过低的角色也保留一点颜色", () => {
    const vars = characterThemeVars({ hue: 350, chroma: 0 })
    expect(Number(vars["--chat-c"])).toBeGreaterThanOrEqual(0.09)
  })

  it("色相原样交给 CSS", () => {
    const vars = characterThemeVars({ hue: 207.44, chroma: 0.12 })
    expect(Number(vars["--chat-h"])).toBeCloseTo(207.4, 1)
  })
})
