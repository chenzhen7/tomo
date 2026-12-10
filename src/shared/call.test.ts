import { describe, expect, it } from "vitest"

import {
  ASR_VENDOR_IDS,
  ASR_VENDOR_PRESETS,
  CALL_VAD_END_MS,
  CALL_VAD_ONSET_MS,
  isAsrVendorId,
  isSaveAsrVendorInput,
} from "./call"

describe("ASR 厂商预设", () => {
  it("每个厂商都有 wss 端点与至少一个模型", () => {
    for (const vendor of ASR_VENDOR_IDS) {
      const preset = ASR_VENDOR_PRESETS[vendor]
      expect(preset.endpoint.startsWith("wss://")).toBe(true)
      expect(preset.models.length).toBeGreaterThan(0)
      expect(preset.models.map((model) => model.id)).toContain(
        preset.defaultModel,
      )
    }
  })

  it("isAsrVendorId 只认已列出的厂商", () => {
    expect(isAsrVendorId("volcengine")).toBe(true)
    expect(isAsrVendorId("dashscope")).toBe(true)
    expect(isAsrVendorId("whisper")).toBe(false)
    expect(isAsrVendorId(null)).toBe(false)
  })
})

describe("isSaveAsrVendorInput", () => {
  it("接受省略或三态 apiKey", () => {
    const base = { vendor: "volcengine", model: "m" }
    expect(isSaveAsrVendorInput(base)).toBe(true)
    expect(isSaveAsrVendorInput({ ...base, apiKey: undefined })).toBe(true)
    expect(isSaveAsrVendorInput({ ...base, apiKey: null })).toBe(true)
    expect(isSaveAsrVendorInput({ ...base, apiKey: "k" })).toBe(true)
    expect(isSaveAsrVendorInput({ ...base, label: "主识别" })).toBe(true)
    expect(
      isSaveAsrVendorInput({ ...base, previousVendor: "dashscope" }),
    ).toBe(true)
    expect(
      isSaveAsrVendorInput({ ...base, endpoint: "wss://example.com/asr" }),
    ).toBe(true)
  })

  it("拒绝未知厂商、非字符串字段", () => {
    expect(isSaveAsrVendorInput({ vendor: "whisper", model: "m" })).toBe(false)
    expect(isSaveAsrVendorInput({ vendor: "dashscope", model: 1 })).toBe(false)
    expect(
      isSaveAsrVendorInput({ vendor: "dashscope", model: "m", label: 1 }),
    ).toBe(false)
    expect(
      isSaveAsrVendorInput({
        vendor: "dashscope",
        model: "m",
        previousVendor: "whisper",
      }),
    ).toBe(false)
    expect(
      isSaveAsrVendorInput({ vendor: "dashscope", model: "m", apiKey: 1 }),
    ).toBe(false)
  })
})

describe("通话 VAD 常量", () => {
  it("起说阈值短于说完阈值，且都是正数", () => {
    expect(CALL_VAD_ONSET_MS).toBeGreaterThan(0)
    expect(CALL_VAD_END_MS).toBeGreaterThan(0)
    expect(CALL_VAD_END_MS).toBeGreaterThan(CALL_VAD_ONSET_MS)
  })
})
