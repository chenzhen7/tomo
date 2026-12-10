import * as React from "react"

import { WINDOW_CHROME } from "@/shared/window-chrome"
import { windowControls } from "@/lib/window-controls"

import { WindowTitleBar } from "./window-titlebar"

/**
 * 无边框窗口外壳：自绘标题栏 + 内容区。
 *
 * 窗口本身是不透明的普通矩形（见 electron/src/main.ts / electron/src/chat/ChatWindow.ts
 * 的窗口选项）：边缘缩放由系统 WS_THICKFRAME 实现，DWM 阴影也来自同一个样式。
 */
export function WindowFrame({ children }: { children: React.ReactNode }) {
  const controls = React.useMemo(() => windowControls(), [])
  const [maximized, setMaximized] = React.useState(false)

  // 几何常量只写一次
  React.useLayoutEffect(() => {
    const root = document.documentElement
    root.style.setProperty(
      "--window-titlebar-height",
      `${WINDOW_CHROME.titleBarHeight}px`
    )
    return () => {
      root.style.removeProperty("--window-titlebar-height")
    }
  }, [])

  // 最大化时覆盖整个 workArea，标题栏不再可拖
  React.useLayoutEffect(() => {
    document.documentElement.classList.toggle("window-maximized", maximized)
  }, [maximized])

  React.useEffect(() => {
    if (!controls) return
    let alive = true
    void controls
      .isMaximized()
      .then((value) => {
        if (alive) setMaximized(value)
      })
      .catch((err: unknown) => {
        // 后台读取失败不阻断界面；图标停在默认「最大化」即可
        console.error("[window-chrome] 读取最大化状态失败：", err)
      })
    const unsubscribe = controls.onMaximizedChange(setMaximized)
    return () => {
      alive = false
      unsubscribe()
    }
  }, [controls])

  return (
    <div className="window-frame">
      <div className="window-surface">
        <WindowTitleBar controls={controls} maximized={maximized} />
        <div className="window-content">{children}</div>
      </div>
    </div>
  )
}
