import { describe, expect, it } from "vitest"

import { sheetCacheKey, sheetStateOf, type LoadedSheet } from "./pet-sheet"

/** 就绪态只看"非 null"，不关心里面装的是什么——造个最小替身即可 */
const SOME_SHEET = {} as LoadedSheet
const URL = "https://tomo-cdn.example/market/20260923/abc.png"

describe("sheetStateOf", () => {
  it("url 为 null = 没有图集，不是加载失败", () => {
    expect(sheetStateOf(null, null, null)).toBe("missing")
  })

  it("没有图集时，别处的报错不该粘上来", () => {
    expect(sheetStateOf(null, null, "宠物图集尺寸不合规：256×312")).toBe("missing")
  })

  it("url 有、两者皆空 = 加载中（不能与 missing 混谈，否则页面先闪一下「还没有宠物」）", () => {
    expect(sheetStateOf(URL, null, null)).toBe("loading")
  })

  it("有报错 = 坏图", () => {
    expect(sheetStateOf(URL, null, "宠物图集无法解码")).toBe("broken")
  })

  it("拿到图 = 就绪", () => {
    expect(sheetStateOf(URL, SOME_SHEET, null)).toBe("ready")
  })

  it("报错优先于就绪：换 url 的那一瞬可能还留着上一个的 sheet", () => {
    expect(sheetStateOf(URL, SOME_SHEET, "宠物图集无法解码")).toBe("broken")
  })
})

describe("sheetCacheKey", () => {
  it("同 url 同形状下，要 CORS 与不要 CORS 必须是两个键", () => {
    // 混在一个桶里，先加载的那次决定了后面还能不能读像素——宠物窗口会拿到被污染的位图
    expect(sheetCacheKey(URL, "sheet", true)).not.toBe(sheetCacheKey(URL, "sheet", false))
  })

  it("形状不同是两个键（整图与预览条解出来的几何不一样）", () => {
    expect(sheetCacheKey(URL, "sheet", false)).not.toBe(
      sheetCacheKey(URL, "preview", false),
    )
  })

  it("url 不同是两个键", () => {
    expect(sheetCacheKey(URL, "sheet", true)).not.toBe(
      sheetCacheKey(`${URL}?v=2`, "sheet", true),
    )
  })

  it("解码宽度不同是两个键（帧几何跟着缩放，与整图不是一份东西）", () => {
    expect(sheetCacheKey(URL, "sheet", true, 1536)).not.toBe(
      sheetCacheKey(URL, "sheet", true),
    )
  })

  it("同一组输入恒等——缓存命中全靠它", () => {
    expect(sheetCacheKey(URL, "preview", false)).toBe(sheetCacheKey(URL, "preview", false))
  })
})
