import type { WindowControlsApi } from "@/shared/window-chrome"

type WindowWithPreload = typeof globalThis & {
  tomo?: { windowControls?: WindowControlsApi }
  tomoChat?: { windowControls?: WindowControlsApi }
}

let warned = false

/**
 * 管理窗口走 window.tomo，聊天窗口走 window.tomoChat。
 * 纯浏览器预览没有 preload：返回 null，标题栏按钮整体隐藏。
 */
export function windowControls(): WindowControlsApi | null {
  const global = globalThis as WindowWithPreload
  const api = global.tomo?.windowControls ?? global.tomoChat?.windowControls
  if (api) return api
  if (!warned) {
    warned = true
    console.warn(
      "[window-chrome] 没有找到 preload 窗口控制，标题栏按钮已隐藏（浏览器预览？）"
    )
  }
  return null
}
