import fs from "node:fs"
import os from "node:os"
import path from "node:path"

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { HOOK_EVENTS } from "../../../src/shared/events"
import { WindsurfAdapter } from "./WindsurfAdapter"

let tmpRoot: string
let adapter: WindsurfAdapter
let settingsPath: string

beforeEach(() => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "tomo-windsurf-"))
  vi.spyOn(os, "homedir").mockReturnValue(tmpRoot)
  adapter = new WindsurfAdapter(path.join(tmpRoot, "userData"))
  settingsPath = path.join(tmpRoot, ".codeium", "windsurf", "hooks.json")
})

afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(tmpRoot, { recursive: true, force: true })
})

interface TestEntry {
  command?: string
  powershell?: string
  show_output?: boolean
  timeout?: number
}

function readConfig(): { hooks: Record<string, TestEntry[]> } {
  return JSON.parse(fs.readFileSync(settingsPath, "utf8"))
}

describe("WindsurfAdapter", () => {
  it("配置路径与 skillDir", () => {
    expect(adapter.configFile).toBe(settingsPath)
    expect(adapter.configDir).toBe(path.join(tmpRoot, ".codeium", "windsurf"))
    expect(adapter.skillDir).toBe(path.join(tmpRoot, ".codeium", "windsurf", "skills"))
  })

  it("install 写入扁平事件条目：command + show_output，无 timeout", () => {
    adapter.install()

    const cfg = readConfig()
    expect(Object.keys(cfg.hooks).sort()).toEqual([...HOOK_EVENTS.windsurf].sort())

    const prompt = cfg.hooks.pre_user_prompt[0]
    expect(prompt.command).toContain("tomo-forwarder.cjs")
    expect(prompt.command).toContain("windsurf pre_user_prompt")
    expect(prompt.show_output).toBe(false)
    expect(prompt.timeout).toBeUndefined()
  })

  it("install 保留用户已有条目，只追加 tomo 条目", () => {
    fs.mkdirSync(path.dirname(settingsPath), { recursive: true })
    fs.writeFileSync(
      settingsPath,
      JSON.stringify({
        hooks: {
          post_write_code: [{ command: "./format.sh", show_output: true }],
          // 不在 tomo hook 集内的事件不该被碰
          pre_read_code: [{ command: "./guard.sh" }],
        },
      }),
    )

    adapter.install()

    const cfg = readConfig()
    expect(cfg.hooks.post_write_code).toHaveLength(2)
    expect(cfg.hooks.post_write_code[0].command).toBe("./format.sh")
    expect(cfg.hooks.pre_read_code).toEqual([{ command: "./guard.sh" }])
  })

  it("重复 install 不叠加 tomo 条目", () => {
    adapter.install()
    adapter.install()

    const cfg = readConfig()
    expect(cfg.hooks.pre_user_prompt).toHaveLength(1)
    expect(cfg.hooks.post_write_code).toHaveLength(1)
  })

  it("uninstall 剥离 tomo 条目、删除空事件键，且不删共用转发器", () => {
    adapter.install()
    const cfg = readConfig()
    cfg.hooks.post_write_code.push({ command: "./format.sh" })
    fs.writeFileSync(settingsPath, JSON.stringify(cfg))

    adapter.uninstall()

    const after = readConfig()
    expect(after.hooks.post_write_code).toEqual([{ command: "./format.sh" }])
    expect(after.hooks.pre_user_prompt).toBeUndefined()
    expect(fs.existsSync(path.join(tmpRoot, "userData", "tomo", "tomo-forwarder.cjs"))).toBe(true)
  })

  it("配置损坏时 install 抛错（不覆盖用户配置）", () => {
    fs.mkdirSync(path.dirname(settingsPath), { recursive: true })
    fs.writeFileSync(settingsPath, "{ not json")

    expect(() => adapter.install()).toThrow(/无法解析/)
  })

  it("install 写入的转发器烘焙了 windsurf 的映射表", () => {
    adapter.install()
    const forwarder = fs.readFileSync(
      path.join(tmpRoot, "userData", "tomo", "tomo-forwarder.cjs"),
      "utf8",
    )
    const map = JSON.parse(/const MAP = (.+)\n/.exec(forwarder)![1])
    expect(Object.keys(map.windsurf)).toEqual([...HOOK_EVENTS.windsurf])
  })
})
