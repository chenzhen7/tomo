import { eq } from "drizzle-orm"

import {
  isAffinityMilestoneKey,
  type AffinityMilestoneKey,
} from "../../../../src/shared/affinity"
import { characterAffinity, characterMilestones } from "../schema"
import { BaseRepository } from "./BaseRepository"

export interface AffinityRow {
  characterId: number
  score: number
  chatRounds: number
  activeDays: number
  /** 本地 YYYY-MM-DD；NULL = 还没有计过分 */
  lastActiveDay: string | null
  createdAt: string
  updatedAt: string
}

export interface AffinityCommitInput {
  score: number
  chatRounds: number
  activeDays: number
  lastActiveDay: string | null
  updatedAt: string
  /** 本次新解锁的项；主键会再挡一次重复插入 */
  unlocked: { key: AffinityMilestoneKey; achievedAt: string }[]
}

function requireCount(value: number, label: string): number {
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`亲密度${label}非法：${value}`)
  }
  return value
}

function toRow(row: typeof characterAffinity.$inferSelect): AffinityRow {
  return {
    characterId: row.characterId,
    score: requireCount(row.score, "分值"),
    chatRounds: requireCount(row.chatRounds, "对话轮数"),
    activeDays: requireCount(row.activeDays, "活跃天数"),
    lastActiveDay: row.lastActiveDay,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

export class AffinityRepository extends BaseRepository {
  get(characterId: number): AffinityRow | null {
    const row = this.db
      .select()
      .from(characterAffinity)
      .where(eq(characterAffinity.characterId, characterId))
      .get()
    return row ? toRow(row) : null
  }

  /** 惰性建行：存量角色不回填，第一次计分/查看时从 0 开始 */
  getOrCreate(characterId: number, now: string): AffinityRow {
    // 常见路径只读一次；只有首次访问才发写入
    const existing = this.get(characterId)
    if (existing) return existing
    this.db
      .insert(characterAffinity)
      .values({
        characterId,
        score: 0,
        chatRounds: 0,
        activeDays: 0,
        lastActiveDay: null,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoNothing()
      .run()
    const row = this.get(characterId)
    if (!row) throw new Error(`亲密度行创建失败：${characterId}`)
    return row
  }

  milestones(characterId: number): Map<AffinityMilestoneKey, string> {
    const rows = this.db
      .select()
      .from(characterMilestones)
      .where(eq(characterMilestones.characterId, characterId))
      .all()
    const map = new Map<AffinityMilestoneKey, string>()
    for (const row of rows) {
      if (!isAffinityMilestoneKey(row.key)) {
        throw new Error(`未知的亲密度里程碑：${row.key}`)
      }
      map.set(row.key, row.achievedAt)
    }
    return map
  }

  /** 一次计分的落库：累计值与新解锁里程碑在同一事务里写入 */
  commit(characterId: number, input: AffinityCommitInput): void {
    this.db.$client.transaction(() => {
      this.db
        .update(characterAffinity)
        .set({
          score: input.score,
          chatRounds: input.chatRounds,
          activeDays: input.activeDays,
          lastActiveDay: input.lastActiveDay,
          updatedAt: input.updatedAt,
        })
        .where(eq(characterAffinity.characterId, characterId))
        .run()
      for (const milestone of input.unlocked) {
        this.db
          .insert(characterMilestones)
          .values({
            characterId,
            key: milestone.key,
            achievedAt: milestone.achievedAt,
          })
          .onConflictDoNothing()
          .run()
      }
    })()
  }
}
