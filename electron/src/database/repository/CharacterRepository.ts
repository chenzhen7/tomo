import { asc, desc, eq, sql } from "drizzle-orm"

import { personaLengthError } from "../../../../src/shared/chat"
import { characters, eventAudio } from "../schema"
import { BaseRepository } from "./BaseRepository"

export interface CharacterRow {
  id: number
  name: string
  createdAt: string
  /** 「最近一次露面」时间；NULL = 2.0 迁移前就有、此后从未激活过的存量行（见 schema.ts） */
  lastUsedAt: string | null
  /** 人格提示词；NULL = 未设置（Prompt 回退内核提示词） */
  persona: string | null
  /** 当前进行的会话；NULL = 还没有会话（或指针已被清空） */
  currentSessionId: number | null
}

/** 角色表访问 + 复制（跨 event_audio，同一 db 实例直接查） */
export class CharacterRepository extends BaseRepository {

  /**
   * 全部角色，按「最近使用」倒序——**列表顺序的唯一事实源**（渲染进程不再排序）。
   * 排序键依次是：
   * 1. `activeId` 置顶：使用中的角色必须恒在第一行。少了这条，刚新建（时间戳最新）的角色
   *    会压过使用中的那个坐上第一行、「使用中」徽章掉到第二行——这是常态，不是边界情况。
   * 2. 有时间戳的在前：NULL = 2.0 迁移前就有、此后从未激活过的存量行。
   * 3. 最近露面时间倒序，同刻退到 created_at/id（同毫秒批量导入时即按导入顺序）。
   *
   * 不传 `activeId` 时不做置顶（纯最近使用序）；顺序无关的调用点（uniqueName）才这样用。
   */
  list(activeId: number | null = null): CharacterRow[] {
    return this.db
      .select()
      .from(characters)
      .orderBy(
        // activeId 为 null 时 `id = NULL` 恒为 NULL → 全部落到 ELSE 1 → 不置顶
        sql`CASE WHEN ${characters.id} = ${activeId} THEN 0 ELSE 1 END`,
        sql`CASE WHEN ${characters.lastUsedAt} IS NULL THEN 1 ELSE 0 END`,
        desc(characters.lastUsedAt),
        asc(characters.createdAt),
        asc(characters.id)
      )
      .all() as CharacterRow[]
  }

  get(id: number): CharacterRow | null {
    return (
      (this.db.select().from(characters).where(eq(characters.id, id)).get() as
        | CharacterRow
        | undefined) ?? null
    )
  }

  /** 读人格文本；NULL/空白 = 未设置（Prompt 回退内核提示词） */
  getPersona(id: number): string | null {
    const row = this.get(id)
    if (!row) return null
    return row.persona?.trim() || null
  }

  /**
   * 整段替换人格；NULL/空白 = 清除。写入前统一 trim，空文本不落库。
   * 长度上限在这里兜底：所有落库路径（手动编辑、CCv3 导入、v4 包导入）最终都走这里。
   */
  setPersona(id: number, persona: string | null) {
    if (!this.get(id)) throw new Error(`角色不存在：${id}`)
    const value = persona?.trim() || null
    if (value !== null) {
      const error = personaLengthError(value)
      if (error) throw new Error(error)
    }
    this.db
      .update(characters)
      .set({ persona: value })
      .where(eq(characters.id, id))
      .run()
  }

  /**
   * 新建角色。诞生即写上 lastUsedAt，使新角色浮到使用中角色下方第一位（便于发现）。
   * 这一处覆盖三条路径：新建、导入（CharacterArchiveService 走 CharacterService.create）、
   * 复制（copy() 内部也调这里）。
   */
  create(name: string): number {
    const now = new Date().toISOString()
    const row = this.db
      .insert(characters)
      .values({ name, createdAt: now, lastUsedAt: now })
      .run()
    return Number(row.lastInsertRowid)
  }

  /** 记一次「露面」：成为激活角色时刷新时间（列表排序依据）。`at` 供测试注入确定时刻 */
  touch(id: number, at = new Date().toISOString()) {
    this.db.update(characters).set({ lastUsedAt: at }).where(eq(characters.id, id)).run()
  }

  /**
   * 写入/清空「当前进行的会话」指针。调用方负责校验会话确实属于该角色；
   * 外键 `ON DELETE SET NULL` 保证会话被删时不会留下悬空 id。
   */
  setCurrentSession(id: number, sessionId: number | null) {
    this.db
      .update(characters)
      .set({ currentSessionId: sessionId })
      .where(eq(characters.id, id))
      .run()
  }

  rename(id: number, name: string) {
    this.db.update(characters).set({ name }).where(eq(characters.id, id)).run()
  }

  /** 删除角色及其绑定；会话/消息由外键级联；音频文件夹由 service 层从磁盘删除 */
  remove(id: number) {
    this.db.delete(eventAudio).where(eq(eventAudio.characterId, id)).run()
    this.db.delete(characters).where(eq(characters.id, id)).run()
  }

  /** 复制角色：绑定复制一份独立行（文件由 service 层复制到新角色目录）；返回新 id */
  copy(id: number): number {
    const source = this.get(id)
    if (!source) throw new Error(`角色不存在：${id}`)
    // 复制绕过 setPersona，超限的存量数据在这里先拦住，避免建出新行后才失败留下半状态
    if (source.persona !== null) {
      const error = personaLengthError(source.persona)
      if (error) throw new Error(error)
    }
    const newId = this.create(this.uniqueName(`${source.name} 副本`))
    // 人格是角色身份的一部分，副本要带上（身体/音频由 service 层复制）
    if (source.persona !== null) {
      this.db
        .update(characters)
        .set({ persona: source.persona })
        .where(eq(characters.id, newId))
        .run()
    }
    const bindings = this.db
      .select()
      .from(eventAudio)
      .where(eq(eventAudio.characterId, id))
      .all()
    for (const b of bindings) {
      this.db
        .insert(eventAudio)
        .values({
          characterId: newId,
          event: b.event,
          path: b.path,
          label: b.label,
          createdAt: new Date().toISOString(),
        })
        .run()
    }
    return newId
  }

  /** 生成全局不重名的角色名：重名追加 " (2)"、" (3)"… */
  uniqueName(base: string): string {
    // 只用名字集合，与顺序无关（故不传 activeId）
    const taken = new Set(this.list().map((c) => c.name))
    if (!taken.has(base)) return base
    for (let i = 2; ; i++) {
      const candidate = `${base} (${i})`
      if (!taken.has(candidate)) return candidate
    }
  }
}
