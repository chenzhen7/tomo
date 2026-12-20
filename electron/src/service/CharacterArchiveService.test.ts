import fs from "node:fs"
import os from "node:os"
import path from "node:path"

import { unzipSync, zipSync } from "fflate"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { VOICE_EVENTS, isReachable } from "../../../src/shared/events"
import type { AgentAdapter, AgentRegistry } from "../agent/AgentAdapter"
import { openDatabase } from "../database/db"
import { CharacterRepository } from "../database/repository/CharacterRepository"
import { EventRepository } from "../database/repository/EventRepository"
import { SettingsRepository } from "../database/repository/SettingsRepository"
import { CharacterArchiveService } from "./CharacterArchiveService"
import { CharacterBodyService } from "./CharacterBodyService"
import { CharacterService } from "./CharacterService"

let tmpDir: string

const enc = (s: string) => new TextEncoder().encode(s)
const dec = (b: Uint8Array) => new TextDecoder().decode(b)

/** 一份合法的身体段（PetDex 两文件；图集字节是假的——几何由渲染器判定，导入侧不看） */
const BODY = {
  petJson: enc('{"slug":"furina","name":"芙宁娜"}'),
  sheetName: "spritesheet.webp",
  sheet: enc("fake-sheet"),
}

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
  const events = new EventRepository(db)
  const settings = new SettingsRepository(db)
  const adapter = makeAdapter()
  const adapters: AgentRegistry = new Map([["claude-code", adapter]])
  const characterService = new CharacterService(characters, settings, adapters, tmpDir)
  const body = new CharacterBodyService(tmpDir, characters)
  const archive = new CharacterArchiveService(
    tmpDir,
    characters,
    events,
    characterService,
    body,
  )
  return {
    db,
    characters,
    events,
    settings,
    characterService,
    body,
    archive,
    adapter,
  }
}

/**
 * 造一个**可导出**的源角色：按包结构落音频（audio/）+ 身体段（导出必需），
 * 并且 8 个可绑事件各配一条（导出门槛，缺一个就出不去）。
 * 磁盘上只有两个音频文件、绑定轮流复用它们，顺带覆盖「同一文件被多事件/多条绑定引用只落一份」。
 */
function seedSource(s: ReturnType<typeof setup>) {
  const id = s.characterService.create("芙宁娜")
  const dir = s.characterService.characterDir(id)
  fs.mkdirSync(path.join(dir, "audio"), { recursive: true })
  fs.writeFileSync(path.join(dir, "audio", "0.wav"), "fake-audio-a")
  fs.writeFileSync(path.join(dir, "audio", "1.mp3"), "fake-audio-b")
  s.body.write(id, BODY)
  VOICE_EVENTS.forEach((event, i) => {
    const file = `audio/${i % 2 === 0 ? "0.wav" : "1.mp3"}`
    s.events.addBinding(id, event, file, `${event}${path.extname(file)}`)
  })
  // 同一事件再挂一条（展示名与上一条不同），用来验证一个事件可以有多条音频
  s.events.addBinding(id, "turn-complete", "audio/1.mp3", "加油.mp3")
  return id
}

const writeZip = (name: string, files: Record<string, Uint8Array | string>) => {
  const p = path.join(tmpDir, name)
  const encoded: Record<string, Uint8Array> = {}
  for (const [k, v] of Object.entries(files)) {
    encoded[k] = typeof v === "string" ? new TextEncoder().encode(v) : v
  }
  fs.writeFileSync(p, zipSync(encoded))
  return p
}

/** v3 manifest（事件名一律抽象名，无 mainAgent；音频条目写 label） */
const manifest = (overrides: Record<string, unknown> = {}) =>
  JSON.stringify({
    format: "tomochar",
    version: 3,
    name: "派蒙",
    exportedAt: "2026-08-18T00:00:00.000Z",
    events: [],
    ...overrides,
  })

/** events 数组的便捷写法（event 留 string 以便造非法名） */
const withEvents = (events: { event: string; audios?: { file: string; label: string }[] }[]) =>
  ({ events: events.map((e) => ({ audios: [], ...e })) })

interface ExportedManifest {
  version: number
  events: { event: string; audios: { file: string; label: string }[] }[]
}

const readManifest = (zipPath: string): ExportedManifest => {
  const exported = unzipSync(new Uint8Array(fs.readFileSync(zipPath)))
  return JSON.parse(new TextDecoder().decode(exported["manifest.json"]))
}

// ---------------------------------------------------------------- 手造 GBK zip
// fflate zipSync 总是写 UTF-8 标志，无法直接造出 GBK 条目名；这里手工拼一个
// store（无压缩）zip，条目名用 GBK 原始字节且不置 UTF-8 标志，复现小忍.zip 场景。

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff
  for (let i = 0; i < bytes.length; i++) {
    crc ^= bytes[i]
    for (let k = 0; k < 8; k++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1))
  }
  return (crc ^ 0xffffffff) >>> 0
}

const u16 = (n: number) => [n & 0xff, (n >>> 8) & 0xff]
const u32 = (n: number) => [n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff]

/** 手造 store zip：entries = [{ name: Uint8Array(原始名字节), data }]；不含 UTF-8 标志 */
function buildStoredZip(entries: { name: Uint8Array; data: Uint8Array }[]): Uint8Array {
  const chunks: Uint8Array[] = []
  const central: number[][] = []
  let offset = 0
  for (const f of entries) {
    const crc = crc32(f.data)
    const local = [
      0x50, 0x4b, 0x03, 0x04,
      ...u16(20), // version needed
      ...u16(0), // flags（不置 UTF-8）
      ...u16(0), // method: store
      ...u16(0), ...u16(0), // time / date
      ...u32(crc),
      ...u32(f.data.length), // compressed
      ...u32(f.data.length), // uncompressed
      ...u16(f.name.length),
      ...u16(0), // extra len
    ]
    chunks.push(new Uint8Array([...local, ...f.name]))
    chunks.push(f.data)
    central.push([
      0x50, 0x4b, 0x01, 0x02,
      ...u16(20), ...u16(20), // made by / version needed
      ...u16(0), ...u16(0), // flags / method
      ...u16(0), ...u16(0), // time / date
      ...u32(crc),
      ...u32(f.data.length),
      ...u32(f.data.length),
      ...u16(f.name.length),
      ...u16(0), ...u16(0), // extra / comment len
      ...u16(0), ...u16(0), // disk / internal attrs
      ...u32(0), // external attrs
      ...u32(offset),
    ])
    central.push([...f.name])
    offset += local.length + f.name.length + f.data.length
  }
  const cdOffset = offset
  const cdSize = central.reduce((s, c) => s + c.length, 0)
  const eocd = [
    0x50, 0x4b, 0x05, 0x06,
    ...u16(0), ...u16(0),
    ...u16(entries.length), ...u16(entries.length),
    ...u32(cdSize), ...u32(cdOffset),
    ...u16(0),
  ]
  const out = new Uint8Array(cdOffset + cdSize + eocd.length)
  let p = 0
  for (const c of chunks) {
    out.set(c, p)
    p += c.length
  }
  for (const c of central) {
    out.set(new Uint8Array(c), p)
    p += c.length
  }
  out.set(new Uint8Array(eocd), p)
  return out
}

/** GBK 编码「小忍.mp3」的原始字节（audio/ 前缀保持 ASCII） */
const GBK_AUDIO_NAME = [
  0x61, 0x75, 0x64, 0x69, 0x6f, 0x2f, // "audio/"
  0xd0, 0xa1, 0xc8, 0xcc, 0x2e, 0x6d, 0x70, 0x33, // "小忍.mp3"（GBK）
]

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tomo-archive-"))
})

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true })
})

describe("CharacterArchiveService", () => {
  it("导出→导入 round trip：条目名 uuid/复用磁盘名，绑定 path=条目名、name=展示名", () => {
    const s = setup()
    const srcId = seedSource(s)
    const zipPath = path.join(tmpDir, "export.zip")

    s.archive.exportCharacter(srcId, zipPath)

    const exportedManifest = readManifest(zipPath)
    expect(exportedManifest.version).toBe(4)
    // events = 有绑定的事件（「角色事件集」已消失），事件名是抽象名，顺序 = 绑定出现顺序
    expect(exportedManifest.events.map((e) => e.event)).toEqual([...VOICE_EVENTS])
    const exportedAudios = exportedManifest.events.flatMap((e) => e.audios)
    // 9 条绑定只落两个音频条目：条目名是裸文件名（无 audio/ 前缀），同一文件复用同一个条目
    expect(exportedAudios).toHaveLength(9)
    expect([...new Set(exportedAudios.map((a) => a.file))].sort()).toEqual(["0.wav", "1.mp3"])
    expect(exportedAudios.map((a) => a.label)).toContain("加油.mp3")

    const importedId = s.archive.importCharacter(zipPath)

    const bindings = s.events.listBindingsForCharacter(importedId)
    expect(bindings).toHaveLength(9)
    expect(new Set(bindings.map((b) => b.event))).toEqual(new Set(VOICE_EVENTS))
    // path = 包内条目相对路径（定位符），name = 展示名（round trip 还原）
    expect([...new Set(bindings.map((b) => b.path))].sort()).toEqual([
      "audio/0.wav",
      "audio/1.mp3",
    ])
    expect(bindings.map((b) => b.label)).toContain("加油.mp3")
    // 角色目录 = 包本体：manifest.json + audio/<条目>，内容一致
    const dir = s.characterService.characterDir(importedId)
    expect(fs.existsSync(path.join(dir, "manifest.json"))).toBe(true)
    for (const b of bindings) {
      const content = fs.readFileSync(path.join(dir, b.path), "utf8")
      expect(["fake-audio-a", "fake-audio-b"]).toContain(content)
    }
    // 角色名取 manifest.name（源角色「芙宁娜」已存在 → 重名追加）
    expect(s.characters.get(importedId)?.name).toBe("芙宁娜 (2)")
  })

  /**
   * 2.0 起导出写 `.zip`，1.0 存量包叫 `.tomochar`，两者字节同构。
   *
   * 导入今天是按内容分派的（看包内有没有 manifest.json），这条必然通过——它守的是
   * **「谁都不许在导入路径上新增扩展名检查」**：将来有人在 importCharacter 或对话框
   * 过滤器上把 `.tomochar` 当残留清掉，这里会红。纯靠注释守不住这个决定。
   */
  it("导入不看扩展名：同一份字节，叫 .zip 或 .tomochar 都按内容导入", () => {
    const files = {
      "manifest.json": manifest({ name: "扩展名无关" }),
      "pet.json": BODY.petJson,
      "spritesheet.webp": BODY.sheet,
    }
    const asZip = writeZip("same-bytes.zip", files)
    const asLegacy = writeZip("same-bytes.tomochar", files)

    const s = setup()
    const a = s.archive.importCharacter(asZip)
    const b = s.archive.importCharacter(asLegacy)

    // 两个名字都断言：不可能靠巧合通过，也排除「是后缀让它成立的」
    expect(s.characters.get(a)?.name).toBe("扩展名无关")
    expect(s.characters.get(b)?.name).toBe("扩展名无关 (2)")
  })

  it("导入不按当前 Agent 翻译/过滤：抽象事件名原样落地（当前 Agent 够不到也保留）", () => {
    const s = setup()
    const srcId = seedSource(s)
    // turn-failure 在 cursor 无原生对应：够不到，但这是「能不能触发」的问题，不是「能不能导入」的问题
    fs.writeFileSync(
      path.join(s.characterService.characterDir(srcId), "audio", "2.mp3"),
      "fake-audio-c",
    )
    s.events.addBinding(srcId, "turn-failure", "audio/2.mp3", "失败.mp3")
    const zipPath = path.join(tmpDir, "cross.zip")

    s.archive.exportCharacter(srcId, zipPath)
    const m = readManifest(zipPath)
    expect(m.events.map((e) => e.event)).toEqual([...VOICE_EVENTS])

    const importedId = s.archive.importCharacter(zipPath)

    // 事件名不做任何翻译、不丢弃：光标灰是 UI 的事，库里数据一字不动
    expect(isReachable("cursor", "turn-failure")).toBe(false)
    const bindings = s.events.listBindingsForCharacter(importedId)
    // 10 条绑定逐条落地、无一被过滤；cursor 够不到的 turn-failure 也照常在库里
    expect(bindings).toHaveLength(10)
    expect(bindings.filter((b) => b.event === "turn-failure").map((b) => b.path)).toEqual([
      "audio/0.wav",
      "audio/2.mp3",
    ])
    // 音频全量落盘；manifest 原样留存
    const dir = s.characterService.characterDir(importedId)
    expect(fs.readdirSync(path.join(dir, "audio")).sort()).toEqual(["0.wav", "1.mp3", "2.mp3"])
    const diskManifest = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8")) as ExportedManifest
    expect(diskManifest.events.map((e) => e.event)).toEqual([...VOICE_EVENTS])
  })

  it("同一音频被多个事件/多条绑定引用：包内只存一份条目，展示名各自独立", () => {
    const s = setup()
    const srcId = seedSource(s)
    s.events.addBinding(srcId, "session-start", "audio/0.wav", "开始.wav")
    const zipPath = path.join(tmpDir, "dedupe.zip")

    s.archive.exportCharacter(srcId, zipPath)

    const exported = unzipSync(new Uint8Array(fs.readFileSync(zipPath)))
    // 10 条绑定来回引用两个文件，包内仍只有两个音频条目
    expect(Object.keys(exported).filter((k) => k.startsWith("audio/")).sort()).toEqual([
      "audio/0.wav",
      "audio/1.mp3",
    ])
    const byEvent = new Map(readManifest(zipPath).events.map((e) => [e.event, e.audios]))
    // session-start 的两条绑定共用 0.wav，台词各自独立
    expect(byEvent.get("session-start")).toEqual([
      { file: "0.wav", label: "session-start.wav" },
      { file: "0.wav", label: "开始.wav" },
    ])
  })

  it("导出外链缺失音频时整体拒绝", () => {
    const s = setup()
    const srcId = seedSource(s)
    const missing = path.join(tmpDir, "不存在的文件.mp3")
    s.events.addBinding(srcId, "turn-complete", missing, "缺失.mp3")

    expect(() => s.archive.exportCharacter(srcId, path.join(tmpDir, "x.zip"))).toThrow(
      "音频文件缺失",
    )
  })

  it("导出外链音频：读绝对路径打成 uuid 条目，台词保留", () => {
    const s = setup()
    const srcId = seedSource(s)
    const external = path.join(tmpDir, "外部语音.mp3")
    fs.writeFileSync(external, "fake-external")
    s.events.addBinding(srcId, "session-start", external, "外部语音.mp3")

    const zipPath = path.join(tmpDir, "ext.zip")
    s.archive.exportCharacter(srcId, zipPath)

    const exported = unzipSync(new Uint8Array(fs.readFileSync(zipPath)))
    const exportedManifest = readManifest(zipPath)
    const start = exportedManifest.events.find((e) => e.event === "session-start")!
    // 内嵌那条留在原条目上，外链这条打成新 uuid 条目、台词照搬
    const externalEntry = start.audios.find((a) => a.label === "外部语音.mp3")!
    expect(externalEntry.file).toMatch(/\.mp3$/)
    // uuid 条目名的字节即外部文件内容
    expect(new TextDecoder().decode(exported[`audio/${externalEntry.file}`])).toBe(
      "fake-external",
    )
  })

  it("uuid 条目导入：磁盘文件名保持 uuid，台词取 manifest.label", () => {
    const s = setup()
    const m = manifest(
      withEvents([
        { event: "turn-complete", audios: [{ file: "7f2c9a41-1.mp3", label: "小忍-おや、呼んでおるぞ.mp3" }] },
      ]),
    )
    const zipPath = writeZip("uuid.tomochar", { "manifest.json": m, "audio/7f2c9a41-1.mp3": "fake-uuid" })

    const id = s.archive.importCharacter(zipPath)

    const bindings = s.events.listBindingsForCharacter(id)
    expect(bindings).toHaveLength(1)
    expect(bindings[0].path).toBe("audio/7f2c9a41-1.mp3")
    expect(bindings[0].label).toBe("小忍-おや、呼んでおるぞ.mp3")
    expect(fs.readFileSync(path.join(s.characterService.characterDir(id), bindings[0].path), "utf8")).toBe("fake-uuid")
  })

  it("v2 包兼容：audios[].name 按 label 读入", () => {
    const s = setup()
    const m = JSON.stringify({
      format: "tomochar",
      version: 2,
      name: "旧版角色",
      exportedAt: "2026-08-18T00:00:00.000Z",
      events: [
        { event: "turn-complete", audios: [{ file: "0.wav", name: "旧包展示名" }] },
      ],
    })
    const zipPath = writeZip("v2.tomochar", {
      "manifest.json": m,
      "audio/0.wav": "fake",
    })

    const id = s.archive.importCharacter(zipPath)

    expect(s.events.listBindingsForCharacter(id).map((b) => b.label)).toEqual([
      "旧包展示名",
    ])
  })

  it("GBK 条目名（外部工具产物）明确拒绝", () => {
    const s = setup()
    const m = manifest(
      withEvents([{ event: "turn-complete", audios: [{ file: "小忍.mp3", label: "小忍.mp3" }] }]),
    )
    const data = buildStoredZip([
      { name: new TextEncoder().encode("manifest.json"), data: new TextEncoder().encode(m) },
      { name: new Uint8Array(GBK_AUDIO_NAME), data: new TextEncoder().encode("fake") },
    ])
    const zipPath = path.join(tmpDir, "gbk.tomochar")
    fs.writeFileSync(zipPath, data)

    expect(() => s.archive.importCharacter(zipPath)).toThrow("UTF-8")
    expect(s.characters.list()).toHaveLength(0)
  })

  it("导入为首角色时自动激活，并装上该 Agent 的固定 hook 集", () => {
    const s = setup()
    const zipPath = writeZip("first.tomochar", { "manifest.json": manifest() })

    const id = s.archive.importCharacter(zipPath)

    // hook 集与角色无关（events.ts 的 HOOK_EVENTS），导入只需触发一次写入
    expect(s.adapter.install).toHaveBeenCalledTimes(1)
    expect(s.settings.getActiveCharacter()).toBe(id)
  })

  it("重名导入自动追加 (2)——按 manifest.name 去重", () => {
    const s = setup()
    s.characterService.create("派蒙")
    // 包文件名与 manifest.name 不一致：以 manifest.name 为准
    const zipPath = writeZip("别的名字.tomochar", { "manifest.json": manifest() })

    const id = s.archive.importCharacter(zipPath)

    expect(s.characters.get(id)?.name).toBe("派蒙 (2)")
  })

  it("零角色时导入自动激活；已有激活角色时导入不抢激活", () => {
    const s = setup()
    const zipPath = writeZip("a.tomochar", { "manifest.json": manifest({ name: "角色X" }) })
    const first = s.archive.importCharacter(zipPath)
    expect(s.settings.getActiveCharacter()).toBe(first)

    const second = s.archive.importCharacter(zipPath)
    expect(s.settings.getActiveCharacter()).toBe(first)
    expect(s.characters.get(second)?.name).toBe("角色X (2)")
  })

  it.each([
    ["坏 zip", () => {
      const p = path.join(tmpDir, "bad.tomochar")
      fs.writeFileSync(p, "not a zip")
      return p
    }, "不是有效的 zip"],
    ["既无 manifest 也无 pet.json", () => writeZip("no-manifest.tomochar", { "audio/0.wav": new Uint8Array([1]) }), "既没有 manifest.json，也没有 pet.json"],
    ["v1 旧包（原生事件名 + mainAgent）", () => writeZip("v1.tomochar", {
      "manifest.json": JSON.stringify({
        format: "tomochar",
        version: 1,
        name: "旧包",
        mainAgent: "claude-code",
        exportedAt: "2026-08-18T00:00:00.000Z",
        events: [{ event: "Stop", audios: [] }],
      }),
    }), "旧版角色包"],
    ["版本缺失", () => writeZip("no-version.tomochar", {
      "manifest.json": JSON.stringify({ format: "tomochar", name: "无版本", events: [] }),
    }), "不支持的角色包版本"],
    ["缺角色名", () => writeZip("no-char-name.tomochar", { "manifest.json": manifest({ name: "  " }) }), "缺少角色名"],
    ["缺 events", () => writeZip("no-events.tomochar", {
      "manifest.json": JSON.stringify({ format: "tomochar", version: 3, name: "无事件" }),
    }), "缺少 events 数组"],
    ["不是抽象事件名（原生名/笔误）", () => writeZip("bad-event.tomochar", {
      "manifest.json": manifest(withEvents([{ event: "NotAnEvent" }])),
    }), "事件不可绑定"],
    // 合法抽象事件但不可绑语音（高频/内部事件）——包若带它就拒绝，别让它流进市场
    ["合法抽象事件但不在语音白名单内", () => writeZip("unbindable-event.tomochar", {
      "manifest.json": manifest(withEvents([{ event: "post-tool-use" }])),
    }), "事件不可绑定"],
    ["音频条目缺失", () => writeZip("missing-audio.tomochar", {
      "manifest.json": manifest(
        withEvents([{ event: "turn-complete", audios: [{ file: "0.wav", label: "0.wav" }] }]),
      ),
    }), "缺少音频文件"],
    ["音频条目缺台词", () => writeZip("no-label.tomochar", {
      "manifest.json": manifest(
        withEvents([{ event: "turn-complete", audios: [{ file: "0.wav" } as { file: string; label: string }] }]),
      ),
      "audio/0.wav": "fake",
    }), "缺少台词（label）"],
    ["音频条目含路径", () => writeZip("path-audio.tomochar", {
      "manifest.json": manifest(
        withEvents([{ event: "turn-complete", audios: [{ file: "audio/0.wav", label: "0.wav" }] }]),
      ),
    }), "非法的音频文件名"],
    ["音频条目含反斜杠", () => writeZip("backslash-audio.tomochar", {
      "manifest.json": manifest(
        withEvents([{ event: "turn-complete", audios: [{ file: "audio\\0.wav", label: "0.wav" }] }]),
      ),
    }), "非法的音频文件名"],
  ])("校验失败（%s）抛错且不落库", async (_name, makeZip, msg) => {
    const s = setup()
    const zipPath = makeZip()
    expect(() => s.archive.importCharacter(zipPath)).toThrow(msg)
    expect(s.characters.list()).toHaveLength(0)
  })

  it("导出包含身体段（pet.json + spritesheet 在 zip 根）；导入后落回角色目录根", () => {
    const s = setup()
    const srcId = seedSource(s)

    const zipPath = path.join(tmpDir, "body.zip")
    s.archive.exportCharacter(srcId, zipPath)

    const exported = unzipSync(new Uint8Array(fs.readFileSync(zipPath)))
    expect(dec(exported["pet.json"])).toBe('{"slug":"furina","name":"芙宁娜"}')
    expect(dec(exported["spritesheet.webp"])).toBe("fake-sheet")
    // 包内没有 avatar.png（决策 16：可视资产只有身体段）
    expect(exported["avatar.png"]).toBeUndefined()

    const importedId = s.archive.importCharacter(zipPath)
    const dir = s.characterService.characterDir(importedId)
    expect(fs.readFileSync(path.join(dir, "pet.json"), "utf8")).toBe(
      '{"slug":"furina","name":"芙宁娜"}',
    )
    expect(fs.readFileSync(path.join(dir, "spritesheet.webp"), "utf8")).toBe("fake-sheet")
    expect(s.body.has(importedId)).toBe(true)
  })

  it("导出无身体角色时拒绝导出（身体是包内唯一可视资产）", () => {
    const s = setup()
    const srcId = seedSource(s)
    const dir = s.characterService.characterDir(srcId)
    fs.rmSync(path.join(dir, "spritesheet.webp"))
    fs.rmSync(path.join(dir, "pet.json"))

    expect(() => s.archive.exportCharacter(srcId, path.join(tmpDir, "no-body.zip"))).toThrow(
      "没有身体",
    )
  })

  it("语音没配满时拒绝导出（导出门槛：8 个事件各至少一条）", () => {
    const s = setup()
    const id = s.characterService.create("哑巴")
    s.body.write(id, BODY)

    expect(() => s.archive.exportCharacter(id, path.join(tmpDir, "silent.zip"))).toThrow(
      `导出要求 8 个事件都配上语音，还缺：${VOICE_EVENTS.join(" / ")}`,
    )
  })

  it("只缺一个事件也拒绝导出，错误信息点名缺的那个", () => {
    const s = setup()
    const srcId = seedSource(s)
    const stale = s.events
      .listBindingsForCharacter(srcId)
      .find((b) => b.event === "task-completed")!
    s.events.removeBinding(stale.bindingId)

    expect(() =>
      s.archive.exportCharacter(srcId, path.join(tmpDir, "incomplete.zip")),
    ).toThrow("还缺：task-completed")
  })

  it("包内出现 avatar.png 时忽略：不落盘、不报错（旧包/手工打包会带）", () => {
    const s = setup()
    const zipPath = writeZip("legacy-avatar.tomochar", {
      "manifest.json": manifest(),
      "pet.json": BODY.petJson,
      "spritesheet.webp": BODY.sheet,
      "avatar.png": "stale-avatar",
    })

    const id = s.archive.importCharacter(zipPath)

    expect(s.body.has(id)).toBe(true)
    expect(
      fs.existsSync(path.join(s.characterService.characterDir(id), "avatar.png")),
    ).toBe(false)
  })

  it("v4 导出带 persona.txt；导入写回 characters.persona", () => {
    const s = setup()
    const srcId = seedSource(s)
    const persona = "【身份与背景】\n水神\n\n【性格】\n骄傲 / 戏精"
    s.characters.setPersona(srcId, persona)
    const zipPath = path.join(tmpDir, "persona.zip")

    s.archive.exportCharacter(srcId, zipPath)

    const exported = unzipSync(new Uint8Array(fs.readFileSync(zipPath)))
    expect(dec(exported["persona.txt"])).toBe(persona)
    const importedId = s.archive.importCharacter(zipPath)
    expect(s.characters.getPersona(importedId)).toBe(persona)
    // persona 只进 DB；角色目录里的旧副本会随编辑过期，不落盘
    expect(
      fs.existsSync(path.join(s.characterService.characterDir(importedId), "persona.txt")),
    ).toBe(false)
  })

  it("v4 导出没有人格时不写 persona.txt（导入后回退内核提示词）", () => {
    const s = setup()
    const srcId = seedSource(s)
    const zipPath = path.join(tmpDir, "no-persona.zip")

    s.archive.exportCharacter(srcId, zipPath)

    const exported = unzipSync(new Uint8Array(fs.readFileSync(zipPath)))
    expect(exported["persona.txt"]).toBeUndefined()
    const importedId = s.archive.importCharacter(zipPath)
    expect(s.characters.getPersona(importedId)).toBeNull()
  })

  it("v3 包照常导入，persona 为 null", () => {
    const s = setup()
    const zipPath = writeZip("v3.zip", {
      "manifest.json": manifest({ version: 3 }),
      "pet.json": BODY.petJson,
      "spritesheet.webp": BODY.sheet,
    })

    const id = s.archive.importCharacter(zipPath)

    expect(s.characters.get(id)?.name).toBe("派蒙")
    expect(s.characters.getPersona(id)).toBeNull()
  })

  it("v4 包读 persona.txt；空白 = 没有自定义人格", () => {
    const s = setup()
    const persona = "【身份与背景】\n向导"
    const zipped = writeZip("v4.zip", {
      "manifest.json": manifest({ version: 4 }),
      "persona.txt": persona,
    })
    const blank = writeZip("v4-blank.zip", {
      "manifest.json": manifest({ version: 4, name: "空白人格" }),
      "persona.txt": "  \n",
    })

    expect(s.characters.getPersona(s.archive.importCharacter(zipped))).toBe(persona)
    expect(s.characters.getPersona(s.archive.importCharacter(blank))).toBeNull()
  })

  it("persona.txt 超过 10000 字符时拒绝且不落库", () => {
    const s = setup()
    const zipPath = writeZip("overlong-persona.zip", {
      "manifest.json": manifest({ version: 4 }),
      "persona.txt": "a".repeat(10_001),
    })

    expect(() => s.archive.importCharacter(zipPath)).toThrow("人格文本不能超过 10000 个字符")
    expect(s.characters.list()).toHaveLength(0)
  })

  it("存量超限人格导出时明确拒绝，不产出半成品包", () => {
    const s = setup()
    const id = seedSource(s)
    // 绕过写入校验模拟升级前留下的超限数据
    s.db.$client
      .prepare("UPDATE characters SET persona = ? WHERE id = ?")
      .run("a".repeat(10_001), id)
    const zipPath = path.join(tmpDir, "overlong-export.zip")

    expect(() => s.archive.exportCharacter(id, zipPath)).toThrow("人格文本不能超过 10000 个字符")
    expect(fs.existsSync(zipPath)).toBe(false)
  })

  it("persona.txt 不是合法 UTF-8 时拒绝且不落库", () => {
    const s = setup()
    const zipPath = writeZip("bad-utf8.zip", {
      "manifest.json": manifest({ version: 4 }),
      "persona.txt": new Uint8Array([0xff, 0xfe, 0x00]),
    })

    expect(() => s.archive.importCharacter(zipPath)).toThrow("不是有效的 UTF-8")
    expect(s.characters.list()).toHaveLength(0)
  })

  it("v3 包带 persona.txt 时拒绝且不落库", () => {
    const s = setup()
    const zipPath = writeZip("bad-persona.zip", {
      "manifest.json": manifest({ version: 3 }),
      "persona.txt": "不该出现",
    })

    expect(() => s.archive.importCharacter(zipPath)).toThrow(
      "v3 角色包不支持 persona.txt",
    )
    expect(s.characters.list()).toHaveLength(0)
  })

  it("persona-only 角色明确拒绝导出（没有身体就分享不出去）", () => {
    const s = setup()
    const id = s.characterService.create("只有人格")
    s.characters.setPersona(id, "只有一段人格文本")

    expect(() => s.archive.exportCharacter(id, path.join(tmpDir, "persona-only.zip"))).toThrow(
      "没有身体",
    )
    expect(fs.existsSync(path.join(tmpDir, "persona-only.zip"))).toBe(false)
  })

  it("从内存数据导入（市场下载场景）与文件导入行为一致", () => {
    const s = setup()
    const srcId = seedSource(s)
    const zipPath = path.join(tmpDir, "export.zip")
    s.archive.exportCharacter(srcId, zipPath)

    const data = new Uint8Array(fs.readFileSync(zipPath))
    const importedId = s.archive.importCharacterFromBuffer(data)

    const bindings = s.events.listBindingsForCharacter(importedId)
    expect(bindings).toHaveLength(9)
    expect(bindings.map((b) => b.label)).toContain("加油.mp3")
    expect(s.characters.get(importedId)?.name).toBe("芙宁娜 (2)")
  })

  it("内存数据非法时抛错且不落库", () => {
    const s = setup()
    const bad = new TextEncoder().encode("not a zip")
    expect(() => s.archive.importCharacterFromBuffer(bad)).toThrow(
      "不是有效的 zip",
    )
    expect(s.characters.list()).toHaveLength(0)
  })
})

describe("纯 PetDex 包导入（静默宠物）", () => {
  /** 造一个纯 PetDex zip：根级 pet.json + spritesheet，无 manifest.json */
  const writePetdexZip = (
    petJson: object,
    sheetName = "spritesheet.webp",
    extra: Record<string, string> = {},
  ) =>
    writeZip("petdex.zip", {
      "pet.json": JSON.stringify(petJson),
      [sheetName]: "fake-sheet",
      ...extra,
    })

  it("有身体、零绑定（静默宠物）", () => {
    const s = setup()
    const zipPath = writePetdexZip({ slug: "boba", name: "Boba" })

    const id = s.archive.importCharacter(zipPath)

    expect(s.characters.get(id)?.name).toBe("Boba")
    expect(s.body.has(id)).toBe(true)
    expect(s.body.sheetName(id)).toBe("spritesheet.webp")
    expect(s.events.listBindingsForCharacter(id)).toHaveLength(0)
  })

  it("图集可以是 spritesheet.png（PetDex 两种扩展名都认）", () => {
    const s = setup()
    const zipPath = writePetdexZip({ slug: "boba" }, "spritesheet.png")

    const id = s.archive.importCharacter(zipPath)

    expect(s.characters.get(id)?.name).toBe("boba")
    expect(s.body.sheetName(id)).toBe("spritesheet.png")
  })

  it.each([
    ["name", { name: "显示名", displayName: "次选", slug: "slug" }, "显示名"],
    ["displayName", { displayName: "次选", slug: "slug" }, "次选"],
    ["slug", { slug: "slug" }, "slug"],
  ])("角色名兜底：name → displayName → slug（只有 %s 时取它）", (_k, petJson, expected) => {
    const s = setup()
    const zipPath = writePetdexZip(petJson)
    const id = s.archive.importCharacter(zipPath)
    expect(s.characters.get(id)?.name).toBe(expected)
  })

  it("名字全空时明确拒绝（不拿包名凑数）", () => {
    const s = setup()
    const zipPath = writePetdexZip({ slug: "  ", name: "" })
    expect(() => s.archive.importCharacter(zipPath)).toThrow(
      "没有可用的名字",
    )
    expect(s.characters.list()).toHaveLength(0)
  })

  it("pet.json 不是合法 JSON 时拒绝", () => {
    const s = setup()
    const zipPath = writeZip("bad-json.zip", {
      "pet.json": "{ not json",
      "spritesheet.webp": "fake-sheet",
    })
    expect(() => s.archive.importCharacter(zipPath)).toThrow(
      "pet.json 解析失败",
    )
  })

  it("身体段只有一半（有 pet.json 没图集）时拒绝，不当成「只有语音」放过去", () => {
    const s = setup()
    const zipPath = writeZip("half-body.zip", { "pet.json": '{"slug":"x"}' })
    expect(() => s.archive.importCharacter(zipPath)).toThrow(
      "身体段不完整",
    )
  })

  it("包里的 audio/ 不建绑定也不落盘（没有 manifest 就没有事件归属）", () => {
    const s = setup()
    const zipPath = writePetdexZip({ slug: "boba" }, "spritesheet.webp", {
      "audio/stray.mp3": "stray",
    })

    const id = s.archive.importCharacter(zipPath)

    expect(s.events.listBindingsForCharacter(id)).toHaveLength(0)
    expect(
      fs.existsSync(path.join(s.characterService.characterDir(id), "audio")),
    ).toBe(false)
  })
})

/**
 * 从**目录**取身体段：`npx petdex install <slug>` 的落盘形态，也就是
 * 「已安装的宠物」列表里点一行之后走的那条路。与包路径共用同一套 prepareBody 校验。
 */
describe("extractBodyFromDir（已安装的宠物 → 角色身体）", () => {
  /** 铺一个宠物目录；sheetName 为 null 表示不写图集 */
  function writeDir(
    name: string,
    files: Record<string, string>,
  ): string {
    const dir = path.join(tmpDir, "installed", name)
    fs.mkdirSync(dir, { recursive: true })
    for (const [rel, content] of Object.entries(files)) {
      fs.writeFileSync(path.join(dir, rel), content)
    }
    return dir
  }

  it("读出 pet.json 与图集的原始字节（不改写、不解析后重排）", () => {
    const s = setup()
    const dir = writeDir("boba", {
      "pet.json": '{"slug":"boba","name":"Boba"}',
      "spritesheet.webp": "sheet-bytes",
    })
    expect(s.archive.extractBodyFromDir(dir)).toEqual({
      kind: "petdex",
      petJson: enc('{"slug":"boba","name":"Boba"}'),
      sheetName: "spritesheet.webp",
      sheet: enc("sheet-bytes"),
    })
  })

  it("png 也认（PetDex 两种扩展名都收）", () => {
    const s = setup()
    const dir = writeDir("boba", {
      "pet.json": '{"slug":"boba"}',
      "spritesheet.png": "png-bytes",
    })
    const body = s.archive.extractBodyFromDir(dir)
    expect(body.kind).toBe("petdex")
    if (body.kind === "petdex") expect(body.sheetName).toBe("spritesheet.png")
  })

  it("空目录：明确说没有身体，不返回半个对象", () => {
    const s = setup()
    expect(() => s.archive.extractBodyFromDir(writeDir("empty", {}))).toThrow(
      "这里没有宠物身体",
    )
  })

  it("只有一半（有 pet.json 没图集）时拒绝——与包路径同一套判定", () => {
    const s = setup()
    const dir = writeDir("half", { "pet.json": '{"slug":"x"}' })
    expect(() => s.archive.extractBodyFromDir(dir)).toThrow("身体段不完整")
  })

  it("pet.json 不是合法 JSON 时拒绝（扫描列表放它过来，报错在这一刻）", () => {
    const s = setup()
    const dir = writeDir("broken", {
      "pet.json": "{ not json",
      "spritesheet.webp": "sheet-bytes",
    })
    expect(() => s.archive.extractBodyFromDir(dir)).toThrow("pet.json 解析失败")
  })

  /**
   * 「校验必须在写之前」的回归守卫（决策 36）：`CharacterBodyService.write` 会**先清掉**
   * 另一种扩展名的旧图集，所以若等写完才发现缺件，用户的好身体已经被覆盖成半个坏身体了。
   */
  it("失败时角色的现有身体纹丝不动（校验在写之前，没有半状态）", () => {
    const s = setup()
    const id = s.characterService.create("小忍")
    s.body.write(id, BODY)
    expect(s.body.has(id)).toBe(true)

    const broken = writeDir("broken", { "pet.json": '{"slug":"x"}' })
    expect(() => s.archive.extractBodyFromDir(broken)).toThrow()

    // 走到这一步说明调用方压根没拿到可写的 BodyFiles——原身体一个字节都没被碰过
    expect(s.body.read(id).petJson).toEqual(BODY.petJson)
    expect(s.body.sheetName(id)).toBe("spritesheet.webp")
  })
})

describe("v5 WebM 角色包导入与导出", () => {
  function makePng(width: number, height: number): Uint8Array {
    const png = new Uint8Array(24)
    png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0)
    const view = new DataView(png.buffer)
    view.setUint32(16, width, false)
    view.setUint32(20, height, false)
    return png
  }

  function loadTestWebm(name = "test-alpha.webm"): Uint8Array {
    return new Uint8Array(
      fs.readFileSync(path.resolve(__dirname, `../../../src/shared/__fixtures__/${name}`)),
    )
  }

  it("纯 tomo-webm 身体包支持混合 1:1 / 9:16 / 16:9，拒绝非 1:1 封面", () => {
    const s = setup()
    const webmSquare = loadTestWebm("test-alpha.webm")
    const webmTall = loadTestWebm("test-alpha-9x16.webm")
    const webmWide = loadTestWebm("test-alpha-16x9.webm")
    const petJson = enc(
      JSON.stringify({
        format: "tomo-webm",
        version: 1,
        name: "提弗洛斯",
        cover: "cover.png",
        states: {
          idle: "states/idle.webm",
          success: "states/success.webm",
        },
        extras: ["states/extra-wide.webm"],
      }),
    )
    const zip = zipSync({
      "pet.json": petJson,
      "cover.png": makePng(432, 432),
      "states/idle.webm": webmSquare,
      "states/success.webm": webmTall,
      "states/extra-wide.webm": webmWide,
    })
    const id = s.archive.importCharacterFromBuffer(zip)
    expect(s.characters.get(id)?.name).toBe("提弗洛斯")
    expect(s.body.kind(id)).toBe("webm")

    // 非 1:1 封面时拒绝导入
    const badCoverZip = zipSync({
      "pet.json": petJson,
      "cover.png": makePng(384, 416),
      "states/idle.webm": webmSquare,
      "states/success.webm": webmTall,
      "states/extra-wide.webm": webmWide,
    })
    expect(() => s.archive.importCharacterFromBuffer(badCoverZip)).toThrow(/1:1/)
  })

  it("v5 导出要求 7+1 核心态齐全，补齐后可导出 v5 并 round-trip 导入", () => {
    const s = setup()
    const id = s.characterService.create("提弗洛斯")
    const webm = loadTestWebm()
    // 缺 7+1 中的其他 7 个状态
    s.body.write(id, {
      kind: "webm",
      petJson: enc(
        JSON.stringify({
          format: "tomo-webm",
          version: 1,
          cover: "cover.png",
          states: { idle: "states/idle.webm" },
        }),
      ),
      coverPath: "cover.png",
      cover: makePng(144, 144),
      videos: new Map([["states/idle.webm", webm]]),
    })
    for (const ev of [
      "session-start",
      "session-end",
      "prompt-submit",
      "turn-complete",
      "turn-failure",
      "permission-request",
      "post-tool-use-failure",
      "task-completed",
    ] as const) {
      const rel = `audio/${ev}.wav`
      const abs = path.join(tmpDir, String(id), rel)
      fs.mkdirSync(path.dirname(abs), { recursive: true })
      fs.writeFileSync(abs, "wav")
      s.events.addBinding(id, ev, rel, "台词")
    }

    const outZip = path.join(tmpDir, "out-v5.zip")
    expect(() => s.archive.exportCharacter(id, outZip)).toThrow(/7\+1 核心动作/)

    // 补齐 7+1 核心态后导出成功，manifest.version === 5
    const fullStates = {
      idle: "states/idle.webm",
      running: "states/running.webm",
      poke: "states/poke.webm",
      success: "states/success.webm",
      waving: "states/waving.webm",
      waiting: "states/waiting.webm",
      failed: "states/failed.webm",
      dragging: "states/dragging.webm",
    }
    s.body.write(id, {
      kind: "webm",
      petJson: enc(
        JSON.stringify({
          format: "tomo-webm",
          version: 1,
          cover: "cover.png",
          states: fullStates,
        }),
      ),
      coverPath: "cover.png",
      cover: makePng(144, 144),
      videos: new Map(Object.values(fullStates).map((rel) => [rel, webm])),
    })
    s.archive.exportCharacter(id, outZip)
    const exported = unzipSync(new Uint8Array(fs.readFileSync(outZip)))
    const manifest = JSON.parse(new TextDecoder().decode(exported["manifest.json"]))
    expect(manifest.version).toBe(5)

    // round-trip 导入
    const importedId = s.archive.importCharacter(outZip)
    expect(s.body.kind(importedId)).toBe("webm")
  })
})
