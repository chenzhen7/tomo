import { describe, expect, it } from "vitest"

import {
  isMessageData,
  isMessageSummary,
  isMessageVoice,
  isSessionMeta,
  isValidStickerId,
  segmentsOf,
  STICKER_MAX_ID_LENGTH,
  stickerIdError,
  messagePromptText,
  type MessageData,
} from "./chat"

describe("贴纸语义 ID", () => {
  it("新 ID 接受中文与上限内的长度", () => {
    expect(stickerIdError("开心")).toBeNull()
    expect(stickerIdError("happy_1")).toBeNull()
    expect(stickerIdError("a".repeat(STICKER_MAX_ID_LENGTH))).toBeNull()
    // emoji 按 Unicode 字符计数：32 个 emoji 仍在 32 字符上限内
    expect(stickerIdError("😀".repeat(STICKER_MAX_ID_LENGTH))).toBeNull()
  })

  it("新 ID 拒绝空、空白、保留字符与超长", () => {
    expect(stickerIdError("")).toBe("名字不能为空")
    expect(stickerIdError("开 心")).toBe("名字不能包含空白")
    expect(stickerIdError("a]b")).toBe("名字不能包含 ] / \\")
    expect(stickerIdError("a/b")).toBe("名字不能包含 ] / \\")
    expect(stickerIdError("a\\b")).toBe("名字不能包含 ] / \\")
    expect(stickerIdError("a".repeat(STICKER_MAX_ID_LENGTH + 1))).toContain(
      "32",
    )
  })

  it("存量引用只校验形状，不套用新 ID 的长度上限", () => {
    expect(isValidStickerId("a".repeat(STICKER_MAX_ID_LENGTH + 1))).toBe(true)
    expect(isValidStickerId("开 心")).toBe(false)
    expect(isValidStickerId("a]b")).toBe(false)
    expect(isValidStickerId("")).toBe(false)
    expect(isValidStickerId(42)).toBe(false)
  })
})

function doc(overrides: Partial<MessageData> = {}): MessageData {
  return { content: "", ...overrides }
}

describe("segmentsOf", () => {
  it("有 segments 时原样返回", () => {
    const segments = [{ id: "s1", kind: "text" as const, text: "你好" }]
    expect(segmentsOf(doc({ segments, content: "你好" }))).toBe(segments)
  })

  it("没有 segments 时按 content 造一条文本段", () => {
    expect(segmentsOf(doc({ content: "旧消息" }))).toEqual([
      { id: "content", kind: "text", text: "旧消息" },
    ])
  })

  it("空正文且没有 segments 时返回空数组", () => {
    expect(segmentsOf(doc())).toEqual([])
  })
})

describe("messagePromptText", () => {
  it("贴纸段按位置还原成单独一行的标记", () => {
    expect(
      messagePromptText(
        doc({
          content: "你好再见。",
          segments: [
            { id: "s1", kind: "text", text: "你好" },
            { id: "s2", kind: "sticker", sticker: { id: "开心" } },
            { id: "s3", kind: "text", text: "再见。" },
          ],
        }),
      ),
    ).toBe("你好\n[sticker:开心]\n再见。")
  })

  it("纯贴纸消息留下标记，不会被空正文吃掉", () => {
    expect(
      messagePromptText(
        doc({
          segments: [{ id: "s1", kind: "sticker", sticker: { id: "摸摸头" } }],
        }),
      ),
    ).toBe("[sticker:摸摸头]")
  })
})

describe("isMessageData", () => {
  it("接受单分支文档", () => {
    expect(isMessageData({ content: "你好" })).toBe(true)
    expect(
      isMessageData({
        content: "你好",
        segments: [{ id: "s1", kind: "text", text: "你好" }],
        summary: { text: "摘要", model: "p/m", updatedAt: "2026-12-02T00:00:00Z" },
      }),
    ).toBe(true)
  })

  it("拒绝旧的多候选文档", () => {
    expect(
      isMessageData({
        activeVariantId: "v1",
        variants: [{ id: "v1", content: "你好", createdAt: "", status: "complete" }],
      }),
    ).toBe(false)
  })

  it("语音时长可选：旧数据没有 durationMs 仍可读，非法值拒绝", () => {
    const file = "1/2/3/a.mp3"
    expect(isMessageVoice({ file })).toBe(true)
    expect(isMessageVoice({ file, durationMs: 1200 })).toBe(true)
    expect(isMessageVoice({ file, durationMs: 0 })).toBe(true)
    expect(isMessageVoice({ file, durationMs: -1 })).toBe(false)
    expect(isMessageVoice({ file, durationMs: Number.NaN })).toBe(false)
    expect(isMessageVoice({ file, durationMs: "1200" })).toBe(false)
    expect(
      isMessageData(
        doc({
          segments: [
            { id: "s1", kind: "text", text: "你好", voice: { file, durationMs: 800 } },
          ],
        }),
      ),
    ).toBe(true)
  })

  it("形状坏的 segment 直接拒绝", () => {
    expect(
      isMessageData(
        doc({
          segments: [{ id: "", kind: "text", text: "你好" }],
        }),
      ),
    ).toBe(false)
    expect(
      isMessageData(
        doc({
          segments: [{ id: "s1", kind: "sticker", sticker: { id: "a b" } }],
        }),
      ),
    ).toBe(false)
  })

  it("通话消息只接受 channel = call", () => {
    expect(isMessageData({ content: "你好", channel: "call" })).toBe(true)
    expect(isMessageData({ content: "你好", channel: "phone" })).toBe(false)
  })
})

describe("isMessageSummary", () => {
  it("接受 text/model/updatedAt", () => {
    expect(
      isMessageSummary({
        text: "摘要",
        model: "provider/model",
        updatedAt: "2026-12-02T00:00:00Z",
      }),
    ).toBe(true)
  })

  it("拒绝缺字段的摘要", () => {
    expect(isMessageSummary({ text: "摘要" })).toBe(false)
    expect(isMessageSummary({ text: "", model: "", updatedAt: 1 })).toBe(false)
  })
})

describe("isSessionMeta", () => {
  it("接受空 meta 与 summaryError", () => {
    expect(isSessionMeta({})).toBe(true)
    expect(isSessionMeta({ summaryError: "模型未配置" })).toBe(true)
  })

  it("拒绝旧版会话级摘要", () => {
    expect(isSessionMeta({ summary: { text: "旧摘要" } })).toBe(false)
  })
})
