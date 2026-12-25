import fs from "node:fs"
import path from "node:path"
import { randomUUID } from "node:crypto"

import {
  stickerIdError,
  STICKER_EXTENSIONS,
  STICKER_MAX_BYTES,
  STICKER_MAX_PER_CHARACTER,
  type StickerImportResult,
  type StickerView,
} from "../../../src/shared/chat"
import { tomoResUrl } from "../../../src/shared/tomo-res-url"
import type {
  StickerRepository,
  StickerRow,
} from "../database/repository/StickerRepository"
import { characterDir } from "./characterDir"

export interface StickerServiceDeps {
  repository: StickerRepository
  charactersRoot: string
  now?: () => Date
  newId?: () => string
}

interface CandidateFile {
  id: string
  /** 原始文件名（报错用，ID 只是去扩展名后的部分） */
  name: string
  filePath: string
  ext: string
}

/**
 * 角色贴纸库（`characters/<id>/stickers/`）。
 *
 * 图片文件是事实、DB 只存元数据；删除是硬删除，行与文件一起移除。
 * 贴纸只存在本机，不随角色包导出/导入。
 * **不读像素做内容校验**：扩展名白名单 + 文件大小 + 文件头签名三道，失败逐条可见。
 */
export class StickerService {
  private readonly repository: StickerRepository
  private readonly charactersRoot: string
  private readonly now: () => Date
  private readonly newId: () => string

  constructor(deps: StickerServiceDeps) {
    this.repository = deps.repository
    this.charactersRoot = deps.charactersRoot
    this.now = deps.now ?? (() => new Date())
    this.newId = deps.newId ?? randomUUID
  }

  // ---------------------------------------------------------------- 读取

  listCharacter(characterId: number): StickerView[] {
    return this.repository
      .listCharacter(characterId)
      .map((row) => this.characterView(characterId, row))
  }

  /** 角色贴纸 ID（Prompt 目录用，与文件是否存在无关） */
  characterIds(characterId: number): string[] {
    return this.repository.listCharacter(characterId).map((row) => row.id)
  }

  /** 批量获取角色贴纸映射（单次 SQL，供消息列表视图复用） */
  characterStickerMap(characterId: number): Map<string, StickerRow> {
    return new Map(
      this.repository.listCharacter(characterId).map((row) => [row.id, row]),
    )
  }

  characterSticker(characterId: number, id: string): StickerRow | null {
    return this.repository.getCharacter(characterId, id)
  }

  characterUrl(characterId: number, file: string): string {
    return tomoResUrl(characterId, file)
  }

  characterFileExists(characterId: number, file: string): boolean {
    return fs.existsSync(path.join(this.characterDirOf(characterId), file))
  }

  // ---------------------------------------------------------------- 导入

  /** 多选图片导入角色贴纸；每角色最多 24 张 */
  importCharacterFiles(
    characterId: number,
    paths: string[],
  ): StickerImportResult {
    const { candidates, errors } = this.candidatesOf(paths)
    const imported: StickerView[] = []
    for (const candidate of candidates) {
      try {
        this.importCharacter(characterId, candidate, imported)
      } catch (e) {
        errors.push(`${candidate.name}：${messageOf(e)}`)
      }
    }
    return { imported, errors }
  }

  private importCharacter(
    characterId: number,
    candidate: CandidateFile,
    imported: StickerView[],
  ) {
    if (imported.some((view) => view.id === candidate.id)) {
      throw new Error("本次导入中名字重复")
    }
    if (this.repository.getCharacter(characterId, candidate.id)) {
      throw new Error("已存在同名贴纸")
    }
    if (this.repository.listCharacter(characterId).length >= STICKER_MAX_PER_CHARACTER) {
      throw new Error(`每个角色最多 ${STICKER_MAX_PER_CHARACTER} 张贴纸`)
    }
    const data = this.readValidImage(candidate)
    const dir = this.characterDirOf(characterId)
    const file = `stickers/${this.newId()}${candidate.ext}`
    fs.mkdirSync(path.join(dir, "stickers"), { recursive: true })
    fs.writeFileSync(path.join(dir, file), data)
    try {
      this.repository.createCharacter(
        characterId,
        candidate.id,
        file,
        this.now().toISOString(),
      )
    } catch (e) {
      // 行没写进去就别留下孤儿文件；清理失败只记 warn，原始错误照常抛出
      this.removeQuietly(dir, file)
      throw e
    }
    const saved = this.repository.getCharacter(characterId, candidate.id)
    if (!saved) throw new Error("写入后读不到贴纸")
    imported.push(this.characterView(characterId, saved))
  }

  // ---------------------------------------------------------------- 改名

  /**
   * 只改语义 ID，图片文件不动；历史消息里的旧引用不迁移（旧气泡会显示文件缺失）。
   * 新 ID 与导入共用同一套校验，撞上在用 ID 直接拒绝。
   */
  renameCharacter(characterId: number, id: string, nextId: string) {
    if (!this.repository.getCharacter(characterId, id)) {
      throw new Error(`贴纸不存在：${id}`)
    }
    const next = nextId.trim()
    const error = stickerIdError(next)
    if (error !== null) throw new Error(error)
    if (next === id) return
    if (this.repository.getCharacter(characterId, next)) {
      throw new Error(`已存在同名贴纸：${next}`)
    }
    this.repository.renameCharacter(characterId, id, next)
  }

  // ---------------------------------------------------------------- 删除

  /** 硬删除：先删文件再删行。文件删不掉（权限等）就整体失败，行保持原样可重试 */
  deleteCharacter(characterId: number, id: string) {
    const row = this.repository.getCharacter(characterId, id)
    if (!row) throw new Error(`贴纸不存在：${id}`)
    fs.rmSync(path.join(this.characterDirOf(characterId), row.file), {
      force: true,
    })
    this.repository.deleteCharacter(characterId, id)
  }

  // ---------------------------------------------------------------- 内部

  /** 文件列表 → 候选项：文件名去扩展名 = ID；先做名字/格式/大小/文件头的逐条校验 */
  private candidatesOf(paths: string[]): {
    candidates: CandidateFile[]
    errors: string[]
  } {
    const errors: string[] = []
    const candidates: CandidateFile[] = []
    const files = [...paths].sort((a, b) => a.localeCompare(b))

    for (const filePath of files) {
      const name = path.basename(filePath)
      const ext = path.extname(name)
      const id = ext ? name.slice(0, -ext.length) : name
      const idError = stickerIdError(id)
      if (idError !== null) {
        errors.push(`${name}：${idError}`)
        continue
      }
      const normalized = ext.slice(1).toLowerCase()
      if (!(STICKER_EXTENSIONS as readonly string[]).includes(normalized)) {
        errors.push(`${name}：不支持的图片格式（只收 PNG / WebP / GIF）`)
        continue
      }
      let size: number
      try {
        size = fs.statSync(filePath).size
      } catch (e) {
        errors.push(`${name}：${messageOf(e)}`)
        continue
      }
      if (size > STICKER_MAX_BYTES) {
        errors.push(`${name}：超过 5MB`)
        continue
      }
      candidates.push({ id, name, filePath, ext: `.${normalized}` })
    }
    return { candidates, errors }
  }

  private readValidImage(candidate: CandidateFile): Uint8Array {
    const data = new Uint8Array(fs.readFileSync(candidate.filePath))
    if (data.length > STICKER_MAX_BYTES) throw new Error("超过 5MB")
    if (!hasImageSignature(data, candidate.ext)) {
      throw new Error("文件内容不是有效的 PNG / WebP / GIF")
    }
    return data
  }

  private characterView(characterId: number, row: StickerRow): StickerView {
    return {
      id: row.id,
      url: this.characterUrl(characterId, row.file),
      createdAt: row.createdAt,
    }
  }

  private characterDirOf(characterId: number): string {
    return characterDir(this.charactersRoot, characterId)
  }

  /** 替换文件后清理旧文件；失败只是留个垃圾文件，记 warn 不影响导入成功 */
  private removeQuietly(root: string, rel: string) {
    try {
      fs.rmSync(path.join(root, rel), { force: true })
    } catch (e) {
      console.warn(`[stickers] 删除旧文件失败（${rel}）：`, e)
    }
  }
}

function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

/** 只读文件头：PNG 8 字节签名 / GIF 版本头 / WebP 的 RIFF+WEBP */
function hasImageSignature(data: Uint8Array, ext: string): boolean {
  const ascii = (start: number, end: number) =>
    Array.from(data.slice(start, end))
      .map((byte) => String.fromCharCode(byte))
      .join("")
  if (ext === ".png") {
    return (
      data.length >= 8 &&
      data[0] === 0x89 &&
      data[1] === 0x50 &&
      data[2] === 0x4e &&
      data[3] === 0x47 &&
      data[4] === 0x0d &&
      data[5] === 0x0a &&
      data[6] === 0x1a &&
      data[7] === 0x0a
    )
  }
  if (ext === ".gif") {
    const header = ascii(0, 6)
    return data.length >= 6 && (header === "GIF87a" || header === "GIF89a")
  }
  if (ext === ".webp") {
    return (
      data.length >= 12 && ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP"
    )
  }
  return false
}
