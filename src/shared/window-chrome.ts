/**
 * 自绘窗口 chrome 的共享契约：preload 暴露控制、两个 renderer 画标题栏。
 *
 * 边缘缩放由系统的 WS_THICKFRAME 接管（见 electron/src/main.ts 与
 * electron/src/chat/ChatWindow.ts 的窗口选项），这里不再有缩放几何。
 */

export const WINDOW_CHROME = {
  titleBarHeight: 38,
} as const

/**
 * preload 暴露给 renderer 的窗口控制能力。管理窗口和聊天窗口共用同一份类型，
 * 实现分别挂在 window.tomo / window.tomoChat 上。
 */
export interface WindowControlsApi {
  minimize: () => void
  /** 返回切换后的最大化状态（主进程为准） */
  toggleMaximize: () => Promise<boolean>
  close: () => void
  isMaximized: () => Promise<boolean>
  /** 订阅最大化状态推送；返回退订函数 */
  onMaximizedChange: (cb: (maximized: boolean) => void) => () => void
}
