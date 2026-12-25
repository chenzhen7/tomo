/**
 * 快速聊天输入窗：透明无边框小窗，双击桌宠时出现在光标旁。
 * 单实例，关闭/失焦 = 隐藏；位置与高度只在打开时算，不持久化。
 */

import path from "node:path"

import { app, BrowserWindow, dialog, screen } from "electron"

import {
  clampQuickChatBounds,
  clampQuickChatHeight,
  clampQuickChatPosition,
  quickChatHeightForLines,
  QUICK_CHAT_WIDTH,
  type QuickChatOpenState,
  type QuickChatState,
} from "../../../src/shared/quick-chat"
import { IPC } from "../ipc-channels"

/** 隐藏空闲 5 分钟后销毁渲染进程以释放内存；下次双击时按需重建 */
const IDLE_DESTROY_MS = 5 * 60 * 1000

export class QuickChatWindow {
  private win: BrowserWindow | null = null
  private ready = false
  private pending: QuickChatOpenState | null = null
  private idleDestroyTimer: ReturnType<typeof setTimeout> | null = null
  private readonly isQuitting: () => boolean

  constructor(deps: { isQuitting: () => boolean }) {
    this.isQuitting = deps.isQuitting
  }

  private clearIdleDestroy() {
    if (this.idleDestroyTimer !== null) {
      clearTimeout(this.idleDestroyTimer)
      this.idleDestroyTimer = null
    }
  }

  private scheduleIdleDestroy() {
    this.clearIdleDestroy()
    if (!this.win || this.win.isDestroyed()) return
    this.idleDestroyTimer = setTimeout(() => {
      this.idleDestroyTimer = null
      if (this.win && !this.win.isDestroyed() && !this.win.isVisible()) {
        this.win.destroy()
      }
    }, IDLE_DESTROY_MS)
  }

  /** 在光标旁显示；页未就绪时先缓存，加载完成后再显示 */
  showAtCursor(state: QuickChatOpenState) {
    this.clearIdleDestroy()
    this.pending = state
    const win = this.ensureWindow()
    const cursor = screen.getCursorScreenPoint()
    const area = screen.getDisplayNearestPoint(cursor).workArea
    const height = quickChatHeightForLines(1)
    const position = clampQuickChatPosition(
      cursor,
      { width: QUICK_CHAT_WIDTH, height },
      area
    )
    win.setBounds({
      x: position.x,
      y: position.y,
      width: QUICK_CHAT_WIDTH,
      height,
    })
    if (!this.ready) return
    this.flush()
    this.showWindow(win)
  }

  hide() {
    this.pending = null
    this.win?.hide()
    this.scheduleIdleDestroy()
  }

  isVisible(): boolean {
    return this.win?.isVisible() ?? false
  }

  /** 生成状态变化（只读/恢复输入）；窗口还没加载也没关系，打开时会重算 */
  sendState(state: QuickChatState) {
    if (!this.ready || !this.win) return
    this.win.webContents.send(IPC.quickChatState, state)
  }

  /** 输入框行数变化：高度夹到 1–4 行，并重新保证整窗在工作区内 */
  setHeight(height: number) {
    if (!this.win) return
    const bounds = this.win.getBounds()
    const area = screen.getDisplayMatching(bounds).workArea
    const next = clampQuickChatBounds(
      { ...bounds, height: clampQuickChatHeight(height) },
      area
    )
    if (
      next.x !== bounds.x ||
      next.y !== bounds.y ||
      next.height !== bounds.height
    ) {
      this.win.setBounds(next)
    }
  }

  private flush() {
    if (!this.win || this.pending === null) return
    this.win.webContents.send(IPC.quickChatOpenState, this.pending)
  }

  /** 与 PetWindow 同处 screen-saver 层级；每次显示前重新置顶，避免被桌宠盖住 */
  private showWindow(win: BrowserWindow) {
    win.setAlwaysOnTop(true, "screen-saver")
    win.moveTop()
    win.show()
    win.focus()
  }

  private ensureWindow(): BrowserWindow {
    if (this.win) return this.win
    const win = new BrowserWindow({
      width: QUICK_CHAT_WIDTH,
      height: quickChatHeightForLines(1),
      show: false,
      frame: false,
      transparent: true,
      backgroundColor: "#00000000",
      hasShadow: false,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      autoHideMenuBar: true,
      title: "tomo",
      webPreferences: {
        preload: path.join(__dirname, "quick-chat-preload.cjs"),
        contextIsolation: true,
        nodeIntegration: false,
      },
    })
    this.win = win
    win.setAlwaysOnTop(true, "screen-saver")
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })

    win.on("blur", () => {
      if (this.isQuitting()) return
      this.hide()
    })
    win.on("close", (e) => {
      if (this.isQuitting()) return
      e.preventDefault()
      this.hide()
    })
    win.on("closed", () => {
      this.clearIdleDestroy()
      if (this.win === win) {
        this.win = null
        this.ready = false
        this.pending = null
      }
    })
    win.webContents.on("preload-error", (_e, preloadPath, error) => {
      console.error(`[quick-chat] preload 加载失败: ${preloadPath}`, error)
      dialog.showErrorBox(
        "快速聊天窗口加载失败",
        `preload 加载失败（${path.basename(preloadPath)}）：${error.message}`
      )
    })
    win.webContents.once("did-finish-load", () => {
      this.ready = true
      // 加载期间用户可能已经关闭：pending 已清空就不再显示
      if (this.pending === null || win.isDestroyed()) return
      this.flush()
      this.showWindow(win)
    })

    if (!app.isPackaged) {
      void win.loadURL("http://localhost:8666/quick-chat.html")
    } else {
      void win.loadFile(path.join(__dirname, "../dist/quick-chat.html"))
    }
    return win
  }
}
