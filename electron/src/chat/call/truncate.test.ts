import { describe, expect, it } from "vitest"

import type { MessageData } from "../../../../src/shared/chat"
import { truncateToPlayed } from "./truncate"

const doc: MessageData = {
  content: "第一句第二句第三句",
  segments: [
    { id: "s1", kind: "text", text: "第一句" },
    { id: "s2", kind: "text", text: "第二句" },
    { id: "s3", kind: "text", text: "第三句" },
  ],
}

describe("truncateToPlayed", () => {
  it("全部播完时保留全文", () => {
    const out = truncateToPlayed(doc, {
      playedSegments: ["s1", "s2", "s3"],
    })
    expect(out.content).toBe("第一句第二句第三句")
    expect(out.segments).toHaveLength(3)
  })

  it("正在播的段按比例截断，后面的段丢弃", () => {
    const out = truncateToPlayed(doc, {
      playedSegments: ["s1"],
      current: { segmentId: "s2", playedMs: 1000, durationMs: 2000 },
    })
    expect(out.content).toBe("第一句第")
    expect(out.segments.map((segment) => segment.id)).toEqual(["s1", "s2"])
  })

  it("一句都没听到返回空", () => {
    const out = truncateToPlayed(doc, { playedSegments: [] })
    expect(out.content).toBe("")
    expect(out.segments).toEqual([])
  })

  it("没分段的旧消息按 content 作为唯一一段处理", () => {
    const out = truncateToPlayed(
      { content: "只有一句" },
      { playedSegments: ["content"] },
    )
    expect(out.content).toBe("只有一句")
  })
})
