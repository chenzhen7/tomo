import { describe, expect, it } from "vitest"

import {
  compareVersions,
  isGateBlocked,
  parseMacManifest,
  parseManifest,
  parseVersion,
} from "./version"

describe("parseVersion", () => {
  it("解析 x.y.z", () => {
    expect(parseVersion("0.1.4")).toEqual([0, 1, 4])
    expect(parseVersion(" 1.20.3 ")).toEqual([1, 20, 3])
  })

  it("拒绝非法输入", () => {
    expect(parseVersion("v0.1.4")).toBeNull()
    expect(parseVersion("0.1")).toBeNull()
    expect(parseVersion("0.1.4-beta")).toBeNull()
    expect(parseVersion("abc")).toBeNull()
    expect(parseVersion(123)).toBeNull()
    expect(parseVersion(null)).toBeNull()
  })
})

describe("compareVersions", () => {
  it("按段比较", () => {
    expect(compareVersions("0.1.4", "0.1.4")).toBe(0)
    expect(compareVersions("0.1.4", "0.1.5")).toBe(-1)
    expect(compareVersions("0.2.0", "0.1.9")).toBe(1)
    expect(compareVersions("1.0.0", "0.99.99")).toBe(1)
  })

  it("任一非法抛错", () => {
    expect(() => compareVersions("0.1", "0.1.4")).toThrow()
    expect(() => compareVersions("0.1.4", "beta")).toThrow()
  })
})

describe("parseManifest", () => {
  it("接受合法清单", () => {
    expect(parseManifest({ minVersion: "0.2.0" })).toEqual({ minVersion: "0.2.0" })
  })

  it("容忍未知扩展字段（预留扩展位）", () => {
    expect(parseManifest({ minVersion: "0.2.0", notes: "x" })).toEqual({
      minVersion: "0.2.0",
    })
  })

  it("拒绝非法清单", () => {
    expect(() => parseManifest(null)).toThrow()
    expect(() => parseManifest("minVersion: 0.2.0")).toThrow()
    expect(() => parseManifest({})).toThrow()
    expect(() => parseManifest({ minVersion: "0.2" })).toThrow()
    expect(() => parseManifest({ minVersion: 42 })).toThrow()
  })
})

describe("isGateBlocked", () => {
  it("当前版本低于 minVersion → 拦截", () => {
    expect(isGateBlocked("0.1.4", { minVersion: "0.2.0" })).toBe(true)
  })

  it("等于或高于 minVersion → 放行", () => {
    expect(isGateBlocked("0.2.0", { minVersion: "0.2.0" })).toBe(false)
    expect(isGateBlocked("0.2.1", { minVersion: "0.2.0" })).toBe(false)
  })
})

describe("parseMacManifest", () => {
  const valid = {
    version: "3.4.2",
    downloadUrl: {
      website: "https://tomo.vocallabs.cn",
      github: "https://github.com/chenzhen7/tomo/releases/tag/v3.4.2",
    },
  }

  it("接受合法清单", () => {
    expect(parseMacManifest(valid)).toEqual(valid)
  })

  it("容忍未知扩展字段（预留扩展位）", () => {
    expect(parseMacManifest({ ...valid, notes: "x" })).toEqual(valid)
  })

  it("拒绝非法版本号", () => {
    expect(() => parseMacManifest({ ...valid, version: "v3.4.2" })).toThrow()
    expect(() => parseMacManifest({ ...valid, version: 342 })).toThrow()
  })

  it("要求两个下载页的 http(s) 绝对地址", () => {
    expect(() => parseMacManifest({ ...valid, downloadUrl: {} })).toThrow()
    expect(() =>
      parseMacManifest({
        ...valid,
        downloadUrl: { ...valid.downloadUrl, website: "file:///tmp/a.dmg" },
      })
    ).toThrow()
    expect(() =>
      parseMacManifest({
        ...valid,
        downloadUrl: { ...valid.downloadUrl, github: "not-a-url" },
      })
    ).toThrow()
  })

  it("拒绝非对象清单", () => {
    expect(() => parseMacManifest(null)).toThrow()
    expect(() => parseMacManifest("3.4.2")).toThrow()
  })
})
