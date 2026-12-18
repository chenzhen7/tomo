import fs from "node:fs"
import path from "node:path"
import { describe, expect, it } from "vitest"

import {
  checkAspectRatioMatch,
  probeImageDimensions,
  probeWebm,
  validateWebmBuffer,
} from "./webm-probe"

const FIXTURE_PATH = path.resolve(__dirname, "__fixtures__/test-alpha.webm")

describe("webm-probe", () => {
  it("解析真实 ffmpeg 产出的 VP9 yuva420p WebM 夹具", () => {
    const buf = new Uint8Array(fs.readFileSync(FIXTURE_PATH))
    const result = validateWebmBuffer(buf, "test-alpha.webm")
    expect(result.codec).toBe("V_VP9")
    expect(result.alphaMode).toBe(1)
    expect(result.width).toBe(192)
    expect(result.height).toBe(208)
    expect(result.durationMs).toBeGreaterThanOrEqual(450)
    expect(result.durationMs).toBeLessThanOrEqual(600)
  })

  it("拒绝非 EBML / 假后缀文件", () => {
    const fakeMp4 = new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32])
    expect(() => probeWebm(fakeMp4)).toThrow(/EBML/)
  })

  it("拒绝缺少 AlphaMode=1 的不透明视频", () => {
    const buf = new Uint8Array(fs.readFileSync(FIXTURE_PATH))
    // 将 AlphaMode 元素 (0x53 0xC0 0x81 0x01) 改为 0x00
    const copy = new Uint8Array(buf)
    let patched = false
    for (let i = 0; i < copy.length - 3; i++) {
      if (copy[i] === 0x53 && copy[i + 1] === 0xc0 && copy[i + 2] === 0x81 && copy[i + 3] === 0x01) {
        copy[i + 3] = 0x00
        patched = true
        break
      }
    }
    expect(patched).toBe(true)
    expect(() => validateWebmBuffer(copy, "opaque.webm")).toThrow(/AlphaMode=1/)
  })

  it("解析 PNG 宽高并校验宽高比误差 <= 1%", () => {
    // 最小合法 PNG 头部 (384x416)
    const png = new Uint8Array(24)
    png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0)
    const view = new DataView(png.buffer)
    view.setUint32(16, 384, false)
    view.setUint32(20, 416, false)

    const dim = probeImageDimensions(png, "cover.png")
    expect(dim).toEqual({ width: 384, height: 416 })
    expect(checkAspectRatioMatch(dim, { width: 192, height: 208 })).toBe(true)
    expect(checkAspectRatioMatch(dim, { width: 300, height: 300 })).toBe(false)
  })
})
