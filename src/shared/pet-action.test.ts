import { describe, expect, it } from "vitest"

import { ABSTRACT_EVENTS, isReachable, NATIVE_TO_ABSTRACT } from "./events"
import type { AbstractEvent } from "./events"
import type { AgentId } from "./types"
import {
  IDLE_INTERVAL_MS,
  INTERACTION_ACTIONS,
  INTERACTION_DRIVERS,
  canInterrupt,
  eventsDriving,
  nextIdleDelayMs,
  PET_ACTION,
  PET_STATE_KIND,
  WEBM_INTERACTION_DRIVERS,
  WEBM_STATE_KIND,
  RESTORE_EVENTS,
  TRANSIENT_PRIORITY,
  transientPriority,
  type TransientOrigin,
  type TransientState,
} from "./pet-action"
import { PET_STATE_ROWS, WEBM_ALL_STATES, WEBM_STATE_LABEL, type PetState } from "./pet"

describe("PET_STATE_KIND", () => {
  it("9 个 PetDex 状态行全覆盖，无多无漏", () => {
    expect(Object.keys(PET_STATE_KIND).sort()).toEqual([...PET_STATE_ROWS].sort())
  })

  it("分类与契约 §1 一致：4 基础态 / 3 瞬时态 / 2 拖拽态", () => {
    const byKind = (k: string) =>
      Object.entries(PET_STATE_KIND)
        .filter(([, v]) => v === k)
        .map(([s]) => s)
        .sort()
    expect(byKind("base")).toEqual(["idle", "review", "running", "waiting"])
    expect(byKind("transient")).toEqual(["failed", "jumping", "waving"])
    expect(byKind("drag")).toEqual(["running-left", "running-right"])
  })

  it("瞬时态优先级表与分类对齐（failed 高于正向反馈）", () => {
    expect(Object.keys(TRANSIENT_PRIORITY).sort()).toEqual(["failed", "jumping", "waving"])
    expect(TRANSIENT_PRIORITY.failed).toBeGreaterThan(TRANSIENT_PRIORITY.jumping)
    expect(TRANSIENT_PRIORITY.jumping).toBeGreaterThanOrEqual(TRANSIENT_PRIORITY.waving)
  })
})

describe("WEBM_STATE_KIND", () => {
  it("WebM 状态表与分类对齐：poke 与 success 均为瞬时态", () => {
    expect(Object.keys(WEBM_STATE_KIND).sort()).toEqual([...WEBM_ALL_STATES].sort())
    expect(WEBM_STATE_KIND.poke).toBe("transient")
    expect(WEBM_STATE_KIND.success).toBe("transient")
    expect(WEBM_ALL_STATES).toContain("poke")
    expect(WEBM_ALL_STATES).toContain("success")
    expect(WEBM_ALL_STATES).not.toContain("jumping")
    expect(WEBM_STATE_LABEL.poke).toBe("戳一戳")
    expect(WEBM_STATE_LABEL.success).toBe("成功")
  })

  it("WebM 事件之外的来源按拆分后的动作键记录：waving / poke / success 均来自点击/空闲", () => {
    expect(Object.keys(WEBM_INTERACTION_DRIVERS).sort()).toEqual([...WEBM_ALL_STATES].sort())
    expect(WEBM_INTERACTION_DRIVERS.poke).toEqual(["点击宠物", "空闲小动作"])
    expect(WEBM_INTERACTION_DRIVERS.success).toEqual(["点击宠物", "空闲小动作"])
    expect(WEBM_INTERACTION_DRIVERS.waving).toEqual(["点击宠物", "空闲小动作"])
  })
})

describe("eventsDriving（管理界面宠物栏的反查）", () => {
  it("拖拽态不由任何事件驱动", () => {
    expect(eventsDriving("running-left")).toEqual([])
    expect(eventsDriving("running-right")).toEqual([])
  })

  it("每个非拖拽状态都至少有一个驱动事件（不存在只说得出名字、答不出出处的那一行）", () => {
    for (const [state, kind] of Object.entries(PET_STATE_KIND)) {
      if (kind === "drag") continue
      expect(eventsDriving(state as typeof PET_STATE_ROWS[number]).length, state).toBeGreaterThan(0)
    }
  })

  it("不驱动状态的事件不进任何状态的反查结果", () => {
    expect(PET_ACTION["subagent-start"]).toBeUndefined()
    expect(PET_ACTION["subagent-stop"]).toBeUndefined()
    expect(eventsDriving("review")).toEqual(["pre-compact"])
    expect(eventsDriving("running")).not.toContain("subagent-stop")
  })

  it("反查结果是 PET_ACTION 的函数，不是手写清单", () => {
    for (const state of PET_STATE_ROWS) {
      const expected = ABSTRACT_EVENTS.filter(
        (e) => PET_ACTION[e]?.base === state || PET_ACTION[e]?.transient === state,
      )
      expect(eventsDriving(state)).toEqual(expected)
    }
  })

  it("同时命中基础态与瞬时态的事件在两处各出现一次（是事实，不是重复计数）", () => {
    // session-start: base idle + transient waving
    expect(eventsDriving("idle")).toContain("session-start")
    expect(eventsDriving("waving")).toContain("session-start")
  })
})

/**
 * 各家 Agent 够得到哪些宠物状态——把 [事件状态映射契约] 核心结论 3 的那张表钉在代码上。
 *
 * 为什么要测：这张表原本只活在散文里，而"某家 Agent 能不能到某个状态"是**两个表相乘**的结果
 * （NATIVE_TO_ABSTRACT × PET_ACTION），人眼推演极易出错——`post-tool-use` 这类一个事件
 * 驱动一个状态、与 `prompt-submit` 并列的关系，漏看一条就会得出"某家永远进不了 running"的错觉。
 * 测试只断言**缺口**（= 显式事实），全通的那些不逐条列举——断言越少越不会被顺手改绿。
 */
describe("各 Agent 的状态可达性（= NATIVE_TO_ABSTRACT × PET_ACTION）", () => {
  /** 该 Agent 能到达的全部宠物状态（含瞬时态）；拖拽态不由事件驱动，恒为空 */
  const reachableStates = (agent: AgentId): Set<string> => {
    const states = new Set<string>()
    for (const event of ABSTRACT_EVENTS) {
      if (!isReachable(agent, event)) continue
      const action = PET_ACTION[event]
      if (action?.base) states.add(action.base)
      if (action?.transient) states.add(action.transient)
    }
    return states
  }

  it("一个事件可能驱动多个状态——按 base/transient 分开取，不是二选一", () => {
    // 反例守卫：若哪天有人把「取状态」写成只读 action.base，session-start 的 waving 会凭空消失
    expect(PET_ACTION["session-start"]).toEqual({ base: "idle", transient: "waving" })
    expect(reachableStates("claude-code")).toContain("waving")
  })

  it("缺口逐家显式：codex 够不到 failed、cursor 够不到 waiting、opencode 够不到 review", () => {
    // codex 没有工具失败也没有回合失败事件
    expect(reachableStates("codex")).not.toContain("failed")
    // cursor 没有权限请求事件
    expect(reachableStates("cursor")).not.toContain("waiting")
    // opencode 没有 pre-compact（只有 session.compacted → post-compact），而 review 只由它驱动
    expect(reachableStates("opencode")).not.toContain("review")
  })

  it("running 不是 prompt-submit 的专属：post-tool-use 就能到（opencode 两条路都有）", () => {
    for (const [agent, reachable] of [
      ["opencode", true],
      ["codex", true],
      ["claude-code", true],
    ] as const) {
      expect(reachableStates(agent).has("running"), agent).toBe(reachable)
    }
    expect(PET_ACTION["post-tool-use"]).toEqual({ base: "running" })
    expect(NATIVE_TO_ABSTRACT.opencode["tool.execute.after"]).toBe("post-tool-use")
  })

  it("缺口只出现在契约写明的那几处——多出来一条就说明映射被改了", () => {
    const gaps: Record<string, string[]> = {}
    for (const agent of Object.keys(NATIVE_TO_ABSTRACT) as AgentId[]) {
      const states = reachableStates(agent)
      const missing = ["idle", "running", "waiting", "review", "waving", "jumping", "failed"].filter(
        (s) => !states.has(s),
      )
      if (missing.length) gaps[agent] = missing
    }
    expect(gaps).toEqual({
      codex: ["failed"],
      opencode: ["review"],
      cursor: ["waiting"],
      grok: ["waiting"],
      "gemini-cli": ["waiting", "failed"],
      antigravity: ["waiting", "review", "failed"],
      windsurf: ["waiting", "review", "waving", "failed"],
      trae: ["waiting", "review", "failed"],
      // Kiro 只写基础 trigger：没有权限 / 压缩事件
      kiro: ["waiting", "review", "failed"],
      // ZCode 没有压缩事件
      zcode: ["review"],
      // Pi 没有权限请求事件
      pi: ["waiting"],
      // MiniMax 没有工具失败 / 回合失败事件
      minimax: ["failed"],
      // DSH 没有压缩事件
      "deepseek-harness": ["review"],
    })
  })
})

/**
 * 压缩事件的不对称——[事件状态映射契约] 核心结论 3 / §5 写明这是**已知并接受的边界**（决策 27）。
 * 「已知」要被钉住才算数：够不够得到是 `NATIVE_TO_ABSTRACT` 的函数，改任何一家的映射都得先撞上这两条。
 * 注意这不是缺口（缺口是「这家没有这个语义」），是**缺对偶事件**——有前者存档不释放，有后者空转。
 */
describe("压缩事件的不对称（已知边界，决策 27）", () => {
  const lacking = (event: AbstractEvent) =>
    (Object.keys(NATIVE_TO_ABSTRACT) as AgentId[]).filter((a) => !isReachable(a, event)).sort()

  it("pre-compact 只有 opencode / antigravity / trae / windsurf / kiro / zcode 够不到 —— 它们的 post-compact 到达时永远无存档可恢复", () => {
    expect(lacking("pre-compact")).toEqual([
      "antigravity",
      "deepseek-harness",
      "kiro",
      "opencode",
      "trae",
      "windsurf",
      "zcode",
    ])
  })

  it("post-compact 只有 antigravity / copilot / cursor / gemini-cli / trae / windsurf / kiro / zcode 够不到 —— 存档要等下一个改基础态的事件才释放", () => {
    expect(lacking("post-compact")).toEqual([
      "antigravity",
      "copilot",
      "cursor",
      "deepseek-harness",
      "gemini-cli",
      "kiro",
      "trae",
      "windsurf",
      "zcode",
    ])
  })
})

describe("RESTORE_EVENTS（只归位、不驱动状态）", () => {
  it("当前只有 post-compact", () => {
    expect([...RESTORE_EVENTS]).toEqual(["post-compact"])
  })

  /**
   * 这条是展示层的正确性来源：宠物栏不能把 post-compact 挂在 review 名下——
   * 它不把宠物切到 review，它把基础态恢复到压缩前的样子。挂在 review 名下是撒谎。
   */
  it("归位事件不出现在任何状态的反查结果里", () => {
    for (const state of PET_STATE_ROWS) {
      for (const event of RESTORE_EVENTS) {
        expect(eventsDriving(state), `${event} 不该挂在 ${state} 名下`).not.toContain(event)
      }
    }
  })
})

/**
 * 瞬时态的优先级与打断（契约 §1 规则 2 / §4）。
 * 优先级**不只由状态决定，也由成因决定**——同一个 `waving`，事件触发的和点击触发的不是一回事。
 */
describe("transientPriority / canInterrupt", () => {
  const ref = (state: TransientState, origin: TransientOrigin) => ({ state, origin })
  const TRANSIENT_STATES = Object.keys(TRANSIENT_PRIORITY) as TransientState[]

  it("层级全序：failed > 点击 > jumping/waving > 空闲", () => {
    const click = transientPriority("waving", "interaction")
    expect(transientPriority("failed", "event")).toBeGreaterThan(click)
    expect(click).toBeGreaterThan(transientPriority("jumping", "event"))
    expect(transientPriority("waving", "event")).toBeGreaterThan(
      transientPriority("jumping", "idle"),
    )
  })

  it("新到的必须严格更高才打断，同级一律丢弃", () => {
    expect(canInterrupt(ref("waving", "event"), ref("failed", "event"))).toBe(true)
    expect(canInterrupt(ref("failed", "event"), ref("waving", "event"))).toBe(false)
    expect(canInterrupt(ref("waving", "event"), ref("jumping", "event"))).toBe(false)
  })

  it("「点击→点击」是唯一的同级例外（用户连戳时每一次都要有反应）", () => {
    expect(canInterrupt(ref("waving", "interaction"), ref("jumping", "interaction"))).toBe(true)
    expect(canInterrupt(ref("jumping", "interaction"), ref("waving", "interaction"))).toBe(true)
    // 例外只开给点击：事件之间、空闲之间仍然同级不打断
    expect(canInterrupt(ref("waving", "event"), ref("jumping", "event"))).toBe(false)
    expect(canInterrupt(ref("waving", "idle"), ref("jumping", "idle"))).toBe(false)
  })

  it("点击打不断任何失败，但打得断一切正向反馈", () => {
    expect(canInterrupt(ref("failed", "event"), ref("waving", "interaction"))).toBe(false)
    expect(canInterrupt(ref("waving", "event"), ref("jumping", "interaction"))).toBe(true)
  })

  it("空闲是最低层：任何东西都能打断它，它谁也打断不了", () => {
    for (const origin of ["event", "interaction"] as const) {
      for (const state of TRANSIENT_STATES) {
        expect(
          canInterrupt(ref("waving", "idle"), ref(state, origin)),
          `${origin}/${state} 该能打断空闲小动作`,
        ).toBe(true)
      }
    }
    for (const state of TRANSIENT_STATES) {
      expect(canInterrupt(ref(state, "event"), ref("jumping", "idle"))).toBe(false)
      expect(canInterrupt(ref("waving", "interaction"), ref("jumping", "idle"))).toBe(false)
    }
  })
})

describe("nextIdleDelayMs", () => {
  it("落在 IDLE_INTERVAL_MS 区间内，两端都取得到", () => {
    const [min, max] = IDLE_INTERVAL_MS
    expect(nextIdleDelayMs(() => 0)).toBe(min)
    expect(nextIdleDelayMs(() => 1)).toBe(max)
    expect(nextIdleDelayMs(() => 0.5)).toBe(Math.round(min + 0.5 * (max - min)))
  })

  it("越界的 random 被夹住（它是注入的，不能假设调用方严守 [0,1)）", () => {
    expect(nextIdleDelayMs(() => -1)).toBe(IDLE_INTERVAL_MS[0])
    expect(nextIdleDelayMs(() => 2)).toBe(IDLE_INTERVAL_MS[1])
  })
})

/**
 * 事件之外的来源（契约 §4）。展示层与 `eventsDriving` 并列使用——
 * 只报事件不算撒谎，但隐瞒了一半：`waving` 不只是 `session-start` 的。
 */
describe("INTERACTION_DRIVERS（事件之外的来源反查）", () => {
  it("9 个状态行全覆盖，无多无漏", () => {
    expect(Object.keys(INTERACTION_DRIVERS).sort()).toEqual([...PET_STATE_ROWS].sort())
  })

  it("动作池里的两个状态有非事件源", () => {
    for (const state of INTERACTION_ACTIONS) {
      expect(INTERACTION_DRIVERS[state].length, state).toBeGreaterThan(0)
    }
    expect([...INTERACTION_ACTIONS]).toEqual(["waving", "jumping"])
  })

  it("failed 恒无非事件源（点击与空闲只播池子里那两个，永远不播它）", () => {
    expect(INTERACTION_DRIVERS.failed).toEqual([])
    expect(INTERACTION_ACTIONS).not.toContain("failed")
  })

  it("四个基础态没有非事件源（空闲小动作播的是池子里的动作，不播 idle）", () => {
    const bases = Object.entries(PET_STATE_KIND)
      .filter(([, kind]) => kind === "base")
      .map(([state]) => state as PetState)
    expect(bases.length).toBe(4)
    for (const state of bases) expect(INTERACTION_DRIVERS[state], state).toEqual([])
  })

  it("拖拽两行各有来源，且不由任何事件驱动（两张表互不重叠）", () => {
    for (const state of ["running-left", "running-right"] as const) {
      expect(INTERACTION_DRIVERS[state].length, state).toBeGreaterThan(0)
      expect(eventsDriving(state)).toEqual([])
    }
  })

  it("基础态与 failed 之外，每个状态至少能说出一个来源（事件或交互）", () => {
    const bases = new Set(
      Object.entries(PET_STATE_KIND)
        .filter(([, kind]) => kind === "base")
        .map(([state]) => state),
    )
    for (const state of PET_STATE_ROWS) {
      if (bases.has(state) || state === "failed") continue
      expect(
        eventsDriving(state).length + INTERACTION_DRIVERS[state].length,
        state,
      ).toBeGreaterThan(0)
    }
  })
})
