/**
 * 搭话调度器：10 分钟轮询，按超期比例挑出到期角色，各挂一个 0–15 分钟随机定时器；
 * 到点重新校验全部条件后才真正生成。规则见 docs/contracts/搭话契约.md。
 *
 * 这里是「什么时候该开口」的唯一裁判；「怎么说」由 ChatService.proactive 负责。
 * 额度只在真正开始生成时扣（ChatService 内），预检失败不消耗。
 */

import {
  AFFINITY_STAGES,
  type AffinityStage,
} from "../../../src/shared/affinity"
import {
  isNudgeQuietAt,
  NUDGE_DAILY_LIMIT,
  NUDGE_JITTER_MAX_MS,
  NUDGE_TICK_MS,
  NudgeBudgetExhaustedError,
  nudgeIntervalMs,
} from "../../../src/shared/nudge"
import type { CharacterRepository } from "../database/repository/CharacterRepository"
import type { MessageRepository } from "../database/repository/MessageRepository"
import type { SessionRepository } from "../database/repository/SessionRepository"
import type { SettingsRepository } from "../database/repository/SettingsRepository"

/** 调度器只需要 ChatService 的这两个能力；测试可以传轻量替身 */
export interface NudgeChat {
  isGenerating(sessionId: number): boolean
  proactive(sessionId: number): unknown
}

interface Candidate {
  characterId: number
  sessionId: number
  /** 沉默时长 ÷ 挡位间隔；越大越该被想起 */
  ratio: number
  stageIndex: number
}

export interface NudgeSchedulerDeps {
  characters: CharacterRepository
  sessions: SessionRepository
  messages: MessageRepository
  settings: SettingsRepository
  affinity: { stage(characterId: number): AffinityStage }
  chat: NudgeChat
  now?: () => Date
  random?: () => number
  /** 可注入的定时器，测试据此直接触发一轮；生产用全局 setTimeout */
  setTimer?: (fn: () => void, ms: number) => unknown
  clearTimer?: (handle: unknown) => void
  setInterval?: (fn: () => void, ms: number) => unknown
  clearInterval?: (handle: unknown) => void
}

/** 同一角色的失败日志每小时最多一条，避免 Provider 长时间故障时刷屏 */
const WARN_INTERVAL_MS = 60 * 60 * 1000

export class NudgeScheduler {
  private readonly characters: CharacterRepository
  private readonly sessions: SessionRepository
  private readonly messages: MessageRepository
  private readonly settings: SettingsRepository
  private readonly affinity: { stage(characterId: number): AffinityStage }
  private readonly chat: NudgeChat
  private readonly now: () => Date
  private readonly random: () => number
  private readonly setTimer: (fn: () => void, ms: number) => unknown
  private readonly clearTimer: (handle: unknown) => void
  private readonly setInterval: (fn: () => void, ms: number) => unknown
  private readonly clearInterval: (handle: unknown) => void

  /** 已挂起定时器的角色；避免下一跳重复调度 */
  private readonly pending = new Map<number, unknown>()
  private readonly warnedAt = new Map<number, number>()
  private tickHandle: unknown = null
  private stopped = false

  constructor(deps: NudgeSchedulerDeps) {
    this.characters = deps.characters
    this.sessions = deps.sessions
    this.messages = deps.messages
    this.settings = deps.settings
    this.affinity = deps.affinity
    this.chat = deps.chat
    this.now = deps.now ?? (() => new Date())
    this.random = deps.random ?? Math.random
    this.setTimer =
      deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms))
    this.clearTimer =
      deps.clearTimer ?? ((handle) => clearTimeout(handle as NodeJS.Timeout))
    this.setInterval =
      deps.setInterval ?? ((fn, ms) => setInterval(fn, ms))
    this.clearInterval =
      deps.clearInterval ?? ((handle) => clearInterval(handle as NodeJS.Timeout))
  }

  start() {
    if (this.tickHandle !== null) return
    this.stopped = false
    this.tickHandle = this.setInterval(() => {
      // 定时器里的未捕获异常会打穿事件循环：记日志后跳过这一轮
      try {
        this.tick()
      } catch (err) {
        console.error("[chat][nudge] 调度轮询失败：", err)
      }
    }, NUDGE_TICK_MS)
  }

  stop() {
    this.stopped = true
    if (this.tickHandle !== null) {
      this.clearInterval(this.tickHandle)
      this.tickHandle = null
    }
    for (const handle of this.pending.values()) this.clearTimer(handle)
    this.pending.clear()
  }

  /** 执行一次轮询；测试直接调用它，生产由 start() 的定时器驱动 */
  tick(at = this.now()) {
    if (this.stopped) return
    // 静默期不查库、不评估（08:00 后第一跳自然补上）
    if (isNudgeQuietAt(at)) return
    if (!this.settings.getNudgeEnabled()) return

    const remaining =
      NUDGE_DAILY_LIMIT - this.settings.getNudgeBudget(at).count
    if (remaining <= 0) return

    // 已挂起的角色不占本轮名额：否则它们会把额度算掉却不新增定时器
    const candidates = this.candidates(at)
      .filter((candidate) => !this.pending.has(candidate.characterId))
      .slice(0, remaining)
    for (const candidate of candidates) {
      const jitter = Math.floor(this.random() * NUDGE_JITTER_MAX_MS)
      const handle = this.setTimer(
        () => this.fire(candidate.characterId),
        jitter,
      )
      this.pending.set(candidate.characterId, handle)
    }
  }

  /** 定时器到点：用户可能刚回了消息/切了会话/额度被用掉，全部重新校验 */
  private fire(characterId: number) {
    this.pending.delete(characterId)
    if (this.stopped) return
    const at = this.now()
    try {
      if (isNudgeQuietAt(at)) return
      if (!this.settings.getNudgeEnabled()) return
      if (this.settings.getNudgeBudget(at).count >= NUDGE_DAILY_LIMIT) return

      const candidate = this.candidateOf(characterId, at)
      if (!candidate) return
      this.chat.proactive(candidate.sessionId)
    } catch (err) {
      // 额度在预检之后被别的定时器用掉：不是错误
      if (err instanceof NudgeBudgetExhaustedError) return
      this.warnThrottled(characterId, err, at)
    }
  }

  /** 全部到期角色，按超期比例降序；同分挡位高者优先，再按 id 保证稳定 */
  private candidates(at: Date): Candidate[] {
    return this.characters
      .list()
      .flatMap((character) => {
        // 单个坏会话不能拖累其余角色
        try {
          const candidate = this.candidateOf(character.id, at)
          return candidate ? [candidate] : []
        } catch (err) {
          console.error(
            `[chat][nudge] 评估角色 ${character.id} 的搭话资格失败：`,
            err,
          )
          return []
        }
      })
      .sort(
        (a, b) =>
          b.ratio - a.ratio ||
          b.stageIndex - a.stageIndex ||
          a.characterId - b.characterId,
      )
  }

  /** 单角色是否到期：资格规则全部集中在这里，轮询与定时器共用 */
  private candidateOf(characterId: number, at: Date): Candidate | null {
    const character = this.characters.get(characterId)
    if (!character || character.currentSessionId === null) return null
    const session = this.sessions.get(character.currentSessionId)
    if (!session || session.characterId !== characterId) return null
    if (this.chat.isGenerating(session.id)) return null
    if (!this.messages.hasCompletedRound(session.id)) return null

    const last = this.messages.lastForSession(session.id)
    // 最后一条必须是角色的话：若停在 user 上（回复失败后被删），该回复而不是搭话
    if (!last || last.role !== "assistant") return null
    // 上一条搭话还没被回复：不再开口
    if (last.data.proactive) return null

    const lastUser = this.messages.lastUser(session.id)
    if (!lastUser?.createdAt) return null
    const lastUserAt = new Date(lastUser.createdAt)
    if (Number.isNaN(lastUserAt.getTime())) return null

    const stage = this.affinity.stage(characterId)
    const interval = nudgeIntervalMs(stage)
    const silence = at.getTime() - lastUserAt.getTime()
    if (silence < interval) return null

    return {
      characterId,
      sessionId: session.id,
      ratio: silence / interval,
      stageIndex: AFFINITY_STAGES.indexOf(stage),
    }
  }

  private warnThrottled(characterId: number, err: unknown, at: Date) {
    const last = this.warnedAt.get(characterId) ?? 0
    if (at.getTime() - last < WARN_INTERVAL_MS) return
    this.warnedAt.set(characterId, at.getTime())
    console.warn(
      `[chat][nudge] 角色 ${characterId} 搭话失败（每小时最多记一条）：`,
      err,
    )
  }
}
