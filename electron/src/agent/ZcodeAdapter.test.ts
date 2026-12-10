import fs from "node:fs"
import os from "node:os"
import path from "node:path"

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { HOOK_EVENTS } from "../../../src/shared/events"
import { ZcodeAdapter } from "./ZcodeAdapter"

let tmpRoot: string
let adapter: ZcodeAdapter
let configPath: string

beforeEach(() => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "tomo-zcode-"))
  vi.spyOn(os, "homedir").mockReturnValue(tmpRoot)
  adapter = new ZcodeAdapter(path.join(tmpRoot, "userData"))
  configPath = path.join(tmpRoot, ".zcode", "cli", "config.json")
})

afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(tmpRoot, { recursive: true, force: true })
})

interface TestZcodeHook {
  type?: string
  command?: string
  args?: string[]
  timeoutMs?: number
  enabled?: boolean
}
interface TestZcodeEntry {
  matcher?: string
  hooks: TestZcodeHook[]
}
interface TestConfig {
  hooks?: {
    enabled?: boolean
    events?: Record<string, TestZcodeEntry[]>
  }
  [key: string]: unknown
}

function readConfig(): TestConfig {
  return JSON.parse(fs.readFileSync(configPath, "utf8"))
}

function createHostDir() {
  fs.mkdirSync(path.join(tmpRoot, ".zcode"), { recursive: true })
}

describe("ZcodeAdapter", () => {
  it("宿主未安装时跳过并回报警告，不凭空创建 ~/.zcode", () => {
    const result = adapter.install()

    expect(result.warnings?.[0]).toContain("未检测到 ZCode")
    expect(fs.existsSync(path.join(tmpRoot, ".zcode"))).toBe(false)
  })

  it("install 打开 hooks.enabled 并写入 6 个 process hook", () => {
    createHostDir()

    adapter.install()

    const cfg = readConfig()
    expect(cfg.hooks?.enabled).toBe(true)
    expect(Object.keys(cfg.hooks?.events ?? {}).sort()).toEqual([...HOOK_EVENTS["zcode"]].sort())

    const entry = cfg.hooks?.events?.SessionStart[0]
    expect(entry?.matcher).toBeUndefined()
    expect(entry?.hooks[0].type).toBe("process")
    expect(entry?.hooks[0].command).toBe("node")
    expect(entry?.hooks[0].args?.slice(1)).toEqual(["zcode", "SessionStart"])
    expect(entry?.hooks[0].args?.[0]).toContain("tomo-forwarder.cjs")
    expect(entry?.hooks[0].timeoutMs).toBe(8000)
    expect(entry?.hooks[0].enabled).toBeUndefined()
  })

  it("install 保留用户事件与条目，tomo 追加在同事件末尾", () => {
    createHostDir()
    fs.mkdirSync(path.dirname(configPath), { recursive: true })
    fs.writeFileSync(
      configPath,
      JSON.stringify({
        theme: "dark",
        hooks: {
          enabled: true,
          events: {
            PostToolUse: [{ hooks: [{ type: "process", command: "node", args: ["./audit.mjs"] }] }],
          },
        },
      }),
    )

    adapter.install()

    const cfg = readConfig()
    expect(cfg.theme).toBe("dark")
    const entries = cfg.hooks?.events?.PostToolUse ?? []
    expect(entries).toHaveLength(2)
    expect(entries[0].hooks[0].args).toEqual(["./audit.mjs"])
    expect(entries[1].hooks[0].args?.[1]).toBe("zcode")
  })

  it("重复 install 不叠加 tomo 条目", () => {
    createHostDir()

    adapter.install()
    adapter.install()

    const cfg = readConfig()
    expect(cfg.hooks?.events?.SessionStart).toHaveLength(1)
    expect(cfg.hooks?.events?.PostToolUse).toHaveLength(1)
  })

  it("用户显式 hooks.enabled=false：保留开关、hook 以 enabled:false 写入并回报警告", () => {
    createHostDir()
    fs.mkdirSync(path.dirname(configPath), { recursive: true })
    fs.writeFileSync(configPath, JSON.stringify({ hooks: { enabled: false } }))

    const result = adapter.install()

    const cfg = readConfig()
    expect(cfg.hooks?.enabled).toBe(false)
    expect(cfg.hooks?.events?.SessionStart[0].hooks[0].enabled).toBe(false)
    expect(result.warnings?.[0]).toContain("hooks.enabled")
  })

  it("hooks.enabled 不是布尔值时抛错", () => {
    createHostDir()
    fs.mkdirSync(path.dirname(configPath), { recursive: true })
    fs.writeFileSync(configPath, JSON.stringify({ hooks: { enabled: "false" } }))

    expect(() => adapter.install()).toThrow(/hooks\.enabled 不是布尔值/)
  })

  it("events 不是数组时抛错", () => {
    createHostDir()
    fs.mkdirSync(path.dirname(configPath), { recursive: true })
    fs.writeFileSync(configPath, JSON.stringify({ hooks: { events: { Stop: {} } } }))

    expect(() => adapter.install()).toThrow(/不是数组/)
  })

  it("uninstall 剥掉 tomo 后若没有别的 config hooks，一并清掉 enabled 与空壳", () => {
    createHostDir()
    adapter.install()

    adapter.uninstall()

    const cfg = readConfig()
    expect(cfg.hooks).toBeUndefined()
  })

  it("uninstall 保留用户条目", () => {
    createHostDir()
    fs.mkdirSync(path.dirname(configPath), { recursive: true })
    fs.writeFileSync(
      configPath,
      JSON.stringify({
        hooks: {
          enabled: true,
          events: {
            Stop: [{ hooks: [{ type: "process", command: "node", args: ["./audit.mjs"] }] }],
          },
        },
      }),
    )
    adapter.install()

    adapter.uninstall()

    const cfg = readConfig()
    expect(cfg.hooks?.enabled).toBe(true)
    expect(cfg.hooks?.events?.Stop).toHaveLength(1)
    expect(cfg.hooks?.events?.Stop[0].hooks[0].args).toEqual(["./audit.mjs"])
    expect(cfg.hooks?.events?.SessionStart).toBeUndefined()
  })

  it("uninstall 保留用户显式的 enabled=false", () => {
    createHostDir()
    fs.mkdirSync(path.dirname(configPath), { recursive: true })
    fs.writeFileSync(configPath, JSON.stringify({ hooks: { enabled: false } }))
    adapter.install()

    adapter.uninstall()

    const cfg = readConfig()
    expect(cfg.hooks?.enabled).toBe(false)
    expect(cfg.hooks?.events).toBeUndefined()
  })

  it("配置损坏时 install 抛错（不覆盖用户配置）", () => {
    createHostDir()
    fs.mkdirSync(path.dirname(configPath), { recursive: true })
    fs.writeFileSync(configPath, "{ not json")

    expect(() => adapter.install()).toThrow(/无法解析/)
  })

  it("install 写入的转发器烘焙了 zcode 的映射表", () => {
    createHostDir()

    adapter.install()

    const forwarder = fs.readFileSync(
      path.join(tmpRoot, "userData", "tomo", "tomo-forwarder.cjs"),
      "utf8",
    )
    const map = JSON.parse(/const MAP = (.+)\n/.exec(forwarder)![1])
    expect(Object.keys(map.zcode)).toEqual([...HOOK_EVENTS["zcode"]])
  })
})
