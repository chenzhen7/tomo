import { afterEach, describe, expect, it, vi } from "vitest"

import {
  acquirePetSheet,
  sheetCacheKey,
  sheetStateOf,
  type LoadedSheet,
} from "./pet-sheet"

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

describe("acquirePetSheet LRU 缓存与引用计数", () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  function stubScaledDecode(width: number, height: number) {
    const bitmaps: Array<{ width: number; height: number; close: ReturnType<typeof vi.fn> }> = []
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        status: 200,
        blob: async () => new Blob([]),
      })),
    )
    vi.stubGlobal(
      "createImageBitmap",
      vi.fn(async () => {
        const bitmap = { width, height, close: vi.fn() }
        bitmaps.push(bitmap)
        return bitmap
      }),
    )
    return bitmaps
  }

  it("超出字节预算时淘汰引用归零的 LRU 条目并调用 close()", async () => {
    // 3072 × 3744 × 4 ≈ 46 MB / 张；4 张 ≈ 184 MB > 160 MB 预算
    const bitmaps = stubScaledDecode(3072, 3744)
    const h1 = acquirePetSheet("tomo-res://char/1/a.webp", "sheet", {
      pixelAccess: true,
      decodeWidth: 3072,
    })
    const h2 = acquirePetSheet("tomo-res://char/1/b.webp", "sheet", {
      pixelAccess: true,
      decodeWidth: 3072,
    })
    const h3 = acquirePetSheet("tomo-res://char/1/c.webp", "sheet", {
      pixelAccess: true,
      decodeWidth: 3072,
    })
    await Promise.all([h1.promise, h2.promise, h3.promise])
    // 释放 h1 与 h2，保持 h3 仍在引用；再拉第 4 张时应优先淘汰最早未引用的 h1
    h1.release()
    h2.release()
    // 再次借用并释放 h1 → h1 变 MRU，淘汰目标转为 h2
    const h1Again = acquirePetSheet("tomo-res://char/1/a.webp", "sheet", {
      pixelAccess: true,
      decodeWidth: 3072,
    })
    await h1Again.promise
    h1Again.release()

    const h4 = acquirePetSheet("tomo-res://char/1/d.webp", "sheet", {
      pixelAccess: true,
      decodeWidth: 3072,
    })
    await h4.promise

    expect(bitmaps[1].close).toHaveBeenCalledTimes(1)
    expect(bitmaps[0].close).not.toHaveBeenCalled()
    expect(bitmaps[2].close).not.toHaveBeenCalled()

    h3.release()
    h4.release()
  })

  it("纯显示复用 CORS 条目时，release 正确递减被复用条目的引用计数", async () => {
    const bitmaps = stubScaledDecode(3072, 3744)
    const cors = acquirePetSheet("tomo-res://char/2/shared.webp", "sheet", {
      pixelAccess: true,
      decodeWidth: 3072,
    })
    const plain = acquirePetSheet("tomo-res://char/2/shared.webp", "sheet", {
      pixelAccess: false,
      decodeWidth: 3072,
    })
    expect(await plain.promise).toBe(await cors.promise)
    expect(bitmaps).toHaveLength(1)

    cors.release()
    // plain 仍持有引用：新加载 4 张也不该淘汰被 plain 钉住的条目
    const others = [1, 2, 3, 4].map((i) =>
      acquirePetSheet(`tomo-res://char/2/o${i}.webp`, "sheet", {
        pixelAccess: true,
        decodeWidth: 3072,
      }),
    )
    await Promise.all(others.map((o) => o.promise))
    expect(bitmaps[0].close).not.toHaveBeenCalled()

    // plain 释放后引用归零，立即被预算回收
    plain.release()
    expect(bitmaps[0].close).toHaveBeenCalledTimes(1)

    for (const o of others) o.release()
  })
})
