/**
 * 快速聊天窗口契约（主进程与渲染进程共用）：
 * 输入窗几何、光标定位的纯函数，以及 preload 暴露的桥接类型。
 */

export interface ScreenPoint {
  x: number
  y: number
}

export interface ScreenSize {
  width: number
  height: number
}

export interface ScreenRect extends ScreenPoint, ScreenSize {}

export const QUICK_CHAT_WIDTH = 360
/** 单行文字高度（与 quick-chat.css 的 line-height 一致） */
export const QUICK_CHAT_LINE_HEIGHT = 20
/** 除输入区外的固定高度：卡片上下内边距 + 边框 */
export const QUICK_CHAT_CHROME_HEIGHT = 18
/** 输入区最小高度：单行文字比 28px 发送键矮，单行由按钮定高 */
export const QUICK_CHAT_MIN_CONTENT_HEIGHT = 28
export const QUICK_CHAT_MIN_LINES = 1
export const QUICK_CHAT_MAX_LINES = 4

/** 光标与窗口之间的间距，避免窗口盖住用户正在看的位置 */
const CURSOR_GAP = 8

export function quickChatHeightForLines(lines: number): number {
  const clamped = Math.min(
    QUICK_CHAT_MAX_LINES,
    Math.max(QUICK_CHAT_MIN_LINES, Math.round(lines))
  )
  return (
    QUICK_CHAT_CHROME_HEIGHT +
    Math.max(QUICK_CHAT_MIN_CONTENT_HEIGHT, clamped * QUICK_CHAT_LINE_HEIGHT)
  )
}

/** 窗口高度只允许落在 1–4 行的区间内（渲染层量出的高度可能带小数） */
export function clampQuickChatHeight(height: number): number {
  return Math.min(
    quickChatHeightForLines(QUICK_CHAT_MAX_LINES),
    Math.max(quickChatHeightForLines(QUICK_CHAT_MIN_LINES), Math.round(height))
  )
}

/** 把整窗矩形夹进工作区；窗口大于工作区时优先露出左上角 */
export function clampQuickChatBounds(
  bounds: ScreenRect,
  workArea: ScreenRect
): ScreenRect {
  return {
    x: clamp(bounds.x, workArea.x, workArea.x + workArea.width - bounds.width),
    y: clamp(
      bounds.y,
      workArea.y,
      workArea.y + workArea.height - bounds.height
    ),
    width: bounds.width,
    height: bounds.height,
  }
}

/**
 * 窗口默认出现在光标右下；右下越界时翻到光标左侧/上方，最后整体夹进工作区。
 * 工作区坐标可以是负的（光标左侧的副屏），所以不能用 0 作为下限。
 */
export function clampQuickChatPosition(
  cursor: ScreenPoint,
  size: ScreenSize,
  workArea: ScreenRect
): ScreenPoint {
  let x = cursor.x + CURSOR_GAP
  let y = cursor.y + CURSOR_GAP
  if (x + size.width > workArea.x + workArea.width) {
    x = cursor.x - size.width - CURSOR_GAP
  }
  if (y + size.height > workArea.y + workArea.height) {
    y = cursor.y - size.height - CURSOR_GAP
  }
  const clamped = clampQuickChatBounds({ x, y, ...size }, workArea)
  return { x: clamped.x, y: clamped.y }
}

function clamp(value: number, min: number, max: number): number {
  // max < min 只发生在窗口比工作区还大；此时取 min，保证左上角可见
  return Math.max(min, Math.min(max, value))
}

/** 打开快速聊天时主进程下发的状态 */
export interface QuickChatOpenState {
  characterName: string
  draft: string
  /** 上一轮生成还没结束：只显示提示，不允许输入 */
  readOnly: boolean
}

/** 生成状态变化（只读/恢复输入） */
export interface QuickChatState {
  readOnly: boolean
}

/** quick-chat-preload 暴露给渲染进程的桥接（window.tomoQuickChat） */
export interface TomoQuickChatApi {
  /** 主进程已定位并显示窗口；携带角色名、草稿与只读状态 */
  onOpen: (cb: (state: QuickChatOpenState) => void) => () => void
  onState: (cb: (state: QuickChatState) => void) => () => void
  /** Enter 发送；主进程负责乐观关窗与失败回填 */
  send: (text: string) => void
  /** 输入过程中同步草稿（关闭时保留，发送成功才清空） */
  setDraft: (text: string) => void
  /** Esc / 失焦：只关窗，不发送 */
  close: () => void
  /** 输入框行数变化后调整窗口高度 */
  resize: (height: number) => void
}
