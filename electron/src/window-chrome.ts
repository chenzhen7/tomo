/**
 * 自绘窗口 chrome 的主进程侧（管理窗口 / 聊天窗口共用）。
 *
 * 两个窗口都是 frameless（不透明）：Windows 上没有原生标题栏/系统菜单，
 * 所以标题栏由 renderer 自绘；边缘缩放交给窗口的 WS_THICKFRAME（见窗口创建参数），
 * 这里只负责最大化 / 还原与「正常态尺寸」的持久化。
 *
 * 最大化用 setBounds(workArea) 而不是 win.maximize()，避开 frameless 历史上有过的事件 /
 * getNormalBounds 兼容问题。
 */

import {
  BrowserWindow,
  ipcMain,
  screen,
  type Rectangle,
  type WebContents,
} from "electron"

import { IPC } from "./ipc-channels"

const controllers = new Map<number, WindowChrome>()

function clampToWorkArea(bounds: Rectangle): Rectangle {
  const area = screen.getDisplayMatching(bounds).workArea
  const width = Math.min(bounds.width, area.width)
  const height = Math.min(bounds.height, area.height)
  return {
    x: Math.min(Math.max(bounds.x, area.x), area.x + area.width - width),
    y: Math.min(Math.max(bounds.y, area.y), area.y + area.height - height),
    width,
    height,
  }
}

export class WindowChrome {
  private readonly win: BrowserWindow
  private readonly webContentsId: number
  private restoreBounds: Rectangle | null = null
  private maximized = false

  constructor(win: BrowserWindow) {
    this.win = win
    this.webContentsId = win.webContents.id
    controllers.set(this.webContentsId, this)
    win.on("closed", this.dispose)
  }

  minimize() {
    if (this.win.isDestroyed()) return
    this.win.minimize()
  }

  close() {
    if (this.win.isDestroyed()) return
    this.win.close()
  }

  isMaximized() {
    return this.maximized
  }

  toggleMaximize(): boolean {
    if (this.win.isDestroyed()) return this.maximized
    if (this.maximized) this.restore()
    else this.maximize()
    return this.maximized
  }

  /**
   * 设置里存的是「正常态尺寸」：手动最大化时不能把 workArea 尺寸写进去，
   * 否则下次启动窗口会铺满屏幕。
   */
  getPersistableBounds(): Rectangle {
    if (this.maximized && this.restoreBounds) return this.restoreBounds
    return this.win.getBounds()
  }

  private maximize() {
    if (this.maximized) return
    const restore = this.win.getBounds()
    this.restoreBounds = restore
    this.maximized = true
    this.win.setBounds(screen.getDisplayMatching(restore).workArea)
    this.notifyMaximized()
  }

  private restore() {
    if (!this.maximized) return
    const target = this.restoreBounds
      ? clampToWorkArea(this.restoreBounds)
      : null
    this.maximized = false
    this.restoreBounds = null
    if (target) this.win.setBounds(target)
    this.notifyMaximized()
  }

  private notifyMaximized() {
    if (this.win.isDestroyed()) return
    try {
      this.win.webContents.send(IPC.windowMaximizedChanged, this.maximized)
    } catch (err) {
      // 渲染进程可能正在退出；窗口状态本身已经改好，推送失败只留痕
      console.warn("[window-chrome] 推送最大化状态失败：", err)
    }
  }

  private dispose = () => {
    controllers.delete(this.webContentsId)
  }
}

export function attachWindowChrome(win: BrowserWindow): WindowChrome {
  return new WindowChrome(win)
}

function controllerFor(sender: WebContents): WindowChrome | null {
  const controller = controllers.get(sender.id)
  if (!controller) {
    // pet / player 窗口没有 attach chrome；它们的 preload 也不会发这些通道
    console.warn(`[window-chrome] 收到未注册窗口的控制请求：${sender.id}`)
    return null
  }
  return controller
}

let ipcRegistered = false

/** 全局只注册一次；窗口创建后由 attachWindowChrome 进入 registry */
export function registerWindowChromeIpc() {
  if (ipcRegistered) return
  ipcRegistered = true

  ipcMain.on(IPC.windowMinimize, (event) => {
    controllerFor(event.sender)?.minimize()
  })
  ipcMain.on(IPC.windowClose, (event) => {
    controllerFor(event.sender)?.close()
  })
  ipcMain.handle(IPC.windowToggleMaximize, (event) => {
    return controllerFor(event.sender)?.toggleMaximize() ?? false
  })
  ipcMain.handle(IPC.windowIsMaximized, (event) => {
    return controllerFor(event.sender)?.isMaximized() ?? false
  })
}
