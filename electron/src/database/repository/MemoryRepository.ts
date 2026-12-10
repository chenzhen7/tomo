import { and, desc, eq, sql } from "drizzle-orm"

import {
  isMemoryStatus,
  type Memory,
  type MemoryStatus,
} from "../../../../src/shared/memory"
import { memories } from "../schema"
import { BaseRepository } from "./BaseRepository"

/** 所有按 id 的读写都必须带 characterId，防止跨角色越权 */
type RawRow = typeof memories.$inferSelect

function toRow(row: RawRow): Memory {
  if (!isMemoryStatus(row.status)) {
    throw new Error(`记忆 ${row.id} 的 status 非法：${row.status}`)
  }
  return {
    id: row.id,
    characterId: row.characterId,
    description: row.description,
    content: row.content,
    sourceSessionId: row.sourceSessionId,
    sourceExcerpt: row.sourceExcerpt,
    status: row.status,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

export interface MemoryCreateInput {
  description: string
  content: string
  sourceSessionId: number | null
  sourceExcerpt: string | null
  status: MemoryStatus
  createdAt: string
  updatedAt: string
}

export interface MemoryUpdateInput {
  description?: string
  content?: string
  status?: MemoryStatus
  updatedAt: string
}

/** 记忆索引只需要的两列；正文列不读 */
export interface MemoryIndexEntry {
  id: number
  description: string
}

export class MemoryRepository extends BaseRepository {
  /** 记忆页列表：active + archived，最近更新在前 */
  list(characterId: number): Memory[] {
    return this.db
      .select()
      .from(memories)
      .where(eq(memories.characterId, characterId))
      .orderBy(desc(memories.updatedAt), desc(memories.id))
      .all()
      .map(toRow)
  }

  /**
   * 模型索引：只取 active 的 id + description。查询由
   * `memories_character_status_updated_idx` 覆盖索引直接返回，不碰 4KB 正文列。
   */
  listActiveIndex(characterId: number, limit: number): MemoryIndexEntry[] {
    return this.db
      .select({ id: memories.id, description: memories.description })
      .from(memories)
      .where(
        and(
          eq(memories.characterId, characterId),
          eq(memories.status, "active"),
        ),
      )
      .orderBy(desc(memories.updatedAt), desc(memories.id))
      .limit(limit)
      .all()
  }

  /** active 总数：索引截断提示用；COUNT 同样走覆盖索引，不读正文 */
  countActive(characterId: number): number {
    const row = this.db
      .select({ count: sql<number>`COUNT(*)` })
      .from(memories)
      .where(
        and(
          eq(memories.characterId, characterId),
          eq(memories.status, "active"),
        ),
      )
      .get()
    return Number(row?.count ?? 0)
  }

  get(characterId: number, id: number): Memory | null {
    const row = this.db
      .select()
      .from(memories)
      .where(and(eq(memories.characterId, characterId), eq(memories.id, id)))
      .get()
    return row ? toRow(row) : null
  }

  count(characterId: number): number {
    const row = this.db
      .select({ count: sql<number>`COUNT(*)` })
      .from(memories)
      .where(eq(memories.characterId, characterId))
      .get()
    return Number(row?.count ?? 0)
  }

  create(characterId: number, input: MemoryCreateInput): number {
    const row = this.db
      .insert(memories)
      .values({ characterId, ...input })
      .run()
    return Number(row.lastInsertRowid)
  }

  update(characterId: number, id: number, patch: MemoryUpdateInput): void {
    const set: Partial<typeof memories.$inferInsert> = {
      updatedAt: patch.updatedAt,
    }
    if (patch.description !== undefined) set.description = patch.description
    if (patch.content !== undefined) set.content = patch.content
    if (patch.status !== undefined) set.status = patch.status
    this.db
      .update(memories)
      .set(set)
      .where(and(eq(memories.characterId, characterId), eq(memories.id, id)))
      .run()
  }

  remove(characterId: number, id: number): void {
    this.db
      .delete(memories)
      .where(and(eq(memories.characterId, characterId), eq(memories.id, id)))
      .run()
  }

  clear(characterId: number): void {
    this.db.delete(memories).where(eq(memories.characterId, characterId)).run()
  }
}
