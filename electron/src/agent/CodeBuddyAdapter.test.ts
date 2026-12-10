import fs from "node:fs"
import os from "node:os"
import path from "node:path"

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { HOOK_EVENTS } from "../../../src/shared/events"
import { CodeBuddyAdapter } from "./CodeBuddyAdapter"

let tmpRoot: string
let adapter: CodeBuddyAdapter
let settingsPath: string

beforeEach(() => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "tomo-codebuddy-"))
  vi.spyOn(os, "homedir").mockReturnValue(tmpRoot)
  adapter = new CodeBuddyAdapter(path.join(tmpRoot, "userData"))
  settingsPath = path.join(tmpRoot, ".codebuddy", "settings.json")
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

function readSettings(): { hooks: Record<string, HookGroupView[]> } & Record<string, unknown> {
  return JSON.parse(fs.readFileSync(settingsPath, "utf8"))
}

describe("CodeBuddyAdapter", () => {
  it("configFile/skillDir 落在 ~/.codebuddy", () => {
    expect(adapter.configFile).toBe(settingsPath)
    expect(adapter.configDir).toBe(path.join(tmpRoot, ".codebuddy"))
    expect(adapter.skillDir).toBe(path.join(tmpRoot, ".codebuddy", "skills"))
  })

  it("install 写入全部 hook 事件；没有 async，timeout 以秒计", () => {
    adapter.install()

    const cfg = readSettings()
    expect(Object.keys(cfg.hooks).sort()).toEqual([...HOOK_EVENTS.codebuddy].sort())

    const postToolUse = cfg.hooks.PostToolUse[0]
    expect(postToolUse.matcher).toBe("")
    expect(postToolUse.hooks).toHaveLength(1)
    expect(postToolUse.hooks[0].type).toBe("command")
    expect(postToolUse.hooks[0].timeout).toBe(2)
    expect(postToolUse.hooks[0].async).toBeUndefined()
    expect(postToolUse.hooks[0].command).toContain("codebuddy PostToolUse")
  })

  it("install 保留用户的其它设置与 hook", () => {
    fs.mkdirSync(path.dirname(settingsPath), { recursive: true })
    fs.writeFileSync(
      settingsPath,
      JSON.stringify({
        theme: "dark",
        hooks: {
          Stop: [{ matcher: "", hooks: [{ type: "command", command: "./notify.sh" }] }],
        },
      }),
    )

    adapter.install()

    const cfg = readSettings()
    expect(cfg.theme).toBe("dark")
    expect(cfg.hooks.Stop).toHaveLength(2)
    expect(cfg.hooks.Stop[0].hooks[0].command).toBe("./notify.sh")
  })

  it("重复 install 不叠加 tomo 条目", () => {
    adapter.install()
    adapter.install()

    const cfg = readSettings()
    expect(cfg.hooks.Stop).toHaveLength(1)
    expect(cfg.hooks.SessionEnd).toHaveLength(1)
  })

  it("uninstall 剥离 tomo 条目但保留用户条目，且不删共用转发器", () => {
    adapter.install()
    const cfg = readSettings()
    cfg.hooks.Stop.push({ matcher: "", hooks: [{ type: "command", command: "./notify.sh" }] })
    fs.writeFileSync(settingsPath, JSON.stringify(cfg))

    adapter.uninstall()

    const after = readSettings()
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
