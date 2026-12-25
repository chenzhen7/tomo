import path from "node:path"

import { app, BrowserWindow } from "electron"

import { IPC } from "../ipc-channels"

/**
 * 播放通道归属：事件语音与快速聊天回复共用一个播放器（单声道），
 * 结束回报必须按发起方路由，否则快速回复的 ended 会被事件处理器当成自己的。
 */
export type AudioOwner = "event" | "quick"

interface PlayRequest {
  /** 完整 tomo-res:// URL（char / chat-audio / event-audio 都由调用方拼好） */
  url: string
  volume: number
  playId: number
  owner: AudioOwner
}

/** 空闲 5 分钟后销毁隐藏播放窗口以释放渲染进程内存 */
const PLAYER_IDLE_DESTROY_MS = 5 * 60 * 1000

/**
 * 音频播放：隐藏 BrowserWindow + Web Audio（零原生音频依赖）。
 * 文件访问走 CharacterFileProtocol 的 tomo-res:// 通道（本类不再自己注册协议）；
 * 主窗口也用它做时长探测（不带 CORS 限制）。
 */
export class AudioPlayer {
  private win: BrowserWindow | null = null
  private pending: PlayRequest[] = []
  private ready = false
  private idCounter = 0
  playing = false
  private currentId = 0
  private owner: AudioOwner | null = null
  private idleDestroyTimer: ReturnType<typeof setTimeout> | null = null
  private onStateChange: () => void
  /** 快速聊天的语音被其他通道（试听等）抢占时回调；play() 内部替换不会给旧片段发 ended */
  private onQuickPreempted: (() => void) | null = null

  constructor(onStateChange: () => void) {
    this.onStateChange = onStateChange
  }

  private clearIdleDestroy() {
    if (this.idleDestroyTimer !== null) {
      clearTimeout(this.idleDestroyTimer)
      this.idleDestroyTimer = null
    }
  }

  private scheduleIdleDestroy() {
    this.clearIdleDestroy()
    if (!this.win || this.win.isDestroyed() || this.playing || this.pending.length > 0) return
    this.idleDestroyTimer = setTimeout(() => {
      this.idleDestroyTimer = null
      if (
        this.win &&
        !this.win.isDestroyed() &&
        !this.playing &&
        this.pending.length === 0
      ) {
        this.win.destroy()
      }
    }, PLAYER_IDLE_DESTROY_MS)
  }

  setQuickPreemptedHandler(handler: (() => void) | null) {
    this.onQuickPreempted = handler
  }

  get currentOwner(): AudioOwner | null {
    return this.owner
  }

  private async ensureWindow() {
    this.clearIdleDestroy()
    if (this.win) return
    this.win = new BrowserWindow({
      show: false,
      width: 10,
      height: 10,
      webPreferences: {
        preload: path.join(__dirname, "player-preload.cjs"),
        contextIsolation: true,
        nodeIntegration: false,
        // 隐藏窗口没有用户手势，必须放开自动播放
        autoplayPolicy: "no-user-gesture-required",
        backgroundThrottling: false,
      },
    })
    this.win.on("closed", () => {
      this.clearIdleDestroy()
      this.win = null
      this.ready = false
      this.playing = false
      this.owner = null
    })
    if (!app.isPackaged) {
      await this.win.loadURL("http://localhost:8666/player.html")
    } else {
      await this.win.loadFile(path.join(__dirname, "../dist/player.html"))
    }
  }

  /** player-preload 握手后调用：只派发最后一条排队请求，避免前序请求被立刻覆盖并多发广播 */
  markReady() {
    this.ready = true
    const pending = this.pending.splice(0)
    const last = pending[pending.length - 1]
    if (last) {
      this.sendPlay(last)
    } else if (!this.playing) {
      this.scheduleIdleDestroy()
    }
  }

  play(url: string, volume: number, owner: AudioOwner = "event"): number {
    this.clearIdleDestroy()
    const preemptedQuick = this.playing && this.owner === "quick" && owner !== "quick"
    const req: PlayRequest = {
      url,
      volume,
      playId: ++this.idCounter,
      owner,
    }
    this.playing = true
    this.currentId = req.playId
    this.owner = owner
    if (!this.win || !this.ready) {
      this.pending.push(req)
      void this.ensureWindow()
    } else {
      this.sendPlay(req)
    }
    // 旧片段被 Web Audio 直接停掉、不会有 ended；快速回复的呈现器必须现在就知道自己被打断
    if (preemptedQuick) this.onQuickPreempted?.()
    return req.playId
  }

  private sendPlay(req: PlayRequest) {
    this.playing = true
    this.currentId = req.playId
    this.onStateChange()
    this.win?.webContents.send(IPC.play, req)
  }

  /** 播放页报错（取文件/解码失败等），仅记录；状态由随后到来的 ended 收尾 */
  reportError(playId: number, message: string) {
    console.error(`[tomo] 播放失败 id=${playId}: ${message}`)
  }

  /** 播放结束/被打断时带 playId 回报；过期 id 返回 null，有效则返回发起方 */
  notifyEnded(playId: number): AudioOwner | null {
    if (playId !== this.currentId) return null
    const owner = this.owner
    this.playing = false
    this.owner = null
    this.onStateChange()
    this.scheduleIdleDestroy()
    return owner
  }

  /** 打断当前播放（试听/noInterrupt=false 时用） */
  stopCurrent() {
    this.win?.webContents.send(IPC.stop)
  }
}
