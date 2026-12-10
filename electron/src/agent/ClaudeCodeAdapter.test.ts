import fs from "node:fs"
import os from "node:os"
import path from "node:path"

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { ClaudeCodeAdapter } from "./ClaudeCodeAdapter"

/**
 * 适配器直接读写 ~/.claude/settings.json，测试把 homedir 指向临时目录隔离。
 * userDataDir likewise 指向临时目录，避免污染真实 userData。
 */
let tmpRoot: string
let adapter: ClaudeCodeAdapter

function readSettings(): Record<string, unknown> {
  return JSON.parse(fs.readFileSync(adapter.settingsPath, "utf8")) as Record<string, unknown>
}

interface HookGroupView {
  matcher?: string
  hooks?: { type?: string; command?: string; async?: boolean }[]
}

function hooksOf(settings: Record<string, unknown>, event: string): HookGroupView[] {
  const hooks = settings.hooks as Record<string, HookGroupView[]> | undefined
  return hooks?.[event] ?? []
}

beforeEach(() => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "tomo-adapter-"))
  vi.spyOn(os, "homedir").mockReturnValue(tmpRoot)
  adapter = new ClaudeCodeAdapter(path.join(tmpRoot, "userData"))
})

afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(tmpRoot, { recursive: true, force: true })
})

describe("ClaudeCodeAdapter", () => {
  it("skillDir 派生为 <configDir>/skills", () => {
    expect(adapter.skillDir).toBe(path.join(adapter.configDir, "skills"))
  })
  it("install 写入转发器文件并注入 async command hook（agent 走 argv）", () => {
    adapter.install()

    const forwarder = path.join(tmpRoot, "userData", "tomo", "tomo-forwarder.cjs")
    expect(fs.existsSync(forwarder)).toBe(true)

    const settings = readSettings()
    const stopHooks = hooksOf(settings, "Stop")
    expect(stopHooks).toHaveLength(1)
    expect(stopHooks[0]).toEqual({
      matcher: "",
      hooks: [
        { type: "command", command: expect.stringContaining("tomo-forwarder"), async: true },
      ],
    })
    expect(stopHooks[0].hooks?.[0].command).toContain("claude-code")
    // 事件名走 stdin，不进 argv（Codex 的信任按 command 哈希记录）
    expect(stopHooks[0].hooks?.[0].command).not.toContain("Stop")
    expect(hooksOf(settings, "TaskCreated")).toHaveLength(1)
  })

  it("重复 install 幂等：不产生重复条目", () => {
    adapter.install()
    adapter.install()

    const groups = hooksOf(readSettings(), "Stop")
    expect(groups).toHaveLength(1)
    expect(groups[0].hooks).toHaveLength(1)
  })

  it("install 保留用户已有的其他 hook", () => {
    fs.mkdirSync(path.dirname(adapter.settingsPath), { recursive: true })
    fs.writeFileSync(
      adapter.settingsPath,
      JSON.stringify({
        hooks: { Stop: [{ matcher: "", hooks: [{ type: "command", command: "my-own-hook" }] }] },
      }),
    )

    adapter.install()

    const commands = hooksOf(readSettings(), "Stop").flatMap(
      (g) => g.hooks?.map((h) => h.command) ?? [],
    )
    expect(commands).toContain("my-own-hook")
    expect(commands.some((c) => c?.includes("tomo-forwarder"))).toBe(true)
  })

  it("uninstall 移除 tomo hook、保留用户 hook，但不删除共用转发器", () => {
    fs.mkdirSync(path.dirname(adapter.settingsPath), { recursive: true })
    fs.writeFileSync(
      adapter.settingsPath,
      JSON.stringify({
        hooks: { Stop: [{ matcher: "", hooks: [{ type: "command", command: "my-own-hook" }] }] },
      }),
    )
    adapter.install()

    adapter.uninstall()

    const settings = readSettings()
    const commands = hooksOf(settings, "Stop").flatMap(
      (g) => g.hooks?.map((h) => h.command) ?? [],
    )
    expect(commands).toEqual(["my-own-hook"])
    // 转发器是各 Agent 共用文件，卸载单个 Agent 不得删除
    expect(
      fs.existsSync(path.join(tmpRoot, "userData", "tomo", "tomo-forwarder.cjs")),
    ).toBe(true)
  })

  it("settings.json 损坏时 install 抛错（不擅自覆盖用户配置）", () => {
    fs.mkdirSync(path.dirname(adapter.settingsPath), { recursive: true })
    fs.writeFileSync(adapter.settingsPath, "{ not json")

    expect(() => adapter.install()).toThrow(/无法解析/)
  })
})