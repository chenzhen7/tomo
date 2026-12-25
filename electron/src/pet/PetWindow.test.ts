import type { EventEmitter } from "node:events"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  BrowserWindow,
  ipcMain,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  type Rectangle,
} from "electron"

import { petLayout } from "../../../src/shared/pet"
import type { SettingsRepository } from "../database/repository/SettingsRepository"
import { IPC } from "../ipc-channels"
import { PetWindow } from "./PetWindow"

interface TestWindow {
  bounds: Rectangle
  webContents: EventEmitter & { send: ReturnType<typeof vi.fn> }
  setBounds: ReturnType<typeof vi.fn>
  showInactive: ReturnType<typeof vi.fn>
  setAlwaysOnTop: ReturnType<typeof vi.fn>
  setIgnoreMouseEvents: ReturnType<typeof vi.fn>
  moveTop: ReturnType<typeof vi.fn>
  destroyed: boolean
}

const state = vi.hoisted(() => ({
  windows: [] as TestWindow[],
  screen: null as unknown as EventEmitter,
  powerMonitor: null as unknown as EventEmitter,
  cursor: { x: 0, y: 0 },
}))

vi.mock("electron", async () => {
  const { EventEmitter } = await import("node:events")
  const display = {
    workArea: { x: 0, y: 0, width: 1920, height: 1032 },
    bounds: { x: 0, y: 0, width: 1920, height: 1080 },
  }
  const screen = Object.assign(new EventEmitter(), {
    getPrimaryDisplay: () => display,
    getDisplayNearestPoint: () => display,
    getCursorScreenPoint: () => state.cursor,
  })
  const powerMonitor = new EventEmitter()
  state.screen = screen
  state.powerMonitor = powerMonitor
  return {
    app: { isPackaged: true },
    ipcMain: { on: vi.fn(), handle: vi.fn() },
    screen,
    powerMonitor,
    BrowserWindow: class extends EventEmitter {
      bounds: Rectangle
      webContents = Object.assign(new EventEmitter(), { send: vi.fn() })
      setBounds = vi.fn((next: Rectangle) => {
        this.bounds = next
      })
      showInactive = vi.fn()
      setAlwaysOnTop = vi.fn()
      setIgnoreMouseEvents = vi.fn()
      moveTop = vi.fn()
      constructor(options: { width: number; height: number }) {
        super()
        this.bounds = {
          x: 0,
          y: 0,
          width: options.width,
          height: options.height,
        }
        state.windows.push(this)
      }
      getPosition() {
        return [this.bounds.x, this.bounds.y]
      }
      getBounds() {
        return { ...this.bounds }
      }
      /**
       * 模拟 electron#9477 的真实行为：Windows 125%/150% 缩放下，透明无边框窗口每次
       * `setPosition` 高度 +1。拖拽一旦走这个 API，用例里的窗口就会越拖越高。
       */
      setPosition(x: number, y: number) {
        this.bounds = { ...this.bounds, x, y, height: this.bounds.height + 1 }
      }
      setVisibleOnAllWorkspaces() {}
      loadFile() {
        return Promise.resolve()
      }
      destroyed = false
      destroy() {
        this.destroyed = true
        this.emit("closed")
      }
      static getAllWindows() {
        return state.windows
      }
    },
  }
})

function setup(scale = 100, withSource = true) {
  let savedScale = scale
  let position = { x: 500, y: 600 }
  const settings = {
    getPetScale: () => savedScale,
    getPetPosition: () => position,
    setPetPosition: vi.fn((next: { x: number; y: number }) => {
      position = next
    }),
    getPetToolbarPosition: () => "bottom",
    getGuard: () => ({ muted: false }),
    getPetBubbleSettings: () => ({
      style: "comic",
      font: "kuaile",
      fontSize: 14,
    }),
    getPetOutlineStyle: () => "white",
  }
  const pet = new PetWindow(settings as unknown as SettingsRepository, {
    resumeState: () => "idle",
    clickPet: () => "waving",
  })
  if (withSource) pet.applySource("tomo-res://char/1/spritesheet.png")
  const win = BrowserWindow.getAllWindows()[0] as unknown as TestWindow
  const ready = () => win.webContents.emit("did-finish-load")
  return {
    pet,
    win,
    settings,
    ready,
    setScale: (value: number) => {
      savedScale = value
    },
  }
}

function emit(channel: string, payload?: unknown, sender?: unknown) {
  const registration = vi
    .mocked(ipcMain.on)
    .mock.calls.find(([name]) => name === channel)
  if (!registration) throw new Error(`未注册 ${channel}`)
  const event = (
    sender !== undefined
      ? { sender }
      : { sender: state.windows.at(-1)?.webContents }
  ) as unknown as IpcMainEvent
  registration[1](event, payload)
}

function invoke(channel: string, payload?: unknown, sender?: unknown): unknown {
  const registration = vi
    .mocked(ipcMain.handle)
    .mock.calls.find(([name]) => name === channel)
  if (!registration) throw new Error(`未注册 handle ${channel}`)
  const event = (
    sender !== undefined
      ? { sender }
      : { sender: state.windows.at(-1)?.webContents }
  ) as unknown as IpcMainInvokeEvent
  return registration[1](event, payload)
}

beforeEach(() => {
  vi.clearAllMocks()
  state.windows.length = 0
  state.cursor = { x: 0, y: 0 }
  // PetWindow 在构造时挂 screen / powerMonitor 监听；不清掉会让上一个用例的实例也响应事件
  state.screen.removeAllListeners()
  state.powerMonitor.removeAllListeners()
})

describe("PetWindow 展示大小", () => {
  it("首次显示和重建窗口都读取已保存的大小，并在图集之前下发尺寸", () => {
    const { pet, win, ready } = setup(150)
    expect(win.bounds.width).toBe(416)
    expect(win.bounds.height).toBe(486)
    ready()
    expect(win.webContents.send.mock.calls[0]).toEqual([IPC.petSetScale, 150])
    expect(win.showInactive).toHaveBeenCalledOnce()
    pet.applySource(null)
    pet.applySource("tomo-res://char/2/spritesheet.png")
    const next = state.windows[1]
    expect(next.bounds.width).toBe(416)
    next.webContents.emit("did-finish-load")
    expect(next.webContents.send).toHaveBeenCalledWith(IPC.petSetScale, 150)
  })

  it("实时缩放保持脚底中点、保存新位置，不重建窗口或重载图集", () => {
    const { pet, win, ready, settings, setScale } = setup()
    ready()
    win.webContents.send.mockClear()
    setScale(150)
    pet.refreshScale()
    expect(win.bounds).toEqual({ x: 388, y: 368, width: 416, height: 486 })
    expect(settings.getPetPosition()).toEqual({ x: 452, y: 496 })
    expect(win.webContents.send).toHaveBeenCalledWith(IPC.petSetScale, 150)
    expect(
      win.webContents.send.mock.calls.some(
        ([name]) => name === IPC.petSetSource
      )
    ).toBe(false)
    expect(state.windows).toHaveLength(1)
    setScale(100)
    pet.refreshScale()
    expect(settings.getPetPosition()).toEqual({ x: 500, y: 600 })
    const updates = win.setBounds.mock.calls.length
    pet.refreshScale()
    expect(win.setBounds).toHaveBeenCalledTimes(updates)
  })

  it("加载期间更改尺寸不会丢失，页面就绪时发送最新值", () => {
    const { pet, win, ready, setScale } = setup()
    setScale(50)
    pet.refreshScale()
    expect(win.webContents.send).not.toHaveBeenCalled()
    ready()
    expect(win.webContents.send).toHaveBeenCalledWith(IPC.petSetScale, 50)
    expect(win.bounds.height).toBe(278)
  })

  it("拖拽期间推迟缩放，松手后使用最新尺寸，恢复状态机动画", () => {
    const { pet, win, ready, settings, setScale } = setup()
    ready()
    emit(IPC.petDragStart, { x: 550, y: 700 })
    setScale(50)
    const updates = win.setBounds.mock.calls.length
    pet.refreshScale()
    // 建窗时的落位本来就走 setBounds；这里断言的是拖拽期间的本次缩放没有动窗口
    expect(win.setBounds).toHaveBeenCalledTimes(updates)
    emit(IPC.petDragMove, { x: 650, y: 750 })
    emit(IPC.petDragEnd)
    expect(pet.isDragging).toBe(false)
    expect(settings.getPetPosition()).toEqual({ x: 648, y: 754 })
    expect(win.webContents.send).toHaveBeenCalledWith(IPC.petSetScale, 50)
    expect(win.webContents.send).toHaveBeenCalledWith(IPC.petSetState, "idle")
  })

  it("拖拽移动保持窗口尺寸：反复移动不会把它越拖越高", () => {
    const { win, ready } = setup()
    ready()
    const { windowSize } = petLayout(100)
    emit(IPC.petDragStart, { x: 550, y: 700 })
    for (let i = 0; i < 20; i++) {
      emit(IPC.petDragMove, { x: 550 + i * 3, y: 700 + i * 3 })
    }
    emit(IPC.petDragEnd)
    // 缩放的显示器上 setPosition 每次 +1px（electron#9477）：这里断言走的是固定尺寸的 setBounds
    expect(win.bounds.width).toBe(windowSize.width)
    expect(win.bounds.height).toBe(windowSize.height)
  })

  it("拖拽移动期间不下发工具栏 IPC，松手后仅在变化时刷新", () => {
    const { pet, win, ready } = setup()
    ready()
    win.webContents.send.mockClear()
    emit(IPC.petDragStart, { x: 550, y: 700 })
    for (let i = 0; i < 10; i++) {
      emit(IPC.petDragMove, { x: 550 + i * 5, y: 700 + i * 5 })
    }
    expect(
      win.webContents.send.mock.calls.some(([name]) => name === IPC.petToolbarSettings)
    ).toBe(false)
    emit(IPC.petDragEnd)
    // 未改变位置/静音时去重，不再发重复 IPC
    expect(
      win.webContents.send.mock.calls.some(([name]) => name === IPC.petToolbarSettings)
    ).toBe(false)
    // 强制刷新仍会下发（如窗口重建后）
    pet.refreshToolbar(true)
    expect(
      win.webContents.send.mock.calls.filter(([name]) => name === IPC.petToolbarSettings)
    ).toHaveLength(1)
  })

  it("缩放后的位置重置和贴边拖拽使用当前尺寸", () => {
    const { pet, win, ready, settings, setScale } = setup()
    ready()
    setScale(150)
    pet.refreshScale()
    pet.resetPosition()
    expect(win.bounds).toEqual({ x: 1504, y: 568, width: 416, height: 486 })
    emit(IPC.petDragStart, { x: 1600, y: 800 })
    emit(IPC.petDragMove, { x: 5000, y: 5000 })
    emit(IPC.petDragEnd)
    const { bodySize } = petLayout(150)
    const body = settings.getPetPosition()
    expect(body.x + bodySize.width).toBe(1920)
    expect(body.y + bodySize.height).toBe(1032)
    expect(win.bounds.y + win.bounds.height).toBeLessThanOrEqual(1080)
  })
})

describe("显示模式变化后的窗口自愈", () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it("显示模式稳定后销毁并重建窗口，重新下发图集与状态", () => {
    const { win, ready } = setup()
    ready()

    state.screen.emit("display-metrics-changed")
    vi.advanceTimersByTime(1000)

    expect(win.destroyed).toBe(true)
    expect(state.windows).toHaveLength(2)
    const next = state.windows[1]
    next.webContents.emit("did-finish-load")
    expect(next.webContents.send).toHaveBeenCalledWith(
      IPC.petSetSource,
      "tomo-res://char/1/spritesheet.png"
    )
    expect(next.webContents.send).toHaveBeenCalledWith(IPC.petSetState, "idle")
    expect(next.showInactive).toHaveBeenCalled()
  })

  it("同一轮显示变化的连续事件只重建一次", () => {
    const { ready } = setup()
    ready()

    // 分辨率、工作区、刷新率会各发一次，间隔小于防抖窗口
    state.screen.emit("display-metrics-changed")
    vi.advanceTimersByTime(200)
    state.screen.emit("display-metrics-changed")
    vi.advanceTimersByTime(200)
    state.screen.emit("display-metrics-changed")
    vi.advanceTimersByTime(1000)

    expect(state.windows).toHaveLength(2)
  })

  it("没有宠物窗口时显示变化不会凭空建窗", () => {
    setup(100, false)

    state.screen.emit("display-metrics-changed")
    vi.advanceTimersByTime(1000)

    expect(state.windows).toHaveLength(0)
  })

  it("防抖期间宠物被关闭，不会再被重建拉回来", () => {
    const { pet, win, ready } = setup()
    ready()

    state.screen.emit("display-metrics-changed")
    pet.applySource(null)
    vi.advanceTimersByTime(1000)

    expect(win.destroyed).toBe(true)
    expect(state.windows).toHaveLength(1)
  })

  it("锁屏解锁、休眠唤醒、显示器增删和渲染进程异常退出都会重建窗口", () => {
    const { win: w0, ready } = setup()
    ready()

    state.powerMonitor.emit("unlock-screen")
    vi.advanceTimersByTime(1000)
    expect(w0.destroyed).toBe(true)
    expect(state.windows).toHaveLength(2)

    const w1 = state.windows[1]
    w1.webContents.emit("did-finish-load")
    state.powerMonitor.emit("resume")
    vi.advanceTimersByTime(1000)
    expect(w1.destroyed).toBe(true)
    expect(state.windows).toHaveLength(3)

    const w2 = state.windows[2]
    w2.webContents.emit("did-finish-load")
    state.screen.emit("display-added")
    vi.advanceTimersByTime(200)
    state.screen.emit("display-removed")
    vi.advanceTimersByTime(1000)
    expect(w2.destroyed).toBe(true)
    expect(state.windows).toHaveLength(4)

    const w3 = state.windows[3]
    w3.webContents.emit("did-finish-load")
    w3.webContents.emit("render-process-gone", {}, { reason: "crashed", exitCode: 1 })
    vi.advanceTimersByTime(1000)
    expect(w3.destroyed).toBe(true)
    expect(state.windows).toHaveLength(5)
  })
})

describe("鼠标穿透切换与误发 mouseleave 防护", () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it("切到可交互时先解除穿透再置顶，并在就绪显示后重新确认穿透态", () => {
    const { win, ready } = setup()
    ready()
    expect(win.setIgnoreMouseEvents).toHaveBeenLastCalledWith(true, {
      forward: true,
    })

    win.setIgnoreMouseEvents.mockClear()
    win.setAlwaysOnTop.mockClear()
    win.moveTop.mockClear()

    emit(IPC.petSetInteractive, true)
    expect(win.setIgnoreMouseEvents).toHaveBeenCalledWith(false)
    expect(win.setAlwaysOnTop).toHaveBeenCalledWith(true, "screen-saver")
    expect(win.moveTop).toHaveBeenCalledOnce()
    // setIgnoreMouseEvents(false) 必须在 raise() 之前执行
    expect(win.setIgnoreMouseEvents.mock.invocationCallOrder[0]).toBeLessThan(
      win.setAlwaysOnTop.mock.invocationCallOrder[0],
    )

    emit(IPC.petSetInteractive, false)
    expect(win.setIgnoreMouseEvents).toHaveBeenLastCalledWith(true, {
      forward: true,
    })
  })

  it("忽略非当前窗口发来的 petSetInteractive", () => {
    const { win, ready } = setup()
    ready()
    win.setIgnoreMouseEvents.mockClear()

    emit(IPC.petSetInteractive, true, {})
    expect(win.setIgnoreMouseEvents).not.toHaveBeenCalled()
  })

  it("petLeave 在光标仍位于窗口矩形内时判定为误发并保持可交互，离开窗口后才恢复穿透", () => {
    const { win, ready } = setup()
    ready()
    emit(IPC.petSetInteractive, true)
    win.setIgnoreMouseEvents.mockClear()

    // 光标仍在窗口内部：误发的 mouseleave 不应切回穿透
    state.cursor = { x: win.bounds.x + 50, y: win.bounds.y + 50 }
    expect(invoke(IPC.petLeave)).toBe(false)
    expect(win.setIgnoreMouseEvents).toHaveBeenLastCalledWith(false)

    // 光标真正移出窗口：恢复穿透并返回 true
    state.cursor = { x: win.bounds.x - 10, y: win.bounds.y - 10 }
    expect(invoke(IPC.petLeave)).toBe(true)
    expect(win.setIgnoreMouseEvents).toHaveBeenLastCalledWith(true, {
      forward: true,
    })
  })

  it("悬停期间系统漏发 mouseleave 时，边界看门狗在光标移出窗口后自动恢复穿透并通知渲染进程", () => {
    const { win, ready } = setup()
    ready()
    state.cursor = { x: win.bounds.x + 50, y: win.bounds.y + 50 }
    emit(IPC.petSetInteractive, true)
    win.setIgnoreMouseEvents.mockClear()
    win.webContents.send.mockClear()

    // 光标仍在窗口内：保持可交互
    vi.advanceTimersByTime(300)
    expect(win.setIgnoreMouseEvents).not.toHaveBeenCalled()

    // 光标移出窗口但未收到 DOM mouseleave：看门狗自动收尾
    state.cursor = { x: win.bounds.x + win.bounds.width + 20, y: win.bounds.y }
    vi.advanceTimersByTime(200)
    expect(win.setIgnoreMouseEvents).toHaveBeenCalledWith(true, {
      forward: true,
    })
    expect(win.webContents.send).toHaveBeenCalledWith(
      IPC.petForceLeave,
      undefined,
    )
  })

  it("拖拽期间光标越出窗口边界时，看门狗和 petLeave 都不会中断拖拽", () => {
    const { win, ready } = setup()
    ready()
    state.cursor = { x: win.bounds.x + 50, y: win.bounds.y + 50 }
    emit(IPC.petSetInteractive, true)
    emit(IPC.petDragStart, { x: 550, y: 700 })
    win.setIgnoreMouseEvents.mockClear()
    win.webContents.send.mockClear()

    state.cursor = { x: 0, y: 0 }
    expect(invoke(IPC.petLeave)).toBe(false)
    vi.advanceTimersByTime(500)
    expect(win.setIgnoreMouseEvents).not.toHaveBeenCalled()
    expect(win.webContents.send).not.toHaveBeenCalledWith(
      IPC.petForceLeave,
      undefined,
    )
  })
})
