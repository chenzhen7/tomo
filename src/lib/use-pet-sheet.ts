import * as React from "react"

import {
  acquirePetAvatar,
  acquirePetSheet,
  sheetCacheKey,
  type LoadedSheet,
  type LoadPetSheetOptions,
  type SheetKind,
} from "./pet-sheet"

/** 图集加载结果：成功给 sheet，失败给**人话原因**（几何不合规的那句文案来自 shared/pet.ts） */
export interface PetSheetState {
  sheet: LoadedSheet | null
  error: string | null
}

/**
 * 加载图集并暴露失败原因。
 *
 * 为什么需要这个 hook：**几何的唯一裁判是渲染进程**（导入侧不校验，主进程也不解码图片），
 * 所以「这张图集能不能用、为什么不能用」只有这里知道。角色卡片要知道它才能改文案，
 * 宠物栏要知道它才能把 `sheetGeometryError` 那句人话显示给用户。
 *
 * 状态里带上「缓存键」：换 url（换身体后 URL 带内容指纹）、换形状（整图 ↔ 预览条）
 * 或换像素访问模式都自然回到"加载中"，不必在 effect 里同步 setState 重置——那是 react
 * 规则禁止的写法。
 *
 * `kind` 默认整图。市场列表那条第一列预览条要显式传 `"preview"`。
 * `pixelAccess` 必须与**同一页面里其他加载同一张图的调用方**保持一致，否则缓存键不同，
 * 同一张图集会被下载、解码两次。
 */
export function usePetSheet(
  url: string | null,
  kind: SheetKind = "sheet",
  opts: LoadPetSheetOptions = {},
): PetSheetState {
  const [loaded, setLoaded] = React.useState<{ key: string; sheet: LoadedSheet } | null>(null)
  const [failed, setFailed] = React.useState<{ key: string; message: string } | null>(null)
  const pixelAccess = opts.pixelAccess === true
  const decodeWidth = opts.decodeWidth
  const key =
    url === null ? null : sheetCacheKey(url, kind, pixelAccess, decodeWidth)

  React.useEffect(() => {
    // 没有身体（url 为 null）不是"加载失败"，是"没有可加载的东西"——不发请求、不报错
    if (url === null) return
    let cancelled = false
    const cacheKey = sheetCacheKey(url, kind, pixelAccess, decodeWidth)
    const handle = acquirePetSheet(url, kind, { pixelAccess, decodeWidth })
    void handle.promise
      .then((sheet) => {
        if (!cancelled) setLoaded({ key: cacheKey, sheet })
      })
      .catch((err: unknown) => {
        if (cancelled) return
        const message = err instanceof Error ? err.message : String(err)
        // 坏图集必须可见：调用方据此渲染坏图状态，控制台留一份便于定位
        console.error(`[tomo] 宠物图集加载失败: ${url}`, err)
        setFailed({ key: cacheKey, message })
      })
    return () => {
      cancelled = true
      handle.release()
    }
  }, [url, kind, pixelAccess, decodeWidth])

  return {
    sheet: key !== null && loaded?.key === key ? loaded.sheet : null,
    error: key !== null && failed?.key === key ? failed.message : null,
  }
}

/**
 * 头像缩略图（idle 首帧，已按显示尺寸缩放）。
 *
 * 侧边栏这种「一屏十几行、每行 32px」的场景不能走 `usePetSheet`：那会把每张
 * 25.9MP 的整图解进内存（各约 100MB）。`loadPetAvatar` 只留小位图并自己缓存。
 * `url` 为 null 时不发请求；失败原因与整图加载一样暴露给调用方。
 */
export function usePetAvatar(url: string | null): {
  bitmap: ImageBitmap | null
  error: string | null
} {
  const [loaded, setLoaded] = React.useState<{
    url: string
    bitmap: ImageBitmap
  } | null>(null)
  const [failed, setFailed] = React.useState<{
    url: string
    message: string
  } | null>(null)

  React.useEffect(() => {
    if (url === null) return
    let cancelled = false
    const handle = acquirePetAvatar(url)
    void handle.promise
      .then((bitmap) => {
        if (!cancelled) setLoaded({ url, bitmap })
      })
      .catch((err: unknown) => {
        if (cancelled) return
        const message = err instanceof Error ? err.message : String(err)
        console.error(`[tomo] 宠物头像加载失败: ${url}`, err)
        setFailed({ url, message })
      })
    return () => {
      cancelled = true
      handle.release()
    }
  }, [url])

  return {
    bitmap: url !== null && loaded?.url === url ? loaded.bitmap : null,
    error: url !== null && failed?.url === url ? failed.message : null,
  }
}
