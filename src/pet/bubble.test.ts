import { describe, expect, it } from "vitest"

import { blobPath, burstPoints, cloudCircles, cloudTrail } from "./bubble"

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
