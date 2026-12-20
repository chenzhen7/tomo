import fs from "node:fs"
import path from "node:path"
import { randomUUID } from "node:crypto"

import { unzipSync, zipSync } from "fflate"

import { AUDIO_EXT } from "../../../src/shared/audio-ext"
import { PERSONA_TXT, personaLengthError } from "../../../src/shared/chat"
import { isBindable, missingVoiceEvents, type BindableEvent } from "../../../src/shared/events"
import {
  PET_BODY_JSON,
  PET_SPRITESHEET_NAMES,
  isWebmPetJsonObject,
  missingWebmCoreStates,
  parseWebmPetJson,
} from "../../../src/shared/pet"
import {
  WEBM_COVER_MAX_BYTES,
  classifyWebmAspect,
  isSquareAspect,
  probeImageDimensions,
  validateWebmBuffer,
} from "../../../src/shared/webm-probe"
import type { BindingRow } from "../database/repository/EventRepository"
import type { CharacterRepository } from "../database/repository/CharacterRepository"
import type { EventRepository } from "../database/repository/EventRepository"
import type { CharacterService } from "./CharacterService"
import type { BodyFiles, CharacterBodyService } from "./CharacterBodyService"
import { characterDir } from "./characterDir"
import { parseBodyJson, pickPetName } from "./petJson"

/** audio 条目必须是裸文件名：audio/ 是约定目录，不允许嵌套路径或穿越 */
function isSafeFileName(file: string): boolean {
  return (
    file.length > 0 &&
    file !== "." &&
    file !== ".." &&
    !file.includes("/") &&
    !file.includes("\\")
  )
}

/** 裸条目名 → 包内/角色目录内的相对路径（audio/ 约定目录） */
function audioRelPath(file: string): string {
  return `audio/${file}`
}

/**
 * 角色包内 manifest.json 的格式标识（条目名=uuid，label=原台词）。
 *
 * **这是格式标识符，不是文件后缀**——导出的文件叫 `.zip`，值仍是 `"tomochar"`。
 * 服务端 `CharacterPackageReader.checkManifestFields` 同样校验它，改值等于改协议。
 *
 * 导入同时接受 v2：v2 的 `audios[].name`（展示名）按 `label` 读，不翻译、不升级包本身。
 */
interface ManifestAudio {
  /** 包内音频条目名（uuid 裸文件名；audio/ 是约定目录） */
  file: string
  /** 原台词（v2 包里叫 name） */
  label: string
}

interface ManifestEvent {
  /** 可绑语音的抽象事件名（8 词白名单之一） */
  event: BindableEvent
  audios: ManifestAudio[]
}

/** 解析后的 manifest（v2 音频名已归一成 label；version 保留来源，便于报错与留档） */
interface CharacterManifest {
  format: "tomochar"
  version: 2 | 3 | 4 | 5
  name: string
  exportedAt: string
  /** 有音频绑定的事件（「角色事件集」概念已消失：能播什么 = 有哪些绑定） */
  events: ManifestEvent[]
}

/** 一条待建的音频绑定（同一音频文件可被多个事件引用 → 多条绑定共用一份落盘文件） */
interface PreparedBinding {
  event: BindableEvent
  /** 落盘相对路径（audio/<uuid>.<ext>） */
  rel: string
  /** 原台词（v2 包取旧 name） */
  label: string
}

/** 校验通过、等待落盘的一份角色包内容 */
interface PreparedImport {
  name: string
  /** 身体段；纯语音包为 null */
  body: BodyFiles | null
  /** v4 包的可选人格文本；v2/v3/纯 PetDex 包为 null */
  persona: string | null
  /** tomo 包的 manifest 原文（原样留档）；纯 PetDex 包为 null */
  manifestRaw: Uint8Array | null
  /** 待落盘文件：落盘相对路径 → 字节（同一文件被多事件引用只落一份） */
  files: Map<string, Uint8Array>
  /** 待建绑定：每个 `events[].audios[]` 条目一条（与落盘去重无关） */
  bindings: PreparedBinding[]
}

/**
 * 角色包（zip 格式；导出后缀 `.zip`，1.0 存量后缀 `.tomochar` 继续可导入）导入导出 + 纯 PetDex 包导入。
 *
 * v4 包结构：`manifest.json` + 可选 `persona.txt` + `pet.json` + `spritesheet.(webp|png)` + `audio/<条目>`；
 * zip 仅存储（level: 0），角色目录 = 包本体。包内音频条目名统一为 uuid（全 ASCII），
 * 编码问题从源头消除；台词只存 manifest 的 `label`，不参与包内文件名。
 *
 * **v2/v3/v4：事件名一律是抽象事件名**，包不携带 `mainAgent`——任何 Agent 都能导入任何包，零映射；
 * 目标 Agent 够不到的抽象事件照常保留在库里（UI 标灰）。**包内没有 avatar.png**：
 * 2.0 起角色可视资产只有身体段，出现 avatar.png 一律忽略（旧包/手工打包会带）。
 *
 * 导入三路分流（按包内容，不按文件名）：有 `manifest.json` → tomo 包（v2/v3/v4，校验见 parseManifest）；
 * 只有 `pet.json` → **纯 PetDex 包**（静默宠物：有身体、零绑定）；都没有 → 拒绝。
 * 导入允许残缺（只有身体 / 只有语音），导出必须三件（身体 + 8 个可绑事件各至少一条音频）。
 *
 * **只收 zip，不认散开的目录**——PetDex 官方形态是目录，请先压成 zip 再导入。
 */
export class CharacterArchiveService {
  private charactersRoot: string
  private characters: CharacterRepository
  private events: EventRepository
  private characterService: CharacterService
  private body: CharacterBodyService

  constructor(
    charactersRoot: string,
    characters: CharacterRepository,
    events: EventRepository,
    characterService: CharacterService,
    body: CharacterBodyService
  ) {
    this.charactersRoot = charactersRoot
    this.characters = characters
    this.events = events
    this.characterService = characterService
    this.body = body
  }

  /**
   * 导出角色到 `.zip`：事件名一律抽象名，`events` = 该角色有音频绑定的事件。
   * 包内条目名用 uuid（内嵌文件复用磁盘 uuid 名，外链文件临时生成），
   * 同一文件被多条绑定引用只存一份。
   *
   * **导出必须完整三件**（决策 14）：身体 + 8 个可绑事件各至少一条音频。缺身体则下载方桌面上
   * 什么也看不到；语音没配满则下载方在那个场景哑掉。外链源文件缺失同样整体拒绝（不悄悄丢数据）。
   */
  exportCharacter(characterId: number, targetPath: string) {
    const character = this.characters.get(characterId)
    if (!character) throw new Error(`角色不存在：${characterId}`)
    // 存量数据兜底：超限人格导出后在市场会被拒，提前在这里点名（不截断）
    if (character.persona !== null) {
      const error = personaLengthError(character.persona)
      if (error) throw new Error(`无法导出：${error}`)
    }
    const bindings = this.events.listBindingsForCharacter(characterId)

    // 身体段：先取，缺则直接拒绝；WebM 身体导出必须配齐 7+1 核心态
    const body = this.body.read(characterId)
    if (body.kind === "webm") {
      const parsed = parseWebmPetJson(parseBodyJson(body.petJson))
      const missingCore = missingWebmCoreStates(parsed.states)
      if (missingCore.length > 0) {
        throw new Error(`导出要求配齐 7+1 核心动作，还缺：${missingCore.join(" / ")}`)
      }
    }

    const missing = missingVoiceEvents(bindings.map((b) => b.event))
    if (missing.length > 0) {
      throw new Error(`导出要求 8 个事件都配上语音，还缺：${missing.join(" / ")}`)
    }

    // 音频条目解析：内嵌复用磁盘相对路径，外链读绝对路径临时生成 uuid；
    // 按 path 去重（同一文件被多条绑定引用 → 同一个包条目）
    const files: Record<string, Uint8Array> = {}
    const entryByPath = new Map<string, string>()
    const entryOf = (b: BindingRow): string => {
      const cached = entryByPath.get(b.path)
      if (cached) return cached
      let entry: string
      if (path.isAbsolute(b.path)) {
        // 外链：读绝对路径，临时生成 uuid 条目名；缺失直接拒绝整个导出
        if (!fs.existsSync(b.path)) {
          throw new Error(`音频文件缺失，无法导出：${b.path}`)
        }
        entry = audioRelPath(`${randomUUID()}${path.extname(b.path)}`)
        files[entry] = fs.readFileSync(b.path)
      } else {
        // 内嵌：磁盘文件 = 包条目（角色目录即包本体），复用磁盘 uuid 名
        const absPath = path.join(
          characterDir(this.charactersRoot, characterId),
          b.path
        )
        if (!fs.existsSync(absPath)) {
          throw new Error(`音频文件缺失，无法导出：${b.path}`)
        }
        entry = b.path
        files[entry] = fs.readFileSync(absPath)
      }
      entryByPath.set(b.path, entry)
      return entry
    }

    // 事件条目：按抽象事件归组（顺序取绑定出现顺序，同一事件只出一条）
    const events: ManifestEvent[] = []
    const byEvent = new Map<BindableEvent, ManifestEvent>()
    for (const b of bindings) {
      let entry = byEvent.get(b.event)
      if (!entry) {
        entry = { event: b.event, audios: [] }
        byEvent.set(b.event, entry)
        events.push(entry)
      }
      entry.audios.push({ file: path.basename(entryOf(b)), label: b.label })
    }

    const manifest: CharacterManifest = {
      format: "tomochar",
      version: body.kind === "webm" ? 5 : 4,
      name: character.name,
      exportedAt: new Date().toISOString(),
      events,
    }

    files[PET_BODY_JSON] = body.petJson
    if (body.kind === "webm") {
      files[body.coverPath] = body.cover
      for (const [rel, data] of body.videos) {
        files[rel] = data
      }
    } else {
      files[body.sheetName] = body.sheet
    }
    // persona.txt 可选：没有自定义人格就不写，导入方回退内核提示词
    const persona = this.characters.getPersona(characterId)
    if (persona) {
      files[PERSONA_TXT] = new TextEncoder().encode(persona)
    }
    files["manifest.json"] = new TextEncoder().encode(
      JSON.stringify(manifest, null, 2)
    )

    fs.writeFileSync(targetPath, zipSync(files, { level: 0 }))
  }

  /**
   * 从角色包（.zip / 1.0 存量 .tomochar）/ PetDex zip 导入角色：先全部校验再落库落盘（失败无半状态）。
   * 角色自 3.0 起全局，不再归属某个 Agent。
   */
  importCharacter(zipPath: string): number {
    let data: Uint8Array
    try {
      data = new Uint8Array(fs.readFileSync(zipPath))
    } catch (e) {
      throw new Error(`无法读取角色包：${e instanceof Error ? e.message : e}`, {
        cause: e,
      })
    }
    return this.importCharacterFromBuffer(data)
  }

  /** 从内存数据导入（市场下载场景） */
  importCharacterFromBuffer(data: Uint8Array): number {
    const unzipped = this.unzip(data)
    // 非 UTF-8 条目名（GBK 等）：拒绝并给出清晰指引
    if (hasNonUtf8EntryName(unzipped)) {
      throw new Error(
        "包内文件名不是有效的 UTF-8 编码，请用 tomo 重新导出该角色包"
      )
    }
    // 分派只看包内有没有 manifest.json，**不看文件后缀**：2.0 起导出写 .zip，
    // 1.0 存量包叫 .tomochar，两者字节同构，都得能导入。别在这里加扩展名检查。
    const prepared = unzipped["manifest.json"]
      ? this.prepareTomochar(unzipped)
      : this.prepareStandaloneBody(unzipped)
    return this.commit(prepared)
  }

  /**
   * 只从包文件里取身体段（「更换身体」用）：不建角色、不落盘、不管音频。
   * 拿的是同一套 prepareBody 校验——换身体与导入对身体的宽松度必须一致。
   */
  extractBodyFromPackage(zipPath: string): BodyFiles {
    let data: Uint8Array
    try {
      data = new Uint8Array(fs.readFileSync(zipPath))
    } catch (e) {
      throw new Error(`无法读取宠物包：${e instanceof Error ? e.message : e}`, {
        cause: e,
      })
    }
    return this.requireBody(this.unzip(data))
  }

  /**
   * 从磁盘上的 PetDex 宠物目录读身体段——`npx petdex install <slug>` 的落盘形态，
   * 也就是「已安装的宠物」列表里点一行之后走的那条路。
   *
   * 与包路径**共用同一套 prepareBody 校验**：换身体的宽松度不能因为来源不同而不同。
   * 缺文件在这里抛错——**校验必须在写之前**：`CharacterBodyService.write` 会先清掉另一种
   * 扩展名的旧图集，若等写完才发现缺件，用户的好身体已经被覆盖成半个坏身体了。
   */
  extractBodyFromDir(dirPath: string): BodyFiles {
    const table: Record<string, Uint8Array> = {}
    for (const name of [PET_BODY_JSON, ...PET_SPRITESHEET_NAMES]) {
      const file = path.join(dirPath, name)
      if (!fs.existsSync(file)) continue
      table[name] = new Uint8Array(fs.readFileSync(file))
    }
    return this.requireBody(table)
  }

  /** 换身体必须有身体可换：没有就明确说不完整，不静默当成"换了但没效果" */
  private requireBody(table: Record<string, Uint8Array>): BodyFiles {
    const body = this.prepareBody(table, { requireIdle: true })
    if (!body) {
      throw new Error(
        `这里没有宠物身体（需要 ${PET_BODY_JSON} + ${PET_SPRITESHEET_NAMES.join(" / ")} 或 tomo-webm 身体文件）`
      )
    }
    return body
  }

  /** 校验 tomo 角色包（有 manifest.json；v2/v3/v4/v5 都收） */
  private prepareTomochar(
    unzipped: Record<string, Uint8Array>
  ): PreparedImport {
    const manifest = this.parseManifest(unzipped)

    // 全量校验包内引用的音频条目。「落盘去重」与「建绑定」是两件事：
    // 同一文件被多个事件引用时磁盘上只写一份，但每个事件各建一条绑定。
    const files = new Map<string, Uint8Array>()
    const bindings: PreparedBinding[] = []
    for (const ev of manifest.events) {
      for (const audio of ev.audios) {
        if (!isSafeFileName(audio.file))
          throw new Error(`非法的音频文件名：${audio.file}`)
        if (!audio.label.trim())
          throw new Error(`音频条目缺少台词（label）：${audio.file}`)
        const rel = audioRelPath(audio.file)
        if (!unzipped[rel]) throw new Error(`包内缺少音频文件：${audio.file}`)
        const ext = path.extname(audio.file).slice(1).toLowerCase()
        if (!AUDIO_EXT.includes(ext))
          throw new Error(`不支持的音频格式：${audio.file}`)
        files.set(rel, unzipped[rel])
        bindings.push({ event: ev.event, rel, label: audio.label.trim() })
      }
    }

    return {
      name: manifest.name.trim(),
      body: this.prepareBody(unzipped, {
        expectedKind: manifest.version === 5 ? "webm" : "petdex",
      }),
      persona: this.preparePersona(unzipped[PERSONA_TXT], manifest.version),
      manifestRaw: unzipped["manifest.json"],
      files,
      bindings,
    }
  }

  /**
   * 校验纯身体包（无 manifest.json）：支持纯 PetDex 包与纯 `tomo-webm` 包 → 静默宠物。
   */
  private prepareStandaloneBody(unzipped: Record<string, Uint8Array>): PreparedImport {
    const raw = unzipped[PET_BODY_JSON]
    if (!raw) {
      throw new Error(
        "不是有效的角色包（既没有 manifest.json，也没有 pet.json）"
      )
    }
    const petJson = parseBodyJson(raw)
    if (isWebmPetJsonObject(petJson)) {
      const body = this.prepareBody(unzipped, { expectedKind: "webm", requireIdle: true })!
      const parsed = parseWebmPetJson(petJson)
      if (!parsed.name) {
        throw new Error("包内 pet.json 没有可用的名字（name 为空）")
      }
      return {
        name: parsed.name,
        body,
        persona: null,
        manifestRaw: null,
        files: new Map(),
        bindings: [],
      }
    }
    const name = pickPetName(petJson)
    if (!name) {
      throw new Error("包内 pet.json 没有可用的名字（name / displayName / slug 均为空）")
    }
    // 纯 PetDex 包不带音频：audio/ 下即使有文件也不建绑定（没有 manifest 就没有事件归属），
    // 也就不落盘——不留一堆谁也认领不了的孤儿文件
    return {
      name,
      body: this.prepareBody(unzipped, { expectedKind: "petdex" }),
      persona: null,
      manifestRaw: null,
      files: new Map(),
      bindings: [],
    }
  }

  /**
   * 身体段校验：按 `pet.json` 的 `format` 分流为 `tomo-webm`（全量 EBML + 封面比例校验）
   * 或 `PetDex`（只查文件存在 + pet.json 可解析，几何由渲染器判定）。
   */
  private prepareBody(
    unzipped: Record<string, Uint8Array>,
    opts: { expectedKind?: "petdex" | "webm"; requireIdle?: boolean } = {},
  ): BodyFiles | null {
    const sheetName = PET_SPRITESHEET_NAMES.find((n) => unzipped[n])
    const raw = unzipped[PET_BODY_JSON]
    if (!sheetName && !raw) return null
    if (!raw) {
      throw new Error(`身体段不完整：有 ${sheetName} 但没有 ${PET_BODY_JSON}`)
    }

    const parsedJson = parseBodyJson(raw)
    if (isWebmPetJsonObject(parsedJson)) {
      if (opts.expectedKind === "petdex") {
        throw new Error("旧版角色包（v2/v3/v4）不支持 tomo-webm 身体，请使用 version: 5")
      }
      const parsed = parseWebmPetJson(parsedJson)
      if (opts.requireIdle && (!parsed.states.idle || parsed.states.idle.length === 0)) {
        throw new Error("WebM 宠物包至少需要提供 states.idle 动作")
      }
      const cover = unzipped[parsed.cover]
      if (!cover) {
        throw new Error(`WebM 宠物包缺少封面文件：${parsed.cover}`)
      }
      if (cover.byteLength > WEBM_COVER_MAX_BYTES) {
        throw new Error(`封面 ${parsed.cover} 体积超过 5MB 上限`)
      }
      const coverDim = probeImageDimensions(cover, parsed.cover)
      if (!isSquareAspect(coverDim)) {
        throw new Error(
          `封面 ${parsed.cover}（${coverDim.width}×${coverDim.height}）宽高比必须为 1:1（误差 ≤ 1%）`,
        )
      }

      const videos = new Map<string, Uint8Array>()
      const allRels = [
        ...Object.values(parsed.states).flatMap((arr) => arr ?? []),
        ...parsed.extras,
      ]
      if (allRels.length === 0) {
        throw new Error("WebM 宠物包缺少动作视频")
      }
      for (const rel of allRels) {
        if (videos.has(rel)) continue
        const buf = unzipped[rel]
        if (!buf) {
          throw new Error(`WebM 宠物包缺少动作视频：${rel}`)
        }
        const probe = validateWebmBuffer(buf, rel)
        if (!classifyWebmAspect(probe)) {
          throw new Error(
            `${rel}（${probe.width}×${probe.height}）画幅不合法，仅允许 1:1 / 9:16 / 16:9（误差 ≤ 1%）`,
          )
        }
        videos.set(rel, buf)
      }
      return {
        kind: "webm",
        petJson: raw,
        coverPath: parsed.cover,
        cover,
        videos,
      }
    }

    if (opts.expectedKind === "webm") {
      throw new Error("v5 角色包必须使用 tomo-webm 身体格式")
    }
    if (!sheetName) {
      throw new Error(
        `身体段不完整：有 ${PET_BODY_JSON} 但没有图集（${PET_SPRITESHEET_NAMES.join(" / ")}）`
      )
    }
    return { kind: "petdex", petJson: raw, sheetName, sheet: unzipped[sheetName] }
  }

  /**
   * v4 / v5 的可选 `persona.txt`：不存在/空白 = 没有自定义人格。
   * v2/v3 出现它说明包被改过或版本号写错——明确拒绝，不猜用户想要哪一版。
   */
  private preparePersona(raw: Uint8Array | undefined, version: 2 | 3 | 4 | 5): string | null {
    if (!raw) return null
    if (version !== 4 && version !== 5) {
      throw new Error(`v${version} 角色包不支持 persona.txt（人格是 v4 新增的）`)
    }
    let text: string
    try {
      // 纯文本没有 JSON 解析兜底，必须显式拒绝非 UTF-8，避免静默写进替换字符
      text = new TextDecoder("utf-8", { fatal: true }).decode(raw)
    } catch (e) {
      throw new Error(
        `persona.txt 不是有效的 UTF-8：${e instanceof Error ? e.message : String(e)}`,
        { cause: e },
      )
    }
    const value = text.trim() || null
    if (value !== null) {
      const error = personaLengthError(value)
      if (error) throw new Error(`persona.txt 的${error}`)
    }
    return value
  }

  /**
   * 落盘落库（校验已全部通过）。
   * 角色目录由 characterService.create 创建；hook 集与角色无关，create 已按需装好，无需再动 Agent 配置。
   */
  private commit(prepared: PreparedImport): number {
    const characterId = this.characterService.create(prepared.name)
    const dir = characterDir(this.charactersRoot, characterId)
    const writeEntry = (entry: string, entryData: Uint8Array) => {
      const target = path.join(dir, entry)
      fs.mkdirSync(path.dirname(target), { recursive: true })
      fs.writeFileSync(target, entryData)
    }

    for (const [rel, data] of prepared.files) writeEntry(rel, data)
    if (prepared.body) this.body.write(characterId, prepared.body)
    if (prepared.persona) this.characterService.setPersona(characterId, prepared.persona)
    // 角色目录留存包本体 manifest（原样落盘，UI 不读它做判断）；
    // persona 只进 DB（导出也从 DB 读），不落盘，避免编辑后目录里留下旧副本
    if (prepared.manifestRaw) writeEntry("manifest.json", prepared.manifestRaw)

    // 建绑定：path = 落盘相对路径（audio/ 约定目录），label = 原台词
    for (const b of prepared.bindings) {
      this.events.addBinding(characterId, b.event, b.rel, b.label)
    }
    return characterId
  }

  /** 解压角色包（非 zip 直接报错） */
  private unzip(data: Uint8Array): Record<string, Uint8Array> {
    try {
      return unzipSync(data)
    } catch (e) {
      throw new Error(
        `无法读取角色包（不是有效的 zip 文件）：${e instanceof Error ? e.message : e}`,
        { cause: e }
      )
    }
  }

  /**
   * 校验 manifest 结构并归一化（v3/v4 的 `label` / v2 的 `name` 都落到 label）。
   * v1 旧包（原生事件名 + mainAgent）明确拒绝：不解析、不翻译、不降级。
   */
  private parseManifest(
    unzipped: Record<string, Uint8Array>
  ): CharacterManifest {
    const raw = unzipped["manifest.json"]
    if (!raw) throw new Error("包内缺少 manifest.json")

    let manifest: RawManifest
    try {
      manifest = JSON.parse(new TextDecoder().decode(raw)) as RawManifest
    } catch (e) {
      throw new Error(
        `manifest.json 解析失败：${e instanceof Error ? e.message : e}`,
        {
          cause: e,
        }
      )
    }
    if (manifest.format !== "tomochar")
      throw new Error("不是 tomo 角色包（format 不符）")
    if (
      manifest.version !== 2 &&
      manifest.version !== 3 &&
      manifest.version !== 4 &&
      manifest.version !== 5
    ) {
      if (manifest.version === 1)
        throw new Error(
          "旧版角色包已不再支持，请使用 2.2 版本导出/下载的角色包"
        )
      throw new Error(
        `不支持的角色包版本：${String(manifest.version)}（请使用 2.2 及以上版本导出/下载）`
      )
    }
    // name 是导入时唯一的角色名来源，必须是非空字符串
    if (typeof manifest.name !== "string" || !manifest.name.trim())
      throw new Error("manifest.json 缺少角色名（name）")
    if (!Array.isArray(manifest.events))
      throw new Error("manifest.json 缺少 events 数组")

    const version = manifest.version
    const events: ManifestEvent[] = manifest.events.map((rawEvent) => {
      const ev = rawEvent as RawManifestEvent
      // 事件名必须是**可绑语音的抽象事件**（8 个）：不认任何一家 Agent 的原生名，
      // 也不认不可绑的高频/内部事件（post-tool-use、subagent-*、pre-compact …）
      if (!isBindable(ev.event))
        throw new Error(
          `事件不可绑定：${ev.event}（语音只支持 8 个抽象事件，包可能来自旧版本或已被改动）`
        )
      if (!Array.isArray(ev.audios))
        throw new Error(`事件缺少 audios 数组：${ev.event}`)
      const audios: ManifestAudio[] = ev.audios.map((rawAudio) => {
        const audio = rawAudio as RawManifestAudio
        if (typeof audio.file !== "string" || !audio.file.trim())
          throw new Error(`音频条目缺少文件名：${JSON.stringify(audio)}`)
        // v3/v4 用 label；v2 的 name 就是当时的展示名，按 label 读
        const label = version === 2 ? audio.name : audio.label
        if (typeof label !== "string" || !label.trim()) {
          throw new Error(
            version === 2
              ? `音频条目缺少展示名（name）：${audio.file}`
              : `音频条目缺少台词（label）：${audio.file}`
          )
        }
        return { file: audio.file, label: label.trim() }
      })
      return { event: ev.event, audios }
    })

    return {
      format: "tomochar",
      version,
      name: manifest.name,
      exportedAt:
        typeof manifest.exportedAt === "string" ? manifest.exportedAt : "",
      events,
    }
  }
}

/** 原始 manifest 的形状：v3/v4 音频字段叫 label，v2 叫 name */
interface RawManifestAudio {
  file?: unknown
  label?: unknown
  name?: unknown
}
interface RawManifestEvent {
  event?: unknown
  audios?: unknown
}
interface RawManifest {
  format?: unknown
  version?: unknown
  name?: unknown
  exportedAt?: unknown
  events?: unknown
}

/** 严格 UTF-8 校验（RFC 3629）：拒绝过长编码、代理区与越界码点 */
function isValidUtf8(bytes: Uint8Array): boolean {
  let i = 0
  const n = bytes.length
  while (i < n) {
    const b = bytes[i]
    if (b < 0x80) {
      i++
      continue
    }
    let len: number
    if (b >= 0xc2 && b <= 0xdf) len = 2
    else if (b >= 0xe0 && b <= 0xef) len = 3
    else if (b >= 0xf0 && b <= 0xf4) len = 4
    else return false
    if (i + len > n) return false
    for (let j = 1; j < len; j++) {
      if ((bytes[i + j] & 0xc0) !== 0x80) return false
    }
    if (len === 3) {
      const c1 = bytes[i + 1]
      if (b === 0xe0 && c1 < 0xa0) return false
      if (b === 0xed && c1 > 0x9f) return false
    }
    if (len === 4) {
      const c1 = bytes[i + 1]
      if (b === 0xf0 && c1 < 0x90) return false
      if (b === 0xf4 && c1 > 0x8f) return false
    }
    i += len
  }
  return true
}

/**
 * 检测包内条目名是否为非 UTF-8 编码（GBK 等外部工具产物）。
 * fflate 对无 UTF-8 标志的条目按 Latin-1 解码：条目名全字符码点 ≤ 0xFF 时，
 * charCodeAt & 0xFF 即原始字节，据此做严格 UTF-8 校验；含 >0xFF 字符的
 * 条目是合法 UTF-8 解码结果，直接跳过。
 */
function hasNonUtf8EntryName(unzipped: Record<string, Uint8Array>): boolean {
  for (const name of Object.keys(unzipped)) {
    let allLatin1 = true
    for (let i = 0; i < name.length; i++) {
      if (name.charCodeAt(i) > 0xff) {
        allLatin1 = false
        break
      }
    }
    if (!allLatin1) continue
    const bytes = new Uint8Array(name.length)
    for (let i = 0; i < name.length; i++) bytes[i] = name.charCodeAt(i) & 0xff
    if (!isValidUtf8(bytes)) return true
  }
  return false
}
