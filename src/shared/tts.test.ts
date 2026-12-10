import { describe, expect, it } from "vitest"

import {
  DEFAULT_VOICE_FREQUENCY_PERCENT,
  TTS_VENDOR_IDS,
  TTS_VENDOR_PRESETS,
  estimateVoiceSeconds,
  formatVoiceDuration,
  isCharacterVoice,
  isDramaTtsModel,
  isTtsEntry,
  isTtsVendorId,
  isVoiceFrequencyPercent,
  transcriptKeysFrom,
  voiceBubbleWidth,
  voiceClipsFrom,
  voiceContinuationIndexes,
  voiceKey,
  voiceTextEligibility,
} from "./tts"

describe("语音厂商与条目", () => {
  it("两家预设齐全，默认地址与模型非空", () => {
    expect(TTS_VENDOR_IDS).toEqual(["fish", "elevenlabs"])
    for (const id of TTS_VENDOR_IDS) {
      const preset = TTS_VENDOR_PRESETS[id]
      expect(preset.label.length).toBeGreaterThan(0)
      expect(preset.baseURL).toMatch(/^https?:\/\//)
      expect(preset.defaultModel.length).toBeGreaterThan(0)
      expect(preset.models.length).toBeGreaterThan(0)
    }
    expect(TTS_VENDOR_PRESETS.fish.defaultModel).toBe("s3-pro-free")
    expect(TTS_VENDOR_PRESETS.fish.models).toContain("drama-3")
    expect(TTS_VENDOR_PRESETS.elevenlabs.defaultModel).toBe("eleven_v4")
    expect(isDramaTtsModel(" drama-3 ")).toBe(true)
    expect(isDramaTtsModel("s3-pro")).toBe(false)
  })

  it("vendor / 条目 / 角色音色 / 频率的 guard", () => {
    expect(isTtsVendorId("fish")).toBe(true)
    expect(isTtsVendorId("azure")).toBe(false)
    expect(isTtsVendorId("minimax")).toBe(false)
    expect(isVoiceFrequencyPercent(0)).toBe(true)
    expect(isVoiceFrequencyPercent(100)).toBe(true)
    expect(isVoiceFrequencyPercent(101)).toBe(false)
    expect(isVoiceFrequencyPercent(30.5)).toBe(false)
    expect(isVoiceFrequencyPercent("off")).toBe(false)
    expect(
      isTtsEntry({
        id: "t1",
        vendor: "fish",
        label: "Fish Audio",
        model: "s3-pro",
        baseURL: "https://api.fish.audio",
      }),
    ).toBe(true)
    expect(
      isTtsEntry({
        id: "t1",
        vendor: "fish",
        label: "",
        model: "s3-pro-free",
        baseURL: "x",
      }),
    ).toBe(false)
    expect(isCharacterVoice({ entryId: "t1", voiceId: "voice-1" })).toBe(true)
    expect(isCharacterVoice({ entryId: "t1", voiceId: "" })).toBe(false)
  })

  it("频率缺省为 30%", () => {
    expect(DEFAULT_VOICE_FREQUENCY_PERCENT).toBe(30)
  })
})

describe("合格段判定", () => {
  it("正常中文句子合格", () => {
    expect(voiceTextEligibility("今天天气不错，我们出去走走吧。")).toEqual({
      ok: true,
    })
  })

  it("过短：少于 4 个可读字符", () => {
    expect(voiceTextEligibility("好")).toEqual({
      ok: false,
      reason: "too_short",
    })
    expect(voiceTextEligibility("你好呀")).toEqual({
      ok: false,
      reason: "too_short",
    })
    expect(voiceTextEligibility("你好呀呀")).toEqual({ ok: true })
    expect(voiceTextEligibility("纯表情 😊😊😊")).toEqual({
      ok: false,
      reason: "too_short",
    })
    expect(voiceTextEligibility("   ")).toEqual({
      ok: false,
      reason: "too_short",
    })
  })

  it("过长：超过 75 个非空白字符", () => {
    expect(voiceTextEligibility("字".repeat(75))).toEqual({ ok: true })
    expect(voiceTextEligibility("字".repeat(76))).toEqual({
      ok: false,
      reason: "too_long",
    })
  })

  it("代码、URL、Markdown 链接保持文字", () => {
    expect(voiceTextEligibility("看这段 `inline code` 吧")).toEqual({
      ok: false,
      reason: "code",
    })
    expect(voiceTextEligibility("```ts\nconst a = 1\n```")).toEqual({
      ok: false,
      reason: "code",
    })
    expect(voiceTextEligibility("打开 https://example.com 看看")).toEqual({
      ok: false,
      reason: "url",
    })
    expect(voiceTextEligibility("去 www.example.com 看看")).toEqual({
      ok: false,
      reason: "url",
    })
    expect(voiceTextEligibility("看这个[链接](https://example.com)")).toEqual({
      ok: false,
      reason: "markdown_link",
    })
  })
})

describe("气泡纯函数", () => {
  it("时长格式与宽度随时长增长，且有上下限", () => {
    expect(formatVoiceDuration(0)).toBe("1″")
    expect(formatVoiceDuration(3.4)).toBe("3″")
    expect(voiceBubbleWidth(1)).toBe(96)
    expect(voiceBubbleWidth(8)).toBeGreaterThan(voiceBubbleWidth(3))
    expect(voiceBubbleWidth(60)).toBe(240)
  })

  it("估算秒数至少 1 秒", () => {
    expect(estimateVoiceSeconds("")).toBe(1)
    expect(estimateVoiceSeconds("一二三四五六七八九十")).toBe(2)
  })
})

describe("转文字 key", () => {
  const messages = [
    {
      id: 1,
      segments: [
        { id: "a", kind: "text", voice: { url: "u" } },
        { id: "b", kind: "text" },
      ],
    },
    {
      id: 2,
      segments: [
        { id: "c", kind: "text", voice: { url: "u" } },
        { id: "d", kind: "sticker" },
        { id: "e", kind: "text", voice: { url: "u" } },
      ],
    },
  ]

  it("从点击处开始包含当前及其下方所有语音，跳过上方与无语音段", () => {
    expect(transcriptKeysFrom(messages, 2, "c")).toEqual([
      voiceKey(2, "c"),
      voiceKey(2, "e"),
    ])
    expect(transcriptKeysFrom(messages, 1, "a")).toEqual([
      voiceKey(1, "a"),
      voiceKey(2, "c"),
      voiceKey(2, "e"),
    ])
  })

  it("找不到点击位置时返回空", () => {
    expect(transcriptKeysFrom(messages, 9, "x")).toEqual([])
  })
})

describe("连播队列", () => {
  const segments = [
    { id: "a", kind: "text", voice: { url: "u-a" } },
    { id: "b", kind: "text" },
    { id: "c", kind: "sticker" },
    { id: "d", kind: "text", voice: { url: "u-d" } },
    { id: "e", kind: "text", voice: { url: "u-e" } },
  ]

  it("只收本消息的语音段，按段顺序给 key 与 url", () => {
    expect(voiceClipsFrom(7, segments)).toEqual([
      { key: voiceKey(7, "a"), url: "u-a" },
      { key: voiceKey(7, "d"), url: "u-d" },
      { key: voiceKey(7, "e"), url: "u-e" },
    ])
  })

  it("只接起点之后、点播瞬间未播过的语音，并在此刻定格", () => {
    const clips = voiceClipsFrom(7, segments)
    const played = new Set<string>([clips[1].key])
    expect(clips).toHaveLength(3)
    const isPlayed = (key: string) => played.has(key)
    expect(voiceContinuationIndexes(clips, isPlayed, 0)).toEqual([2])
    expect(voiceContinuationIndexes(clips, isPlayed, 1)).toEqual([2])
    expect(voiceContinuationIndexes(clips, isPlayed, 2)).toEqual([])
  })

  it("候选在点播时定格：播放中写入的已播标记不回补", () => {
    const clips = voiceClipsFrom(7, segments)
    const played = new Set<string>([clips[1].key])
    const continuation = voiceContinuationIndexes(
      clips,
      (key) => played.has(key),
      0,
    )
    played.add(clips[2].key)
    expect(continuation).toEqual([2])
  })
})
