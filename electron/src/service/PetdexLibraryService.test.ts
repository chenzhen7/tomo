import fs from "node:fs"
import os from "node:os"
import path from "node:path"

import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { PetdexLibraryService } from "./PetdexLibraryService"

let home: string
let codexHome: string

/** 在某个来源根下铺一只宠物；sheetName 为 null 表示故意不写图集 */
function seed(
  root: string,
  slug: string,
  pet: unknown | null,
  sheetName = "spritesheet.webp",
) {
  const dir = path.join(root, slug)
  fs.mkdirSync(dir, { recursive: true })
  if (pet !== null) {
    fs.writeFileSync(
      path.join(dir, "pet.json"),
      typeof pet === "string" ? pet : JSON.stringify(pet),
    )
  }
  if (sheetName) fs.writeFileSync(path.join(dir, sheetName), "sheet-bytes")
}

const petdexRoot = () => path.join(home, ".petdex", "pets")
const codexRoot = () => path.join(codexHome, "pets")

function setup() {
  return new PetdexLibraryService({ home, codexHome })
}

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "tomo-home-"))
  codexHome = fs.mkdtempSync(path.join(os.tmpdir(), "tomo-codex-"))
})

afterEach(() => {
  fs.rmSync(home, { recursive: true, force: true })
  fs.rmSync(codexHome, { recursive: true, force: true })
})

describe("PetdexLibraryService 扫描", () => {
  it("两个根都不存在 = 空列表，不是错误（新用户就是这个状态）", () => {
    expect(setup().list()).toEqual([])
  })

  it("两个根都扫，同名 slug 各占一行（不去重，来源是唯一区别）", () => {
    seed(petdexRoot(), "boba", { name: "Boba" })
    seed(codexRoot(), "boba", { name: "Boba" })
    const pets = setup().list()
    expect(pets.map((p) => `${p.source}/${p.slug}`)).toEqual([
      "petdex/boba",
      "codex/boba",
    ])
  })

  it("按名字排序；同名的挨在一起（「这只装了两份」因此摆在眼前）", () => {
    seed(codexRoot(), "z", { name: "阿尔法" })
    seed(petdexRoot(), "a", { name: "Zeta" })
    seed(petdexRoot(), "z", { name: "阿尔法" })
    // 同名的保持插入序：来源根的遍历顺序是 PETDEX_SOURCES，petdex 在前
    expect(
      setup()
        .list()
        .map((p) => `${p.source}/${p.slug}`),
    ).toEqual(["petdex/z", "codex/z", "petdex/a"])
  })

  it("来源根下的文件（不是目录）不进列表", () => {
    fs.mkdirSync(petdexRoot(), { recursive: true })
    fs.writeFileSync(path.join(petdexRoot(), "README.md"), "not a pet")
    expect(setup().list()).toEqual([])
  })
})

describe("名字兜底（与纯 PetDex 包导入同一套：name → displayName → slug）", () => {
  it("依次兜住三个字段", () => {
    seed(petdexRoot(), "a", { name: "甲" })
    seed(petdexRoot(), "b", { displayName: "乙" })
    seed(petdexRoot(), "c", { slug: "丙" })
    const byslug = Object.fromEntries(setup().list().map((p) => [p.slug, p.name]))
    expect(byslug).toEqual({ a: "甲", b: "乙", c: "丙" })
  })

  it("字段全是空串时退回目录名", () => {
    seed(petdexRoot(), "d", { name: "   " })
    expect(setup().list()[0].name).toBe("d")
  })

  it("pet.json 读不出来时退回目录名，**这一行照样在列表里**（决策 36：点了才报错）", () => {
    seed(petdexRoot(), "broken", "{ not json")
    seed(petdexRoot(), "intact", { name: "好的" })
    const pets = setup().list()
    expect(pets.map((p) => p.name).sort()).toEqual(["broken", "好的"])
  })

  it("没有 pet.json 也照样列出来", () => {
    seed(petdexRoot(), "naked", null)
    expect(setup().list().map((p) => p.slug)).toEqual(["naked"])
  })
})

describe("图集 URL", () => {
  it("指向 petdex host，且带内容指纹（重装同址换内容时缓存要失效）", () => {
    seed(petdexRoot(), "boba", { name: "Boba" })
    const url = setup().list()[0].sheetUrl
    // 指纹格式与 CharacterBodyService.sheetUrl 逐字相同（mtimeMs 带小数位也不去动）：
    // 同一条协议上两种指纹格式纯属自找麻烦
    expect(url).toMatch(
      /^tomo-res:\/\/petdex\/petdex\/boba\/spritesheet\.webp\?v=[\d.]+-\d+$/,
    )
  })

  it("两个来源给不同的 URL（否则 ~/.codex 那份会命中 ~/.petdex 那份的缓存）", () => {
    seed(petdexRoot(), "boba", { name: "Boba" })
    seed(codexRoot(), "boba", { name: "Boba" })
    const urls = setup().list().map((p) => p.sheetUrl)
    expect(urls[0]).toContain("/petdex/boba/")
    expect(urls[1]).toContain("/codex/boba/")
  })

  it("png 也认；没有图集时为 null（列表照列，缩略图退成首字占位）", () => {
    seed(petdexRoot(), "a", { name: "甲" }, "spritesheet.png")
    seed(petdexRoot(), "b", { name: "乙" }, "")
    const byslug = Object.fromEntries(setup().list().map((p) => [p.slug, p.sheetUrl]))
    expect(byslug.a).toContain("spritesheet.png")
    expect(byslug.b).toBeNull()
  })
})

describe("dirOf（协议处理器唯一的目录解析来源）", () => {
  it("算出该来源根下的绝对目录，不判存在", () => {
    const s = setup()
    expect(s.dirOf("petdex", "boba")).toBe(path.join(petdexRoot(), "boba"))
    expect(s.dirOf("codex", "boba")).toBe(path.join(codexRoot(), "boba"))
  })

  it("slug 不是单段安全目录名时给 null（协议据此 403，杜绝穿越）", () => {
    const s = setup()
    for (const bad of ["../etc", "a/b", "a\\b", "..", ".", ""]) {
      expect(s.dirOf("petdex", bad), bad).toBeNull()
    }
  })
})

describe("CODEX_HOME 覆盖", () => {
  it("空串按未设处理——`??` 挡不住空串，而空串会让扫描范围跟着工作目录漂", () => {
    const s = new PetdexLibraryService({ home, codexHome: "   " })
    seed(path.join(home, ".codex", "pets"), "boba", { name: "Boba" })
    expect(s.list().map((p) => p.source)).toEqual(["codex"])
  })
})
