import { describe, expect, it } from "vitest"

import { stripStickerTags, visibleStickerText } from "./sticker-tag"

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
