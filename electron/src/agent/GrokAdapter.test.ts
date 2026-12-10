import fs from "node:fs"
import os from "node:os"
import path from "node:path"

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { HOOK_EVENTS } from "../../../src/shared/events"
import { GrokAdapter } from "./GrokAdapter"

let tmpRoot: string
let adapter: GrokAdapter
let settingsPath: string

beforeEach(() => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "tomo-grok-"))
  vi.spyOn(os, "homedir").mockReturnValue(tmpRoot)
  adapter = new GrokAdapter(path.join(tmpRoot, "userData"))
  settingsPath = path.join(tmpRoot, ".grok", "hooks", "tomo.json")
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

function readConfig(): { hooks: Record<string, TestHookGroup[]> } {
  return JSON.parse(fs.readFileSync(settingsPath, "utf8"))
}

function readForwarder(): string {
  return fs.readFileSync(path.join(tmpRoot, "userData", "tomo", "tomo-forwarder.cjs"), "utf8")
}

describe("GrokAdapter", () => {
  it("configDir/skillDir 落在 ~/.grok，而不是 hooks/ 子目录", () => {
    expect(adapter.configFile).toBe(settingsPath)
    expect(adapter.configDir).toBe(path.join(tmpRoot, ".grok"))
    expect(adapter.skillDir).toBe(path.join(tmpRoot, ".grok", "skills"))
  })

  it("install 写入全部 hook 事件，handler 是 timeout 秒且不带 async", () => {
    adapter.install()

    const cfg = readConfig()
    expect(Object.keys(cfg.hooks).sort()).toEqual([...HOOK_EVENTS.grok].sort())

    const stop = cfg.hooks.Stop[0]
    expect(stop.matcher).toBe("")
    expect(stop.hooks).toHaveLength(1)
    expect(stop.hooks[0].type).toBe("command")
    expect(stop.hooks[0].timeout).toBe(2)
    expect(stop.hooks[0].async).toBeUndefined()
    expect(stop.hooks[0].command).toContain("tomo-forwarder.cjs")
    // 载荷字段是 hookEventName，新适配器统一把事件名放 argv[3]
    expect(stop.hooks[0].command).toContain("grok Stop")
  })

  it("install 保留用户的其它 hook 文件内容", () => {
    fs.mkdirSync(path.dirname(settingsPath), { recursive: true })
    fs.writeFileSync(
      settingsPath,
      JSON.stringify({
        hooks: {
          Stop: [{ matcher: "", hooks: [{ type: "command", command: "./format.sh" }] }],
        },
      }),
    )

    adapter.install()

    const cfg = readConfig()
    expect(cfg.hooks.Stop).toHaveLength(2)
    expect(cfg.hooks.Stop[0].hooks[0].command).toBe("./format.sh")
  })

  it("重复 install 不叠加 tomo 条目", () => {
    adapter.install()
    adapter.install()

    const cfg = readConfig()
    expect(cfg.hooks.Stop).toHaveLength(1)
    expect(cfg.hooks.SessionEnd).toHaveLength(1)
  })

  it("uninstall 剥离 tomo 条目但保留用户条目，且不删共用转发器", () => {
    adapter.install()
    const cfg = readConfig()
    cfg.hooks.Stop.push({ matcher: "", hooks: [{ type: "command", command: "./format.sh" }] })
    fs.writeFileSync(settingsPath, JSON.stringify(cfg))

    adapter.uninstall()

    const after = readConfig()
    expect(after.hooks.Stop).toHaveLength(1)
    expect(after.hooks.Stop[0].hooks[0].command).toBe("./format.sh")
    expect(fs.existsSync(path.join(tmpRoot, "userData", "tomo", "tomo-forwarder.cjs"))).toBe(true)
  })

  it("配置损坏时 install 抛错（不覆盖用户配置）", () => {
    fs.mkdirSync(path.dirname(settingsPath), { recursive: true })
    fs.writeFileSync(settingsPath, "{ not json")

    expect(() => adapter.install()).toThrow(/无法解析/)
  })

  it("install 写入的转发器烘焙了 grok 的映射表", () => {
    adapter.install()
    const map = JSON.parse(/const MAP = (.+)\n/.exec(readForwarder())![1])
    expect(Object.keys(map.grok)).toEqual([...HOOK_EVENTS.grok])
  })
})
