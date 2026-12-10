import logoUrl from "@/assets/logo.png"
import type { WindowControlsApi } from "@/shared/window-chrome"

const iconProps = {
  width: 10,
  height: 10,
  viewBox: "0 0 10 10",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1,
  "aria-hidden": true,
} as const

function MinimizeIcon() {
  return (
    <svg {...iconProps}>
      <path d="M0 5.5h10" />
    </svg>
  )
}

function MaximizeIcon() {
  return (
    <svg {...iconProps}>
      <rect x="0.5" y="0.5" width="9" height="9" />
    </svg>
  )
}

function RestoreIcon() {
  return (
    <svg {...iconProps}>
      <rect x="2.5" y="0.5" width="7" height="7" />
      <path d="M7.5 7.5v2H0.5v-7h2" />
    </svg>
  )
}

function CloseIcon() {
  return (
    <svg {...iconProps}>
      <path d="M0.5 0.5l9 9M9.5 0.5l-9 9" />
    </svg>
  )
}

/**
 * 38px 自绘标题栏。整条是拖拽区，按钮标 no-drag；
 * 颜色只用语义变量，管理窗口跟亮暗主题、聊天窗口跟角色主题。
 */
export function WindowTitleBar({
  controls,
  maximized,
}: {
  controls: WindowControlsApi | null
  maximized: boolean
}) {
  return (
    <header className="window-titlebar">
      <div className="window-titlebar-brand">
        <img src={logoUrl} alt="" draggable={false} />
        <span>tomo</span>
      </div>
      {controls && (
        <div className="window-titlebar-controls">
          <button
            type="button"
            className="window-caption-btn"
            title="最小化"
            aria-label="最小化"
            onClick={() => controls.minimize()}
          >
            <MinimizeIcon />
          </button>
          <button
            type="button"
            className="window-caption-btn"
            title={maximized ? "还原" : "最大化"}
            aria-label={maximized ? "还原" : "最大化"}
            onClick={() => void controls.toggleMaximize()}
          >
            {maximized ? <RestoreIcon /> : <MaximizeIcon />}
          </button>
          <button
            type="button"
            className="window-caption-btn window-caption-close"
            title="关闭"
            aria-label="关闭"
            onClick={() => controls.close()}
          >
            <CloseIcon />
          </button>
        </div>
      )}
    </header>
  )
}
