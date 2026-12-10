import { describe, expect, it } from "vitest"

import {
  compareVersions,
  isGateBlocked,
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
