import fs from "node:fs"
import os from "node:os"
import path from "node:path"

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { HOOK_EVENTS } from "../../../src/shared/events"
import { GeminiAdapter } from "./GeminiAdapter"

let tmpRoot: string
let adapter: GeminiAdapter
let settingsPath: string

beforeEach(() => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "tomo-gemini-"))
  vi.spyOn(os, "homedir").mockReturnValue(tmpRoot)
  adapter = new GeminiAdapter(path.join(tmpRoot, "userData"))
  settingsPath = path.join(tmpRoot, ".gemini", "settings.json")
})

afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(tmpRoot, { recursive: true, force: true })
})

interface TestHookEntry {
  type?: string
  command: string
  timeout?: number
  async?: boolean
}
interface TestHookGroup {
  matcher?: string
  hooks: TestHookEntry[]
}
interface TestSettings {
  model?: string
  hooks?: Record<string, TestHookGroup[]>
}

function readSettings(): TestSettings {
  return JSON.parse(fs.readFileSync(settingsPath, "utf8"))
}

describe("GeminiAdapter", () => {
  it("配置路径与 skillDir", () => {
    expect(adapter.configFile).toBe(settingsPath)
    expect(adapter.configDir).toBe(path.join(tmpRoot, ".gemini"))
    expect(adapter.skillDir).toBe(path.join(tmpRoot, ".gemini", "skills"))
  })

  it("install 写入 hook 事件，timeout 用毫秒且不带 async", () => {
    adapter.install()

    const cfg = readSettings()
    expect(Object.keys(cfg.hooks ?? {}).sort()).toEqual([...HOOK_EVENTS["gemini-cli"]].sort())

    const beforeAgent = cfg.hooks?.BeforeAgent[0]
    expect(beforeAgent?.matcher).toBe("")
    expect(beforeAgent?.hooks[0].type).toBe("command")
    expect(beforeAgent?.hooks[0].timeout).toBe(2000)
    expect(beforeAgent?.hooks[0].async).toBeUndefined()
    expect(beforeAgent?.hooks[0].command).toContain("gemini-cli BeforeAgent")
  })

  it("install 保留 settings.json 的其它设置字段", () => {
    fs.mkdirSync(path.dirname(settingsPath), { recursive: true })
    fs.writeFileSync(
      settingsPath,
      JSON.stringify({
        model: "gemini-3",
        hooks: {
          AfterTool: [{ matcher: "", hooks: [{ type: "command", command: "./audit.sh" }] }],
        },
      }),
    )

    adapter.install()

    const cfg = readSettings()
    expect(cfg.model).toBe("gemini-3")
    expect(cfg.hooks?.AfterTool).toHaveLength(2)
    expect(cfg.hooks?.AfterTool[0].hooks[0].command).toBe("./audit.sh")
  })

  it("重复 install 不叠加 tomo 条目", () => {
    adapter.install()
    adapter.install()

    const cfg = readSettings()
    expect(cfg.hooks?.SessionStart).toHaveLength(1)
    expect(cfg.hooks?.AfterTool).toHaveLength(1)
  })

  it("uninstall 剥离 tomo 条目但保留用户条目与其它设置，且不删共用转发器", () => {
    adapter.install()
    const cfg = readSettings()
    cfg.model = "gemini-3"
    cfg.hooks?.AfterTool.push({
      matcher: "",
      hooks: [{ type: "command", command: "./audit.sh" }],
    })
    fs.writeFileSync(settingsPath, JSON.stringify(cfg))

    adapter.uninstall()

    const after = readSettings()
    expect(after.model).toBe("gemini-3")
    expect(after.hooks?.AfterTool).toHaveLength(1)
    expect(after.hooks?.AfterTool[0].hooks[0].command).toBe("./audit.sh")
    expect(fs.existsSync(path.join(tmpRoot, "userData", "tomo", "tomo-forwarder.cjs"))).toBe(true)
  })

  it("配置损坏时 install 抛错（不覆盖用户配置）", () => {
    fs.mkdirSync(path.dirname(settingsPath), { recursive: true })
    fs.writeFileSync(settingsPath, "{ not json")

    expect(() => adapter.install()).toThrow(/无法解析/)
  })

  it("hooks 不是对象时 install 抛错（不擅自改名/覆盖）", () => {
    fs.mkdirSync(path.dirname(settingsPath), { recursive: true })
    fs.writeFileSync(settingsPath, JSON.stringify({ hooks: [] }))

    expect(() => adapter.install()).toThrow(/hooks 不是对象/)
  })

  it("install 写入的转发器烘焙了 gemini-cli 的映射表", () => {
    adapter.install()
    const forwarder = fs.readFileSync(
      path.join(tmpRoot, "userData", "tomo", "tomo-forwarder.cjs"),
      "utf8",
    )
    const map = JSON.parse(/const MAP = (.+)\n/.exec(forwarder)![1])
    expect(Object.keys(map["gemini-cli"])).toEqual([...HOOK_EVENTS["gemini-cli"]])
  })
})
