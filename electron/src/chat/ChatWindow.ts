/**
 * 聊天窗口：独立 renderer（chat.html），单实例，关闭 = 隐藏（与 2.x 窗口一致）。
 *
 * 位置尺寸存 `chat:windowBounds`；恢复时按最近显示器的工作区 clamp，避免换显示器后
 * 窗口落在看不见的地方。生成任务不归窗口管——关窗不取消，主进程继续落库。
 */

import path from "node:path"

import { app, BrowserWindow, dialog, screen } from "electron"

import type {
  ChatStreamPush,
  ChatVoiceTarget,
  ChatWindowBounds,
} from "../../../src/shared/chat"
import type { CallEvent } from "../../../src/shared/call"
import type { SettingsRepository } from "../database/repository/SettingsRepository"
import { openExternalHttpUrl } from "../external-url"
import { IPC } from "../ipc-channels"
import { attachWindowChrome, type WindowChrome } from "../window-chrome"

const DEFAULT_WIDTH = 1080
const DEFAULT_HEIGHT = 760
const MIN_WIDTH = 860
const MIN_HEIGHT = 600
const SAVE_DELAY_MS = 500

/** 事件类型 → IPC 通道（Record 让新增事件类型时编译期就暴露漏配） */
const CHANNEL_OF: Record<ChatStreamPush["type"], string> = {
  delta: IPC.chatDelta,
  segment: IPC.chatSegment,
  reasoningDelta: IPC.chatReasoning,
  reasoningDone: IPC.chatReasoningDone,
  done: IPC.chatDone,
  error: IPC.chatError,
  summary: IPC.chatSummaryUpdated,
  summaryError: IPC.chatSummaryError,
  emotion: IPC.chatEmotion,
  affinity: IPC.chatAffinity,
  memoryChanged: IPC.chatMemoryChanged,
  voice: IPC.chatVoice,
  voiceError: IPC.chatVoiceError,
  messageStart: IPC.chatMessageStart,
  messageRemoved: IPC.chatMessageRemoved,
}

export class ChatWindow {
  private readonly settings: SettingsRepository
  private readonly isQuitting: () => boolean
  private readonly isBusy: () => boolean
  private win: BrowserWindow | null = null
  private chrome: WindowChrome | null = null
  private ready = false
  private saveTimer: ReturnType<typeof setTimeout> | null = null
  /** 窗口未就绪时暂存的语音设置跳转命令（首次从管理窗口跳转时页面还在加载） */
  private pendingVoiceSettings: ChatVoiceTarget | null = null
  /**
   * 管理页「打开聊天」留下的定位请求。渲染进程就绪后主动取走（拉取式），
   * 这样首次加载时不会因为页面还没订阅事件而丢掉命令。
   */
  private pendingFocusCharacterId: number | null = null

  constructor(deps: {
    settings: SettingsRepository
    isQuitting: () => boolean
    isBusy?: () => boolean
  }) {
    this.settings = deps.settings
    this.isQuitting = deps.isQuitting
    this.isBusy = deps.isBusy ?? (() => false)
  }

  private syncThrottling() {
    if (!this.win || this.win.isDestroyed()) return
    const throttle = !this.win.isVisible() && !this.isBusy()
    this.win.webContents.setBackgroundThrottling(throttle)
  }

  /** 打开（或聚焦）聊天窗口；首次调用才创建 BrowserWindow */
  show() {
    // 普通打开不继承上一次未消费的定位命令（showCharacter 会在 show 之后重新设置）
    this.pendingFocusCharacterId = null
    const win = this.ensureWindow()
    if (win.isMinimized()) win.restore()
    if (this.ready) win.show()
    win.focus()
  }

  /**
   * 从管理窗口「打开聊天」：显示窗口并把查看角色定位到 `characterId`。
   * 不改激活指针；null = 只把窗口叫出来（主侧边栏「聊天」）。
   * 命令只落在这里，渲染进程下一次拉取 bootstrap / 收到变更通知时取走。
   */
  showCharacter(characterId: number | null) {
    this.show()
    this.pendingFocusCharacterId = characterId
    if (characterId !== null) this.notifyBootstrapChanged()
  }

  /** 渲染进程取走定位请求；没有则返回 null */
  takeFocusCharacter(): number | null {
    const characterId = this.pendingFocusCharacterId
    this.pendingFocusCharacterId = null
    return characterId
  }

  /** 打开聊天窗口并直接弹出指定角色的语音设置（管理窗口的缺失项跳转） */
  openVoiceSettings(target: ChatVoiceTarget) {
    this.show()
    this.pendingVoiceSettings = target
    this.flushVoiceSettings()
  }

  /**
   * 启动数据在主进程被改动（激活角色、模型配置……）后通知聊天窗口重拉 bootstrap。
   * 聊天窗口隐藏时也照发：渲染进程常驻，回来时数据已经是对的。
   */
  notifyBootstrapChanged() {
    if (!this.ready || !this.win) return
    try {
      this.win.webContents.send(IPC.chatBootstrapChanged)
    } catch (e) {
      console.error("[chat] 通知聊天窗口刷新启动数据失败：", e)
    }
  }

  /** 通话事件（字幕/音频/状态）；通话状态由主进程持有，窗口不在时内容照常落库 */
  sendCall(event: CallEvent) {
    if (!this.ready || !this.win) return
    if (event.type !== "ended" && !this.win.isVisible()) {
      this.win.webContents.setBackgroundThrottling(false)
    }
    try {
      this.win.webContents.send(IPC.chatCallEvent, event)
    } catch (e) {
      console.error("[call] 推送通话事件失败：", e)
    }
    if (event.type === "ended") this.syncThrottling()
  }

  /** 主进程 → 聊天窗口的流式事件；窗口不存在/未就绪时直接丢弃（内容已落库） */
  send(event: ChatStreamPush) {
    if (!this.ready || !this.win) return
    if (this.isBusy() && !this.win.isVisible()) {
      this.win.webContents.setBackgroundThrottling(false)
    }
    try {
      this.win.webContents.send(CHANNEL_OF[event.type], event)
    } catch (e) {
      // 窗口可能刚被销毁；生成任务本身不受影响，内容仍会落库
      console.error("[chat] 推送流式事件失败：", e)
    }
    if (event.type === "done" || event.type === "error") this.syncThrottling()
  }

  private ensureWindow(): BrowserWindow {
    if (this.win) return this.win

    const bounds = this.restoredBounds()
    const win = new BrowserWindow({
      ...bounds,
      minWidth: MIN_WIDTH,
      minHeight: MIN_HEIGHT,
      title: "tomo",
      show: false,
      // 无边框不透明窗口：标题栏自绘（见 window-chrome.ts）。
      // Windows 的 DWM 阴影由 WS_THICKFRAME 提供，thickFrame / resizable 必须为 true，
      // 边缘缩放随之交给系统。
      // backgroundColor 只在首帧绘制前露一下，取暗色主题的底色，避免闪白
      frame: false,
      transparent: false,
      backgroundColor: "#1c1c1c",
      thickFrame: true,
      resizable: true,
      maximizable: false,
      fullscreenable: false,
      autoHideMenuBar: true,
      icon: path.join(__dirname, "../build/icon.ico"),
      webPreferences: {
        preload: path.join(__dirname, "chat-preload.cjs"),
        contextIsolation: true,
        nodeIntegration: false,
        // 关窗 = 隐藏，生成仍在继续；隐藏期间也要按到达顺序处理流式 IPC
        backgroundThrottling: false,
      },
    })
    this.win = win
    this.chrome = attachWindowChrome(win)

    // 外链一律交给系统浏览器；应用内不允许新开窗口（纯文本气泡里的裸 URL 也走这里）
    win.webContents.setWindowOpenHandler(({ url }) => {
      openExternalHttpUrl(url)
      return { action: "deny" }
    })

    win.on("moved", this.scheduleSave)
    win.on("resized", this.scheduleSave)
    win.on("show", () => win.webContents.setBackgroundThrottling(false))
    win.on("hide", () => this.syncThrottling())
    win.on("close", (e) => {
      this.saveBounds()
      if (this.isQuitting()) return
      e.preventDefault()
      win.hide()
    })
    win.on("closed", () => {
      if (this.win === win) {
        this.win = null
        this.chrome = null
        this.ready = false
        this.pendingVoiceSettings = null
        this.pendingFocusCharacterId = null
      }
    })
    win.webContents.on("preload-error", (_e, preloadPath, error) => {
      console.error(`[chat] preload 加载失败: ${preloadPath}`, error)
      dialog.showErrorBox(
        "聊天窗口加载失败",
        `preload 加载失败（${path.basename(preloadPath)}）：${error.message}`,
      )
    })
    win.webContents.once("did-finish-load", () => {
      this.ready = true
      this.flushVoiceSettings()
      // show() 可能在页面就绪前被调用；这里补一次，避免只 focus 不显示
      if (!win.isDestroyed() && !win.isVisible() && !this.isQuitting()) win.show()
    })

    if (!app.isPackaged) {
      void win.loadURL("http://localhost:8666/chat.html")
    } else {
      void win.loadFile(path.join(__dirname, "../dist/chat.html"))
    }
    return win
  }

  /** 页面就绪后才可能发命令；一次跳转只消费一次 */
  private flushVoiceSettings() {
    if (!this.ready || !this.win || this.pendingVoiceSettings === null) return
    const target = this.pendingVoiceSettings
    this.pendingVoiceSettings = null
    try {
      this.win.webContents.send(IPC.chatOpenVoiceSettings, target)
    } catch (e) {
      console.error("[chat] 发送语音设置跳转失败：", e)
    }
  }

  private scheduleSave = () => {
    if (this.saveTimer) clearTimeout(this.saveTimer)
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null
      this.saveBounds()
    }, SAVE_DELAY_MS)
  }

  private saveBounds() {
    if (!this.win || this.win.isDestroyed()) return
    // 手动最大化时 getNormalBounds() 不可靠（窗口没有原生 maximized 状态），
    // 用控制器的 restore bounds，避免把 workArea 尺寸写进设置
    const b = this.chrome?.getPersistableBounds() ?? this.win.getBounds()
    try {
      this.settings.setChatWindowBounds({
        x: b.x,
        y: b.y,
        width: b.width,
        height: b.height,
      })
    } catch (e) {
      // 位置只是下次打开的便利信息，写失败不该阻断关窗/退出；但必须留痕
      console.error("[chat] 保存聊天窗口位置失败：", e)
    }
  }

  /** 恢复上次位置并 clamp 到最近显示器的工作区；没记录过则居中 */
  private restoredBounds(): ChatWindowBounds {
    let saved: ChatWindowBounds | null = null
    try {
      saved = this.settings.getChatWindowBounds()
    } catch (e) {
      // 坏记录按没记录处理：否则聊天窗口会永远打不开
      console.warn("[chat] 聊天窗口位置记录损坏，使用默认位置：", e)
    }

    const display = saved
      ? screen.getDisplayMatching(saved)
      : screen.getPrimaryDisplay()
    const area = display.workArea
    const width = Math.min(
      Math.max(saved?.width ?? DEFAULT_WIDTH, MIN_WIDTH),
      area.width,
    )
    const height = Math.min(
      Math.max(saved?.height ?? DEFAULT_HEIGHT, MIN_HEIGHT),
      area.height,
    )

    if (!saved) {
      return {
        x: Math.round(area.x + (area.width - width) / 2),
        y: Math.round(area.y + (area.height - height) / 2),
        width,
        height,
      }
    }
    return {
      x: Math.min(Math.max(saved.x, area.x), area.x + area.width - width),
      y: Math.min(Math.max(saved.y, area.y), area.y + area.height - height),
      width,
      height,
    }
  }
}
