import fs from "node:fs"
import path from "node:path"
import { describe, expect, it } from "vitest"

import {
  classifyWebmAspect,
  isSquareAspect,
  probeImageDimensions,
  probeWebm,
  validateWebmBuffer,
} from "./webm-probe"

const FIXTURE_DIR = path.resolve(__dirname, "__fixtures__")
const FIXTURE_PATH = path.join(FIXTURE_DIR, "test-alpha.webm")
const FIXTURE_3X4_PATH = path.join(FIXTURE_DIR, "test-alpha-3x4.webm")
const FIXTURE_4X3_PATH = path.join(FIXTURE_DIR, "test-alpha-4x3.webm")

describe("webm-probe", () => {
  it("解析真实 ffmpeg 产出的 1:1 / 3:4 / 4:3 VP9 yuva420p WebM 夹具", () => {
    const square = validateWebmBuffer(new Uint8Array(fs.readFileSync(FIXTURE_PATH)), "test-alpha.webm")
    expect(square.codec).toBe("V_VP9")
    expect(square.alphaMode).toBe(1)
    expect(square.width).toBe(144)
    expect(square.height).toBe(144)
    expect(classifyWebmAspect(square)).toBe("1:1")
    expect(square.durationMs).toBeGreaterThanOrEqual(450)
    expect(square.durationMs).toBeLessThanOrEqual(600)

    const tall = validateWebmBuffer(new Uint8Array(fs.readFileSync(FIXTURE_3X4_PATH)), "test-alpha-3x4.webm")
    expect(tall.width).toBe(144)
    expect(tall.height).toBe(192)
    expect(classifyWebmAspect(tall)).toBe("3:4")

    const wide = validateWebmBuffer(new Uint8Array(fs.readFileSync(FIXTURE_4X3_PATH)), "test-alpha-4x3.webm")
    expect(wide.width).toBe(192)
    expect(wide.height).toBe(144)
    expect(classifyWebmAspect(wide)).toBe("4:3")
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

  it("解析 PNG 宽高并校验 1:1 封面与三档视频画幅（误差 <= 1%）", () => {
    // 最小合法 PNG 头部 (432x432)
    const png = new Uint8Array(24)
    png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0)
    const view = new DataView(png.buffer)
    view.setUint32(16, 432, false)
    view.setUint32(20, 432, false)

    const dim = probeImageDimensions(png, "cover.png")
    expect(dim).toEqual({ width: 432, height: 432 })
    expect(isSquareAspect(dim)).toBe(true)
    expect(isSquareAspect({ width: 192, height: 208 })).toBe(false)

    expect(classifyWebmAspect({ width: 432, height: 432 })).toBe("1:1")
    expect(classifyWebmAspect({ width: 432, height: 576 })).toBe("3:4")
    expect(classifyWebmAspect({ width: 576, height: 432 })).toBe("4:3")
    expect(classifyWebmAspect({ width: 192, height: 208 })).toBeNull()
    expect(classifyWebmAspect({ width: 432, height: 768 })).toBeNull()
    expect(classifyWebmAspect({ width: 768, height: 432 })).toBeNull()
  })
})
