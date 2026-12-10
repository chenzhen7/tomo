import { isBindable, type AbstractEvent } from "../../../src/shared/events"
import { petBubbleTone, type PetBubbleTone } from "../../../src/shared/pet"
import { tomoResUrl } from "../../../src/shared/tomo-res-url"
import type {
  AgentId,
  EventOutcome,
  GuardInternal,
  HookEnvelope,
  RecentEvent,
} from "../../../src/shared/types"
import type { AudioPlayer } from "../audio/AudioPlayer"
import type { BindingRow } from "../database/repository/EventRepository"
import type { SettingsRepository } from "../database/repository/SettingsRepository"
import type { EventAiRunner, EventNoticeResult } from "./ai/types"
import type { AudioMatcher } from "./AudioMatcher"

/** 事件流水环形缓冲上限（内存态，重启清空；完整事件历史留给 V0.2） */
const RECENT_MAX = 20

/**
 * 队列条目：固定音频或一次待生成的事件通知。
 * 事件名与 Agent 一并带上：被丢弃时要逐条补记流水，而 event_audio 行本身不再携带 agent。
 */
type QueuedItem =
  | {
      kind: "clip"
      clip: BindingRow
      agent: AgentId
      event: AbstractEvent
    }
  | {
      kind: "ai"
      env: HookEnvelope
      agent: AgentId
      event: AbstractEvent
    }

/**
 * 语音通道：同事件防抖（同一事件窗口内只播一次）→ 播放间隔（按 Agent，两次出声的
 * 最小间隔——播放中及播完后的窗口内到达的事件一律丢弃；间隔为 0 时退化为不打断
 * 入队，队满丢弃）；音频匹配规则见 AudioMatcher。
 *
 * 角色开启 AI 模式后，可绑语音事件不再走 AudioMatcher，而是交给 `ai` 生成；
 * `ai.isBusy()`、`player.playing` 与快速聊天呈现一起构成「占用」，冷却与队列规则保持不变。
 *
 * 每条收到的事件记录结局到流水（运行状态页仪表盘用）。
 * 「只服务当前 Agent」的门在更上游（main.ts 的事件总线订阅处，两条通道共用一道）。
 */
export class EventProcessor {
  private queue: QueuedItem[] = []
  private lastPlayedAt = new Map<string, number>()
  /** 各 Agent 上次播放结束的时间戳——播放间隔起点；内存态，重启清空 */
  private lastIdleAt = new Map<AgentId, number>()
  /** 当前播放所属 Agent 与是否试听（试听播完不影响播放间隔） */
  private currentAgent: AgentId | null = null
  private currentIsPreview = false
  private playedToday = 0
  private today = new Date().toDateString()
  private recentEvents: RecentEvent[] = []

  private settings: SettingsRepository
  private matcher: AudioMatcher
  private player: AudioPlayer
  private onStateChange: () => void
  /** 事件通知生成通道；null = 功能未装配（单测/旧路径），始终走固定音频 */
  private ai: EventAiRunner | null
  /**
   * 下发桌宠台词气泡；`sticky` = 不启动自动淡出计时。
   * 粘性气泡有两个来源：生成中的「…」，以及**正在播放的语音台词**——后者由 `onEnded` 清掉，
   * 气泡停留时长因此与语音一致。
   */
  private bubble: (
    text: string | null,
    sticky?: boolean,
    tone?: PetBubbleTone,
  ) => void
  /**
   * 统计旁路：每个事件的**终态**回调一次（`queued` 是中间态，不回调）。
   * 队列续播不经过 `log()`，由 `onEnded` 单独补一条 `played`。
   */
  private onRecord: (entry: RecentEvent) => void
  /**
   * 快速聊天正在呈现（生成中 + 逐段展示 + 段间空隙）：与播放器占用同义。
   * 快速通道共用单声道播放器，事件播报必须整段让路，不能打断也不能插播。
   */
  private isQuickPresenting: () => boolean

  constructor(
    settings: SettingsRepository,
    matcher: AudioMatcher,
    player: AudioPlayer,
    onStateChange: () => void,
    ai: EventAiRunner | null = null,
    bubble: (
      text: string | null,
      sticky?: boolean,
      tone?: PetBubbleTone,
    ) => void = () => {},
    onRecord: (entry: RecentEvent) => void = () => {},
    isQuickPresenting: () => boolean = () => false,
  ) {
    this.settings = settings
    this.matcher = matcher
    this.player = player
    this.onStateChange = onStateChange
    this.ai = ai
    this.bubble = bubble
    this.onRecord = onRecord
    this.isQuickPresenting = isQuickPresenting
  }

  private rollDay() {
    const d = new Date().toDateString()
    if (d !== this.today) {
      this.today = d
      this.playedToday = 0
    }
  }

  /** 记录事件结局到流水（新的在前），并通知渲染进程刷新 */
  private log(src: Pick<HookEnvelope, "agent" | "event">, outcome: EventOutcome) {
    const at = new Date().toISOString()
    this.recentEvents.unshift({
      at,
      agent: src.agent,
      event: src.event,
      outcome,
    })
    if (this.recentEvents.length > RECENT_MAX) this.recentEvents.length = RECENT_MAX
    // 统计只记终态：queued 稍后必有一条 played/skipped，记它会让一个事件落两行
    if (outcome.kind !== "queued") {
      this.onRecord({
        at,
        agent: src.agent,
        event: src.event,
        outcome,
      })
    }
    this.onStateChange()
  }

  getPlayedToday(): number {
    this.rollDay()
    return this.playedToday
  }

  getRecentEvents(): RecentEvent[] {
    return this.recentEvents
  }

  /**
   * `preselected`：本事件已经为视觉通道（台词气泡）抽过的那一条绑定。
   * 传入时两通道共用同一次抽取——文字与实际播放的永远同一句；不传则由本方法自己抽
   * （试听之外的旧调用路径与单测）。
   */
  handle(
    env: HookEnvelope,
    guard: GuardInternal,
    preselected?: BindingRow | null,
  ) {
    // 非语音事件只驱动桌宠与工作快照，本来就不参与音频。
    // 它们没有「可绑但没绑」这回事，因此记成 non-voice 而不是 skipped/no-audio。
    if (!isBindable(env.event)) {
      this.log(env, { kind: "non-voice" })
      return
    }

    const key = `${env.agent}:${env.event}`

    if (guard.muted) {
      this.log(env, { kind: "skipped", reason: "muted" })
      return
    }

    // 零角色状态：所有事件静默（激活指针自 3.0 起全局唯一，与 Agent 无关）。
    // 真实原因是没激活角色，不是缺音频绑定——用户该去激活，而不是去绑定页加音频。
    const characterId = this.settings.getActiveCharacter()
    if (characterId === null) {
      this.log(env, { kind: "skipped", reason: "no-character" })
      return
    }

    const now = Date.now()
    const last = this.lastPlayedAt.get(key) ?? 0
    if (now - last < guard.dedupWindowSec * 1000) {
      console.log(`[tomo] ${key} 在 ${guard.dedupWindowSec}s 防抖窗口内，跳过`)
      this.log(env, { kind: "skipped", reason: "debounce" })
      return
    }

    // 入口已挡掉非语音事件；到这里每个事件都可绑，AI 模式对它整体接管
    const aiEnabled =
      this.ai !== null && this.settings.getCharacterEventAi(characterId)
    const busy =
      this.player.playing ||
      this.isQuickPresenting() ||
      (aiEnabled && this.ai!.isBusy())

    // 播放间隔：该 Agent 上次语音播完后的窗口内、或正在发声/生成期间，所有事件一律丢弃
    if (guard.cooldownSec > 0) {
      const idleSince = this.lastIdleAt.get(env.agent) ?? 0
      if (now - idleSince < guard.cooldownSec * 1000 || busy) {
        console.log(`[tomo] ${key} 在 ${guard.cooldownSec}s 播放间隔内，丢弃`)
        this.log(env, { kind: "skipped", reason: "cooldown" })
        return
      }
    }

    if (aiEnabled) {
      this.lastPlayedAt.set(key, now)
      this.startOrQueueAi(env, guard)
      return
    }

    const clip =
      preselected === undefined
        ? this.matcher.pick(characterId, env.event)
        : preselected
    if (!clip) {
      console.log(`[tomo] ${key} 无音频配置，静默`)
      this.log(env, { kind: "skipped", reason: "no-audio" })
      return
    }
    this.lastPlayedAt.set(key, now)

    const quickPresenting = this.isQuickPresenting()
    if (this.player.playing || quickPresenting) {
      // 快速呈现期间不允许打断：即使 noInterrupt=false 也走排队
      if (guard.noInterrupt || quickPresenting) {
        if (this.queue.length >= guard.queueMax) {
          console.log(`[tomo] 队列满（${guard.queueMax}），丢弃 ${key}`)
          this.log(env, { kind: "skipped", reason: "queue-full" })
          return
        }
        this.queue.push({ kind: "clip", clip, agent: env.agent, event: env.event })
        console.log(`[tomo] ${key} 入队（${this.queue.length}/${guard.queueMax}）`)
        this.log(env, { kind: "queued" })
        return
      }
      this.queue.length = 0
      this.player.stopCurrent()
    }
    this.startPlay(clip, env.agent, guard, env.event)
    this.log(env, { kind: "played", clipName: clip.label })
  }

  /**
   * 切换当前 Agent：丢掉上一个 Agent 排队未播的语音，否则它会在下一个 Agent 的地盘上响起来。
   * 计时器（lastIdleAt / lastPlayedAt）都是按 Agent 分键的，不需要清——各自独立。
   */
  resetForAgentSwitch() {
    this.queue.length = 0
  }

  /** 试听：绕过守卫，直接播（正在播则打断）；试听播完不影响播放间隔 */
  preview(characterId: number, path: string, guard: GuardInternal) {
    if (this.player.playing) this.player.stopCurrent()
    this.queue.length = 0
    this.currentIsPreview = true
    this.player.play(this.clipUrl(characterId, path), guard.volume)
  }

  /** 播放器回报结束：间隔关闭时出队下一条续播；队列排空且非试听时记录该 Agent 播放间隔起点 */
  onEnded(guard: GuardInternal) {
    // 快速呈现期间播放器已被快速通道接管：不续播事件队列，也不能清掉它的气泡
    if (this.isQuickPresenting()) return
    if (guard.cooldownSec === 0 && this.playNextQueued(guard)) return
    this.dropQueued()
    // 语音播完（或被停掉）：台词气泡随声音一起消失，不再额外停留
    this.bubble(null)
    if (!this.currentIsPreview && this.currentAgent !== null) {
      this.lastIdleAt.set(this.currentAgent, Date.now())
    }
    this.onStateChange()
  }

  /**
   * 快速呈现结束：冷却关闭的用户继续播排队的事件；开启冷却的队列直接按原规则丢弃。
   * 气泡不动——快速通道自己收尾。
   */
  onQuickPresentationEnded(guard: GuardInternal) {
    if (guard.cooldownSec > 0) {
      this.dropQueued()
      this.onStateChange()
      return
    }
    this.playNextQueued(guard)
    this.onStateChange()
  }

  /** 出队并开始下一条；返回是否真的播了一条（队列为空返回 false） */
  private playNextQueued(guard: GuardInternal): boolean {
    const next = this.queue.shift()
    if (!next) return false
    if (next.kind === "clip") {
      this.startPlay(next.clip, next.agent, guard, next.event)
      // 续播不经过 log()（内存流水里入队时已有 queued 行），统计需在这里补终态
      this.onRecord({
        at: new Date().toISOString(),
        agent: next.agent,
        event: next.event,
        outcome: { kind: "played", clipName: next.clip.label },
      })
    } else {
      this.startAi(next.env, guard)
    }
    return true
  }

  /** 丢弃队列残留（仅「入队后间隔被调大」的边角可达），逐条补记 cooldown 结局 */
  private dropQueued() {
    for (const q of this.queue.splice(0)) {
      this.log({ agent: q.agent, event: q.event }, { kind: "skipped", reason: "cooldown" })
    }
  }

  private startPlay(
    clip: BindingRow,
    agent: AgentId,
    guard: GuardInternal,
    event: AbstractEvent,
  ) {
    this.rollDay()
    this.playedToday++
    this.currentAgent = agent
    this.currentIsPreview = false
    console.log(`[tomo] ▶ 播放 ${clip.label}`)
    // 队列续播与直接播放共用这条路径：台词在此挂上，播完由 onEnded 摘掉
    this.bubble(clip.label, true, petBubbleTone(event))
    this.player.play(this.clipUrl(clip.characterId, clip.path), guard.volume)
    this.onStateChange()
  }

  /**
   * AI 分支的占用处理：与固定音频共用冷却/队列语义。
   * 生成无法主动中止（决策 13），因此 `noInterrupt=false` 时也只能停掉正在播的音频，
   * 生成中的事件仍按冷却丢弃——不制造第二条在途请求。
   */
  private startOrQueueAi(env: HookEnvelope, guard: GuardInternal) {
    const ai = this.ai!
    const key = `${env.agent}:${env.event}`
    const quickPresenting = this.isQuickPresenting()
    const busy = this.player.playing || ai.isBusy() || quickPresenting

    if (busy) {
      // 快速呈现期间不允许打断：即使 noInterrupt=false 也走排队
      if (!guard.noInterrupt && !quickPresenting) {
        if (this.player.playing) this.player.stopCurrent()
        if (ai.isBusy()) {
          console.log(`[tomo] ${key} 命中生成中的事件通知，丢弃`)
          this.log(env, { kind: "skipped", reason: "cooldown" })
          return
        }
        this.queue.length = 0
        this.startAi(env, guard)
        return
      }
      if (this.queue.length >= guard.queueMax) {
        console.log(`[tomo] 队列满（${guard.queueMax}），丢弃 ${key}`)
        this.log(env, { kind: "skipped", reason: "queue-full" })
        return
      }
      this.queue.push({ kind: "ai", env, agent: env.agent, event: env.event })
      console.log(`[tomo] ${key} 入队（${this.queue.length}/${guard.queueMax}）`)
      this.log(env, { kind: "queued" })
      return
    }

    this.startAi(env, guard)
  }

  private startAi(env: HookEnvelope, guard: GuardInternal) {
    this.currentAgent = env.agent
    this.currentIsPreview = false
    // 粘性「…」：生成期间不启动自动淡出，成功后由 finishAi 替换
    this.bubble("…", true, "pending")
    this.onStateChange()
    console.log(`[tomo] … 生成事件通知 ${env.agent}:${env.event}`)

    void this.ai!.generate(env)
      .then((result) => this.finishAi(env, guard, result))
      .catch((err) => {
        // generate 内部已把预期失败变成结果；这里只兜未知异常，仍必须留下可见记录
        console.error("[tomo] 事件通知生成异常：", err)
        this.bubble(null)
        this.log(env, { kind: "ai-error", stage: "storage" })
        this.onStateChange()
      })
  }

  private finishAi(env: HookEnvelope, guard: GuardInternal, result: EventNoticeResult) {
    // 生成期间快速聊天开始了：结果直接丢弃，不发声也不写气泡
    if (this.isQuickPresenting()) {
      console.log(`[tomo] 事件通知生成完成时快速聊天在呈现，丢弃`)
      this.log(env, { kind: "skipped", reason: "cooldown" })
      this.onStateChange()
      return
    }
    if (result.ok) {
      this.rollDay()
      this.playedToday++
      this.bubble(result.text, true, petBubbleTone(env.event))
      console.log(`[tomo] ▶ AI 语音 ${result.text}`)
      this.player.play(result.url, guard.volume)
      this.log(env, { kind: "ai-played", text: result.text })
    } else {
      this.bubble(null)
      console.warn(
        `[tomo] 事件通知未发声（${result.stage}，${env.agent}:${env.event}）：${result.message}`,
      )
      this.log(env, { kind: "ai-error", stage: result.stage })
    }
    this.onStateChange()
  }

  /** 固定音频的 tomo-res:// 地址；外链与内嵌路径走同一形状 */
  private clipUrl(characterId: number, rel: string): string {
    return tomoResUrl(characterId, encodeURIComponent(rel))
  }
}
