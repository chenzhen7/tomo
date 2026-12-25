import path from "node:path"

import { app, BrowserWindow, ipcMain, powerMonitor, screen } from "electron"

import {
  DEFAULT_PET_SCALE,
  petLayout,
  resizedPetBodyPosition,
  isPetToolbarAction,
  petWindowPosition,
  petToolbarPosition,
  type PetBodyDescriptor,
  type PetBubbleAppearance,
  type PetBubbleTone,
  type PetInteractionKind,
  type PetBubbleCommand,
  type PetToolbarAction,
  type PetToolbarSettings,
} from "../../../src/shared/pet"
import type { PetActionTarget } from "../../../src/shared/pet-action"
import type { SettingsRepository } from "../database/repository/SettingsRepository"
import { IPC } from "../ipc-channels"

/**
 * 显示/会话/电源状态变化后等系统稳定再重建窗口：独占全屏切换、显示器热插拔、
 * 锁屏解锁与休眠唤醒往往连发多次事件，防抖合并为一次重建避免闪烁。
 */
const REBUILD_SETTLE_MS = 800
/** 仅在光标悬停于宠物/操作栏期间轮询窗口边界，防止系统漏发 mouseleave 导致桌面被长期遮挡 */
const HOVER_WATCH_MS = 120

/**
 * 桌面宠物窗口：透明/无边框/置顶/不抢焦点/不进任务栏。
 * 穿透模型：默认 setIgnoreMouseEvents(forward)——事件穿透给下方窗口、mousemove 仍转发；
 * 渲染进程做 alpha 命中检测，光标落在宠物本体时才切回可交互（拖拽）。
 * 拖拽最高优先级（事件状态映射契约 §4）：拖拽中主进程照常记录状态，不下发切换。
 *
 * 显隐规则（决策 7/19）：**当前 Agent 有激活角色、且该角色有身体才显示**——
 * 没有身体就是没有宠物可画，`applySource(null)` 即销毁窗口（不存在"借一只"的兜底）。
 * **没有宠物 = 没有窗口**：窗口按需建、不用就销毁，不走 hide/show（原因见 `hide()`）。
 */
export class PetWindow {
  private win: BrowserWindow | null = null
  private dragOffset: { x: number; y: number } | null = null
  private dragging = false
  /** 当前下发的身体来源（string URL 或 PetBodyDescriptor）：相同的来源不重发，避免重载闪烁 */
  private currentSource: string | PetBodyDescriptor | null = null
  private currentSourceKey: string | null = null
  /** 窗口已就绪（页面加载完）后才发消息，否则下发的来源会丢在渲染进程挂载之前 */
  private ready = false
  /** 每次建窗递增：旧窗口的迟到回调据此判断自己是否已过期 */
  private generation = 0
  private resumeState: () => PetActionTarget
  private clickPet: () => PetActionTarget | null
  private onDoubleClick: () => void
  private onToolbarAction: (action: PetToolbarAction) => void
  private onContextMenu: (win: BrowserWindow) => void
  private onBodyError: (message: string) => void
  private onActionError: (message: string) => void
  /** 当前角色名：视觉小说样式的名牌；没有激活角色时为 null */
  private activeCharacterName: () => string | null
  /** 统计旁路：用户与宠物的直接交互；失败由服务层吞掉并告警 */
  private recordInteraction: (kind: PetInteractionKind) => void
  private debug: boolean
  private settings: SettingsRepository
  private scale = DEFAULT_PET_SCALE
  /** 主进程侧记录的当前可交互状态，避免与渲染进程/系统窗口样式漂移 */
  private interactive = false
  /** 仅 interactive=true 时启动的轻量边界看门狗，未悬停时为 null（零开销） */
  private hoverWatchTimer: ReturnType<typeof setInterval> | null = null
  /** 显示/电源/渲染进程异常后的防抖重建定时器 */
  private rebuildTimer: ReturnType<typeof setTimeout> | null = null
  private lastToolbarSettings: PetToolbarSettings | null = null

  constructor(
    settings: SettingsRepository,
    deps: {
      /**
       * 「窗口此刻接手播什么」——**必须问状态机，不能用窗口自己记的"上次下发过的状态"**。
       * 窗口只转发状态，不持有会过期的镜像：拖拽会挡住下发，而挡住的这段时间里状态机
       * 可能已经往前走了（瞬时态的闹钟到点就归位，不等任何人）。
       */
      resumeState: () => PetActionTarget
      /**
       * 用户点了宠物（原地按下松开，没越过拖拽阈值）→ 该播什么；`null` = 不响应
       * （比如 `failed` 正在播：失败是"需要用户知晓"的事实，优先级高于这一下戳）。
       * 与 `resumeState` 同一约定：窗口只转发，不持有状态的镜像，更不自己决定播什么。
       */
      clickPet: () => PetActionTarget | null
      /** 250ms 内的第二次点击：打开聊天窗口（单击动作由渲染进程延迟判定后照常发） */
      onDoubleClick?: () => void
      onToolbarAction?: (action: PetToolbarAction) => void
      onContextMenu?: (win: BrowserWindow) => void
      /** 图集加载失败回报（窗口自己弹不出提示，由主进程转给管理界面） */
      onBodyError?: (message: string) => void
      onActionError?: (message: string) => void
      /** 当前角色名（视觉小说样式的名牌）。没有激活角色时返回 null */
      activeCharacterName?: () => string | null
      /** 统计：点击 / 拖拽 / 双击 / 气泡上屏 */
      recordInteraction?: (kind: PetInteractionKind) => void
      debug?: boolean
    },
  ) {
    this.settings = settings
    this.resumeState = deps.resumeState
    this.clickPet = deps.clickPet
    this.onDoubleClick = deps.onDoubleClick ?? (() => {})
    this.onToolbarAction = deps.onToolbarAction ?? (() => {})
    this.onContextMenu = deps.onContextMenu ?? (() => {})
    this.onBodyError = deps.onBodyError ?? (() => {})
    this.onActionError = deps.onActionError ?? (() => {})
    this.activeCharacterName = deps.activeCharacterName ?? (() => null)
    this.recordInteraction = deps.recordInteraction ?? (() => {})
    this.debug = deps.debug ?? false
    // 只注册一次：窗口会随角色激活/停用反复建了又销毁（见 hide()），
    // 放在 ensureWindow 里会随建窗次数叠加监听器
    this.registerIpc()
    screen.on("display-metrics-changed", this.handleDisplayChange)
    screen.on("display-added", this.handleDisplayChange)
    screen.on("display-removed", this.handleDisplayChange)
    powerMonitor.on("unlock-screen", this.handleSessionResume)
    powerMonitor.on("resume", this.handleSessionResume)
  }

  private handleDisplayChange = () => this.scheduleRebuild("显示配置变化")
  private handleSessionResume = () => this.scheduleRebuild("系统解锁或唤醒")

  /**
   * 锁屏解锁、休眠唤醒、全屏切换或显示器热插拔时，Windows 会隐藏/恢复透明置顶窗
   * 并重建或重挂 DWM/渲染子窗口；防抖后销毁重建可彻底重置窗口样式与鼠标转发状态，
   * 与用户手动「关/开桌宠」等价。
   */
  private scheduleRebuild(reason: string) {
    if (!this.win || !this.currentSource) return
    if (this.rebuildTimer !== null) clearTimeout(this.rebuildTimer)
    this.rebuildTimer = setTimeout(() => {
      this.rebuildTimer = null
      const source = this.currentSource
      if (!source || !this.win) return
      console.log(`[tomo] ${reason}，重建宠物窗口以恢复输入`)
      this.hide()
      this.applySource(source)
    }, REBUILD_SETTLE_MS)
  }

  /**
   * 应用身体来源：`null` = 当前 Agent 没有激活角色**或激活角色没有身体**，销毁窗口；
   * 有来源则确保窗口存在并下发渲染进程（页面就绪前先记下，`did-finish-load` 补发）。
   */
  applySource(source: string | PetBodyDescriptor | null) {
    if (!source) {
      this.hide()
      return
    }
    this.ensureWindow()
    const key = typeof source === "string" ? source : JSON.stringify(source)
    if (this.currentSourceKey !== key) {
      this.currentSource = source
      this.currentSourceKey = key
      this.send(IPC.petSetSource, source)
    }
  }

  /**
   * 窗口是否正在被拖拽。给空闲小动作的脉冲用：拖拽期间状态机并不知情，
   * 若让它照常开播，会播出一个被 `setState` 抑制掉的瞬时态——用户什么都看不见，
   * 而交互动作的轮换游标已经推进了一格。
   */
  get isDragging(): boolean {
    return this.dragging
  }

  /**
   * 把宠物搬回默认位置（设置页「重置位置」的落点）——被拖到屏幕外时的回头路。
   *
   * **光清库是不够的**：窗口在本会话里早就建好了，不动它就等于用户点了按钮而宠物纹丝不动，
   * 要到重启才生效。反过来，窗口不存在时这里无事可做（总开关关着 / 没角色 / 没身体），
   * 库已经清了，下次建窗自然落到默认位置——所以这不是"静默失败"，是那一半本来就无需动作。
   */
  resetPosition() {
    if (!this.win) return
    const { x, y } = this.defaultPosition()
    this.placeBodyAt({ x, y })
  }

  refreshToolbar(force = false) {
    const next = this.toolbarSettings()
    if (
      !force &&
      this.lastToolbarSettings &&
      this.lastToolbarSettings.position === next.position &&
      this.lastToolbarSettings.muted === next.muted
    ) {
      return
    }
    this.lastToolbarSettings = next
    this.send(IPC.petToolbarSettings, next)
  }

  refreshScale() {
    // 拖拽中沿用按下时的几何，松手再应用最新设置，避免鼠标与宠物突然错位。
    if (!this.win || this.dragging) return
    const nextScale = this.settings.getPetScale()
    if (nextScale === this.scale) return
    const previous = petLayout(this.scale)
    const next = petLayout(nextScale)
    const [x, y] = this.win.getPosition()
    const body = { x: x + previous.bodyOffset.x, y: y + previous.bodyOffset.y }
    const display = screen.getDisplayNearestPoint({
      x: body.x + Math.floor(previous.bodySize.width / 2),
      y: body.y + previous.bodySize.height - 1,
    })
    const position = petWindowPosition(
      resizedPetBodyPosition(body, this.scale, nextScale),
      display.workArea,
      display.bounds,
      nextScale,
    )
    this.win.setBounds({ ...position, ...next.windowSize })
    this.scale = nextScale
    this.send(IPC.petSetScale, nextScale)
    const [actualX, actualY] = this.win.getPosition()
    this.settings.setPetPosition({
      x: actualX + next.bodyOffset.x,
      y: actualY + next.bodyOffset.y,
    })
    this.refreshToolbar()
  }

  /**
   * 下发气泡外观。设置项或激活角色变化都要重发——视觉小说的名牌来自当前角色名，
   * 换角色不重发就会顶着上一只的名字说话。
   */
  refreshBubbleSettings() {
    this.send(IPC.petBubbleSettings, this.bubbleSettings())
  }

  /** 下发本体描边样式（全局设置；窗口不在时无事可做，下次建窗就绪会补发） */
  refreshOutlineStyle() {
    this.send(IPC.petOutlineStyle, this.settings.getPetOutlineStyle())
  }

  private bubbleSettings(): PetBubbleAppearance {
    return {
      ...this.settings.getPetBubbleSettings(),
      speaker: this.activeCharacterName(),
    }
  }

  private toolbarSettings(): PetToolbarSettings {
    let position = this.settings.getPetToolbarPosition()
    if (this.win) {
      const [x, y] = this.win.getPosition()
      const { bodyOffset } = petLayout(this.scale)
      const body = { x: x + bodyOffset.x, y: y + bodyOffset.y }
      const display = screen.getDisplayNearestPoint(body)
      position = petToolbarPosition(body.x, display.workArea, position, this.scale)
    }
    return {
      position,
      muted: this.settings.getGuard().muted,
    }
  }

  private placeBodyAt(
    body: { x: number; y: number },
    options?: { updateToolbar?: boolean },
  ) {
    const display = screen.getDisplayNearestPoint(body)
    const { windowSize } = petLayout(this.scale)
    const position = petWindowPosition(body, display.workArea, display.bounds, this.scale)
    // **必须用 setBounds 带上固定尺寸，不能用 setPosition**：Windows 上 125%/150% 缩放的显示器里，
    // `setPosition` 每调用一次就把透明无边框窗口撑高 1px（electron#9477，2026-12 复现），且只增不减。
    // 画布贴在窗口底部（见 pet.html），窗口一高，宠物就相对窗口顶往下沉：拖拽时每次 mousemove
    // 下沉 1px，越拖离光标越远；按住不动时，窗口在光标下长高又会诱发合成 mousemove，宠物自己往下掉。
    // 尺寸固定后位置是纯函数，重复调用不累计。
    this.win?.setBounds({ ...position, ...windowSize })
    if (options?.updateToolbar !== false) this.refreshToolbar()
  }

  /**
   * 把窗口重新压到最上层。
   *
   * Windows 的 topmost 是「最后写者赢」：任务栏/开始菜单被激活、或 `showInactive()` 之后，
   * 宠物窗口可能掉到任务栏后面。操作栏正好画在任务栏区域里，症状就是「宠物还在、
   * 悬停时操作栏却看不见」。只调 `moveTop()` 不够——它按 `HWND_TOP` 插入，落在非 topmost
   * 那一段；必须先重新声明 always-on-top，再 moveTop。
   */
  private raise() {
    const win = this.win
    if (!win) return
    win.setAlwaysOnTop(true, "screen-saver")
    win.moveTop()
  }

  /** 状态机下发状态；拖拽中不下发（契约：拖拽最高优先级，松手时按状态机当时的真相补发） */
  setState(state: PetActionTarget, variant?: number) {
    console.log(`[tomo] 宠物状态 → ${state}${this.dragging ? "（拖拽中，暂不打断）" : ""}`)
    if (this.dragging) return
    this.send(IPC.petSetState, variant !== undefined ? { state, variant } : state)
  }

  /**
   * 下发一条台词气泡；`null` = 立即清掉（气泡归属由 PetBubbleBroker 仲裁）。
   * `sticky` = 不启动自动淡出（生成中的「…」与正在播放的语音台词）。
   */
  setBubble(
    text: string | null,
    sticky = false,
    tone: PetBubbleTone = "normal",
  ) {
    // 只统计真正上屏的台词：清空与生成中的「…」占位不算
    if (text !== null && tone !== "pending" && this.ready && this.win) {
      this.recordInteraction("bubble")
    }
    this.send(IPC.petSetBubble, {
      text,
      tone,
      sticky,
    } satisfies PetBubbleCommand)
  }

  /**
   * 「没有宠物」= 没有窗口：**销毁**，不 hide。
   *
   * 透明穿透窗反复 hide→showInactive 容易让系统/DWM 残留隐藏前的鼠标穿透或层级状态；
   * 直接销毁重建让窗口样式与鼠标转发从干净初始态建立，保证每次启用都可正常交互。
   */
  private hide() {
    // 宠物被关闭后，防抖中的重建不能再把它拉回来
    if (this.rebuildTimer !== null) {
      clearTimeout(this.rebuildTimer)
      this.rebuildTimer = null
    }
    this.stopHoverWatch()
    this.interactive = false
    this.dragging = false
    this.dragOffset = null
    this.currentSource = null
    this.currentSourceKey = null
    this.lastToolbarSettings = null
    const win = this.win
    // 先自己清引用再 destroy：closed 是异步的，中间任何一次 applySource 都不能拿到已销毁的窗口。
    // 旧窗口迟到的 closed 回调由 generation 守卫挡住，不会误清新窗口的字段
    this.win = null
    this.ready = false
    win?.destroy()
  }

  private ensureWindow(): BrowserWindow {
    if (this.win) return this.win
    const gen = ++this.generation
    this.scale = this.settings.getPetScale()
    const { windowSize } = petLayout(this.scale)
    const win = new BrowserWindow({
      width: windowSize.width,
      height: windowSize.height,
      transparent: true,
      frame: false,
      resizable: false,
      hasShadow: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      // 不抢焦点：宠物的存在绝不能打断用户输入
      focusable: false,
      show: false,
      webPreferences: {
        // 打包后 main.cjs 就在 electron/ 下，preload 与主进程产物同级
        preload: path.join(__dirname, "pet-preload.cjs"),
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false,
      },
    })
    this.win = win
    win.setAlwaysOnTop(true, "screen-saver")
    // 菜单等系统 UI 不该压在宠物身上时也不许宠物让位——常驻可见是定位要求
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
    win.on("closed", () => {
      if (this.generation === gen) {
        this.stopHoverWatch()
        this.interactive = false
        this.win = null
        this.ready = false
        this.currentSource = null
        this.currentSourceKey = null
        this.lastToolbarSettings = null
      }
    })

    // 持久化坐标指向本体；两侧与底部操作栏的留白不改变旧位置记录的语义。
    const pos = this.settings.getPetPosition() ?? this.defaultPosition()
    this.placeBodyAt(pos)
    // 默认全穿透（含 debug：调试面板的交互由渲染进程悬停时单独切换）
    win.setIgnoreMouseEvents(true, { forward: true })

    // preload 加载失败**必须送到管理界面**：宠物渲染器通篇是 `window.tomoPet?.` 可选链，
    // 桥没了它既不崩也不报，只是这个窗口什么都不画——用户看到的是一只看不见的宠物，
    // 而原因（打包漏了 .cjs、文件被杀软删掉…）只在主进程控制台里，他永远读不到
    win.webContents.on("preload-error", (_e, preloadPath, error) => {
      console.error(`[tomo] 宠物窗口 preload 加载失败: ${preloadPath}`, error)
      this.onBodyError(`宠物窗口 preload 加载失败（${path.basename(preloadPath)}）：${error.message}`)
    })
    win.webContents.on("console-message", (_e, _level, message) =>
      console.log(`[tomo:pet] ${message}`),
    )
    win.webContents.on("render-process-gone", (_e, details) => {
      if (this.generation !== gen) return
      console.error(
        `[tomo] 宠物窗口渲染进程异常退出（${details.reason}，exitCode=${details.exitCode}），准备重建`,
      )
      this.scheduleRebuild("渲染进程异常")
    })

    win.webContents.once("did-finish-load", () => {
      if (this.generation !== gen) return
      this.ready = true
      // 页面就绪前下发的来源与状态都会丢，这里各补一次
      this.send(IPC.petSetScale, this.scale)
      if (this.currentSource) this.send(IPC.petSetSource, this.currentSource)
      this.send(IPC.petSetState, this.resumeState())
      this.refreshToolbar(true)
      this.refreshBubbleSettings()
      this.refreshOutlineStyle()
      // 无条件显示：窗口只可能由 applySource(url) 建出来（有人要宠物才建），
      // 建成之后被 hide 就是销毁，所以走到这里必定还该显示。等页面就绪才 show，
      // 避免先露一个空白透明窗再闪出宠物
      win.showInactive()
      // showInactive 会让 Windows 重新排一次 topmost 顺序，可能把窗口排到任务栏后面；
      // 刚显示出来的这一刻重新声明一次（原因见 raise()）
      this.raise()
      // 页面挂载并显示完成后重新确认穿透与鼠标转发，确保底层转发钩子绑定到已就绪的窗口
      this.applyInteractive(false)
    })

    if (!app.isPackaged) {
      void win.loadURL(`http://localhost:8666/pet.html${this.debug ? "?debug=1" : ""}`)
      if (this.debug) win.webContents.openDevTools({ mode: "detach" })
    } else {
      void win.loadFile(path.join(__dirname, "../dist/pet.html"))
    }
    return win
  }

  /** 窗口未就绪时消息会丢在渲染进程挂载之前，统一走这道闸 */
  private send(channel: string, payload: unknown) {
    if (!this.ready || !this.win) return
    this.win.webContents.send(channel, payload)
  }

  /** 默认位置：主屏工作区右下角留边（返回的是宠物本体左上角，不是窗口左上角） */
  private defaultPosition(): { x: number; y: number } {
    const area = screen.getPrimaryDisplay().workArea
    const { bodySize, bodyOffset } = petLayout(this.scale)
    return {
      x: area.x + area.width - bodySize.width - bodyOffset.x,
      y: area.y + area.height - bodySize.height - 24,
    }
  }

  private isCursorInsideWindow(): boolean {
    if (!this.win) return false
    const cursor = screen.getCursorScreenPoint()
    const bounds = this.win.getBounds()
    return (
      cursor.x >= bounds.x &&
      cursor.x < bounds.x + bounds.width &&
      cursor.y >= bounds.y &&
      cursor.y < bounds.y + bounds.height
    )
  }

  private startHoverWatch() {
    if (this.hoverWatchTimer !== null) return
    this.hoverWatchTimer = setInterval(() => {
      if (!this.win || !this.interactive) {
        this.stopHoverWatch()
        return
      }
      if (this.dragging) return
      if (!this.isCursorInsideWindow()) {
        this.applyInteractive(false)
        this.send(IPC.petForceLeave, undefined)
      }
    }, HOVER_WATCH_MS)
  }

  private stopHoverWatch() {
    if (this.hoverWatchTimer !== null) {
      clearInterval(this.hoverWatchTimer)
      this.hoverWatchTimer = null
    }
  }

  /**
   * 切换窗口的鼠标穿透态。
   * 切到可交互时先 `setIgnoreMouseEvents(false)` 再 `raise()`：保证 Win32 的 `SetWindowPos`
   * 在清除 `WS_EX_TRANSPARENT` 之后执行，顺带刷新窗口样式缓存并把操作栏抬到任务栏上方。
   */
  private applyInteractive(next: boolean) {
    this.interactive = next
    if (!this.win) {
      this.stopHoverWatch()
      return
    }
    if (next) {
      this.win.setIgnoreMouseEvents(false)
      this.raise()
      this.startHoverWatch()
    } else {
      this.stopHoverWatch()
      this.win.setIgnoreMouseEvents(true, { forward: true })
    }
  }

  private registerIpc() {
    ipcMain.on(IPC.petSetInteractive, (event, interactive: boolean) => {
      if (!this.win || event.sender !== this.win.webContents) return
      // 严格判 `=== true`：`!interactive` 对任何非布尔真值都算出 false，窗口会**永久可交互**、
      // 把桌面上的点击全吃掉——穿透是宠物的默认态，取不到值时必须落回它
      this.applyInteractive(interactive === true)
    })
    ipcMain.handle(IPC.petLeave, (event): boolean => {
      if (!this.win || event.sender !== this.win.webContents) return true
      if (this.dragging) return false
      if (this.isCursorInsideWindow()) {
        // 光标仍在窗口矩形内：属于系统误发的 mouseleave，保持并重申可交互态，避免点击穿透
        if (this.interactive) this.win.setIgnoreMouseEvents(false)
        return false
      }
      this.applyInteractive(false)
      return true
    })
    ipcMain.on(IPC.petDragStart, (_e, p: { x: number; y: number }) => {
      if (!this.win) return
      const [wx, wy] = this.win.getPosition()
      this.dragOffset = { x: p.x - wx, y: p.y - wy }
      this.dragging = true
    })
    ipcMain.on(IPC.petDragMove, (_e, p: { x: number; y: number }) => {
      if (!this.win || !this.dragOffset) return
      const { bodyOffset } = petLayout(this.scale)
      this.placeBodyAt(
        {
          x: p.x - this.dragOffset.x + bodyOffset.x,
          y: p.y - this.dragOffset.y + bodyOffset.y,
        },
        { updateToolbar: false },
      )
    })
    ipcMain.on(IPC.petDragEnd, () => {
      this.dragging = false
      this.dragOffset = null
      if (!this.win) return
      this.recordInteraction("drag")
      const [x, y] = this.win.getPosition()
      const { bodyOffset } = petLayout(this.scale)
      this.settings.setPetPosition({
        x: x + bodyOffset.x,
        y: y + bodyOffset.y,
      })
      this.refreshScale()
      this.refreshToolbar()
      // 松手续播：问状态机此刻的真相，而不是窗口自己记的那份快照（契约 §4）。
      // resume 顺带重锚瞬时态的闹钟——窗口是从头播这一轮的
      this.send(IPC.petSetState, this.resumeState())
    })
    ipcMain.on(IPC.petDoubleClick, () => {
      if (!this.win) return
      this.recordInteraction("double-click")
      this.onDoubleClick()
    })
    ipcMain.on(IPC.petContextMenu, (event) => {
      if (!this.win || event.sender !== this.win.webContents) return
      this.onContextMenu(this.win)
    })
    ipcMain.handle(IPC.petToolbarAction, (event, action) => {
      if (!this.win || event.sender !== this.win.webContents) {
        throw new Error("悬停操作只能由宠物窗口发起")
      }
      if (!isPetToolbarAction(action)) throw new Error("非法的悬停操作")
      try {
        this.onToolbarAction(action)
        return this.toolbarSettings()
      } catch (error) {
        console.error("[tomo] 桌宠悬停操作失败：", error)
        throw error
      }
    })
    ipcMain.on(IPC.petClick, () => {
      // 渲染进程只在「按下了、但始终没越过拖拽阈值」时才发这条 —— 它到达就等于宣告
      // 「这一次按压没有变成拖拽」。若上一次的 petDragEnd 丢了（渲染进程崩溃等），
      // dragging 会永久卡在 true 让 setState 永久静默；今天只害事件通道，有了点击会一起死，
      // 所以在这里顺手清掉
      this.dragging = false
      this.dragOffset = null
      if (!this.win) return
      // 即使状态机拒绝打断（failed 正在播），用户这一下也算一次点击
      this.recordInteraction("click")
      const next = this.clickPet()
      // 必须走 setState（而不是直接 send）：它带着拖拽抑制，绕过它就等于破掉「拖拽最高优先级」
      if (next) this.setState(next)
    })
    ipcMain.on(IPC.petBodyError, (_e, message: string) => {
      console.error(`[tomo] 宠物身体渲染失败：${message}`)
      this.onBodyError(message)
    })
    ipcMain.on(IPC.petActionError, (event, message: string) => {
      if (!this.win || event.sender !== this.win.webContents || typeof message !== "string") return
      console.error(`[tomo] 桌宠操作失败：${message}`)
      this.onActionError(message)
    })
  }
}
