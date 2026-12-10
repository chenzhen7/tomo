import { describe, expect, it } from "vitest"

import { CALL_VAD_END_MS } from "@/shared/call"

import { callChunksFor, VoiceActivityDetector } from "./call-audio"

/** 按 100ms 块喂阈值上/下的能量，返回每个块的判定 */
function feed(vad: VoiceActivityDetector, values: number[]) {
  return values.map((value) => vad.feed(value))
}

describe("VoiceActivityDetector", () => {
  it("持续出声满 400ms 才判开始", () => {
    const vad = new VoiceActivityDetector()
    expect(vad.feed(0.08).speakStarted).toBe(false)
    expect(vad.feed(0.08).speakStarted).toBe(false)
    expect(vad.feed(0.08).speakStarted).toBe(false)
    expect(vad.feed(0.08).speakStarted).toBe(true)
  })

  it("短促响声会重新计数，不会判开口", () => {
    const vad = new VoiceActivityDetector()
    const decisions = feed(vad, [0.08, 0.08, 0.001, 0.08, 0.08, 0.001])
    expect(decisions.every((decision) => !decision.speakStarted)).toBe(true)
    expect(vad.isSpeaking).toBe(false)
  })

  it("静音满 CALL_VAD_END_MS 才判说完", () => {
    const vad = new VoiceActivityDetector()
    feed(vad, [0.08, 0.08, 0.08, 0.08])
    const notYet = feed(
      vad,
      Array(callChunksFor(CALL_VAD_END_MS) - 1).fill(0.001),
    )
    expect(notYet.some((decision) => decision.speakEnded)).toBe(false)
    const ended = feed(vad, [0.001])
    expect(ended.some((decision) => decision.speakEnded)).toBe(true)
  })

  it("底噪不会触发开口", () => {
    const vad = new VoiceActivityDetector()
    // 0.015 在 0.02 的能量地板以下：呼吸、风扇这类环境声不能判成说话
    const decisions = feed(vad, [...Array(25).fill(0.002), ...Array(25).fill(0.015)])
    expect(decisions.every((decision) => !decision.speakStarted)).toBe(true)
    expect(vad.isSpeaking).toBe(false)
  })

  it("reset 后回到未开口状态", () => {
    const vad = new VoiceActivityDetector()
    feed(vad, [0.08, 0.08, 0.08, 0.08])
    expect(vad.isSpeaking).toBe(true)
    vad.reset()
    expect(vad.isSpeaking).toBe(false)
  })
})
