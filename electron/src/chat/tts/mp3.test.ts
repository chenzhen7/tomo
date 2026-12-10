import { describe, expect, it } from "vitest"

import { isMp3, mp3DurationMs } from "./mp3"

/** MPEG1 Layer III / 128kbps / 44100Hz / 立体声 的最小帧头 */
function mp3Bytes(length: number): Uint8Array {
  const bytes = new Uint8Array(length)
  if (length >= 4) bytes.set([0xff, 0xfb, 0x90, 0x00])
  return bytes
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

describe("isMp3", () => {
  it("ID3 头或帧同步都算 MP3；JSON/HTML 不算", () => {
    expect(isMp3(new Uint8Array([0x49, 0x44, 0x33, 0x04]))).toBe(true)
    expect(isMp3(new Uint8Array([0xff, 0xfb]))).toBe(true)
    expect(isMp3(new TextEncoder().encode('{"error":"x"}'))).toBe(false)
    expect(isMp3(new Uint8Array([]))).toBe(false)
  })
})

describe("mp3DurationMs", () => {
  it("CBR：按剩余字节数 / 码率估算", () => {
    // 1000 * 8 / 128kbps = 62.5ms
    expect(mp3DurationMs(mp3Bytes(1000))).toBe(63)
  })

  it("跳过 ID3v2 头", () => {
    const tag = new Uint8Array([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0, 0, 0, 5])
    const padding = new Uint8Array(5)
    expect(mp3DurationMs(concat(tag, padding, mp3Bytes(1000)))).toBe(63)
  })

  it("跳过末尾 ID3v1", () => {
    const v1 = new Uint8Array(128)
    v1.set(new TextEncoder().encode("TAG"), 0)
    expect(mp3DurationMs(concat(mp3Bytes(1000), v1))).toBe(63)
  })

  it("Xing 帧数优先于 CBR 估算", () => {
    const bytes = mp3Bytes(2000)
    // MPEG1 立体声 side info = 32 字节，Xing 位于 4 + 32 = 36
    const xing = 36
    bytes.set(new TextEncoder().encode("Xing"), xing)
    // flags = 0x00000001（有帧数），帧数 = 100
    bytes.set([0, 0, 0, 1, 0, 0, 0, 100], xing + 4)
    // 100 * 1152 / 44100 * 1000 ≈ 2612ms
    expect(mp3DurationMs(bytes)).toBe(2612)
  })

  it("Info 标签与 Xing 同等处理", () => {
    const bytes = mp3Bytes(2000)
    bytes.set(new TextEncoder().encode("Info"), 36)
    bytes.set([0, 0, 0, 1, 0, 0, 0, 100], 40)
    expect(mp3DurationMs(bytes)).toBe(2612)
  })

  it("不是 Layer III / 空数据 / 无帧同步 → null", () => {
    const layer2 = mp3Bytes(1000)
    layer2[1] = 0xfd // version=3, layer=II
    expect(mp3DurationMs(layer2)).toBeNull()
    expect(mp3DurationMs(new Uint8Array([]))).toBeNull()
    expect(mp3DurationMs(new Uint8Array([1, 2, 3, 4, 5]))).toBeNull()
    // 只有 ID3 头、没有帧
    expect(
      mp3DurationMs(new Uint8Array([0x49, 0x44, 0x33, 3, 0, 0, 0, 0, 0, 5, 0, 0, 0, 0, 0])),
    ).toBeNull()
  })
})
