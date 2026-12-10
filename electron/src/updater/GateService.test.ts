import { describe, expect, it, vi } from "vitest"

import { GateService } from "./GateService"

const MANIFEST_URL = "https://updates.example.com/update-manifest.json"

/** 构造 fetch fake：成功返回 json，或按 thrown 抛错 */
const fetchOk = (json: unknown): typeof fetch =>
  vi.fn(async () => ({
    ok: true,
    json: async () => json,
  })) as unknown as typeof fetch

const fetchHttpError = (status: number): typeof fetch =>
  vi.fn(async () => ({ ok: false, status })) as unknown as typeof fetch

const fetchThrow = (err: unknown): typeof fetch =>
  vi.fn(async () => {
    throw err
  }) as unknown as typeof fetch

describe("GateService", () => {
  it("当前版本低于 minVersion → 拦截并带回 minVersion", async () => {
    const gate = new GateService("0.1.4", MANIFEST_URL, fetchOk({ minVersion: "0.2.0" }))
    expect(await gate.check()).toEqual({ blocked: true, minVersion: "0.2.0" })
  })

  it("当前版本达标 → 放行", async () => {
    const gate = new GateService("0.2.0", MANIFEST_URL, fetchOk({ minVersion: "0.2.0" }))
    expect(await gate.check()).toEqual({ blocked: false, minVersion: "0.2.0" })
  })

  it("HTTP 错误 → fail-open 放行", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const gate = new GateService("0.1.4", MANIFEST_URL, fetchHttpError(500))
    expect(await gate.check()).toEqual({ blocked: false, minVersion: null })
    expect(warn).toHaveBeenCalledOnce()
    warn.mockRestore()
  })

  it("清单格式非法 → fail-open 放行", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const gate = new GateService("0.1.4", MANIFEST_URL, fetchOk({ minVersion: "beta" }))
    expect(await gate.check()).toEqual({ blocked: false, minVersion: null })
    warn.mockRestore()
  })

  it("网络异常（断网/超时）→ fail-open 放行", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const gate = new GateService("0.1.4", MANIFEST_URL, fetchThrow(new Error("network down")))
    expect(await gate.check()).toEqual({ blocked: false, minVersion: null })
    warn.mockRestore()
  })
})
