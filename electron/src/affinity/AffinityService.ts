/**
 * 亲密度服务：计分、里程碑、阶段跃迁。
 *
 * **不做历史扫描**。分值、轮次、活跃日都是持久化计数器，每次计分只做一组主键级的
 * 读 + 一个事务内的更新，里程碑最多 14 行。时间类里程碑（满 30/100 天）在查看或计分时
 * 惰性结算，不跑定时任务。
 *
 * 只增不减、不设上限；失败/取消的生成不进来。
 */

import {
  AFFINITY_EVENT_POINTS,
  AFFINITY_GENERATION_POINTS,
  AFFINITY_MILESTONES,
  affinityMilestone,
  affinityStageOf,
  affinityUnlockedMilestones,
  makeAffinityView,
  type AffinityChange,
  type AffinityMilestoneContext,
  type AffinityPanelView,
  type AffinityStage,
  type AffinityView,
} from "../../../src/shared/affinity"
import type { AbstractEvent } from "../../../src/shared/events"
import type {
  AffinityRepository,
  AffinityRow,
} from "../database/repository/AffinityRepository"
import type { CharacterRepository } from "../database/repository/CharacterRepository"

export interface AffinityServiceDeps {
  affinity: AffinityRepository
  characters: CharacterRepository
  /** 一次计分完成后的推送入口；聊天窗口据此更新徽章与升阶提示 */
  onChange: (change: AffinityChange) => void
  now?: () => Date
}

interface AwardInput {
  points: number
  chatRound?: boolean
  sticker?: boolean
  voice?: boolean
  event?: AbstractEvent
  /** false = 只结算时间类里程碑，不把这次查看算作活跃 */
  countActivity: boolean
}

export class AffinityService {
  private readonly repo: AffinityRepository
  private readonly characters: CharacterRepository
  private readonly onChange: (change: AffinityChange) => void
  private readonly now: () => Date

  constructor(deps: AffinityServiceDeps) {
    this.repo = deps.affinity
    this.characters = deps.characters
    this.onChange = deps.onChange
    this.now = deps.now ?? (() => new Date())
  }

  /** 只读阶段：Prompt 组装用，不结算、不写库 */
  stage(characterId: number): AffinityStage {
    const row = this.repo.get(characterId)
    return row ? affinityStageOf(row.score) : "acquaintance"
  }

  /** 聊天顶栏徽章与详情页共用；查看本身不算活跃，但会补结算时间类里程碑 */
  view(characterId: number): AffinityView {
    this.settle(characterId, { points: 0, countActivity: false })
    return this.requireView(characterId)
  }

  panel(characterId: number): AffinityPanelView {
    this.settle(characterId, { points: 0, countActivity: false })
    const view = this.requireView(characterId)
    const achieved = this.repo.milestones(characterId)
    return {
      ...view,
      milestones: AFFINITY_MILESTONES.map((definition) => ({
        ...definition,
        achievedAt: achieved.get(definition.key) ?? null,
      })),
    }
  }

  /** 任意一次成功生成（发送 / 重答 / 编辑重生成）；`stickerSent` 用于首次贴纸 */
  observeGeneration(characterId: number, stickerSent: boolean): void {
    this.observe(characterId, {
      points: AFFINITY_GENERATION_POINTS,
      chatRound: true,
      sticker: stickerSent,
      countActivity: true,
    })
  }

  /** 陪伴语义事件；不在分值表里的事件直接忽略，不碰数据库 */
  observeEvent(characterId: number, event: AbstractEvent): void {
    const points = AFFINITY_EVENT_POINTS[event]
    if (points === undefined) return
    this.observe(characterId, { points, event, countActivity: true })
  }

  /**
   * 第一段语音合成成功。首次之后直接返回：语音每轮可能有多段，
   * 不重复写库、也不重复推徽章事件（里程碑本身是幂等的）。
   */
  observeVoice(characterId: number): void {
    if (this.repo.milestones(characterId).has("first-voice")) return
    this.observe(characterId, { points: 0, voice: true, countActivity: true })
  }

  private observe(characterId: number, input: AwardInput): void {
    const change = this.settle(characterId, input)
    if (change) this.onChange(change)
  }

  /**
   * 结算一次观察。返回 null = 没有任何变化（只有「查看」可能这样：没有新解锁的
   * 时间类里程碑）；计分动作总会返回 change。
   */
  private settle(characterId: number, input: AwardInput): AffinityChange | null {
    const now = this.now()
    const nowIso = now.toISOString()
    const character = this.characters.get(characterId)
    if (!character) throw new Error(`角色不存在：${characterId}`)

    const row = this.repo.getOrCreate(characterId, nowIso)
    const achieved = new Set(this.repo.milestones(characterId).keys())
    const day = localDay(now)
    const activeDays =
      input.countActivity && row.lastActiveDay !== day
        ? row.activeDays + 1
        : row.activeDays
    const chatRounds = row.chatRounds + (input.chatRound ? 1 : 0)
    const lastActiveDay = input.countActivity ? day : row.lastActiveDay

    const ctx: AffinityMilestoneContext = {
      chatRounds,
      activeDays,
      daysSinceCreated: localDaysBetween(character.createdAt, now),
      firstTaskCompleted: input.event === "task-completed",
      firstSessionStarted: input.event === "session-start",
      firstVoice: input.voice === true,
      firstSticker: input.sticker === true,
      firstFailure:
        input.event === "turn-failure" || input.event === "session-error",
      firstLateNight: input.countActivity && isLateNight(now),
      achieved,
    }
    const unlocked = affinityUnlockedMilestones(ctx)
    const milestonePoints = unlocked.reduce(
      (sum, key) => sum + affinityMilestone(key).points,
      0,
    )
    const score = row.score + input.points + milestonePoints

    if (!input.countActivity && unlocked.length === 0) return null

    this.repo.commit(characterId, {
      score,
      chatRounds,
      activeDays,
      lastActiveDay,
      updatedAt: nowIso,
      unlocked: unlocked.map((key) => ({ key, achievedAt: nowIso })),
    })

    return {
      view: makeAffinityView({ characterId, score, chatRounds, activeDays }),
      previousStage: affinityStageOf(row.score),
      unlocked,
    }
  }

  private requireView(characterId: number): AffinityView {
    const row = this.requireRow(characterId)
    return makeAffinityView({
      characterId,
      score: row.score,
      chatRounds: row.chatRounds,
      activeDays: row.activeDays,
    })
  }

  private requireRow(characterId: number): AffinityRow {
    const row = this.repo.get(characterId)
    if (!row) throw new Error(`亲密度行不存在：${characterId}`)
    return row
  }
}

/** 本地 YYYY-MM-DD；活跃日按本地日历切，不按 UTC */
function localDay(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/** 用 UTC 日期序号做本地日历差，避开夏令时与跨时区偏移 */
function localDayNumber(date: Date): number {
  return Math.floor(
    Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86_400_000,
  )
}

function localDaysBetween(createdAt: string, now: Date): number {
  const created = new Date(createdAt)
  if (Number.isNaN(created.getTime())) return 0
  return Math.max(0, localDayNumber(now) - localDayNumber(created))
}

function isLateNight(date: Date): boolean {
  const hour = date.getHours()
  return hour >= 0 && hour < 5
}
