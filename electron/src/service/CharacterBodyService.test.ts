import fs from "node:fs"
import os from "node:os"
import path from "node:path"

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { AgentAdapter, AgentRegistry } from "../agent/AgentAdapter"
import { openDatabase } from "../database/db"
import { CharacterRepository } from "../database/repository/CharacterRepository"
import { SettingsRepository } from "../database/repository/SettingsRepository"
import { CharacterBodyService } from "./CharacterBodyService"
import { CharacterService } from "./CharacterService"

let tmpDir: string

function makeAdapter() {
  return {
    id: "claude-code",
    configDir: "/mock/.claude",
    configFile: "/mock/.claude/settings.json",
    skillDir: "/mock/.claude/skills",
    install: vi.fn<() => void>(),
    uninstall: vi.fn<() => void>(),
  } satisfies AgentAdapter
}

function setup() {
  const db = openDatabase(":memory:")
  const characters = new CharacterRepository(db)
  const settings = new SettingsRepository(db)
  const adapters: AgentRegistry = new Map([["claude-code", makeAdapter()]])
  const characterService = new CharacterService(characters, settings, adapters, tmpDir)
  const body = new CharacterBodyService(tmpDir, characters)
  return { characters, characterService, body }
}

/** 把一份身体写进角色目录（绕过 service，用于构造各种残缺状态） */
function writeRawBody(dir: string, sheetName: string | null, withPetJson = true) {
  fs.mkdirSync(dir, { recursive: true })
  if (sheetName) fs.writeFileSync(path.join(dir, sheetName), "sheet-bytes")
  if (withPetJson) fs.writeFileSync(path.join(dir, "pet.json"), '{"name":"x"}')
}

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tomo-body-"))
})

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true })
})

describe("CharacterBodyService 探测", () => {
  it("没有身体：sheetName / sheetUrl 均为 null、has 为 false（不借任何东西兜底）", () => {
    const s = setup()
    const id = s.characterService.create("小忍")
    expect(s.body.sheetName(id)).toBeNull()
    expect(s.body.sheetUrl(id)).toBeNull()
    expect(s.body.has(id)).toBe(false)
  })

  it("两种扩展名都能识别（webp / png）", () => {
    const s = setup()
    const id = s.characterService.create("小忍")
    const dir = s.characterService.characterDir(id)

    writeRawBody(dir, "spritesheet.webp")
    expect(s.body.sheetName(id)).toBe("spritesheet.webp")
    expect(s.body.sheetUrl(id)).toMatch(
      new RegExp(`^tomo-res://char/${id}/spritesheet\\.webp\\?v=\\d`),
    )

    fs.rmSync(path.join(dir, "spritesheet.webp"))
    writeRawBody(dir, "spritesheet.png")
    expect(s.body.sheetName(id)).toBe("spritesheet.png")
    expect(s.body.sheetUrl(id)).toMatch(
      new RegExp(`^tomo-res://char/${id}/spritesheet\\.png\\?v=\\d`),
    )
  })

  it("只有图集没有 pet.json：视为残缺，不当身体用（没有宠物）", () => {
    const s = setup()
    const id = s.characterService.create("小忍")
    writeRawBody(s.characterService.characterDir(id), "spritesheet.webp", false)
    expect(s.body.has(id)).toBe(false)
    expect(s.body.sheetUrl(id)).toBeNull()
  })

  it("只有 pet.json 没有图集：没有身体", () => {
    const s = setup()
    const id = s.characterService.create("小忍")
    writeRawBody(s.characterService.characterDir(id), null)
    expect(s.body.has(id)).toBe(false)
  })

  /**
   * 回归测试：换身体是同址换内容（PetDex 钉死文件名，webp 换 webp 时 URL 一字不变），
   * 主进程来源去重 / 渲染进程解码缓存 / 浏览器缓存会集体命中旧图 →「换完宠物不换脸」。
   * 这里构造最阴的一种：**同文件名、同字节长度**，只有 mtime 不同——size 维度兜不住，
   * 只能靠 mtime 指纹。
   */
  it("换身体后图集 URL 必须变（同文件名同长度、只有 mtime 不同也要变）", () => {
    const s = setup()
    const id = s.characterService.create("小忍")
    const dir = s.characterService.characterDir(id)
    const enc = (t: string) => new TextEncoder().encode(t)

    s.body.write(id, {
      petJson: enc("{}"),
      sheetName: "spritesheet.webp",
      sheet: new Uint8Array([1, 2, 3]),
    })
    const before = s.body.sheetUrl(id)

    s.body.write(id, {
      petJson: enc("{}"),
      sheetName: "spritesheet.webp",
      sheet: new Uint8Array([4, 5, 6]),
    })
    // 把 mtime 钉到固定值：既是"同长度不同内容"，也让断言不必依赖真实时钟
    const fixed = new Date(1_700_000_001_000)
    fs.utimesSync(path.join(dir, "spritesheet.webp"), fixed, fixed)
    const after = s.body.sheetUrl(id)

    expect(after).not.toBe(before)
    expect(after).toContain("1700000001000")
  })
})

describe("CharacterBodyService 写入", () => {
  it("写入后读回原始字节", () => {
    const s = setup()
    const id = s.characterService.create("小忍")
    s.body.write(id, {
      petJson: new TextEncoder().encode('{"slug":"boba"}'),
      sheetName: "spritesheet.webp",
      sheet: new Uint8Array([1, 2, 3]),
    })
    const read = s.body.read(id)
    expect(new TextDecoder().decode(read.petJson)).toBe('{"slug":"boba"}')
    expect(read.kind).toBe("petdex")
    if (read.kind === "petdex") {
      expect(read.sheetName).toBe("spritesheet.webp")
      expect(Array.from(read.sheet)).toEqual([1, 2, 3])
    }
  })

  it("换身体时清掉另一种扩展名的旧图集（不留两张图让人猜哪张生效）", () => {
    const s = setup()
    const id = s.characterService.create("小忍")
    const dir = s.characterService.characterDir(id)
    writeRawBody(dir, "spritesheet.png")

    s.body.write(id, {
      petJson: new TextEncoder().encode("{}"),
      sheetName: "spritesheet.webp",
      sheet: new Uint8Array([9]),
    })

    expect(fs.existsSync(path.join(dir, "spritesheet.png"))).toBe(false)
    expect(s.body.sheetName(id)).toBe("spritesheet.webp")
  })

  it("拒绝非法图集名（PetDex 规范只认两个名字）", () => {
    const s = setup()
    const id = s.characterService.create("小忍")
    expect(() =>
      s.body.write(id, {
        petJson: new TextEncoder().encode("{}"),
        sheetName: "sheet.webp",
        sheet: new Uint8Array([1]),
      }),
    ).toThrow(/非法的图集文件名/)
  })

  it("角色不存在时拒绝写入", () => {
    const s = setup()
    expect(() =>
      s.body.write(999, {
        petJson: new TextEncoder().encode("{}"),
        sheetName: "spritesheet.webp",
        sheet: new Uint8Array([1]),
      }),
    ).toThrow(/角色不存在/)
  })
})

describe("CharacterBodyService.read", () => {
  it("没有身体时抛错（导出侧据此给出「先配一只宠物」的指引）", () => {
    const s = setup()
    const id = s.characterService.create("小忍")
    expect(() => s.body.read(id)).toThrow(/没有身体/)
  })

  it("WebM 身体：写入、bodyDescriptor、read 与切换回 PetDex 时清理旧目录", () => {
    const s = setup()
    const id = s.characterService.create("提弗洛斯")
    const webmBuf = new Uint8Array(
      fs.readFileSync(path.resolve(__dirname, "../../../src/shared/__fixtures__/test-alpha.webm")),
    )
    const petJson = new TextEncoder().encode(
      JSON.stringify({
        format: "tomo-webm",
        version: 1,
        cover: "cover.png",
        states: { idle: "states/idle.webm" },
        extras: ["states/extra-tea.webm"],
      }),
    )
    const cover = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    s.body.write(id, {
      kind: "webm",
      petJson,
      coverPath: "cover.png",
      cover,
      videos: new Map([
        ["states/idle.webm", webmBuf],
        ["states/extra-tea.webm", webmBuf],
      ]),
    })

    expect(s.body.kind(id)).toBe("webm")
    expect(s.body.has(id)).toBe(true)
    expect(s.body.sheetUrl(id)).toBeNull()
    const desc = s.body.bodyDescriptor(id)
    expect(desc?.kind).toBe("webm")
    if (desc?.kind === "webm") {
      expect(desc.coverUrl).toContain("cover.png?v=")
      expect(desc.states.idle).toHaveLength(1)
      expect(desc.states.idle?.[0].durationMs).toBeGreaterThanOrEqual(450)
      expect(desc.states.idle?.[0].width).toBe(144)
      expect(desc.states.idle?.[0].height).toBe(144)
      expect(desc.extras).toHaveLength(1)
      expect(desc.meta).toEqual({ width: 144, height: 144, codec: "V_VP9" })
    }

    const readBack = s.body.read(id)
    expect(readBack.kind).toBe("webm")
    if (readBack.kind === "webm") {
      expect(readBack.videos.size).toBe(2)
    }

    // 换回 PetDex 时，WebM 的 cover.png 与 states/ 目录应被彻底清理
    s.body.write(id, {
      petJson: new TextEncoder().encode("{}"),
      sheetName: "spritesheet.webp",
      sheet: new Uint8Array([1, 2]),
    })
    const dir = path.join(tmpDir, String(id))
    expect(fs.existsSync(path.join(dir, "cover.png"))).toBe(false)
    expect(fs.existsSync(path.join(dir, "states"))).toBe(false)
    expect(s.body.kind(id)).toBe("petdex")
  })
})
