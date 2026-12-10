import { count, desc, eq, inArray, sql } from "drizzle-orm"

import {
  isSessionMeta,
  type SessionMeta,
} from "../../../../src/shared/chat"
import { sessions, messages } from "../schema"
import { BaseRepository } from "./BaseRepository"

export interface SessionRow {
  id: number
  characterId: number
  title: string
  createdAt: string
  updatedAt: string
  /** 有未读的主动搭话 */
  unread: boolean
  meta: SessionMeta
}

/** 解析 `sessions.meta`：坏数据直接报错，不静默回退（错误处理原则见 docs/error-handling.md） */
function parseMeta(raw: string, sessionId: number): SessionMeta {
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch (e) {
    throw new Error(`会话 ${sessionId} 的 meta 不是合法 JSON`, { cause: e })
  }
  if (!isSessionMeta(value)) {
    throw new Error(`会话 ${sessionId} 的 meta 形状非法`)
  }
  return value
}

function toRow(row: typeof sessions.$inferSelect): SessionRow {
  return {
    id: row.id,
    characterId: row.characterId,
    title: row.title,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    unread: row.unread !== 0,
    meta: parseMeta(row.meta, row.id),
  }
}

/** 会话索引访问；消息正文走 MessageRepository */
export class SessionRepository extends BaseRepository {
  /** 全部会话，最近更新在前；传 characterId 则只取该角色的 */
  list(characterId?: number): SessionRow[] {
    const rows = this.db
      .select()
      .from(sessions)
      .where(characterId === undefined ? undefined : eq(sessions.characterId, characterId))
      .orderBy(desc(sessions.updatedAt), desc(sessions.id))
      .all()
    return rows.map(toRow)
  }

  /** 按 id 批量取会话（聊天启动数据里各角色的当前会话）；顺序无关 */
  listByIds(ids: number[]): SessionRow[] {
    if (ids.length === 0) return []
    const rows = this.db
      .select()
      .from(sessions)
      .where(inArray(sessions.id, ids))
      .all()
    return rows.map(toRow)
  }

  /** 某角色当前会话指针缺失时的回退：最近更新的一条；没有会话返回 null */
  mostRecent(characterId: number): SessionRow | null {
    const row = this.db
      .select()
      .from(sessions)
      .where(eq(sessions.characterId, characterId))
      .orderBy(desc(sessions.updatedAt), desc(sessions.id))
      .limit(1)
      .get()
    return row ? toRow(row) : null
  }

  /**
   * 每个角色最近一次真正聊过的时间：只统计有消息的会话。
   * 新建的空会话不参与排序，否则点开角色、切换会话都会把角色顶到最前面。
   */
  lastActivityByCharacter(): Map<number, string> {
    const rows = this.db
      .select({
        characterId: sessions.characterId,
        at: sql<string>`max(${sessions.updatedAt})`,
      })
      .from(sessions)
      .where(
        sql`exists (select 1 from ${messages} where ${messages.sessionId} = ${sessions.id})`,
      )
      .groupBy(sessions.characterId)
      .all()
    return new Map(rows.map((row) => [row.characterId, row.at]))
  }

  /** 全局搜索会话标题（聊天侧边栏）；`%` / `_` / `\` 按字面量匹配 */
  searchByTitle(query: string, limit = 50): SessionRow[] {
    const escaped = query.replace(/[\\%_]/g, (char) => `\\${char}`)
    const rows = this.db
      .select()
      .from(sessions)
      .where(sql`${sessions.title} LIKE ${`%${escaped}%`} ESCAPE '\\'`)
      .orderBy(desc(sessions.updatedAt), desc(sessions.id))
      .limit(limit)
      .all()
    return rows.map(toRow)
  }

  /** 各角色的会话数（角色卡片用）；没有会话的角色不在 Map 里，调用方按 0 处理 */
  countByCharacter(): Map<number, number> {
    const rows = this.db
      .select({ characterId: sessions.characterId, total: count() })
      .from(sessions)
      .groupBy(sessions.characterId)
      .all()
    return new Map(rows.map((r) => [r.characterId, Number(r.total)]))
  }

  get(id: number): SessionRow | null {
    const row = this.db.select().from(sessions).where(eq(sessions.id, id)).get()
    return row ? toRow(row) : null
  }

  /** 批量取标题：只取 id/title，不解析 meta；记忆面板用来避免 N+1 查询 */
  titlesByIds(ids: number[]): Map<number, string> {
    if (ids.length === 0) return new Map()
    const rows = this.db
      .select({ id: sessions.id, title: sessions.title })
      .from(sessions)
      .where(inArray(sessions.id, ids))
      .all()
    return new Map(rows.map((row) => [row.id, row.title]))
  }

  create(characterId: number, title: string, at = new Date().toISOString()): number {
    const row = this.db
      .insert(sessions)
      .values({ characterId, title, createdAt: at, updatedAt: at, meta: "{}" })
      .run()
    return Number(row.lastInsertRowid)
  }

  rename(id: number, title: string) {
    this.db.update(sessions).set({ title }).where(eq(sessions.id, id)).run()
  }

  /** 有新消息时刷新最近使用时间（排序依据） */
  touch(id: number, at = new Date().toISOString()) {
    this.db.update(sessions).set({ updatedAt: at }).where(eq(sessions.id, id)).run()
  }

  /** 未读搭话标记；打开会话/发送消息时清除，搭话成功时置位 */
  setUnread(id: number, unread: boolean) {
    this.db
      .update(sessions)
      .set({ unread: unread ? 1 : 0 })
      .where(eq(sessions.id, id))
      .run()
  }

  getMeta(id: number): SessionMeta {
    const row = this.get(id)
    if (!row) throw new Error(`会话不存在：${id}`)
    return row.meta
  }

  setMeta(id: number, meta: SessionMeta) {
    this.db
      .update(sessions)
      .set({ meta: JSON.stringify(meta) })
      .where(eq(sessions.id, id))
      .run()
  }

  /** 删除会话；消息由外键级联删除 */
  remove(id: number) {
    this.db.delete(sessions).where(eq(sessions.id, id)).run()
  }
}
