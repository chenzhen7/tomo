/**
 * 事件 → 宠物状态的映射契约（代码事实源）。
 *
 * 契约文档：docs/contracts/事件状态映射契约.md §1（状态机模型）、§2（16 个抽象事件的状态动作）。
 *
 * 为什么放 `src/shared/`：管理界面的「宠物形象」栏要把「某状态由哪些事件驱动」展示给用户，
 * 而主进程的状态机要按同一张表分派。**这张表只能有一份**——渲染进程复制一份就等于埋了
 * 第二个事实源，改一处漏一处，最终表现为界面说的和宠物做的不是一回事。
 *
 * 本文件只放**数据与纯函数**：状态机本身（存档/归位、优先级打断）仍在主进程
 * `electron/src/pet/PetStateMachine.ts`，它 import 这里的表来执行。
 */

import { ABSTRACT_EVENTS, type AbstractEvent } from "./events"
import type { PetState, WebmState } from "./pet"

// ---------------------------------------------------------------- 状态分类（契约 §1）

export type PetStateKind = "base" | "transient" | "drag"

/**
 * 9 个 PetDex 状态在 tomo 状态机里的角色。`Record<PetState, …>` 收窄：
 * PetDex 加状态行却漏配分类 → 编译报错。
 */
export const PET_STATE_KIND = {
  idle: "base",
  running: "base",
  waiting: "base",
  review: "base",
  waving: "transient",
  jumping: "transient",
  failed: "transient",
  // 站桩形态下不做自主位移：这两行复用为**用户拖拽**时的方向动画，不由任何事件驱动
  "running-left": "drag",
  "running-right": "drag",
} as const satisfies Record<PetState, PetStateKind>

/** WebM 9 个状态在状态机里的角色（`dragging` 取代 `running-left`/`running-right`） */
export const WEBM_STATE_KIND = {
  idle: "base",
  running: "base",
  waiting: "base",
  review: "base",
  waving: "transient",
  poke: "transient",
  success: "transient",
  failed: "transient",
  dragging: "drag",
} as const satisfies Record<WebmState, PetStateKind>

/** WebM 身体额外互动动作键（例如 `extra:0`） */
export type ExtraActionKey = `extra:${number}`

export function isExtraActionKey(value: string): value is ExtraActionKey {
  return /^extra:\d+$/.test(value)
}

export type PetActionTarget = PetState | WebmState | ExtraActionKey

/** 从分类表反推各层状态联合类型——分类只写一次，类型跟着走，不会漂移 */
type StatesOfKind<K extends PetStateKind> = {
  [S in PetState]: (typeof PET_STATE_KIND)[S] extends K ? S : never
}[PetState]

/** 基础态（持续）：宠物长时间所处的姿态 */
export type BaseState = StatesOfKind<"base">
/** 瞬时态（覆盖）：播一遍后回到当前基础态 */
export type TransientState = StatesOfKind<"transient">

/**
 * 瞬时态优先级（数字大者胜，**同级不可打断**；契约 §1 规则 2）。
 * 依据：需要用户行动的（failed）> 正向反馈（jumping / waving）。
 *
 * **只覆盖事件源的瞬时态**——点击与空闲的层级见下方 `transientPriority`，
 * 它们随成因变化，塞不进这张「按状态查」的表里。
 */
export const TRANSIENT_PRIORITY: Record<TransientState, number> = {
  failed: 2,
  jumping: 1,
  waving: 1,
}

// ---------------------------------------------------------------- 瞬时态的成因（契约 §4）

/**
 * 瞬时态是谁引发的。
 *
 * 优先级**不只由状态决定，还由成因决定**：同一个 `waving`，由 `session-start` 触发
 * 和由用户点击触发，在抢占时是两个不同的量。这不是为了灵活——是因为「用户操作」
 * 与「Agent 事实」本来就是两种东西，契约规则 2 的排序依据（需要用户行动的 >
 * 需要用户知晓的 > 正向反馈）里，它们各占一个位置。
 */
export type TransientOrigin = "event" | "interaction" | "idle"

/**
 * 用户点击宠物：夹在「需要用户知晓」（failed）与「正向反馈」（jumping/waving）之间。
 * 位置来自契约规则 2 自己的排序依据，不是拍脑袋的插值。
 */
const INTERACTION_PRIORITY = 1.5

/**
 * 空闲小动作：最低层。它不是任何人的反馈，只是宠物自己待着没事做——
 * 因此任何东西（事件、点击）都能把它打断，而它谁也打断不了。
 */
const IDLE_PRIORITY = 0.5

export type WebmInteractionState = "waving" | "poke" | "success"

/** 该成因下的该状态有多"抢" */
export function transientPriority(
  state: TransientState | WebmInteractionState | ExtraActionKey,
  origin: TransientOrigin,
): number {
  if (origin === "interaction") return INTERACTION_PRIORITY
  if (origin === "idle") return IDLE_PRIORITY
  if (isExtraActionKey(state)) return IDLE_PRIORITY
  if (state === "poke" || state === "success") return TRANSIENT_PRIORITY.jumping
  return TRANSIENT_PRIORITY[state]
}

/** 一个正在播（或想播）的瞬时态：状态 + 成因，两者共同决定优先级 */
export interface TransientRef {
  state: TransientState | WebmInteractionState | ExtraActionKey
  origin: TransientOrigin
}

/**
 * 新到的瞬时态能不能打断在播的那个（契约 §1 规则 2）。
 *
 * 规则：**严格更高**才打断。唯一例外是**点击→点击**——用户连戳时每一次都要有反应，
 * 哪怕前一次的动作还在播；这一条例外之所以只在这里，是因为它护的是「用户直接操纵
 * 必须被响应」，而 Agent 事件之间没有这个诉求。
 */
export function canInterrupt(current: TransientRef, next: TransientRef): boolean {
  if (current.origin === "interaction" && next.origin === "interaction") return true
  return (
    transientPriority(next.state, next.origin) >
    transientPriority(current.state, current.origin)
  )
}

// ---------------------------------------------------------------- 用户交互（契约 §4）

/**
 * 点击与空闲小动作共用的动作池。
 *
 * `failed` **不在池子里**：点一下宠物它就一脸沮丧，语义全错。也因此 `failed` 恒无
 * 非事件源（见 `INTERACTION_DRIVERS`）。两个动作的时长都不长（waving 700ms / jumping 840ms），
 * 所以池子小并不显得单调。
 */
export const INTERACTION_ACTIONS = ["waving", "jumping"] as const satisfies readonly TransientState[]

/** WebM 点击与空闲小动作共用的动作池（含 `success`，不含 `failed`） */
export const WEBM_INTERACTION_ACTIONS = ["waving", "poke", "success"] as const satisfies readonly WebmInteractionState[]

/**
 * 空闲小动作的静默门槛：距最后一个事件/点击要安静这么久，才算"Agent 真的闲下来了"。
 *
 * 用「距最后一个事件」而不是「基础态是不是 idle」：`subagent-start/stop` 在 `PET_ACTION`
 * 里没有条目，后台跑子任务时基础态可能一直停在 idle，但宠物不该在那时候自己蹦跶。
 */
export const IDLE_SILENCE_MS = 60_000

/** 空闲小动作的间隔区间（ms）。取随机而非固定——固定间隔像走秒表，随机才像活物 */
export const IDLE_INTERVAL_MS = [45_000, 90_000] as const

/** 主进程多久问一次状态机「现在该不该来个小动作」（见 `PetStateMachine.pollIdle`） */
export const IDLE_TICK_MS = 5_000

/**
 * 下一次空闲小动作至少要等多久。纯函数，`random` 可注入——这样上下界能被单测钉死，
 * 不必去猜 `Math.random` 当时返回了什么。
 *
 * `random` 被夹进 [0,1]：它是注入进来的，不能假设调用方严守 `Math.random` 的值域
 * （单测就会喂边界值），而越界会算出区间外的间隔。
 */
export function nextIdleDelayMs(random: () => number = Math.random): number {
  const [min, max] = IDLE_INTERVAL_MS
  const r = Math.min(Math.max(random(), 0), 1)
  return Math.round(min + r * (max - min))
}

// ---------------------------------------------------------------- 事件 → 状态动作

/**
 * 一个事件对状态机的完整作用：基础态迁移 + 可选瞬时态覆盖 + 可选存档归位。
 */
export interface StateAction {
  base?: BaseState
  transient?: TransientState
  /** `post-compact` 专用：把基础态归位到 `pre-compact` 的存档（无存档则什么都不做） */
  restoreBase?: true
}

/**
 * 事件 → 状态动作表。键是抽象事件名——各 Agent 的原生名在投递侧就已翻译掉，
 * 状态机不认任何一家的方言。
 *
 * 表里没有条目的抽象事件 = 不驱动任何宠物状态（`subagent-start` / `subagent-stop`）。
 */
export const PET_ACTION: Partial<Record<AbstractEvent, StateAction>> = {
  // 会话：登场问候 / 告别
  "session-start": { base: "idle", transient: "waving" },
  "session-end": { base: "idle", transient: "waving" },
  // 干活
  "prompt-submit": { base: "running" },
  "post-tool-use": { base: "running" },
  "file-edited": { base: "running" },
  "task-created": { base: "running" },
  // 工具失败：瞬时沮丧，基础态不变（回合未结束，仍在工作）
  "post-tool-use-failure": { transient: "failed" },
  // 等授权：最需要用户行动的状态
  "permission-request": { base: "waiting" },
  // 回合完成 / 失败
  "turn-complete": { base: "idle", transient: "jumping" },
  "turn-failure": { base: "idle", transient: "failed" },
  "session-error": { base: "idle", transient: "failed" },
  "task-completed": { transient: "jumping" },
  // 压缩：进入 review 并**存档**进入前的基础态，压缩结束归位（契约规则 7）。
  // 只压缩不收尾的 Agent（opencode 只有 session.compacted）会停在 review——宁可停在一个
  // 说得通的状态，也不要无依据地猜它原本在干什么。
  "pre-compact": { base: "review" },
  "post-compact": { restoreBase: true },
}

// ---------------------------------------------------------------- 反查（管理界面展示用）

/**
 * 「哪些事件会把宠物切到该状态」——纯反查，不手写。
 * 同时命中 base 与 transient 的事件（如 `session-start`：基础态 idle + 瞬时 waving）
 * 在两个状态下各出现一次，这是事实而非重复。
 *
 * 拖拽态（running-left / running-right）不由事件驱动，恒返回空数组。
 */
export function eventsDriving(state: PetState): AbstractEvent[] {
  return ABSTRACT_EVENTS.filter((event) => {
    const action = PET_ACTION[event]
    return action?.base === state || action?.transient === state
  })
}

/**
 * 不驱动任何状态、只做**归位**的事件（当前只有 `post-compact`）。
 * 展示层必须把它们与 `eventsDriving` 单列——把 `post-compact` 挂在 `review` 名下是撒谎：
 * 它不把宠物切到 review，它把基础态恢复到压缩前的样子。
 */
export const RESTORE_EVENTS: readonly AbstractEvent[] = ABSTRACT_EVENTS.filter(
  (event) => PET_ACTION[event]?.restoreBase === true,
)

/**
 * **事件之外**的驱动源：拖拽 / 点击 / 空闲小动作（契约 §4）。与 `eventsDriving` 并列，
 * 展示层两者都要报——只报事件不算撒谎，但**隐瞒了一半**：
 * `waving` 不只是 `session-start` 的，用户点一下它也会挥手。
 *
 * 用 `Record<PetState, …>` 收窄：PetDex 加一行状态却漏配 → 编译报错。
 * **空数组是显式声明而非遗漏**——`failed` 恒无非事件源（点击与空闲只播
 * `INTERACTION_ACTIONS` 里的两个，永远不播它），四个基础态同理。
 */
export const INTERACTION_DRIVERS: Record<PetState, readonly string[]> = {
  idle: [],
  running: [],
  waiting: [],
  review: [],
  waving: ["点击宠物", "空闲小动作"],
  jumping: ["点击宠物", "空闲小动作"],
  failed: [],
  "running-left": ["拖拽宠物（向左）"],
  "running-right": ["拖拽宠物（向右）"],
}

/**
 * WebM 各状态的事件之外来源。WebM 把语义态 `jumping` 按成因拆成了 `success`（事件源）
 * 与 `poke`（点击/空闲源），不能继续靠语义态反查——否则「戳一戳」会被误报为由任务完成触发。
 */
export const WEBM_INTERACTION_DRIVERS: Record<WebmState, readonly string[]> = {
  idle: [],
  running: [],
  waiting: [],
  review: [],
  waving: ["点击宠物", "空闲小动作"],
  poke: ["点击宠物", "空闲小动作"],
  success: ["点击宠物", "空闲小动作"],
  failed: [],
  dragging: ["拖拽宠物"],
}
