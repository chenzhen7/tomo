import { isAbstractEvent, type AbstractEvent } from "../../../src/shared/events"
import {
  resolveWebmState,
  stateDurationMs,
  type PetBodyDescriptor,
  type PetState,
} from "../../../src/shared/pet"
import {
  IDLE_SILENCE_MS,
  INTERACTION_ACTIONS,
  PET_ACTION,
  WEBM_INTERACTION_ACTIONS,
  canInterrupt,
  isExtraActionKey,
  nextIdleDelayMs,
  type BaseState,
  type ExtraActionKey,
  type PetActionTarget,
  type TransientOrigin,
  type TransientState,
  type WebmInteractionState,
} from "../../../src/shared/pet-action"

type ActiveTransient = TransientState | WebmInteractionState | ExtraActionKey

/**
 * 宠物状态机（契约：docs/contracts/事件状态映射契约.md）。
 * 双层模型：基础态（idle/running/waiting/review）永远接受迁移（Agent 的事实镜像）；
 * 瞬时态（waving/jumping/failed）单轨播放，严格更高优先级才打断，同级/低级丢弃。
 *
 * 事件不可靠、不成对：瞬时态的收尾**由本机按规范表自己计时**，不假设对偶事件，也不等渲染
 * 进程回报——它随时会被抢占（拖拽、窗口销毁、页面未就绪），一停就把状态机永久卡住。
 *
 * 瞬时态还带一个**成因**（事件 / 用户点击 / 空闲小动作，契约 §4）：优先级不只由状态决定，
 * 也由成因决定。**只有事件源碰基础态**——用户操作与空闲自娱只借用瞬时态那一层，
 * 这正是「宠物仍是 Agent 事实的忠实镜像」这句话在点击/空闲进来之后还能成立的原因。
 *
 * 「事件 → 状态动作」的表与全部优先级判定在 `src/shared/pet-action.ts`
 * （管理界面要按同一张表反查），本文件只执行它。
 */

export class PetStateMachine {
  private base: BaseState = "idle"
  private transient: ActiveTransient | null = null
  /** 在播瞬时态的成因（`transient === null` 时无意义） */
  private transientOrigin: TransientOrigin = "event"
  /** 当前瞬时态的定时时长（ms），用于 resume() 重锚 */
  private transientDurationMs = 0
  /** 当前选中的变体下标（WebM 多变体场景） */
  private transientVariant = 0
  /** 当前身体描述符（null 或 petdex 时走 PetDex 规范时长） */
  private body: PetBodyDescriptor | null = null
  /** pre-compact 存档的基础态；任何其他改基础态的事件都让它作废 */
  private compactReturnBase: BaseState | null = null
  /** 瞬时态归位闹钟：换瞬时时重排，reset 时清掉 */
  private timer: ReturnType<typeof setTimeout> | null = null
  /** 最后一次「有动静」的时刻（事件 / 点击 / 窗口接手播放）。空闲小动作的静默门槛按它算 */
  private lastActivityAt = Date.now()
  /** 下一次空闲小动作最早能在什么时候播（`0` = 无间隔约束） */
  private nextIdleAllowedAt = 0
  /** 交互动作的轮换游标：单调递增，取模选中池子里的一个——保证连续两次不是同一个 */
  private interactionCursor = 0
  private onTransientEnd: (state: PetState) => void

  constructor(deps: {
    /**
     * 瞬时态播完 → 该显示的状态（**此刻的**基础态，播放期间可能已被事件迁移过）。
     * 由本机的闹钟触发，与渲染进程无关。
     */
    onTransientEnd: (state: PetState) => void
  }) {
    this.onTransientEnd = deps.onTransientEnd
  }

  /** 更新当前角色身体描述符（用于 WebM 变体时长、extras 池与缺失态回退） */
  setBody(body: PetBodyDescriptor | null) {
    this.body = body
  }

  /** 当前瞬时态选中的变体下标（PetDex 恒为 0） */
  getTransientVariant(): number {
    return this.transientVariant
  }

  /**
   * 事件到达 → 返回应切换到的显示状态；null = 无视觉变化。
   * 基础态迁移永远接受；瞬时态播放期间的基础态迁移只更新内部，播完归新基础态。
   */
  handleEvent(event: AbstractEvent): PetActionTarget | null {
    // 每一个事件都算"有动静"，**包括不驱动状态的 subagent-***——后台跑着子任务时基础态
    // 可能仍停在 idle，但那时候绝不该冒空闲小动作。所以这行必须在下面所有 return 之前
    this.lastActivityAt = Date.now()
    const action = PET_ACTION[event]
    // 表里没条目分两种：subagent-* 是明确不驱动状态；表外的名字是脏数据（投递侧已翻译），必须炸
    if (!action) {
      if (!isAbstractEvent(event)) throw new Error(`非抽象事件名：${event}`)
      return null
    }
    if (action.restoreBase) {
      if (this.compactReturnBase !== null) {
        this.base = this.compactReturnBase
        this.compactReturnBase = null
      }
      return this.transient ? null : this.base
    }
    if (action.base) {
      // 先存档再迁移：pre-compact 存的是进入压缩前的状态
      this.compactReturnBase = event === "pre-compact" ? this.base : null
      this.base = action.base
    }
    if (!action.transient) {
      return this.transient ? null : this.base
    }
    // WebM 身体且该瞬时态（及回退链）完全缺失时，不阻塞基础态迁移，直接返回基础态变化
    const resolvedWebm =
      this.body?.kind === "webm"
        ? resolveWebmState(action.transient, this.body.states, "event")
        : action.transient
    if (resolvedWebm === null) {
      return action.base && !this.transient ? this.base : null
    }
    // 同级或更低优先级不打断（动画单轨，契约规则 2）；「点击→点击」是那条规则唯一的例外
    if (
      this.transient &&
      !canInterrupt(
        { state: this.transient, origin: this.transientOrigin },
        { state: action.transient, origin: "event" },
      )
    ) {
      return null
    }
    const { durationMs, variant } = this.pickDurationAndVariant(action.transient, "event")
    this.startTransient(action.transient, "event", durationMs, variant)
    return this.displayTarget(action.transient)
  }

  /**
   * 用户点了宠物（契约 §4）→ 播一个交互动作；`null` = 没有视觉变化。
   *
   * **必须走 `canInterrupt`**，不能无条件开播：`failed` 在播时点击就得**没有反应**
   * （失败是"需要用户知晓"的事实，优先级高于用户这一下戳），而点击也**不推进轮换游标**
   * ——没播出去的动作不该占掉池子里的下一格。
   */
  handleClick(): PetActionTarget | null {
    this.lastActivityAt = Date.now()
    return this.playInteraction("interaction")
  }

  /**
   * 空闲小动作的调度钩子：由主进程每 `IDLE_TICK_MS` 问一次「现在该不该来一个」。
   * 四道闸门全过才播，否则返回 `null`：
   * ① Agent 不在空闲基础态 ② 已有动画在播 ③ 还没安静够 ④ 距上次小动作还不够久
   *
   * **本类不自持空闲定时器**：它唯一的 `setTimeout` 是瞬时态归位闹钟（契约规则 6 要求
   * 主进程自己计时的那一个）。空闲是"可能该动、也可能不该动"的轮询式判断，让调用方驱动，
   * 本类就仍然是个可以被假时钟完全驯服的纯逻辑体。
   */
  pollIdle(): PetActionTarget | null {
    // ① 基础态不是 idle：Agent 正在干活 / 等你授权 / 压缩中，宠物都不该自娱
    if (this.base !== "idle") return null
    // ② 已有瞬时态在播（事件、上一次点击或上一次空闲动画），不抢
    if (this.transient !== null) return null
    const now = Date.now()
    // ③ 静默门槛：用墙钟判真实间隔（`Date.now()`，不是渲染器那边的 `performance.now()`）
    if (now - this.lastActivityAt < IDLE_SILENCE_MS) return null
    // ④ 间隔门槛：上一次空闲小动作还没过够久
    if (now < this.nextIdleAllowedAt) return null
    const played = this.playInteraction("idle")
    // 无论这次播没播成，都把下一次推后——否则门槛一直成立，会变成每 5s 一次的紧循环
    this.nextIdleAllowedAt = now + nextIdleDelayMs()
    return played
  }

  /** 点击与空闲共用的开播路径：选动作 → 过优先级 → 推进游标 → 起闹钟 */
  private playInteraction(origin: "interaction" | "idle"): PetActionTarget | null {
    const pool = this.interactionPool()
    if (pool.length === 0) return null
    const next = pool[this.interactionCursor % pool.length]
    if (
      this.transient &&
      !canInterrupt(
        { state: this.transient, origin: this.transientOrigin },
        { state: next, origin },
      )
    ) {
      return null
    }
    // 只有真正播出去的动作才推进游标：被挡下的那一次没播，不该占掉池子里的下一格
    this.interactionCursor++
    const { durationMs, variant } = this.pickDurationAndVariant(next, origin)
    this.startTransient(next, origin, durationMs, variant)
    return this.displayTarget(next)
  }

  private interactionPool(): readonly ActiveTransient[] {
    if (this.body?.kind !== "webm") return INTERACTION_ACTIONS
    const pool: ActiveTransient[] = []
    for (const s of WEBM_INTERACTION_ACTIONS) {
      if (this.body.states[s]?.length) pool.push(s)
    }
    for (let i = 0; i < this.body.extras.length; i++) {
      pool.push(`extra:${i}`)
    }
    return pool
  }

  private pickDurationAndVariant(
    target: ActiveTransient,
    origin: TransientOrigin,
  ): { durationMs: number; variant: number } {
    if (this.body?.kind === "webm") {
      if (isExtraActionKey(target)) {
        const idx = Number(target.slice(6))
        const clip = this.body.extras[idx]
        return { durationMs: clip?.durationMs ?? 1200, variant: 0 }
      }
      const resolved = resolveWebmState(target, this.body.states, origin)
      const clips = resolved ? this.body.states[resolved] : undefined
      if (clips && clips.length > 0) {
        const variant = Math.floor(Math.random() * clips.length)
        return { durationMs: clips[variant].durationMs, variant }
      }
    }
    if (isExtraActionKey(target)) {
      return { durationMs: 1200, variant: 0 }
    }
    return { durationMs: stateDurationMs(target === "poke" || target === "success" ? "jumping" : target), variant: 0 }
  }

  /**
   * 内部状态保留语义态（优先级仍按 `jumping` 比较），下发渲染器时按成因换成 WebM 动作键：
   * 事件源 `jumping` → `success`，点击/空闲源 `jumping` → `poke`。
   */
  private displayTarget(target: ActiveTransient): PetActionTarget {
    if (isExtraActionKey(target)) return target
    if (this.body?.kind === "webm") {
      const resolved = resolveWebmState(target, this.body.states, this.transientOrigin)
      if (resolved) return resolved
    }
    return target
  }

  /**
   * 宠物窗口此刻（重新）接手播放：返回该播什么。
   * 调用点：拖拽松手、页面就绪（补发）。两种都意味着「宠物刚重新出现在用户面前」，
   * 所以顺带刷新活动时刻——刚露脸就不该立刻自己蹦跶。
   *
   * **只有事件源的瞬时态补播**（并重锚闹钟：窗口是从头播这一轮的，不重锚会提前响、
   * 把画面掐掉一截）。补播事件源等于补播事实——拖拽会抢走画面，而拖拽期间事件已经改了
   * 内部状态，不补播它就从画面上永久消失了。
   *
   * 点击是几秒前的一次按压、空闲是一次没人看见的自娱，补播它们是**撒谎**；而且点击的
   * 优先级（1.5）会在补播的这几百毫秒里挡掉真正的 Agent 动画。直接丢弃。
   */
  resume(): PetActionTarget {
    this.lastActivityAt = Date.now()
    if (this.transient) {
      if (this.transientOrigin === "event") {
        this.armTransient(this.transientDurationMs || 1200)
      } else {
        this.clearTransient()
      }
    }
    return this.transient ? this.displayTarget(this.transient) : this.base
  }

  /** 切换当前 Agent：对旧 Agent 的事实镜像全部作废，回到 idle，空闲节奏与游标一并重来 */
  reset(): PetState {
    this.clearTransient()
    this.base = "idle"
    this.compactReturnBase = null
    this.lastActivityAt = Date.now()
    this.nextIdleAllowedAt = 0
    this.interactionCursor = 0
    return this.base
  }

  private startTransient(
    state: ActiveTransient,
    origin: TransientOrigin,
    durationMs: number,
    variant: number,
  ) {
    this.transient = state
    this.transientOrigin = origin
    this.transientDurationMs = durationMs
    this.transientVariant = variant
    this.armTransient(durationMs)
  }

  /** 按真实/规范时长给瞬时态定时：到点自己归位，不等人回报 */
  private armTransient(durationMs: number) {
    this.clearTimer()
    this.timer = setTimeout(() => {
      this.timer = null
      this.transient = null
      this.transientDurationMs = 0
      this.transientVariant = 0
      this.onTransientEnd(this.base)
    }, durationMs)
  }

  private clearTransient() {
    this.clearTimer()
    this.transient = null
  }

  private clearTimer() {
    if (this.timer !== null) clearTimeout(this.timer)
    this.timer = null
  }

  /** 测试/调试快照 */
  getSnapshot(): { base: BaseState; transient: ActiveTransient | null } {
    return { base: this.base, transient: this.transient }
  }
}
