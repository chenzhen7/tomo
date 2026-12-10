import { and, desc, eq, gte, inArray, lt } from "drizzle-orm"

import type { BindableEvent } from "../../../../src/shared/events"
import { eventNotices } from "../schema"
import { BaseRepository } from "./BaseRepository"

export interface EventNoticeRow {
  id: number
  characterId: number
  event: BindableEvent
  /** 发给模型的事件语义（含清洗后的 raw） */
  requestText: string
  /** 实际说出口的句子 */
  responseText: string
  /** `event-audio/<角色id>/<uuid>.mp3` */
  audioFile: string
  createdAt: string
}

const NOTICE_SELECT = {
  id: eventNotices.id,
  characterId: eventNotices.characterId,
  event: eventNotices.event,
  requestText: eventNotices.requestText,
  responseText: eventNotices.responseText,
  audioFile: eventNotices.audioFile,
  createdAt: eventNotices.createdAt,
} as const

/**
 * 事件通知的事件会话（`event_notices`）。
 *
 * 窗口 = 最近 ≤20 轮 **且** ≤3 小时（两个条件同时生效）。仓储只负责读写与修剪，
 * 音频文件的生命周期由服务层按修剪结果同步处理。
 */
export class EventNoticeRepository extends BaseRepository {
  /** 记录一轮成功播放的通知 */
  add(input: {
    characterId: number
    event: BindableEvent
    requestText: string
    responseText: string
    audioFile: string
  }): number {
    const row = this.db
      .insert(eventNotices)
      .values({ ...input, createdAt: new Date().toISOString() })
      .run()
    return Number(row.lastInsertRowid)
  }

  /** 窗口内的轮次，按时间升序（最旧在前，直接拼成模型消息） */
  listWindow(characterId: number, sinceIso: string, limit: number): EventNoticeRow[] {
    if (limit <= 0) return []
    return (
      this.db
        .select(NOTICE_SELECT)
        .from(eventNotices)
        .where(
          and(
            eq(eventNotices.characterId, characterId),
            gte(eventNotices.createdAt, sinceIso),
          ),
        )
        .orderBy(desc(eventNotices.createdAt), desc(eventNotices.id))
        .limit(limit)
        .all() as EventNoticeRow[]
    ).reverse()
  }

  /**
   * 修剪：删除超过时间窗的行，再把存活行压到 `keep` 条以内。
   * 返回被删的行，调用方据此删除对应音频文件。
   */
  prune(characterId: number, sinceIso: string, keep: number): EventNoticeRow[] {
    const expired = this.db
      .select(NOTICE_SELECT)
      .from(eventNotices)
      .where(
        and(
          eq(eventNotices.characterId, characterId),
          lt(eventNotices.createdAt, sinceIso),
        ),
      )
      .all() as EventNoticeRow[]

    const survivors = this.db
      .select(NOTICE_SELECT)
      .from(eventNotices)
      .where(
        and(
          eq(eventNotices.characterId, characterId),
          gte(eventNotices.createdAt, sinceIso),
        ),
      )
      .orderBy(desc(eventNotices.createdAt), desc(eventNotices.id))
      .all() as EventNoticeRow[]

    if (keep < 0) throw new Error("保留轮次不能为负数")
    const excess = survivors.slice(keep)
    const removed = [...expired, ...excess]
    if (removed.length > 0) {
      this.db
        .delete(eventNotices)
        .where(inArray(eventNotices.id, removed.map((row) => row.id)))
        .run()
    }
    return removed
  }

  /** 清空某角色的整条事件线（切角色时调用），返回被删的行供清理音频 */
  clear(characterId: number): EventNoticeRow[] {
    const removed = this.db
      .select(NOTICE_SELECT)
      .from(eventNotices)
      .where(eq(eventNotices.characterId, characterId))
      .all() as EventNoticeRow[]
    if (removed.length > 0) {
      this.db
        .delete(eventNotices)
        .where(eq(eventNotices.characterId, characterId))
        .run()
    }
    return removed
  }
}
