import { describe, expect, it } from "vitest"

import {
  blobPath,
  bubbleAnchorHeight,
  burstPoints,
  cloudCircles,
  cloudTrail,
  detectHeadTopRow,
} from "./bubble"

describe("blobPath", () => {
  it("是一段闭合路径，坐标全部有限", () => {
    const d = blobPath(120, 60)
    expect(d.startsWith("M")).toBe(true)
    expect(d.endsWith("Z")).toBe(true)
    const numbers = (d.match(/[0-9]+(?:[.][0-9]+)?/g) ?? []).map(Number)
    expect(numbers.length).toBeGreaterThan(0)
    for (const n of numbers) expect(Number.isFinite(n)).toBe(true)
  })

  it("话尾从底边伸到文字框下方", () => {
    const d = blobPath(120, 60)
    const numbers = (d.match(/[0-9]+(?:[.][0-9]+)?/g) ?? []).map(Number)
    expect(Math.max(...numbers)).toBeGreaterThan(60)
  })
})

describe("burstPoints", () => {
  it("内外圈交替，共 48 个顶点，尖刺只略超出文字框", () => {
    const points = burstPoints(160, 80)
    expect(points).toHaveLength(48)
    for (const p of points) {
      expect(p.x).toBeGreaterThan(-10)
      expect(p.x).toBeLessThan(170)
      expect(p.y).toBeGreaterThan(-10)
      expect(p.y).toBeLessThan(90)
    }
  })
})

describe("cloudCircles / cloudTrail", () => {
  it("圆点沿四边排布，全部落在文字框内", () => {
    for (const p of cloudCircles(140, 40)) {
      expect(p.x).toBeGreaterThanOrEqual(8)
      expect(p.x).toBeLessThanOrEqual(132)
      expect(p.y).toBeGreaterThanOrEqual(8)
      expect(p.y).toBeLessThanOrEqual(32)
    }
  })

  it("尾巴向下飘出文字框（气泡带要留出空间）", () => {
    expect(cloudTrail(140, 40).every((c) => c.y > 40)).toBe(true)
  })
})

describe("detectHeadTopRow / bubbleAnchorHeight", () => {
  it("跳过全透明行与孤立噪点，命中首条有效像素行", () => {
    const width = 4
    const height = 5
    const data = new Uint8ClampedArray(width * height * 4)
    const setAlpha = (x: number, y: number, a: number) => {
      data[(y * width + x) * 4 + 3] = a
    }
    // 第 1 行只有 2 个像素（噪点），应跳过
    setAlpha(0, 1, 255)
    setAlpha(1, 1, 255)
    // 第 2 行有低 alpha 像素（<= 8）+ 2 个有效像素，应跳过
    setAlpha(0, 2, 8)
    setAlpha(1, 2, 200)
    setAlpha(2, 2, 200)
    // 第 3 行有 3 个有效像素，命中
    setAlpha(0, 3, 180)
    setAlpha(1, 3, 255)
    setAlpha(2, 3, 255)
    expect(detectHeadTopRow(data, width, height)).toBe(3)
  })

  it("全透明画布返回 null", () => {
    expect(detectHeadTopRow(new Uint8ClampedArray(4 * 4 * 4), 4, 4)).toBeNull()
  })

  it("换算锚点高度并做上下限钳制", () => {
    expect(bubbleAnchorHeight(null, 208, 278)).toBe(208)
    expect(bubbleAnchorHeight(0.6, 208, 278)).toBe(167)
    expect(bubbleAnchorHeight(0.1, 208, 278)).toBe(Math.round(208 * 0.35))
    expect(bubbleAnchorHeight(1.2, 208, 278)).toBe(278)
  })
})
