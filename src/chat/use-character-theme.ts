import * as React from "react"

import {
  DEFAULT_CHARACTER_THEME,
  characterThemeVars,
  sampleCharacterTheme,
  type CharacterTheme,
} from "./character-theme"

/**
 * 采样画布只有 128×128，直接按 128px 解码并在采样后立即 close()：
 * 不进 `pet-sheet` 缓存，避免为了 16 字节主题色永久钉住 11.5 MB 位图。
 */
const SAMPLE_DECODE_WIDTH = 128

/**
 * 同一个图集只采样一次：采样要额外解一次带 CORS 的图，切会话/重开聊天页都不该重复付这份成本。
 * 失败不进缓存，换掉坏图集后同一 URL 还要能重来。
 */
const cache = new Map<string, Promise<CharacterTheme | null>>()

function loadCoverImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.crossOrigin = "anonymous"
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error(`加载封面失败：${url}`))
    img.src = url
  })
}

async function sampleSheetTheme(url: string): Promise<CharacterTheme | null> {
  const response = await fetch(url)
  if (!response.ok) {
    throw new Error(`宠物图集加载失败（HTTP ${response.status}）：${url}`)
  }
  const blob = await response.blob()
  const bitmap = await createImageBitmap(blob, {
    resizeWidth: SAMPLE_DECODE_WIDTH,
    resizeQuality: "medium",
  })
  try {
    return sampleCharacterTheme(bitmap)
  } finally {
    bitmap.close()
  }
}

function themeOf(sourceUrl: string, isCover: boolean): Promise<CharacterTheme | null> {
  const cached = cache.get(sourceUrl)
  if (cached) return cached
  const task = (
    isCover
      ? loadCoverImage(sourceUrl).then((img) => sampleCharacterTheme(img))
      : sampleSheetTheme(sourceUrl)
  ).catch((err: unknown) => {
    cache.delete(sourceUrl)
    throw err
  })
  cache.set(sourceUrl, task)
  return task
}

/**
 * 把当前角色的主题色写到 `<html>` 的 `--chat-h` / `--chat-c` 上。
 *
 * 写在 html 而不是聊天根节点：弹窗、下拉、Toast 都 portal 到 body，
 * 挂在根节点上的变量它们继承不到，会留一块旧配色的灰。
 * 换角色时保留上一套颜色直到新颜色算好，避免闪一下默认粉。
 * `follow=false`（设置页关掉「跟随角色主题色」）时摘掉 `.chat-themed`，
 * 整页回落 index.css 原本的黑白配色——不加载图集，也不留任何主题变量。
 */
export function useCharacterTheme(
  sheetUrl: string | null,
  follow: boolean,
  coverUrl: string | null = null,
): void {
  const sourceUrl = coverUrl ?? sheetUrl
  const isCover = coverUrl !== null
  React.useEffect(() => {
    const root = document.documentElement
    let cancelled = false

    const apply = (theme: CharacterTheme) => {
      const vars = characterThemeVars(theme)
      root.style.setProperty("--chat-h", vars["--chat-h"])
      root.style.setProperty("--chat-c", vars["--chat-c"])
    }

    root.classList.toggle("chat-themed", follow)
    if (!follow) {
      root.style.removeProperty("--chat-h")
      root.style.removeProperty("--chat-c")
      return
    }

    // 没有身体：没有可采样的东西，直接用默认色
    if (sourceUrl === null) {
      apply(DEFAULT_CHARACTER_THEME)
      return
    }

    void themeOf(sourceUrl, isCover)
      .then((theme) => {
        if (!cancelled) apply(theme ?? DEFAULT_CHARACTER_THEME)
      })
      .catch((err: unknown) => {
        // 图集坏掉由 PetPreview 渲染成可见的坏图状态；主题这边退回默认色，但必须留痕
        console.error(`[chat] 提取角色主题色失败，回退默认色: ${sourceUrl}`, err)
        if (!cancelled) apply(DEFAULT_CHARACTER_THEME)
      })

    return () => {
      cancelled = true
    }
  }, [sourceUrl, isCover, follow])
}
