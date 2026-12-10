import { describe, expect, it } from "vitest"

import type { ResolvedAsrConfig } from "../../../../src/shared/call"
import { openDatabase } from "../../database/db"
import { SettingsRepository } from "../../database/repository/SettingsRepository"
import { AsrSettingsService } from "./AsrSettingsService"
import type { AsrRegistry } from "./AsrRegistry"
import { AsrError, type AsrSessionCallbacks } from "./types"

/** 不连网的注册表：start 后按参数回一次 final/error */
function fakeRegistry(ok = true): AsrRegistry {
  return {
    start: (
      _config: ResolvedAsrConfig,
      callbacks: AsrSessionCallbacks,
    ) => {
      queueMicrotask(() => {
        if (ok) callbacks.onFinal("")
        else
          callbacks.onError(
            new AsrError("auth", "识别服务鉴权失败，请检查 API Key"),
          )
      })
      return { push: () => {}, finish: () => {}, cancel: () => {} }
    },
  } as unknown as AsrRegistry
}

function setup(ok = true) {
  const db = openDatabase(":memory:")
  const settings = new SettingsRepository(db)
  const service = new AsrSettingsService(settings, fakeRegistry(ok))
  return { db, settings, service }
}

const volc = {
  vendor: "volcengine" as const,
  model: "seed-asr-realtime-2.0",
  endpoint: "wss://openspeech.bytedance.com/api/v3/speech-to-text/realtime",
  apiKey: "volc-key",
}

const dash = {
  vendor: "dashscope" as const,
  model: "paraformer-realtime-v2",
  endpoint: "wss://dashscope.aliyuncs.com/api-ws/v1/inference",
  apiKey: "dash-key",
}

describe("AsrSettingsService", () => {
  it("未配置时列表为空，默认供应商为空", () => {
    const { service } = setup()
    const view = service.view()
    expect(view.vendors).toEqual([])
    expect(view.defaultVendor).toBeNull()
  })

  it("已配置的厂商才出现在列表里，按预设顺序", () => {
    const { service } = setup()
    service.saveVendor(dash)
    const view = service.view()
    expect(view.vendors.map((item) => item.vendor)).toEqual(["dashscope"])
    expect(view.vendors[0]).toMatchObject({
      vendor: "dashscope",
      label: "阿里云百炼 · Paraformer 实时识别",
      model: dash.model,
      endpoint: dash.endpoint,
      hasKey: true,
    })
  })

  it("名称默认用厂商预设名，也可以自定义", () => {
    const { service } = setup()
    let view = service.saveVendor(volc)
    expect(view.vendors[0].label).toBe("火山引擎 · 豆包实时识别")

    view = service.saveVendor({ ...volc, label: "  通话主识别  " })
    expect(view.vendors[0].label).toBe("通话主识别")
  })

  it("编辑时可以把这一条切换到另一家厂商", () => {
    const { service, settings } = setup()
    service.saveVendor(volc)
    const view = service.saveVendor({
      ...dash,
      previousVendor: "volcengine",
    })
    expect(view.vendors.map((item) => item.vendor)).toEqual(["dashscope"])
    expect(view.defaultVendor).toBe("dashscope")
    expect(settings.getAsrKey("volcengine")).toBeNull()
    expect(settings.getAsrKey("dashscope")).toBe("dash-key")
  })

  it("切换到已配置的厂商会被拒绝，且不改动已有配置", () => {
    const { service } = setup()
    service.saveVendor(volc)
    service.saveVendor(dash)
    expect(() =>
      service.saveVendor({
        ...dash,
        previousVendor: "volcengine",
        label: "换过去",
      }),
    ).toThrow("目标厂商已经配置")
    expect(service.view().vendors.map((item) => item.vendor)).toEqual([
      "volcengine",
      "dashscope",
    ])
  })

  it("编辑一个不存在的厂商会被拒绝", () => {
    const { service } = setup()
    expect(() =>
      service.saveVendor({ ...dash, previousVendor: "volcengine" }),
    ).toThrow("语音识别服务不存在")
  })

  it("第一家有 Key 的厂商自动成为默认，视图不泄露 Key", () => {
    const { service, settings } = setup()
    const view = service.saveVendor(volc)
    expect(view.defaultVendor).toBe("volcengine")
    expect(view.vendors.find((v) => v.vendor === "volcengine")?.hasKey).toBe(
      true,
    )
    expect(JSON.stringify(view)).not.toContain("volc-key")
    expect(settings.getAsrKey("volcengine")).toBe("volc-key")
  })

  it("第二家带 Key 不抢默认；可以手动切换", () => {
    const { service } = setup()
    service.saveVendor(volc)
    let view = service.saveVendor(dash)
    expect(view.defaultVendor).toBe("volcengine")

    view = service.setDefaultVendor("dashscope")
    expect(view.defaultVendor).toBe("dashscope")
  })

  it("Key 三态：省略保留、字符串替换、null 清除（默认一并清空）", () => {
    const { service, settings } = setup()
    service.saveVendor(volc)

    service.saveVendor({ ...volc, apiKey: undefined })
    expect(settings.getAsrKey("volcengine")).toBe("volc-key")

    service.saveVendor({ ...volc, apiKey: "next-key" })
    expect(settings.getAsrKey("volcengine")).toBe("next-key")

    const view = service.saveVendor({ ...volc, apiKey: null })
    expect(settings.getAsrKey("volcengine")).toBeNull()
    expect(view.defaultVendor).toBeNull()
  })

  it("对没有 Key 的厂商设默认会被拒绝", () => {
    const { service } = setup()
    expect(() => service.setDefaultVendor("dashscope")).toThrow(
      "请先为这家厂商填写 API Key",
    )
  })

  it("端点只接受 ws/wss，模型不能为空", () => {
    const { service } = setup()
    expect(() =>
      service.saveVendor({ ...volc, endpoint: "https://example.com" }),
    ).toThrow("ws:// 或 wss://")
    expect(() =>
      service.saveVendor({ ...volc, endpoint: "not a url" }),
    ).toThrow("端点是非法地址")
    expect(() => service.saveVendor({ ...volc, model: "  " })).toThrow(
      "请填写模型 ID",
    )
  })

  it("resolveDefault 只返回完整配置；缺 Key/未选择时为 null", () => {
    const { service } = setup()
    expect(service.resolveDefault()).toBeNull()

    service.saveVendor(volc)
    expect(service.resolveDefault()).toEqual({
      vendor: "volcengine",
      model: "seed-asr-realtime-2.0",
      endpoint: "wss://openspeech.bytedance.com/api/v3/speech-to-text/realtime",
      apiKey: "volc-key",
    })

    service.saveVendor({ ...volc, apiKey: null })
    expect(service.resolveDefault()).toBeNull()
  })

  it("删除厂商会清掉配置、Key 与默认", () => {
    const { service, settings } = setup()
    service.saveVendor(volc)
    const view = service.deleteVendor("volcengine")
    expect(view.vendors).toEqual([])
    expect(view.defaultVendor).toBeNull()
    expect(settings.getAsrKey("volcengine")).toBeNull()
    expect(() => service.deleteVendor("volcengine")).toThrow(
      "语音识别服务不存在",
    )
  })

  it("删除非默认厂商不影响默认", () => {
    const { service } = setup()
    service.saveVendor(volc)
    service.saveVendor(dash)
    const view = service.deleteVendor("dashscope")
    expect(view.defaultVendor).toBe("volcengine")
    expect(view.vendors.map((item) => item.vendor)).toEqual(["volcengine"])
  })

  it("连接测试成功返回耗时，失败返回服务端原因", async () => {
    const { service } = setup(true)
    const ok = await service.testVendor(volc)
    expect(ok.ok).toBe(true)
    expect(ok.latencyMs).toBeGreaterThanOrEqual(0)

    const { service: failing } = setup(false)
    const failed = await failing.testVendor(volc)
    expect(failed).toMatchObject({
      ok: false,
      message: "识别服务鉴权失败，请检查 API Key",
    })
  })

  it("连接测试没有 Key 时直接失败，不发请求", async () => {
    const { service } = setup()
    const result = await service.testVendor({ ...volc, apiKey: undefined })
    expect(result).toMatchObject({ ok: false, message: "请先填写 API Key" })
  })

  it("连接测试省略 Key 时使用已保存的 Key", async () => {
    const { service } = setup()
    service.saveVendor(volc)
    const result = await service.testVendor({ ...volc, apiKey: undefined })
    expect(result.ok).toBe(true)
  })
})
