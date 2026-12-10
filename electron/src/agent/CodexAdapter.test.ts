import fs from "node:fs"
import os from "node:os"
import path from "node:path"

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { CodexAdapter } from "./CodexAdapter"

/**
 * 适配器直接读写 ~/.codex/hooks.json，测试把 homedir 指向临时目录隔离。
 */
let tmpRoot: string
let adapter: CodexAdapter

function readHooks(): Record<string, unknown> {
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
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "tomo-codex-"))
  vi.spyOn(os, "homedir").mockReturnValue(tmpRoot)
  adapter = new CodexAdapter(path.join(tmpRoot, "userData"))
})

afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(tmpRoot, { recursive: true, force: true })
})

describe("CodexAdapter", () => {
  it("skillDir 派生为 <configDir>/skills", () => {
    expect(adapter.skillDir).toBe(path.join(adapter.configDir, "skills"))
  })
  it("install 写入 ~/.codex/hooks.json 并注入 async command hook", () => {
    adapter.install()

    expect(adapter.settingsPath).toBe(path.join(tmpRoot, ".codex", "hooks.json"))
    const hooks = readHooks()
    const stopHooks = hooksOf(hooks, "Stop")
    expect(stopHooks).toHaveLength(1)
    expect(stopHooks[0].hooks?.[0]).toMatchObject({
      type: "command",
      async: true,
    })
    expect(stopHooks[0].hooks?.[0].command).toContain("tomo-forwarder")
    expect(stopHooks[0].hooks?.[0].command).toContain("codex")
    expect(hooksOf(hooks, "SessionStart")).toHaveLength(1)
  })

  it("全部事件共用同一 command（Codex 信任按 command 哈希，一次信任永久有效）", () => {
    adapter.install()

    const hooks = readHooks().hooks as Record<string, HookGroupView[]>
    const commands = Object.values(hooks).flatMap((groups) =>
      groups.flatMap((g) => g.hooks?.map((h) => h.command) ?? []),
    )
    expect(commands.length).toBeGreaterThan(0)
    expect(new Set(commands).size).toBe(1)
  })

  it("重复 install 幂等：不产生重复条目", () => {
    adapter.install()
    adapter.install()

    const groups = hooksOf(readHooks(), "Stop")
    expect(groups).toHaveLength(1)
    expect(groups[0].hooks).toHaveLength(1)
  })

  it("install 保留用户已有的其他 hook（Codex 文档示例的 PreToolUse 策略）", () => {
    fs.mkdirSync(path.dirname(adapter.settingsPath), { recursive: true })
    fs.writeFileSync(
      adapter.settingsPath,
      JSON.stringify({
        hooks: {
          PreToolUse: [
            { matcher: "Bash", hooks: [{ type: "command", command: "python3 policy.py" }] },
          ],
        },
      }),
    )

    adapter.install()

    const preToolUse = hooksOf(readHooks(), "PreToolUse")
    expect(preToolUse[0].hooks?.[0].command).toBe("python3 policy.py")
    expect(hooksOf(readHooks(), "Stop")).toHaveLength(1)
  })

  it("uninstall 移除 tomo hook、保留用户 hook，但不删除共用转发器", () => {
    fs.mkdirSync(path.dirname(adapter.settingsPath), { recursive: true })
    fs.writeFileSync(
      adapter.settingsPath,
      JSON.stringify({
        hooks: {
          Stop: [{ matcher: "", hooks: [{ type: "command", command: "my-own-hook" }] }],
        },
      }),
    )
    adapter.install()

    adapter.uninstall()

    const commands = hooksOf(readHooks(), "Stop").flatMap(
      (g) => g.hooks?.map((h) => h.command) ?? [],
    )
    expect(commands).toEqual(["my-own-hook"])
    // 转发器是各 Agent 共用文件，卸载单个 Agent 不得删除
    expect(
      fs.existsSync(path.join(tmpRoot, "userData", "tomo", "tomo-forwarder.cjs")),
    ).toBe(true)
  })

  it("hooks.json 损坏时 install 抛错（不擅自覆盖用户配置）", () => {
    fs.mkdirSync(path.dirname(adapter.settingsPath), { recursive: true })
    fs.writeFileSync(adapter.settingsPath, "{ not json")

    expect(() => adapter.install()).toThrow(/无法解析/)
  })
})