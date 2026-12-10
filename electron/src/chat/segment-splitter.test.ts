import { describe, expect, it } from "vitest"

import type { MessageSegment } from "../../../src/shared/chat"
import { MAX_TEXT_SEGMENTS, SegmentSplitter } from "./segment-splitter"

function build(
  chunks: string[],
  options: {
    multiBubble?: boolean
    voiceTags?: boolean
    pairedTags?: boolean
    acceptSticker?: (id: string, hasText: boolean) => boolean
    onStickerDropped?: (id: string) => void
  } = {},
) {
  const splitter = new SegmentSplitter({
    multiBubble: options.multiBubble ?? true,
    voiceTags: options.voiceTags ?? false,
    pairedTags: options.pairedTags ?? false,
    acceptSticker: options.acceptSticker ?? (() => true),
    ...(options.onStickerDropped
      ? { onStickerDropped: options.onStickerDropped }
      : {}),
  })
  const changed: MessageSegment[] = []
  for (const chunk of chunks) changed.push(...splitter.push(chunk).changed)
  const final = splitter.finish()
  changed.push(...final.changed)
  return { splitter, final, changed }
}

function texts(segments: MessageSegment[]): string[] {
  return segments.map((segment) =>
    segment.kind === "text" ? segment.text : `[sticker:${segment.sticker.id}]`,
  )
}

function textSegments(segments: MessageSegment[]): string[] {
  return segments
    .filter((segment) => segment.kind === "text")
    .map((segment) => segment.text)
}

describe("SegmentSplitter", () => {
  it("按句末标点切段；content 等于文本段拼接", () => {
    const { final } = build(["你好。世界！"])
    expect(textSegments(final.segments)).toEqual(["你好", "世界！"])
    expect(final.content).toBe("你好世界！")
  })

  it("气泡段末的句号去掉，省略号与波浪线不切段", () => {
    const { final } = build(["你好。“好。”真的吗？！等我……好呀~"])
    expect(textSegments(final.segments)).toEqual([
      "你好",
      "“好”",
      "真的吗？！",
      "等我……好呀~",
    ])
  })

  it("段首省略号不单独成段，跟本行正文一起", () => {
    const { final } = build([
      "……えっ\n\n（しばらく黙って、それから少しだけ目を逸らす）\n\n……そう言い間違い、にしては、ずいぶん大胆だね。……別に、嫌じゃないけど",
    ])
    expect(textSegments(final.segments)).toEqual([
      "……えっ\n\n",
      "（しばらく黙って、それから少しだけ目を逸らす）\n\n",
      "……そう言い間違い、にしては、ずいぶん大胆だね",
      "……別に、嫌じゃないけど",
    ])
  })

  it("只有句末标点的一截不单独成段", () => {
    const { final } = build(["？！\n真的吗？"])
    expect(textSegments(final.segments)).toEqual(["？！\n真的吗？"])
  })

  it("连续标点与收尾引号跟在一段里", () => {
    const { final } = build(["真的吗？！“好。”然后呢？"])
    expect(textSegments(final.segments)).toEqual([
      "真的吗？！",
      "“好”",
      "然后呢？",
    ])
  })

  it("换行也切；换行本身留在前一段", () => {
    const { final } = build(["第一行\n第二行"])
    expect(textSegments(final.segments)).toEqual(["第一行\n", "第二行"])
    expect(final.content).toBe("第一行\n第二行")
  })

  it("代码块内部的标点不切", () => {
    const code = "```js\nconst a = 1。\n```\n"
    const { final } = build(["看：\n" + code + "好了。"])
    expect(textSegments(final.segments)).toEqual(["看：\n", code, "好了"])
  })

  it("行内代码、URL、Markdown 链接内部的标点不切", () => {
    const inline = build(["这是 `a。b` 结束。下一句。"])
    expect(textSegments(inline.final.segments)).toEqual([
      "这是 `a。b` 结束",
      "下一句",
    ])

    const url = build(["看 https://example.com/a?x=1! 就好。"] )
    expect(textSegments(url.final.segments)).toEqual([
      "看 https://example.com/a?x=1! 就好",
    ])

    const link = build(["[文档](https://x.test/a。b)。好。"])
    expect(textSegments(link.final.segments)).toEqual([
      "[文档](https://x.test/a。b)",
      "好",
    ])
  })

  it("最多 5 条文本段，超出部分并入最后一条", () => {
    const { final } = build(["一。二。三。四。五。六。七。"])
    expect(textSegments(final.segments)).toHaveLength(MAX_TEXT_SEGMENTS)
    expect(textSegments(final.segments).at(-1)).toBe("五六七")
    expect(final.content).toBe("一二三四五六七")
  })

  it("贴纸段可以出现在任意位置", () => {
    const { final } = build(["你好[sticker:开心]再见。"])
    expect(texts(final.segments)).toEqual([
      "你好",
      "[sticker:开心]",
      "再见",
    ])
    expect(final.content).toBe("你好再见")
  })

  it("被门控拒绝的标记删掉，前后正文重新合并", () => {
    const dropped: string[] = []
    const { final } = build(["你好[sticker:开心]再见。"], {
      acceptSticker: () => false,
      onStickerDropped: (id) => dropped.push(id),
    })
    expect(texts(final.segments)).toEqual(["你好再见"])
    expect(dropped).toEqual(["开心"])
  })

  it("流式分片跨边界时不会漏字也不会重复", () => {
    const { final } = build(["你", "好。", "世", "界！", "再见"])
    expect(textSegments(final.segments)).toEqual([
      "你好",
      "世界！",
      "再见",
    ])
    expect(final.content).toBe("你好世界！再见")
  })

  it("半截贴纸标记先压住，结束时直接丢掉", () => {
    const { final } = build(["好呀", "[sticker:开心"])
    expect(texts(final.segments)).toEqual(["好呀"])
    expect(final.content).toBe("好呀")
  })

  it("纯贴纸没有文本段", () => {
    const { final } = build(["[sticker:开心]"])
    expect(texts(final.segments)).toEqual(["[sticker:开心]"])
    expect(final.content).toBe("")
  })

  it("关闭多气泡时合并成一条文本段，贴纸归末尾", () => {
    const { final } = build(["第一句。", "第二句！[sticker:开心]"], {
      multiBubble: false,
    })
    expect(texts(final.segments)).toEqual([
      "第一句。第二句！",
      "[sticker:开心]",
    ])
    expect(final.content).toBe("第一句。第二句！")
  })

  it("关闭多气泡时流式期间不产出段", () => {
    const splitter = new SegmentSplitter({
      multiBubble: false,
      acceptSticker: () => true,
    })
    expect(splitter.push("第一句。").changed).toEqual([])
    expect(splitter.finish().changed).toHaveLength(1)
  })
})

describe("SegmentSplitter 语音标记", () => {
  it("展示正文剥离标记，TTS 原文保留", () => {
    const { splitter, final } = build(
      ["[sad]第一句话呀。[gentle]第二句话呀。"],
      { voiceTags: true },
    )
    expect(textSegments(final.segments)).toEqual(["第一句话呀", "第二句话呀"])
    expect(final.content).toBe("第一句话呀第二句话呀")
    const textSegmentsOnly = final.segments.filter(
      (segment) => segment.kind === "text",
    )
    expect(
      textSegmentsOnly.map((segment) => splitter.ttsTextOf(segment.id)),
    ).toEqual(["[sad]第一句话呀", "[gentle]第二句话呀"])
  })

  it("标记里的标点不触发切分", () => {
    const { final } = build(["[sad!]你好。"], { voiceTags: true })
    expect(textSegments(final.segments)).toEqual(["你好"])
  })

  it("代码、行内代码、URL、链接与纯数字括号原样保留", () => {
    const { final } = build(
      [
        "看 `[sad]` 与 [文档](https://x.test/a)。\n",
        "```ts\nconst a = [sad]\n```\n",
        "[1] 这不算标记。",
      ],
      { voiceTags: true },
    )
    expect(final.content).toContain("`[sad]`")
    expect(final.content).toContain("[文档](https://x.test/a)")
    expect(final.content).toContain("const a = [sad]")
    expect(final.content).toContain("[1] 这不算标记")
  })

  it("流式分片跨标记边界时先压住，补齐后再剥离", () => {
    const splitter = new SegmentSplitter({
      multiBubble: true,
      voiceTags: true,
      acceptSticker: () => true,
    })
    expect(splitter.push("你好 [sa").changed).toEqual([])
    const update = splitter.push("d]呀。")
    expect(
      textSegments([...update.changed, ...splitter.finish().changed]),
    ).toEqual(["你好 呀"])
  })

  it("没开启语音解析时方括号保持原样", () => {
    const { final } = build(["[sad]你好。"])
    expect(textSegments(final.segments)).toEqual(["[sad]你好"])
  })

  it("开头的空白不进气泡，也不进 TTS 原文", () => {
    const { splitter, final } = build(["\n\n[sad]你好呀。\n"], {
      voiceTags: true,
    })
    expect(textSegments(final.segments)).toEqual(["你好呀"])
    const only = final.segments.filter((segment) => segment.kind === "text")
    expect(only.map((segment) => splitter.ttsTextOf(segment.id))).toEqual([
      "[sad]你好呀",
    ])
  })

  it("单气泡同样去掉开头的空白", () => {
    const { splitter, final } = build(["\n  你好呀。\n"], {
      multiBubble: false,
    })
    const only = final.segments.filter((segment) => segment.kind === "text")
    expect(only).toHaveLength(1)
    expect(only[0]).toMatchObject({ text: "你好呀。\n" })
    expect(splitter.ttsTextOf(only[0].id)).toBe("你好呀。\n")
  })

  it("drama-3 成对标签展示剥离，TTS 原文保留", () => {
    const { splitter, final } = build(
      ["这<emphasis>真的</emphasis>很重要。<whisper>别声张</whisper>呀。"],
      { voiceTags: true, pairedTags: true },
    )
    expect(textSegments(final.segments)).toEqual([
      "这真的很重要",
      "别声张呀",
    ])
    const textSegmentsOnly = final.segments.filter(
      (segment) => segment.kind === "text",
    )
    expect(
      textSegmentsOnly.map((segment) => splitter.ttsTextOf(segment.id)),
    ).toEqual([
      "这<emphasis>真的</emphasis>很重要",
      "<whisper>别声张</whisper>呀",
    ])
  })
})
