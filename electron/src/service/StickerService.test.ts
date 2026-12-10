import fs from "node:fs"
import os from "node:os"
import path from "node:path"

import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { STICKER_MAX_BYTES } from "../../../src/shared/chat"
import { openDatabase } from "../database/db"
import { CharacterRepository } from "../database/repository/CharacterRepository"
import { StickerRepository } from "../database/repository/StickerRepository"
import { StickerService } from "./StickerService"

const enc = (s: string) => new TextEncoder().encode(s)

/** 只过文件头校验的最小图片字节（不要求真能解码） */
const PNG = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0,
])
const GIF = enc("GIF89a________")
const WEBP = Uint8Array.from([
  ...enc("RIFF"),
  0,
  0,
  0,
  0,
  ...enc("WEBP"),
])

let root: string
let db: ReturnType<typeof openDatabase>
let characters: CharacterRepository
let repository: StickerRepository
let service: StickerService
let characterId: number

function setup() {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "tomo-stickers-"))
  db = openDatabase(":memory:")
  characters = new CharacterRepository(db)
  repository = new StickerRepository(db)
  service = new StickerService({
    repository,
    charactersRoot: path.join(root, "characters"),
    now: () => new Date("2026-11-01T00:00:00.000Z"),
    newId: (() => {
      let n = 0
      return () => `file-${++n}`
    })(),
  })
  characterId = characters.create("角色A")
}

/** 把图片写进临时目录并返回文件路径（模拟对话框的多选结果） */
function files(files: Record<string, Uint8Array>): string[] {
  const dir = fs.mkdtempSync(path.join(root, "import-"))
  return Object.entries(files).map(([name, data]) => {
    const file = path.join(dir, name)
    fs.writeFileSync(file, data)
    return file
  })
}

beforeEach(setup)
afterEach(() => {
  db.$client.close()
  fs.rmSync(root, { recursive: true, force: true })
})

describe("StickerService（角色贴纸）", () => {
  it("非法名字 / 非图片格式 / 坏文件头 / 超 5MB：逐条报错，不静默跳过", () => {
    const result = service.importCharacterFiles(
      characterId,
      files({
        "有空 格.png": PNG,
        "note.txt": enc("hello"),
        "broken.png": enc("not-a-png"),
        "big.png": new Uint8Array(STICKER_MAX_BYTES + 1),
        "good.png": PNG,
      }),
    )

    expect(result.imported.map((s) => s.id)).toEqual(["good"])
    expect(result.errors).toHaveLength(4)
    expect(result.errors.join("\n")).toContain("有空 格.png")
    expect(result.errors.join("\n")).toContain("note.txt")
    expect(result.errors.join("\n")).toContain("broken.png")
    expect(result.errors.join("\n")).toContain("big.png")
  })

  it("同一批里 ID 重复（不同扩展名）：只收一张，另一张报错", () => {
    const result = service.importCharacterFiles(
      characterId,
      files({ "开心.png": PNG, "开心.webp": WEBP }),
    )
    expect(result.imported).toHaveLength(1)
    expect(result.errors).toHaveLength(1)
    expect(result.errors[0]).toContain("名字重复")
  })

  it("导入落角色目录；列表带角色 URL", () => {
    const result = service.importCharacterFiles(
      characterId,
      files({ "摸摸头.webp": WEBP }),
    )
    expect(result.errors).toEqual([])
    expect(service.listCharacter(characterId)[0]?.url).toMatch(
      new RegExp(`^tomo-res://char/${characterId}/stickers/file-\\d+\\.webp$`),
    )
    expect(service.characterIds(characterId)).toEqual(["摸摸头"])
  })

  it("同 ID 再次导入直接拒绝，原文件不动", () => {
    service.importCharacterFiles(characterId, files({ "开心.png": PNG }))
    const before = repository.getCharacter(characterId, "开心")!
    const abs = path.join(root, "characters", String(characterId), before.file)
    const bytes = fs.readFileSync(abs)

    const result = service.importCharacterFiles(
      characterId,
      files({ "开心.gif": GIF }),
    )

    expect(result.imported).toEqual([])
    expect(result.errors).toHaveLength(1)
    expect(result.errors[0]).toContain("已存在同名贴纸")
    expect(repository.getCharacter(characterId, "开心")?.file).toBe(before.file)
    expect(fs.readFileSync(abs)).toEqual(bytes)
  })

  it("文件名超过 32 字符拒绝导入", () => {
    const name = `${"a".repeat(33)}.png`
    const result = service.importCharacterFiles(
      characterId,
      files({ [name]: PNG }),
    )
    expect(result.imported).toEqual([])
    expect(result.errors[0]).toContain("不能超过 32 个字符")
  })

  it("改名只改 ID，不动文件", () => {
    service.importCharacterFiles(characterId, files({ "开心.png": PNG }))
    const before = repository.getCharacter(characterId, "开心")!

    service.renameCharacter(characterId, "开心", "高兴")

    expect(repository.getCharacter(characterId, "开心")).toBeNull()
    const after = repository.getCharacter(characterId, "高兴")!
    expect(after.file).toBe(before.file)
    expect(
      fs.existsSync(
        path.join(root, "characters", String(characterId), after.file),
      ),
    ).toBe(true)
  })

  it("改名拒绝撞名、非法与超长，且不做任何改动", () => {
    service.importCharacterFiles(characterId, files({ "a.png": PNG, "b.png": PNG }))

    expect(() => service.renameCharacter(characterId, "a", "b")).toThrow(
      "已存在同名贴纸",
    )
    expect(() => service.renameCharacter(characterId, "a", "  ")).toThrow(
      "名字不能为空",
    )
    expect(() => service.renameCharacter(characterId, "a", "a b")).toThrow(
      "名字不能包含空白",
    )
    expect(() =>
      service.renameCharacter(characterId, "a", "a".repeat(33)),
    ).toThrow("32")
    expect(() =>
      service.renameCharacter(characterId, "missing", "c"),
    ).toThrow("贴纸不存在")
    expect(service.characterIds(characterId)).toEqual(["a", "b"])
  })

  it("改名会 trim 输入；同名视为无操作", () => {
    service.importCharacterFiles(characterId, files({ "a.png": PNG }))
    service.renameCharacter(characterId, "a", " b ")
    expect(service.characterIds(characterId)).toEqual(["b"])

    expect(() => service.renameCharacter(characterId, "b", " b ")).not.toThrow()
    expect(service.characterIds(characterId)).toEqual(["b"])
  })

  it("每角色最多 24 张", () => {
    const batch: Record<string, Uint8Array> = {}
    for (let i = 0; i < 25; i++) batch[`s${i}.png`] = PNG
    const result = service.importCharacterFiles(characterId, files(batch))
    expect(result.imported).toHaveLength(24)
    expect(result.errors).toHaveLength(1)
    expect(result.errors[0]).toContain("最多 24 张")
  })

  it("删除 = 删行 + 删文件；重复删除报错", () => {
    service.importCharacterFiles(characterId, files({ "a.png": PNG }))
    const row = repository.getCharacter(characterId, "a")!
    const abs = path.join(root, "characters", String(characterId), row.file)

    service.deleteCharacter(characterId, "a")

    expect(service.listCharacter(characterId)).toEqual([])
    expect(fs.existsSync(abs)).toBe(false)
    expect(() => service.deleteCharacter(characterId, "a")).toThrow(
      "贴纸不存在",
    )
  })

  it("删除角色级联删除贴纸行", () => {
    service.importCharacterFiles(characterId, files({ "a.png": PNG }))
    characters.remove(characterId)
    expect(repository.listCharacter(characterId)).toEqual([])
  })
})
