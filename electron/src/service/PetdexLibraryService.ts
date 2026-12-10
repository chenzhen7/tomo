import fs from "node:fs"
import path from "node:path"

import { PET_BODY_JSON, PET_SPRITESHEET_NAMES } from "../../../src/shared/pet"
import {
  PETDEX_SOURCES,
  isSafeSlug,
  petdexResUrl,
  type PetdexSource,
} from "../../../src/shared/tomo-res-url"
import type { InstalledPetView } from "../../../src/shared/types"
import { parseBodyJson, pickPetName } from "./petJson"

/**
 * 本机已安装的 PetDex 宠物。**只读、不下载、不联网**——tomo 不直连 petdex.dev，
 * 用户自己在网站上挑、自己跑 `npx petdex install <slug>`，这里负责把装好的找出来。
 *
 * 两个来源根都扫、**不去重**（决策 34）：PetDex CLI 一次安装同时写两处，内容通常一模一样，
 * 但"通常"不是"总是"——用户可能只往 `~/.codex/pets` 里手放了一只。两行并排、各带来源标签，
 * 是如实呈现；合并成一行则要在两份内容不一致时替用户选一份，那是我们无权做的取舍。
 *
 * **本服务不判"这个目录是不是一个能用的宠物"**（决策 36）：读不出 pet.json 的目录照样列出来，
 * 名字退回 slug，用户在列表里点它时才拿到真正的报错。理由与「几何的唯一裁判是渲染器」同源——
 * 扫描阶段预判等于把校验规则复制一份到这里，两份迟早分叉；而"点了才报错"至少报的是同一份错。
 */
export class PetdexLibraryService {
  private home: string
  private codexHome: string

  constructor(opts: { home: string; codexHome?: string }) {
    this.home = opts.home
    // CODEX_HOME 可覆盖（Codex 官方约定的环境变量）；未设是默认的 ~/.codex。
    // 空串按未设处理——环境变量"设了但为空"很常见，`??` 挡不住它，而空串会让
    // path.join 算出一个相对路径 "pets"，扫描范围就跟着当前工作目录漂了
    this.codexHome = opts.codexHome?.trim() || path.join(opts.home, ".codex")
  }

  /** 某个来源根下某个宠物的绝对目录；slug 不安全时返回 null（调用方据此拒绝访问） */
  dirOf(source: PetdexSource, slug: string): string | null {
    if (!isSafeSlug(slug)) return null
    return path.join(this.rootOf(source), slug)
  }

  /** 两个来源根各扫一遍；目录不存在 = 这个来源没装过任何宠物（正常状态，不是错误） */
  list(): InstalledPetView[] {
    const pets: InstalledPetView[] = []
    for (const source of PETDEX_SOURCES) {
      const root = this.rootOf(source)
      let entries: fs.Dirent[]
      try {
        entries = fs.readdirSync(root, { withFileTypes: true })
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") continue
        // 权限不足等真错误必须冒出去：静默返回空列表会让"扫不到"与"没装过"长得一模一样
        throw e
      }
      for (const entry of entries) {
        // statSync 而不是 entry.isDirectory()：CLI 与部分工具会落符号链接，
        // dirent 对链接恒报 false，会把装好的宠物整片漏掉。throwIfNoEntry 让断链返回 undefined 而不是抛错
        const dir = path.join(root, entry.name)
        if (!fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory()) continue
        pets.push(this.describe(source, entry.name, dir))
      }
    }
    // 按名字排：两个根里的同名宠物因此**相邻**，正好把「这只装了两份」摆在眼前。
    // 同分时保持插入序（petdex 在前），来源标签是唯一的区分
    return pets.sort((a, b) => a.name.localeCompare(b.name, "zh"))
  }

  private describe(source: PetdexSource, slug: string, dir: string): InstalledPetView {
    return { source, slug, name: this.readName(slug, dir), sheetUrl: this.sheetUrl(source, slug, dir) }
  }

  /**
   * 展示名：pet.json 的 `name` → `displayName` → `slug`（与纯 PetDex 包导入同一套兜底，
   * 解析器同址在 `petJson.ts`）。**读不出来时退回目录名而不是抛错**——列表照列，
   * 真正的失败原因（JSON 语法错 / 不是对象）在用户点它时由 `extractBodyFromDir` 原样报出。
   */
  private readName(slug: string, dir: string): string {
    const file = path.join(dir, PET_BODY_JSON)
    try {
      const name = pickPetName(parseBodyJson(new Uint8Array(fs.readFileSync(file))))
      if (name) return name
    } catch (err) {
      // 与市场页拉音量设置同一先例：后台扫描失败记日志继续，不打断用户正在做的事。
      // 这里不 toast 也不标红——一次列表扫描里有几个坏目录，不该糊整个界面一脸
      console.warn(`[petdex] ${dir} 的 pet.json 读不出来，名字退回目录名：`, err)
    }
    return slug
  }

  /**
   * 图集 URL 带内容指纹（`?v=<mtimeMs>-<size>`，决策 23 的同一课）：URL 只由 (来源, slug) 决定，
   * 而重装同一只宠物是**同址换内容**，不带指纹会让解码缓存与浏览器缓存集体命中旧图。
   */
  private sheetUrl(source: PetdexSource, slug: string, dir: string): string | null {
    const name = PET_SPRITESHEET_NAMES.find((n) => fs.existsSync(path.join(dir, n)))
    if (!name) return null
    const { mtimeMs, size } = fs.statSync(path.join(dir, name))
    return `${petdexResUrl(source, slug, name)}?v=${mtimeMs}-${size}`
  }

  private rootOf(source: PetdexSource): string {
    return source === "petdex"
      ? path.join(this.home, ".petdex", "pets")
      : path.join(this.codexHome, "pets")
  }
}
