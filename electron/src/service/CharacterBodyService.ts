import fs from "node:fs"
import path from "node:path"

import { PET_BODY_JSON, PET_SPRITESHEET_NAMES } from "../../../src/shared/pet"
import { tomoResUrl } from "../../../src/shared/tomo-res-url"
import type { CharacterRepository } from "../database/repository/CharacterRepository"
import { characterDir } from "./characterDir"

/** 一份身体段的字节内容（pet.json 原文 + 图集文件名与字节） */
export interface BodyFiles {
  /** pet.json 的原始字节（原样落盘，不做解析改写） */
  petJson: Uint8Array
  /** 图集文件名，必须是 PET_SPRITESHEET_NAMES 之一（PetDex 规范钉死） */
  sheetName: string
  sheet: Uint8Array
}

/**
 * 角色身体段（PetDex 的 `pet.json` + `spritesheet.(webp|png)`）的磁盘读写。
 * 文件在**角色目录根级**，与包内结构一致（角色目录 = 包本体），**存在即事实、不进 DB**——
 * 复制/删除角色目录天然带走身体，也不会与 DB 漂移。
 *
 * 本服务不校验图集几何：那是渲染器加载时的判定（失败留空 + 上报），导入侧不假装能预判。
 */
export class CharacterBodyService {
  private charactersRoot: string
  private characters: CharacterRepository

  constructor(charactersRoot: string, characters: CharacterRepository) {
    this.charactersRoot = charactersRoot
    this.characters = characters
  }

  /** 该角色身体图集的文件名；没有身体 → null */
  sheetName(characterId: number): string | null {
    const dir = this.dirOf(characterId)
    for (const name of PET_SPRITESHEET_NAMES) {
      if (fs.existsSync(path.join(dir, name))) return name
    }
    return null
  }

  /** 该角色是否有身体（pet.json 与图集**同时**存在才算） */
  has(characterId: number): boolean {
    return this.pairedSheetName(characterId) !== null
  }

  /**
   * 「该角色该显示哪张图集」：**没有身体 → null**（宠物窗口隐藏、界面显示"还没有宠物"）。
   * 宠物窗口与管理界面 PetPreview 共用这一份解析。
   *
   * **URL 必须内容寻址**（尾缀 `?v=<mtimeMs>-<size>` 指纹）：「更换身体」是同址换内容
   * （PetDex 钉死文件名），不带指纹会让来源去重、解码缓存、浏览器缓存集体命中旧图，
   * 表现为「换完宠物不换脸」。协议处理器只看 pathname，query 零成本。
   */
  sheetUrl(characterId: number): string | null {
    const name = this.pairedSheetName(characterId)
    if (!name) return null
    const { mtimeMs, size } = fs.statSync(path.join(this.dirOf(characterId), name))
    return `${tomoResUrl(characterId, name)}?v=${mtimeMs}-${size}`
  }

  /**
   * 成对存在的图集文件名；只图集没 pet.json（或反之）一律视为**残缺**、不当身体用——
   * 半状态会让"有没有身体"在不同地方得到不同答案。has() 与 sheetUrl() 共用这一条判定。
   */
  private pairedSheetName(characterId: number): string | null {
    const dir = this.dirOf(characterId)
    const name = this.sheetName(characterId)
    if (!name || !fs.existsSync(path.join(dir, PET_BODY_JSON))) return null
    return name
  }

  /** 读身体段原始字节（导出用）；没有身体抛错，由调用方决定文案 */
  read(characterId: number): BodyFiles {
    const name = this.sheetName(characterId)
    const dir = this.dirOf(characterId)
    if (!name) throw new Error("角色没有身体（缺少 spritesheet.webp / spritesheet.png）")
    const petJsonPath = path.join(dir, PET_BODY_JSON)
    if (!fs.existsSync(petJsonPath)) {
      throw new Error(`角色缺少 ${PET_BODY_JSON}（身体段不完整）`)
    }
    return {
      petJson: new Uint8Array(fs.readFileSync(petJsonPath)),
      sheetName: name,
      sheet: new Uint8Array(fs.readFileSync(path.join(dir, name))),
    }
  }

  /**
   * 覆盖写入身体段（导入 / 更换身体）。
   * **先清掉另一种扩展名的旧图集**：否则 `.webp` 与 `.png` 并存，`sheetName()` 取到的
   * 是谁全凭探测顺序——那种"看起来生效了其实用的是旧图"的问题最难查。
   */
  write(characterId: number, files: BodyFiles) {
    if (!(PET_SPRITESHEET_NAMES as readonly string[]).includes(files.sheetName)) {
      throw new Error(
        `非法的图集文件名：${files.sheetName}（只接受 ${PET_SPRITESHEET_NAMES.join(" / ")}）`,
      )
    }
    if (!this.characters.get(characterId)) throw new Error(`角色不存在：${characterId}`)
    const dir = this.dirOf(characterId)
    fs.mkdirSync(dir, { recursive: true })
    for (const name of PET_SPRITESHEET_NAMES) {
      if (name === files.sheetName) continue
      fs.rmSync(path.join(dir, name), { force: true })
    }
    fs.writeFileSync(path.join(dir, files.sheetName), files.sheet)
    fs.writeFileSync(path.join(dir, PET_BODY_JSON), files.petJson)
  }

  private dirOf(characterId: number): string {
    return characterDir(this.charactersRoot, characterId)
  }
}
