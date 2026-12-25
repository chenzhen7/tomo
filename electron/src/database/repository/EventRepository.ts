import { and, asc, eq, sql } from "drizzle-orm"

import type { AbstractEvent, BindableEvent } from "../../../../src/shared/events"
import { eventAudio } from "../schema"
import { BaseRepository } from "./BaseRepository"

export interface BindingRow {
  bindingId: number
  characterId: number
  /**
   * 抽象事件名，且**必定可绑语音**（8 词白名单之一）。这条不变量由三处共同维护：
   * `IPC.addAudio` 与包导入都按白名单校验，且 migration 3 已清掉白名单外的存量行。
   */
  event: BindableEvent
  /** 文件定位符：内嵌=角色目录内相对路径（audio/<uuid>.<ext>）；外链=绝对路径 */
  path: string
  /** 原台词（v3 起；桌宠气泡显示它。导入 v2 包时取旧 `name`） */
  label: string
  createdAt: string
}

const BINDING_SELECT = {
  bindingId: eventAudio.id,
  characterId: eventAudio.characterId,
  event: eventAudio.event,
  path: eventAudio.path,
  label: eventAudio.label,
  createdAt: eventAudio.createdAt,
} as const

/**
 * 音频绑定（event_audio，音频文件随角色目录私有）。
 * 「角色事件集」已随 event_configs 表消失：hook 集固定，角色能播什么 = 它有哪些绑定行。
 */
export class EventRepository extends BaseRepository {

  /** 新增一条音频绑定（path = 文件定位符；label = 原台词；event 必须是可绑的 8 个之一） */
  addBinding(
    characterId: number,
    event: BindableEvent,
    path: string,
    label: string,
  ): number {
    const row = this.db
      .insert(eventAudio)
      .values({ characterId, event, path, label, createdAt: new Date().toISOString() })
      .run()
    return Number(row.lastInsertRowid)
  }

  /** 改台词（纯元数据操作，与文件是否存在无关）；trim 后为空或超长拒绝 */
  updateLabel(bindingId: number, label: string) {
    const binding = this.getBinding(bindingId)
    if (!binding) throw new Error(`绑定不存在：${bindingId}`)
    if (!label) throw new Error("台词不能为空")
    if (label.length > 100) throw new Error("台词不能超过 100 字符")
    this.db.update(eventAudio).set({ label }).where(eq(eventAudio.id, bindingId)).run()
  }

  getBinding(bindingId: number): BindingRow | null {
    return (
      (this.db.select(BINDING_SELECT).from(eventAudio).where(eq(eventAudio.id, bindingId)).get() as
        | BindingRow
        | undefined) ?? null
    )
  }

  /** 某角色的全部绑定（绑定页视图用，按插入顺序返回） */
  listBindingsForCharacter(characterId: number): BindingRow[] {
    return this.db
      .select(BINDING_SELECT)
      .from(eventAudio)
      .where(eq(eventAudio.characterId, characterId))
      .orderBy(asc(eventAudio.id))
      .all() as BindingRow[]
  }

  /**
   * 各角色**已配语音的事件数**（角色卡片上的覆盖条）。同一事件可有多条音频，
   * 所以数 distinct event 而不是行数——覆盖率的分子是「有几个事件能开口」。
   * 没有绑定行的角色不出现在 Map 里，调用方按 0 处理。
   */
  countVoiceEventsByCharacter(): Map<number, number> {
    const rows = this.db
      .select({
        characterId: eventAudio.characterId,
        events: sql<number>`count(distinct ${eventAudio.event})`,
      })
      .from(eventAudio)
      .groupBy(eventAudio.characterId)
      .all()
    return new Map(rows.map((r) => [r.characterId, Number(r.events)]))
  }

  /** 某角色某事件的音频池（matcher 随机抽取用） */
  listBindingsForEvent(characterId: number, event: AbstractEvent): BindingRow[] {
    return this.db
      .select(BINDING_SELECT)
      .from(eventAudio)
      .where(and(eq(eventAudio.characterId, characterId), eq(eventAudio.event, event)))
      .all() as BindingRow[]
  }

  /**
   * 删除绑定（只删 DB 行）。文件一概不动：内嵌/外链统一——解绑是纯元数据操作，
   * 孤儿文件随角色删除整目录清理（CharacterService.remove）。
   * 返回绑定是否存在过。
   */
  removeBinding(bindingId: number): boolean {
    const binding = this.db
      .select({ id: eventAudio.id })
      .from(eventAudio)
      .where(eq(eventAudio.id, bindingId))
      .get()
    if (!binding) return false
    this.db.delete(eventAudio).where(eq(eventAudio.id, bindingId)).run()
    return true
  }
}
