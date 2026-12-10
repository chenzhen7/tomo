import { describe, expect, it } from "vitest"

import { openDatabase } from "../database/db"
import { SettingsRepository } from "../database/repository/SettingsRepository"
import {
  TokenEstimator,
  calibrationKey,
  rawTextTokens,
  usableInputTokens,
} from "./TokenEstimator"

function setup() {
  const settings = new SettingsRepository(openDatabase(":memory:"))
  return { settings, estimator: new TokenEstimator(settings) }
}

describe("rawTextTokens", () => {
  it("CJK 按 1 字 1 token，拉丁按 4 字符 1 token", () => {
    expect(rawTextTokens("你好")).toBe(2)
    expect(rawTextTokens("abcd")).toBe(1)
    expect(rawTextTokens("")).toBe(0)
  })
})

describe("TokenEstimator", () => {
  it("消息每条加 4 token 开销", () => {
    const { estimator } = setup()
    // 4 个拉丁字符 = 1 + 4 开销
    expect(estimator.estimateMessages([{ role: "user", content: "abcd" }])).toBe(5)
    expect(
      estimator.estimateMessages([
        { role: "user", content: "abcd" },
        { role: "assistant", content: "abcd" },
      ]),
    ).toBe(10)
  })

  it("prompt 估算 = system + 消息", () => {
    const { estimator } = setup()
    const messages = [{ role: "user" as const, content: "abcd" }]
    expect(estimator.estimatePrompt("你好", messages)).toBe(2 + 5)
  })

  it("校准后按 provider/model 生效，且不影响别的模型", () => {
    const { estimator } = setup()
    const key = calibrationKey("p1", "m1")
    expect(estimator.factorOf(key)).toBe(1)

    estimator.calibrate(key, 100, 200)
    // EMA：1 * 0.75 + 2 * 0.25 = 1.25
    expect(estimator.factorOf(key)).toBe(1.25)
    expect(estimator.estimateText("abcd", key)).toBe(2)
    expect(estimator.estimateText("abcd", calibrationKey("p1", "m2"))).toBe(1)
  })

  it("校准系数夹在 0.5–2.0，异常 usage 不会把预算带沟里", () => {
    const { estimator } = setup()
    const key = calibrationKey("p1", "m1")
    estimator.calibrate(key, 1, 1000)
    for (let i = 0; i < 20; i++) estimator.calibrate(key, 1, 1000)
    expect(estimator.factorOf(key)).toBe(2)

    estimator.calibrate(key, 1000, 1)
    for (let i = 0; i < 20; i++) estimator.calibrate(key, 1000, 1)
    expect(estimator.factorOf(key)).toBe(0.5)
  })

  it("非法样本被忽略", () => {
    const { estimator } = setup()
    const key = calibrationKey("p1", "m1")
    estimator.calibrate(key, 0, 100)
    estimator.calibrate(key, 100, 0)
    expect(estimator.factorOf(key)).toBe(1)
  })
})

describe("usableInputTokens", () => {
  it("80% 窗口减去输出与安全垫", () => {
    // 10000*0.8=8000 - 2000 = 6000；垫 max(512, 300)=512 → 5488
    expect(usableInputTokens(10_000, 2_000)).toBe(5_488)
  })

  it("窗口放不下输出时返回 0", () => {
    expect(usableInputTokens(2_000, 2_000)).toBe(0)
  })

  it("安全垫至少 512", () => {
    // 4000*0.8=3200 - 2000 = 1200；垫 max(512,60)=512 → 688
    expect(usableInputTokens(4_000, 2_000)).toBe(688)
  })
})
