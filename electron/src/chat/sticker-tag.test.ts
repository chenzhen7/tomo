import { describe, expect, it } from "vitest"

import {
  StickerTagFilter,
  stripStickerTags,
  visibleStickerText,
} from "./sticker-tag"

describe("visibleStickerText", () => {
  it("隐藏末尾未完成的标记与标记前缀", () => {
    expect(visibleStickerText("好呀[")).toBe("好呀")
    expect(visibleStickerText("好呀[stic")).toBe("好呀")
    expect(visibleStickerText("好呀[sticker:开心")).toBe("好呀")
    expect(visibleStickerText("好呀[sticker:开心]")).toBe("好呀")
  })

  it("前缀判定为普通文字后放出来", () => {
    expect(visibleStickerText("价格[100]")).toBe("价格[100]")
    expect(visibleStickerText("数组[0]")).toBe("数组[0]")
    expect(visibleStickerText("看[这里")).toBe("看[这里")
  })

  it("完整标记无论在不在末尾都剥掉", () => {
    expect(visibleStickerText("前[sticker:开心]后")).toBe("前后")
    expect(stripStickerTags("[sticker:a][sticker:b]")).toBe("")
  })

  it("允许中文 ID", () => {
    expect(visibleStickerText("嗯[sticker:摸摸头]")).toBe("嗯")
  })
})

describe("StickerTagFilter", () => {
  it("逐字符喂入与整串 visibleStickerText 结果一致", () => {
    const samples = [
      "好呀[sticker:开心]继续聊",
      "价格[100]和数组[0]还有[sticker:摸摸头]",
      "先[a[stic",
      "普通文字[这里不是贴纸",
      "前[sticker:a][sticker:b]后",
    ]
    for (const sample of samples) {
      const filter = new StickerTagFilter()
      let out = ""
      for (const ch of sample) out += filter.push(ch)
      expect(out).toBe(visibleStickerText(sample))
    }
  })

  it("跨分片压住未完成前缀并在补齐后剥离", () => {
    const filter = new StickerTagFilter()
    expect(filter.push("好呀[st")).toBe("好呀")
    expect(filter.push("icker:开心")).toBe("")
    expect(filter.push("]吧")).toBe("吧")
  })
})
