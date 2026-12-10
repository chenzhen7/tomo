import { and, asc, eq } from "drizzle-orm"

import { characterStickers } from "../schema"
import { BaseRepository } from "./BaseRepository"

/** 一行贴纸元数据 */
export interface StickerRow {
  id: string
  file: string
  createdAt: string
}

type RawRow = {
  file: string
  createdAt: string
}

function toRow(row: RawRow, id: string): StickerRow {
  return {
    id,
    file: row.file,
    createdAt: row.createdAt,
  }
}

/**
 * 贴纸元数据访问：角色贴纸（角色内 ID 唯一）。
 * 图片文件不在这里读写——路径解析与落盘由 StickerService 负责。
 */
export class StickerRepository extends BaseRepository {
  listCharacter(characterId: number): StickerRow[] {
    return this.db
      .select()
      .from(characterStickers)
      .where(eq(characterStickers.characterId, characterId))
      .orderBy(asc(characterStickers.id))
      .all()
      .map((row) => toRow(row, row.stickerId))
  }

  getCharacter(characterId: number, stickerId: string): StickerRow | null {
    const row = this.db
      .select()
      .from(characterStickers)
      .where(
        and(
          eq(characterStickers.characterId, characterId),
          eq(characterStickers.stickerId, stickerId),
        ),
      )
      .get()
    return row ? toRow(row, row.stickerId) : null
  }

  createCharacter(
    characterId: number,
    stickerId: string,
    file: string,
    createdAt: string,
  ) {
    this.db
      .insert(characterStickers)
      .values({ characterId, stickerId, file, createdAt })
      .run()
  }

  renameCharacter(
    characterId: number,
    stickerId: string,
    nextId: string,
  ) {
    this.db
      .update(characterStickers)
      .set({ stickerId: nextId })
      .where(
        and(
          eq(characterStickers.characterId, characterId),
          eq(characterStickers.stickerId, stickerId),
        ),
      )
      .run()
  }

  deleteCharacter(characterId: number, stickerId: string) {
    this.db
      .delete(characterStickers)
      .where(
        and(
          eq(characterStickers.characterId, characterId),
          eq(characterStickers.stickerId, stickerId),
        ),
      )
      .run()
  }
}
