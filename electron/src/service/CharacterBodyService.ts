import fs from "node:fs"
import path from "node:path"

import {
  PET_BODY_JSON,
  PET_SPRITESHEET_NAMES,
  WEBM_ALL_STATES,
  WEBM_COVER_NAMES,
  isSafeRelPath,
  isWebmPetJsonObject,
  parseWebmPetJson,
  type PetBodyDescriptor,
  type PetBodyKind,
  type WebmClipDescriptor,
  type WebmState,
} from "../../../src/shared/pet"
import { tomoResUrl } from "../../../src/shared/tomo-res-url"
import {
  probeImageDimensions,
  probeWebm,
  type WebmProbeResult,
} from "../../../src/shared/webm-probe"
import type { CharacterRepository } from "../database/repository/CharacterRepository"
import { characterDir } from "./characterDir"

const WEBM_HEADER_PROBE_BYTES = 64 * 1024
const WEBM_PROBE_CACHE_MAX = 200

export interface PetdexBodyFiles {
  kind?: "petdex"
  /** pet.json 的原始字节（原样落盘，不做解析改写） */
  petJson: Uint8Array
  /** 图集文件名，必须是 PET_SPRITESHEET_NAMES 之一（PetDex 规范钉死） */
  sheetName: string
  sheet: Uint8Array
}

export interface WebmBodyFiles {
  kind: "webm"
  petJson: Uint8Array
  coverPath: string
  cover: Uint8Array
  /** 包内/目录内相对路径（如 `states/idle.webm`）→ 字节 */
  videos: Map<string, Uint8Array>
}

/** 一份身体段的字节内容（PetDex 图集或 tomo-webm 透明视频包） */
export type BodyFiles = PetdexBodyFiles | WebmBodyFiles

/**
 * 角色身体段（PetDex 的 `pet.json` + `spritesheet.(webp|png)` 或 `tomo-webm` 的
 * `pet.json` + `cover.(webp|png)` + `states/*.webm`）的磁盘读写。
 * 文件在**角色目录根级**，与包内结构一致（角色目录 = 包本体），**存在即事实、不进 DB**——
 * 复制/删除角色目录天然带走身体，也不会与 DB 漂移。
 */
export class CharacterBodyService {
  private charactersRoot: string
  private characters: CharacterRepository
  /** 按 `absPath:mtimeMs:size` 缓存 WebM 头探测结果，避免列表刷新重复读盘 */
  private probeCache = new Map<string, WebmProbeResult>()

  constructor(charactersRoot: string, characters: CharacterRepository) {
    this.charactersRoot = charactersRoot
    this.characters = characters
  }

  /** 该角色身体图集的文件名（仅 PetDex 有效）；没有身体或为 WebM → null */
  sheetName(characterId: number): string | null {
    const dir = this.dirOf(characterId)
    for (const name of PET_SPRITESHEET_NAMES) {
      if (fs.existsSync(path.join(dir, name))) return name
    }
    return null
  }

  /** 当前身体类型；不完整或无身体 → null */
  kind(characterId: number): PetBodyKind | null {
    const dir = this.dirOf(characterId)
    const petJsonPath = path.join(dir, PET_BODY_JSON)
    if (!fs.existsSync(petJsonPath)) return null

    const raw = this.tryReadJson(petJsonPath)
    if (raw && isWebmPetJsonObject(raw)) {
      try {
        const parsed = parseWebmPetJson(raw)
        if (!fs.existsSync(path.join(dir, parsed.cover))) return null
        const hasAnyVideo =
          Object.values(parsed.states).some((list) =>
            list?.some((rel) => fs.existsSync(path.join(dir, rel))),
          ) || parsed.extras.some((rel) => fs.existsSync(path.join(dir, rel)))
        return hasAnyVideo ? "webm" : null
      } catch {
        // pet.json 非法或残缺时视为无有效身体，由调用方按无身体处理
        return null
      }
    }

    return this.sheetName(characterId) !== null ? "petdex" : null
  }

  /** 该角色是否有完整身体 */
  has(characterId: number): boolean {
    return this.kind(characterId) !== null
  }

  /**
   * PetDex 图集 URL（带内容指纹 `?v=<mtimeMs>-<size>`）；
   * 没有身体或当前是 WebM 身体 → null。
   */
  sheetUrl(characterId: number): string | null {
    if (this.kind(characterId) !== "petdex") return null
    const name = this.sheetName(characterId)
    if (!name) return null
    return this.resUrlWithFingerprint(characterId, name)
  }

  /**
   * 静态预览 URL：PetDex 返回图集 URL，WebM 返回 `cover.(webp|png)` URL。
   */
  coverUrl(characterId: number): string | null {
    const desc = this.bodyDescriptor(characterId)
    if (!desc) return null
    return desc.kind === "petdex" ? desc.sheetUrl : desc.coverUrl
  }

  /**
   * 统一身体描述符（主进程 ↔ 渲染进程 / 宠物窗口共用）。
   * 单次读取并解析 pet.json，避免 kind() 与描述符构造重复读盘。
   */
  bodyDescriptor(characterId: number): PetBodyDescriptor | null {
    const dir = this.dirOf(characterId)
    const petJsonPath = path.join(dir, PET_BODY_JSON)
    if (!fs.existsSync(petJsonPath)) return null

    const raw = this.tryReadJson(petJsonPath)
    if (raw && isWebmPetJsonObject(raw)) {
      let parsed: ReturnType<typeof parseWebmPetJson>
      try {
        parsed = parseWebmPetJson(raw)
      } catch {
        // pet.json 非法或残缺时视为无有效身体，由调用方按无身体处理
        return null
      }
      if (!fs.existsSync(path.join(dir, parsed.cover))) return null
      const coverUrl = this.resUrlWithFingerprint(characterId, parsed.cover)

      let meta: { width: number; height: number; codec: string } | null = null
      const states: Partial<Record<WebmState, WebmClipDescriptor[]>> = {}
      let hasAnyVideo = false
      for (const state of WEBM_ALL_STATES) {
        const rels = parsed.states[state]
        if (!rels || rels.length === 0) continue
        const clips: WebmClipDescriptor[] = []
        for (const rel of rels) {
          const abs = path.join(dir, rel)
          if (!fs.existsSync(abs)) continue
          hasAnyVideo = true
          const probe = this.probeCached(abs)
          if (!meta) meta = { width: probe.width, height: probe.height, codec: probe.codec }
          clips.push({
            url: this.resUrlWithFingerprint(characterId, rel),
            durationMs: probe.durationMs,
            width: probe.width,
            height: probe.height,
          })
        }
        if (clips.length > 0) states[state] = clips
      }

      const extras: WebmClipDescriptor[] = []
      for (const rel of parsed.extras) {
        const abs = path.join(dir, rel)
        if (!fs.existsSync(abs)) continue
        hasAnyVideo = true
        const probe = this.probeCached(abs)
        if (!meta) meta = { width: probe.width, height: probe.height, codec: probe.codec }
        extras.push({
          url: this.resUrlWithFingerprint(characterId, rel),
          durationMs: probe.durationMs,
          width: probe.width,
          height: probe.height,
        })
      }

      if (!hasAnyVideo) return null
      return {
        kind: "webm",
        coverUrl,
        states,
        extras,
        meta: meta ?? { width: 0, height: 0, codec: "V_VP9" },
      }
    }

    const name = this.sheetName(characterId)
    if (!name) return null
    const meta = this.probeImageHeader(path.join(dir, name))
    return {
      kind: "petdex",
      sheetUrl: this.resUrlWithFingerprint(characterId, name),
      ...(meta ? { meta } : {}),
    }
  }

  /** 读身体段原始字节（导出用）；没有身体抛错，由调用方决定文案 */
  read(characterId: number): BodyFiles {
    const dir = this.dirOf(characterId)
    const petJsonPath = path.join(dir, PET_BODY_JSON)
    const hasPetJson = fs.existsSync(petJsonPath)
    const name = this.sheetName(characterId)
    if (!hasPetJson && !name) {
      throw new Error("角色没有身体（缺少 pet.json 与身体文件）")
    }
    if (!hasPetJson) {
      throw new Error(`角色缺少 ${PET_BODY_JSON}（身体段不完整）`)
    }
    const petJson = new Uint8Array(fs.readFileSync(petJsonPath))
    const raw = this.tryReadJson(petJsonPath)
    if (raw && isWebmPetJsonObject(raw)) {
      const parsed = parseWebmPetJson(raw)
      const coverAbs = path.join(dir, parsed.cover)
      if (!fs.existsSync(coverAbs)) {
        throw new Error(`角色缺少封面文件：${parsed.cover}`)
      }
      const cover = new Uint8Array(fs.readFileSync(coverAbs))
      const videos = new Map<string, Uint8Array>()
      for (const rels of Object.values(parsed.states)) {
        if (!rels) continue
        for (const rel of rels) {
          if (videos.has(rel)) continue
          const abs = path.join(dir, rel)
          if (!fs.existsSync(abs)) {
            throw new Error(`角色缺少动作视频：${rel}`)
          }
          videos.set(rel, new Uint8Array(fs.readFileSync(abs)))
        }
      }
      for (const rel of parsed.extras) {
        if (videos.has(rel)) continue
        const abs = path.join(dir, rel)
        if (!fs.existsSync(abs)) {
          throw new Error(`角色缺少额外动作视频：${rel}`)
        }
        videos.set(rel, new Uint8Array(fs.readFileSync(abs)))
      }
      return {
        kind: "webm",
        petJson,
        coverPath: parsed.cover,
        cover,
        videos,
      }
    }

    if (!name) throw new Error("角色没有身体（缺少 spritesheet.webp / spritesheet.png）")
    return {
      kind: "petdex",
      petJson,
      sheetName: name,
      sheet: new Uint8Array(fs.readFileSync(path.join(dir, name))),
    }
  }

  /**
   * 覆盖写入身体段（导入 / 更换身体）。
   * 写入前清理旧格式（PetDex 图集或旧 WebM `states/`、`cover.*`）的全部残留文件，
   * 禁止同一角色目录下同时存在两种身体的资产。
   */
  write(characterId: number, files: BodyFiles) {
    if (!this.characters.get(characterId)) throw new Error(`角色不存在：${characterId}`)
    const dir = this.dirOf(characterId)
    fs.mkdirSync(dir, { recursive: true })

    if (files.kind === "webm") {
      if (!isSafeRelPath(files.coverPath)) {
        throw new Error(`非法的封面路径：${files.coverPath}`)
      }
      for (const rel of files.videos.keys()) {
        if (!isSafeRelPath(rel)) {
          throw new Error(`非法的视频路径：${rel}`)
        }
      }
      this.cleanupOldBodyFiles(dir)
      const coverTarget = path.join(dir, files.coverPath)
      fs.mkdirSync(path.dirname(coverTarget), { recursive: true })
      fs.writeFileSync(coverTarget, files.cover)
      for (const [rel, data] of files.videos) {
        const target = path.join(dir, rel)
        fs.mkdirSync(path.dirname(target), { recursive: true })
        fs.writeFileSync(target, data)
      }
      fs.writeFileSync(path.join(dir, PET_BODY_JSON), files.petJson)
      return
    }

    if (!(PET_SPRITESHEET_NAMES as readonly string[]).includes(files.sheetName)) {
      throw new Error(
        `非法的图集文件名：${files.sheetName}（只接受 ${PET_SPRITESHEET_NAMES.join(" / ")}）`,
      )
    }
    this.cleanupOldBodyFiles(dir)
    fs.writeFileSync(path.join(dir, files.sheetName), files.sheet)
    fs.writeFileSync(path.join(dir, PET_BODY_JSON), files.petJson)
  }

  private cleanupOldBodyFiles(dir: string) {
    for (const name of PET_SPRITESHEET_NAMES) {
      fs.rmSync(path.join(dir, name), { force: true })
    }
    for (const name of WEBM_COVER_NAMES) {
      fs.rmSync(path.join(dir, name), { force: true })
    }
    fs.rmSync(path.join(dir, "states"), { recursive: true, force: true })
    fs.rmSync(path.join(dir, PET_BODY_JSON), { force: true })
  }

  private resUrlWithFingerprint(characterId: number, rel: string): string {
    const { mtimeMs, size } = fs.statSync(path.join(this.dirOf(characterId), rel))
    return `${tomoResUrl(characterId, rel)}?v=${mtimeMs}-${size}`
  }

  private probeImageHeader(absPath: string): { width: number; height: number } | undefined {
    let fd: number | null = null
    try {
      fd = fs.openSync(absPath, "r")
      const header = new Uint8Array(32)
      const bytesRead = fs.readSync(fd, header, 0, header.length, 0)
      return probeImageDimensions(header.subarray(0, bytesRead), path.basename(absPath))
    } catch {
      // 文件头无法识别时交由渲染进程解码并报错，不在此阻断描述符构造
      return undefined
    } finally {
      if (fd !== null) fs.closeSync(fd)
    }
  }

  private probeCached(absPath: string): WebmProbeResult {
    const { mtimeMs, size } = fs.statSync(absPath)
    const key = `${absPath}:${mtimeMs}:${size}`
    const cached = this.probeCache.get(key)
    if (cached) {
      this.probeCache.delete(key)
      this.probeCache.set(key, cached)
      return cached
    }
    let probed: WebmProbeResult
    if (size <= WEBM_HEADER_PROBE_BYTES) {
      probed = probeWebm(new Uint8Array(fs.readFileSync(absPath)))
    } else {
      // 优先只读前 64 KB（常规 VP9 WebM 的 Tracks/Info 都在头部），避免整文件读入数 MB
      const head = this.readFilePrefix(absPath, WEBM_HEADER_PROBE_BYTES)
      try {
        probed = probeWebm(head)
      } catch {
        // Info/Tracks 若位于文件尾部或跨过 64 KB 边界，再补读完整文件
        probed = probeWebm(new Uint8Array(fs.readFileSync(absPath)))
      }
      if (probed.width === 0 || probed.height === 0 || probed.durationMs === 0) {
        probed = probeWebm(new Uint8Array(fs.readFileSync(absPath)))
      }
    }
    if (this.probeCache.size >= WEBM_PROBE_CACHE_MAX) {
      const oldest = this.probeCache.keys().next().value
      if (oldest !== undefined) this.probeCache.delete(oldest)
    }
    this.probeCache.set(key, probed)
    return probed
  }

  private readFilePrefix(absPath: string, maxBytes: number): Uint8Array {
    let fd: number | null = null
    try {
      fd = fs.openSync(absPath, "r")
      const buf = new Uint8Array(maxBytes)
      const bytesRead = fs.readSync(fd, buf, 0, maxBytes, 0)
      return buf.subarray(0, bytesRead)
    } finally {
      if (fd !== null) fs.closeSync(fd)
    }
  }

  private tryReadJson(filePath: string): unknown | null {
    try {
      return JSON.parse(fs.readFileSync(filePath, "utf-8"))
    } catch {
      // pet.json 损坏时返回 null，由上层按无身体处理
      return null
    }
  }

  private dirOf(characterId: number): string {
    return characterDir(this.charactersRoot, characterId)
  }
}
