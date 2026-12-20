import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { ABSTRACT_EVENTS } from "../../../src/shared/events"
import { stateDurationMs, type PetState } from "../../../src/shared/pet"
import { IDLE_SILENCE_MS, PET_ACTION, isExtraActionKey, type PetActionTarget } from "../../../src/shared/pet-action"
import { PetStateMachine } from "./PetStateMachine"

describe("PET_ACTION", () => {
  it("没有条目的只有 subagent-*（其余事件都驱动状态，漏配就是漏实现了）", () => {
    const uncovered = ABSTRACT_EVENTS.filter((e) => PET_ACTION[e] === undefined)
    expect([...uncovered].sort()).toEqual(["subagent-start", "subagent-stop"])
  })
})

describe("PetStateMachine", () => {
  // 瞬时态的收尾由本机闹钟推动，所以这里全程用假时钟：不这么做就得真的等 1.2 秒
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  function setup() {
    /** 每次归位时上报出去的状态（等价于「主进程收到后推给宠物窗口」） */
    const ended: PetState[] = []
    const sm = new PetStateMachine({ onTransientEnd: (state) => ended.push(state) })
    return { sm, ended }
  }

  /** 此刻窗口该播什么（契约的 `transient ?? base`）——只读，不动计时 */
  function display(sm: PetStateMachine): PetActionTarget {
    const { base, transient } = sm.getSnapshot()
    return transient ?? base
  }

  /** 让在播的瞬时态按规范表走完，返回归位上报的状态 */
  function playOut(sm: PetStateMachine, ended: PetState[]): PetState {
    const { transient } = sm.getSnapshot()
    if (
      transient === null ||
      isExtraActionKey(transient) ||
      transient === "poke" ||
      transient === "success"
    ) {
      throw new Error("前置条件不成立：当前没有在播的 PetDex 瞬时态")
    }
    vi.advanceTimersByTime(stateDurationMs(transient))
    const state = ended[ended.length - 1]
    if (state === undefined) throw new Error("闹钟到点了却没有上报归位状态")
    return state
  }

  it("完整生命周期：问候 → 工作 → 庆祝 → 归位", () => {
    const { sm, ended } = setup()
    expect(sm.handleEvent("session-start")).toBe("waving")
    expect(playOut(sm, ended)).toBe("idle")
    expect(sm.handleEvent("prompt-submit")).toBe("running")
    expect(sm.handleEvent("post-tool-use")).toBe("running")
    expect(sm.handleEvent("turn-complete")).toBe("jumping")
    expect(playOut(sm, ended)).toBe("idle")
  })

  it("permission-request 进入 waiting，授权后的工具事件自然带离", () => {
    const { sm } = setup()
    sm.handleEvent("prompt-submit")
    expect(sm.handleEvent("permission-request")).toBe("waiting")
    expect(sm.handleEvent("post-tool-use")).toBe("running")
  })

  it("瞬时态播放期间的基础态迁移只更新内部，播完归新基础态", () => {
    const { sm, ended } = setup()
    sm.handleEvent("turn-complete") // base=idle + transient=jumping
    expect(sm.handleEvent("prompt-submit")).toBeNull() // 庆祝播放中，不打断
    expect(sm.getSnapshot().base).toBe("running") // 但内部已迁移
    expect(playOut(sm, ended)).toBe("running") // 播完归新基础态
  })

  it("优先级：failed 可打断 jumping，反之不行", () => {
    const { sm, ended } = setup()
    sm.handleEvent("turn-complete") // jumping 播放中
    expect(sm.handleEvent("post-tool-use-failure")).toBe("failed") // 更高优先级打断
    // 闹钟重排到 failed 自己的时长：接着按 jumping 的剩余时间响会把它掐掉半截
    expect(playOut(sm, ended)).toBe("idle")

    const other = setup()
    other.sm.handleEvent("turn-failure") // failed 播放中
    expect(other.sm.handleEvent("task-completed")).toBeNull() // jumping 打断不了 failed
    expect(other.sm.getSnapshot().transient).toBe("failed")
  })

  it("同级瞬时态不可互相打断（连续失败不重播）", () => {
    const { sm } = setup()
    sm.handleEvent("turn-failure")
    expect(sm.handleEvent("post-tool-use-failure")).toBeNull()
    expect(sm.getSnapshot().transient).toBe("failed")
  })

  it("工具失败不改变基础态（回合未结束仍在工作）", () => {
    const { sm, ended } = setup()
    sm.handleEvent("prompt-submit") // running
    expect(sm.handleEvent("post-tool-use-failure")).toBe("failed")
    expect(sm.getSnapshot().base).toBe("running")
    expect(playOut(sm, ended)).toBe("running")
  })

  it("子代理进出不驱动任何状态，宠物停在原处", () => {
    const { sm } = setup()
    expect(sm.handleEvent("subagent-start")).toBeNull()
    expect(sm.handleEvent("subagent-stop")).toBeNull()
    expect(sm.getSnapshot().base).toBe("idle")

    sm.handleEvent("prompt-submit")
    expect(sm.handleEvent("subagent-start")).toBeNull()
    expect(sm.handleEvent("subagent-stop")).toBeNull()
    expect(sm.getSnapshot().base).toBe("running")
  })

  it("pre-compact 进入 review 并存档，post-compact 归位到压缩前的状态", () => {
    const { sm } = setup()
    sm.handleEvent("prompt-submit") // running
    expect(sm.handleEvent("pre-compact")).toBe("review")
    expect(sm.handleEvent("post-compact")).toBe("running")
    // 存档用掉即清空：再来一次 post-compact 不再有归位依据，停在当前基础态
    expect(sm.handleEvent("post-compact")).toBe("running")
  })

  it("无存档时 post-compact 不猜状态（保持当前基础态）", () => {
    const { sm } = setup()
    expect(sm.handleEvent("post-compact")).toBe("idle")
  })

  it("压缩存档被其间的任何基础态迁移作废（不跳回过期状态）", () => {
    const { sm, ended } = setup()
    sm.handleEvent("prompt-submit") // running
    sm.handleEvent("pre-compact") // review，存档 running
    sm.handleEvent("session-end") // base=idle + 瞬时 waving，存档作废
    playOut(sm, ended)
    expect(sm.handleEvent("post-compact")).toBe("idle")
  })

  it("瞬时态播放中 post-compact 归位不发声，不打断正在播的动画", () => {
    const { sm } = setup()
    sm.handleEvent("turn-complete") // jumping 播放中
    expect(sm.handleEvent("post-compact")).toBeNull()
  })

  it("非抽象事件名直接抛错（投递侧已翻译；能走到这里说明脏数据进了总线，必须可见）", () => {
    const { sm } = setup()
    expect(() => sm.handleEvent("Stop" as never)).toThrow()
  })

  it("此刻该播什么：瞬时态在播就用它，否则基础态", () => {
    const { sm, ended } = setup()
    expect(display(sm)).toBe("idle")
    sm.handleEvent("turn-complete") // base=idle + transient=jumping
    expect(display(sm)).toBe("jumping")
    expect(playOut(sm, ended)).toBe("idle")
    expect(display(sm)).toBe("idle")
  })

  it("被拖拽抢占的瞬时态必须能原样重新播出来——否则 transient 永久卡死", () => {
    // 用户拖拽时渲染进程改播 running-left/right，正在播的跳跃就此从画面上消失；
    // 而卡住的 transient 会让此后每个改基础态的事件都返回 null，宠物显示与 Agent 事实
    // 彻底脱钩。拖拽结束的补发取 resume()，把它重新播一遍并在这一刻重新计时。
    const { sm, ended } = setup()
    sm.handleEvent("turn-complete") // transient=jumping
    expect(sm.handleEvent("prompt-submit")).toBeNull() // 拖拽期间到达：不打断
    expect(sm.getSnapshot().base).toBe("running") // 但内部已经走了
    expect(sm.resume()).toBe("jumping") // 松手续播的必须是跳跃，播完才有归位依据
    expect(playOut(sm, ended)).toBe("running")
    expect(display(sm)).toBe("running")
  })

  it("resume 重锚闹钟：拖拽耗掉的时间不该算进瞬时态里（窗口是从头播的）", () => {
    const { sm, ended } = setup()
    sm.handleEvent("turn-complete") // 840ms 的 jumping
    vi.advanceTimersByTime(500) // 拖拽开始，画面改成 running-left
    expect(sm.resume()).toBe("jumping") // 松手：从头重播
    vi.advanceTimersByTime(stateDurationMs("jumping") - 1)
    expect(ended).toEqual([]) // 按原起点（再 340ms）早就该响了
    vi.advanceTimersByTime(2)
    expect(ended).toEqual(["idle"])
  })

  it("归位后闹钟不再重复触发（只上报一次）", () => {
    const { sm, ended } = setup()
    sm.handleEvent("turn-complete")
    playOut(sm, ended)
    vi.advanceTimersByTime(stateDurationMs("jumping") * 3)
    expect(ended).toEqual(["idle"])
  })

  it("基础态被事件带走后，归位上报的是那一刻的基础态", () => {
    const { sm, ended } = setup()
    sm.handleEvent("turn-complete") // jumping，base=idle
    sm.handleEvent("permission-request") // 播放期间基础态改到 waiting
    expect(playOut(sm, ended)).toBe("waiting")
  })

  it("reset 丢弃旧 Agent 的全部镜像，回到 idle，并清掉在跑的闹钟", () => {
    const { sm, ended } = setup()
    sm.handleEvent("prompt-submit")
    sm.handleEvent("turn-complete") // jumping 在播
    expect(sm.reset()).toBe("idle")
    expect(sm.getSnapshot()).toEqual({ base: "idle", transient: null })
    // 闹钟已随 reset 清掉：切走的 Agent 不该在切换之后突然冒一次归位
    vi.advanceTimersByTime(stateDurationMs("jumping") * 2)
    expect(ended).toEqual([])
  })

  // ------------------------------------------------------------ 用户点击（契约 §4）

  it("点击播交互动作，连续两次不是同一个（点→点同级可打断是规则 2 唯一的例外）", () => {
    const { sm } = setup()
    expect(sm.handleClick()).toBe("waving")
    expect(sm.handleClick()).toBe("jumping")
    expect(sm.handleClick()).toBe("waving")
  })

  it("点击能打断事件源的正向反馈（1.5 > 1）", () => {
    const { sm } = setup()
    expect(sm.handleEvent("turn-complete")).toBe("jumping") // 事件源 jumping（1）
    expect(sm.handleClick()).toBe("waving") // 点击（1.5）打断，并播池子里的第一个
  })

  it("点击打不断 failed（2 > 1.5）：失败是「需要用户知晓」的事实，优先级在用户这一下戳之上", () => {
    const { sm, ended } = setup()
    sm.handleEvent("turn-failure") // failed 在播
    expect(sm.handleClick()).toBeNull()
    expect(sm.getSnapshot().transient).toBe("failed")
    expect(playOut(sm, ended)).toBe("idle")
  })

  it("被挡下的点击不推进轮换游标（没播出去的动作不占池子里的下一格）", () => {
    const { sm, ended } = setup()
    sm.handleEvent("turn-failure")
    expect(sm.handleClick()).toBeNull()
    playOut(sm, ended)
    expect(sm.handleClick()).toBe("waving") // 仍从池子第一个开始
  })

  it("点击不改基础态（它没有资格碰 Agent 的事实镜像）", () => {
    const { sm, ended } = setup()
    sm.handleEvent("prompt-submit") // base=running
    expect(sm.handleClick()).toBe("waving")
    expect(sm.getSnapshot().base).toBe("running")
    expect(playOut(sm, ended)).toBe("running")
  })

  // ------------------------------------------------------------ 空闲小动作（契约 §4）

  it("静默够久才播；播过之后要等够间隔才轮到下一个", () => {
    const { sm } = setup()
    vi.advanceTimersByTime(IDLE_SILENCE_MS - 1)
    expect(sm.pollIdle()).toBeNull() // 还没安静够
    vi.advanceTimersByTime(1)
    expect(sm.pollIdle()).toBe("waving")
    // 动画播完、瞬时态让出来之后再问：间隔是 45~90s，此刻才过了不到 1 秒
    vi.advanceTimersByTime(stateDurationMs("waving"))
    expect(sm.pollIdle()).toBeNull()
  })

  it("基础态不是 idle 就不自娱（Agent 在干活 / 等你授权 / 压缩中）", () => {
    const { sm } = setup()
    sm.handleEvent("prompt-submit") // base=running，同时刷新了活动时刻
    vi.advanceTimersByTime(IDLE_SILENCE_MS)
    expect(sm.pollIdle()).toBeNull()
  })

  it("任何事件都能打断空闲小动作，它谁也打断不了（0.5 是最低层）", () => {
    const { sm } = setup()
    vi.advanceTimersByTime(IDLE_SILENCE_MS)
    expect(sm.pollIdle()).toBe("waving") // 空闲 waving（0.5）
    expect(sm.handleEvent("turn-complete")).toBe("jumping") // 事件 jumping（1）打断它
  })

  it("点击也能打断空闲小动作（1.5 > 0.5）", () => {
    const { sm } = setup()
    vi.advanceTimersByTime(IDLE_SILENCE_MS)
    expect(sm.pollIdle()).toBe("waving")
    expect(sm.handleClick()).toBe("jumping")
  })

  it("点击算「有动静」，会把静默计时重新起算", () => {
    const { sm } = setup()
    vi.advanceTimersByTime(IDLE_SILENCE_MS - 1000)
    expect(sm.handleClick()).toBe("waving")
    vi.advanceTimersByTime(stateDurationMs("waving"))
    vi.advanceTimersByTime(IDLE_SILENCE_MS - 1000) // 距那次点击还差 1 秒
    expect(sm.pollIdle()).toBeNull()
    vi.advanceTimersByTime(1000)
    expect(sm.pollIdle()).not.toBeNull()
  })

  it("不驱动状态的 subagent-* 同样算「有动静」——后台跑着子任务时宠物不该自娱", () => {
    const { sm } = setup()
    vi.advanceTimersByTime(IDLE_SILENCE_MS - 1000)
    expect(sm.handleEvent("subagent-start")).toBeNull() // 基础态纹丝不动
    vi.advanceTimersByTime(IDLE_SILENCE_MS - 1)
    expect(sm.pollIdle()).toBeNull() // 基础态仍是 idle，但刚有动静
  })

  it("reset 把空闲记账与轮换游标一并清零", () => {
    const { sm, ended } = setup()
    vi.advanceTimersByTime(IDLE_SILENCE_MS)
    expect(sm.pollIdle()).toBe("waving")
    playOut(sm, ended)
    sm.reset()
    vi.advanceTimersByTime(IDLE_SILENCE_MS - 1)
    expect(sm.pollIdle()).toBeNull() // 静默从头算
    expect(sm.handleClick()).toBe("waving") // 游标也归零
  })

  // ------------------------------------------------------------ resume 的成因分流（契约 §4）

  it("resume 补播事件源的瞬时态（拖拽没让它从画面上消失）", () => {
    const { sm, ended } = setup()
    sm.handleEvent("turn-complete")
    vi.advanceTimersByTime(300) // 拖拽开始，画面被抢占
    expect(sm.resume()).toBe("jumping")
    expect(playOut(sm, ended)).toBe("idle")
  })

  it("resume 丢弃点击的瞬时态：补播几秒前的一次按压是撒谎，还会挡掉真正的 Agent 动画", () => {
    const { sm, ended } = setup()
    expect(sm.handleClick()).toBe("waving")
    vi.advanceTimersByTime(200)
    expect(sm.resume()).toBe("idle")
    expect(sm.getSnapshot().transient).toBeNull()
    // 闹钟随丢弃一并清掉：不会补一次迟到的归位
    vi.advanceTimersByTime(stateDurationMs("waving") * 2)
    expect(ended).toEqual([])
  })

  it("resume 丢弃空闲小动作（没人看见的自娱没有补播的道理）", () => {
    const { sm } = setup()
    vi.advanceTimersByTime(IDLE_SILENCE_MS)
    expect(sm.pollIdle()).toBe("waving")
    expect(sm.resume()).toBe("idle")
    expect(sm.getSnapshot().transient).toBeNull()
  })

  it("WebM 身体：点击与空闲池自动纳入 extras，并按视频真实时长归位", () => {
    const { sm, ended } = setup()
    sm.setBody({
      kind: "webm",
      coverUrl: "tomo-res://char/1/cover.webp",
      states: {
        idle: [{ url: "tomo-res://char/1/states/idle.webm", durationMs: 2000 }],
        waving: [{ url: "tomo-res://char/1/states/waving.webm", durationMs: 3200 }],
      },
      extras: [{ url: "tomo-res://char/1/states/extra-tea.webm", durationMs: 4100 }],
      meta: { width: 384, height: 416, codec: "V_VP9" },
    })

    // 第一次点击：waving（3200ms）
    expect(sm.handleClick()).toBe("waving")
    vi.advanceTimersByTime(3199)
    expect(ended).toEqual([])
    vi.advanceTimersByTime(1)
    expect(ended).toEqual(["idle"])

    // 第二次点击：extra:0（4100ms）
    expect(sm.handleClick()).toBe("extra:0")
    vi.advanceTimersByTime(4099)
    expect(ended).toEqual(["idle"])
    vi.advanceTimersByTime(1)
    expect(ended).toEqual(["idle", "idle"])
  })

  it("WebM 身体：事件源 jumping 播 success，点击池包含 waving / poke / success 并各自按视频时长归位", () => {
    const { sm, ended } = setup()
    sm.setBody({
      kind: "webm",
      coverUrl: "tomo-res://char/1/cover.webp",
      states: {
        idle: [{ url: "tomo-res://char/1/states/idle.webm", durationMs: 2000 }],
        success: [{ url: "tomo-res://char/1/states/success.webm", durationMs: 2400 }],
        poke: [{ url: "tomo-res://char/1/states/poke.webm", durationMs: 1800 }],
        waving: [{ url: "tomo-res://char/1/states/waving.webm", durationMs: 3200 }],
      },
      extras: [],
      meta: { width: 384, height: 416, codec: "V_VP9" },
    })

    expect(sm.handleEvent("turn-complete")).toBe("success")
    vi.advanceTimersByTime(2399)
    expect(ended).toEqual([])
    vi.advanceTimersByTime(1)
    expect(ended).toEqual(["idle"])

    expect(sm.handleClick()).toBe("waving")
    vi.advanceTimersByTime(3200)
    expect(sm.handleClick()).toBe("poke")
    vi.advanceTimersByTime(1799)
    expect(ended).toEqual(["idle", "idle"])
    vi.advanceTimersByTime(1)
    expect(ended).toEqual(["idle", "idle", "idle"])
    expect(sm.handleClick()).toBe("success")
    vi.advanceTimersByTime(2399)
    expect(ended).toEqual(["idle", "idle", "idle"])
    vi.advanceTimersByTime(1)
    expect(ended).toEqual(["idle", "idle", "idle", "idle"])
  })

  it("WebM 缺 success：事件源 jumping 不借用 poke/waving，基础态照常归位", () => {
    const { sm, ended } = setup()
    sm.setBody({
      kind: "webm",
      coverUrl: "tomo-res://char/1/cover.webp",
      states: {
        idle: [{ url: "tomo-res://char/1/states/idle.webm", durationMs: 2000 }],
        poke: [{ url: "tomo-res://char/1/states/poke.webm", durationMs: 1800 }],
        waving: [{ url: "tomo-res://char/1/states/waving.webm", durationMs: 3200 }],
      },
      extras: [],
      meta: { width: 384, height: 416, codec: "V_VP9" },
    })

    expect(sm.handleEvent("turn-complete")).toBe("idle")
    expect(sm.getSnapshot()).toEqual({ base: "idle", transient: null })
    expect(ended).toEqual([])
    expect(sm.handleClick()).toBe("waving")
    vi.advanceTimersByTime(3200)
    expect(sm.handleClick()).toBe("poke")
  })

  it("残缺 WebM 包缺少 failed 时不借用正向动作，但基础态照常归位", () => {
    const { sm } = setup()
    sm.setBody({
      kind: "webm",
      coverUrl: "tomo-res://char/1/cover.webp",
      states: {
        idle: [{ url: "tomo-res://char/1/states/idle.webm", durationMs: 2000 }],
        waving: [{ url: "tomo-res://char/1/states/waving.webm", durationMs: 1500 }],
      },
      extras: [],
      meta: { width: 384, height: 416, codec: "V_VP9" },
    })

    expect(sm.handleEvent("prompt-submit")).toBe("running")
    expect(sm.handleEvent("turn-failure")).toBe("idle")
    expect(sm.getSnapshot()).toEqual({ base: "idle", transient: null })
  })
})
