import fs from "node:fs"
import os from "node:os"
import path from "node:path"

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { HOOK_EVENTS } from "../../../src/shared/events"
import { AntigravityAdapter } from "./AntigravityAdapter"

let tmpRoot: string
let adapter: AntigravityAdapter
let settingsPath: string

beforeEach(() => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "tomo-antigravity-"))
  vi.spyOn(os, "homedir").mockReturnValue(tmpRoot)
  adapter = new AntigravityAdapter(path.join(tmpRoot, "userData"))
  settingsPath = path.join(tmpRoot, ".gemini", "config", "hooks.json")
})

afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(tmpRoot, { recursive: true, force: true })
})

interface TestHandler {
  type?: string
  command?: string
  timeout?: number
}
interface TestMatcherGroup {
  matcher?: string
  hooks?: TestHandler[]
}
type TestDefinition = { enabled?: boolean } & Record<
  string,
  unknown
>

function readConfig(): Record<string, TestDefinition> {
  return JSON.parse(fs.readFileSync(settingsPath, "utf8"))
}

describe("AntigravityAdapter", () => {
  it("配置路径与 skillDir", () => {
    expect(adapter.configFile).toBe(settingsPath)
    expect(adapter.configDir).toBe(path.join(tmpRoot, ".gemini", "config"))
    expect(adapter.skillDir).toBe(path.join(tmpRoot, ".gemini", "config", "skills"))
  })

  it("install 写入 tomo 定义：非工具事件直接挂 handler，PostToolUse 包 matcher 组", () => {
    adapter.install()

    const tomo = readConfig().tomo
    expect(tomo.enabled).toBe(true)
    expect(Object.keys(tomo).sort()).toEqual(
      ["enabled", ...HOOK_EVENTS.antigravity].sort(),
    )

    const sessionStart = tomo.SessionStart as TestHandler[]
    expect(Array.isArray(sessionStart)).toBe(true)
    expect(sessionStart[0].type).toBe("command")
    expect(sessionStart[0].timeout).toBe(2)
    expect(sessionStart[0].command).toContain("antigravity SessionStart")

    const postToolUse = tomo.PostToolUse as TestMatcherGroup[]
    expect(postToolUse[0].matcher).toBe("")
    expect(postToolUse[0].hooks?.[0].command).toContain("antigravity PostToolUse")

    const stop = tomo.Stop as TestHandler[]
    expect(stop[0].command).toContain("antigravity Stop")
  })

  it("install 保留用户命名的其它 hook 定义", () => {
    fs.mkdirSync(path.dirname(settingsPath), { recursive: true })
    fs.writeFileSync(
      settingsPath,
      JSON.stringify({
        "my-linter": {
          PostToolUse: [
            {
              matcher: "run_command",
              hooks: [{ type: "command", command: "./lint.sh" }],
            },
          ],
        },
      }),
    )

    adapter.install()

    const cfg = readConfig()
    expect(cfg["my-linter"]).toEqual({
      PostToolUse: [
        { matcher: "run_command", hooks: [{ type: "command", command: "./lint.sh" }] },
      ],
    })
  })

  it("重复 install 不叠加 tomo 条目", () => {
    adapter.install()
    adapter.install()

    const tomo = readConfig().tomo
    expect(tomo.SessionStart as TestHandler[]).toHaveLength(1)
    expect(tomo.PostToolUse as TestMatcherGroup[]).toHaveLength(1)
  })

  it("uninstall 只移除 tomo 定义，保留用户定义，且不删共用转发器", () => {
    fs.mkdirSync(path.dirname(settingsPath), { recursive: true })
    fs.writeFileSync(
      settingsPath,
      JSON.stringify({
        reminder: {
          PreInvocation: [{ type: "command", command: "./remind.sh" }],
        },
      }),
    )
    adapter.install()

    adapter.uninstall()

    const cfg = readConfig()
    expect(cfg.tomo).toBeUndefined()
    expect(cfg.reminder).toEqual({
      PreInvocation: [{ type: "command", command: "./remind.sh" }],
    })
    expect(fs.existsSync(path.join(tmpRoot, "userData", "tomo", "tomo-forwarder.cjs"))).toBe(true)
  })

  it("配置损坏时 install 抛错（不覆盖用户配置）", () => {
    fs.mkdirSync(path.dirname(settingsPath), { recursive: true })
    fs.writeFileSync(settingsPath, "{ not json")

    expect(() => adapter.install()).toThrow(/无法解析/)
  })

  it("install 写入的转发器烘焙了 antigravity 的映射表", () => {
    adapter.install()
    const forwarder = fs.readFileSync(
      path.join(tmpRoot, "userData", "tomo", "tomo-forwarder.cjs"),
      "utf8",
    )
    const map = JSON.parse(/const MAP = (.+)\n/.exec(forwarder)![1])
    expect(Object.keys(map.antigravity)).toEqual([...HOOK_EVENTS.antigravity])
  })
})
