import { describe, expect, it } from "vitest"

import type { MessageSegment } from "../../../../src/shared/chat"
import { RunVoiceState } from "./RunVoiceState"
import type { VoiceRound } from "./types"

const ROUND: VoiceRound = {
  entryId: "entry-1",
  voiceId: "voice-1",
  model: "s3-pro",
}

function text(id: string, body = "第一句话呀。"): MessageSegment {
  return { id, kind: "text", text: body }
}

describe("RunVoiceState", () => {
  it("本轮没有语音配置时一律不入队", () => {
    const state = new RunVoiceState(null, true)
    expect(state.claim([text("a")], true, false)).toEqual([])
    expect(state.pending.size).toBe(0)
  })

  it("单气泡模式每轮只发一条，失败不补位", () => {
    const state = new RunVoiceState(ROUND, false)
    expect(state.claim([text("a"), text("b")], true, false)).toHaveLength(1)
    expect(state.claim([text("a"), text("b")], true, false)).toHaveLength(0)
  })

  it("多气泡最多六条，之后不再入队", () => {
    const state = new RunVoiceState(ROUND, true)
    const segments = ["a", "b", "c", "d", "e", "f", "g"].map((id) => text(id))
    const claimed = state.claim(segments, true, false)
    expect(claimed.map((segment) => segment.id)).toEqual([
      "a",
      "b",
      "c",
      "d",
      "e",
      "f",
    ])
    expect(state.claim(segments, true, false)).toHaveLength(0)
  })

  it("跳过贴纸、不合格文本与已入队的段", () => {
    const state = new RunVoiceState(ROUND, true)
    const sticker: MessageSegment = {
      id: "sticker",
      kind: "sticker",
      sticker: { id: "s1" },
    }
    const segments = [sticker, text("short", "嗯。"), text("ok")]
    expect(state.claim(segments, true, false).map((s) => s.id)).toEqual(["ok"])
    expect(state.claim(segments, true, false)).toEqual([])
  })

  it("可继续合并的末段留到 final 再入队", () => {
    const state = new RunVoiceState(ROUND, true)
    const segments = [text("a"), text("b")]
    expect(state.claim(segments, false, true).map((s) => s.id)).toEqual(["a"])
    expect(state.claim(segments, true, true).map((s) => s.id)).toEqual(["b"])
  })

  it("settle 只撤一次占位，失败提示每轮只发一次", () => {
    const state = new RunVoiceState(ROUND, true)
    state.claim([text("a")], true, false)
    expect(state.settle("a")).toBe(true)
    expect(state.settle("a")).toBe(false)

    expect(state.claimErrorNotice()).toBe(true)
    expect(state.claimErrorNotice()).toBe(false)
  })
})
