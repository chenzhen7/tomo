import fs from "node:fs"
import os from "node:os"
import path from "node:path"

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { HOOK_EVENTS } from "../../../src/shared/events"
import { TraeAdapter } from "./TraeAdapter"

let tmpRoot: string
let adapter: TraeAdapter
let settingsPath: string

beforeEach(() => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "tomo-trae-"))
  vi.spyOn(os, "homedir").mockReturnValue(tmpRoot)
  adapter = new TraeAdapter(path.join(tmpRoot, "userData"))
  settingsPath = path.join(tmpRoot, ".trae-cn", "hooks.json")
})

afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(tmpRoot, { recursive: true, force: true })
})

interface HookEntryView {
  type?: string
  command?: string
  timeout?: number
  async?: boolean
}
interface HookGroupView {
  matcher?: string
  hooks: HookEntryView[]
}

function readConfig(): { version?: number; hooks: Record<string, HookGroupView[]> } {
  return JSON.parse(fs.readFileSync(settingsPath, "utf8"))
}

describe("TraeAdapter", () => {
  it("configFile/skillDir 落在 ~/.trae-cn", () => {
    expect(adapter.configFile).toBe(settingsPath)
    expect(adapter.configDir).toBe(path.join(tmpRoot, ".trae-cn"))
    expect(adapter.skillDir).toBe(path.join(tmpRoot, ".trae-cn", "skills"))
  })

  it("install 只写入 TRAE 支持的 4 个事件", () => {
    adapter.install()

    const cfg = readConfig()
    expect(Object.keys(cfg.hooks).sort()).toEqual([...HOOK_EVENTS.trae].sort())
    expect(Object.keys(cfg.hooks).sort()).toEqual([
      "PostToolUse",
      "SessionStart",
      "Stop",
      "UserPromptSubmit",
    ])
  })

  it("handler 是 seconds timeout 的同步 command，事件名走 argv[3]", () => {
    adapter.install()

    const stop = readConfig().hooks.Stop[0]
    expect(stop.matcher).toBe("")
    expect(stop.hooks).toHaveLength(1)
    expect(stop.hooks[0].type).toBe("command")
    expect(stop.hooks[0].timeout).toBe(2)
    expect(stop.hooks[0].async).toBeUndefined()
    expect(stop.hooks[0].command).toContain("trae Stop")
  })

  it("install 保留已有的 version 与用户 hook", () => {
    fs.mkdirSync(path.dirname(settingsPath), { recursive: true })
    fs.writeFileSync(
      settingsPath,
      JSON.stringify({
        version: 1,
        hooks: {
          Stop: [{ hooks: [{ type: "command", command: "./notify.sh" }] }],
        },
      }),
    )

    adapter.install()

    const cfg = readConfig()
    expect(cfg.version).toBe(1)
    expect(cfg.hooks.Stop).toHaveLength(2)
    expect(cfg.hooks.Stop[0].hooks[0].command).toBe("./notify.sh")
  })

  it("重复 install 不叠加 tomo 条目", () => {
    adapter.install()
    adapter.install()

    expect(readConfig().hooks.Stop).toHaveLength(1)
  })

  it("uninstall 剥离 tomo 条目但保留用户条目，且不删共用转发器", () => {
    adapter.install()
    const cfg = readConfig()
    cfg.hooks.Stop.push({ hooks: [{ type: "command", command: "./notify.sh" }] })
    fs.writeFileSync(settingsPath, JSON.stringify(cfg))

    adapter.uninstall()

    const after = readConfig()
    expect(after.hooks.Stop).toHaveLength(1)
    expect(after.hooks.Stop[0].hooks[0].command).toBe("./notify.sh")
    expect(fs.existsSync(path.join(tmpRoot, "userData", "tomo", "tomo-forwarder.cjs"))).toBe(true)
  })

  it("配置损坏时 install 抛错（不覆盖用户配置）", () => {
    fs.mkdirSync(path.dirname(settingsPath), { recursive: true })
    fs.writeFileSync(settingsPath, "{ not json")

    expect(() => adapter.install()).toThrow(/无法解析/)
  })
})
