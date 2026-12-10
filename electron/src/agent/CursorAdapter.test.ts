import fs from "node:fs"
import os from "node:os"
import path from "node:path"

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { HOOK_EVENTS } from "../../../src/shared/events"
import { CursorAdapter } from "./CursorAdapter"

/** 适配器写入 ~/.cursor/hooks.json，测试把 homedir 指向临时目录隔离。 */
let tmpRoot: string
let adapter: CursorAdapter
let settingsPath: string

beforeEach(() => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "tomo-cursor-"))
  vi.spyOn(os, "homedir").mockReturnValue(tmpRoot)
  adapter = new CursorAdapter(path.join(tmpRoot, "userData"))
  settingsPath = path.join(tmpRoot, ".cursor", "hooks.json")
})

afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(tmpRoot, { recursive: true, force: true })
})

interface TestHookDef {
  command: string
  timeout?: number
  failClosed?: boolean
}

function readConfig(): { version: number; hooks: Record<string, TestHookDef[]> } {
  return JSON.parse(fs.readFileSync(settingsPath, "utf8"))
}

describe("CursorAdapter", () => {
  it("skillDir 派生为 <configDir>/skills", () => {
    expect(adapter.skillDir).toBe(path.join(adapter.configDir, "skills"))
  })
  it("install 写入 version 1 + 扁平事件命令数组（绝对路径转发器 + timeout + failClosed）", () => {
    adapter.install()

    const cfg = readConfig()
    expect(cfg.version).toBe(1)
    expect(Object.keys(cfg.hooks).sort()).toEqual([...HOOK_EVENTS.cursor].sort())

    const stop = cfg.hooks.stop[0]
    expect(stop.command).toContain("tomo-forwarder.cjs")
    expect(stop.command).toContain("cursor")
    expect(stop.timeout).toBe(2)
    expect(stop.failClosed).toBe(false)
  })

  it("install 保留用户已有的条目，只追加 tomo 条目", () => {
    fs.mkdirSync(path.dirname(settingsPath), { recursive: true })
    fs.writeFileSync(
      settingsPath,
      JSON.stringify({
        version: 1,
        hooks: {
          stop: [{ command: "./format.sh" }],
          // preToolUse 不在 tomo 的 hook 集内（刻意不接入）：install 不该碰它
          preToolUse: [{ command: "./guard.sh" }],
        },
      }),
    )

    adapter.install()

    const cfg = readConfig()
    // 用户条目保留，tomo 条目追加在后
    expect(cfg.hooks.stop).toHaveLength(2)
    expect(cfg.hooks.stop[0].command).toBe("./format.sh")
    // hook 集外的事件不受影响
    expect(cfg.hooks.preToolUse).toEqual([{ command: "./guard.sh" }])
  })

  it("重复 install 不叠加 tomo 条目（先剥后装）", () => {
    adapter.install()
    adapter.install()

    const cfg = readConfig()
    expect(cfg.hooks.stop).toHaveLength(1)
    expect(cfg.hooks.sessionEnd).toHaveLength(1)
  })

  it("uninstall 剥离 tomo 条目但保留用户条目", () => {
    adapter.install()
    const cfg = readConfig()
    // 模拟用户后加的 hook
    cfg.hooks.stop.push({ command: "./format.sh" })
    fs.writeFileSync(settingsPath, JSON.stringify(cfg))

    adapter.uninstall()

    const after = readConfig()
    expect(after.hooks.stop).toHaveLength(1)
    expect(after.hooks.stop[0].command).toBe("./format.sh")
  })

  it("uninstall 全部剥离后移除空事件键", () => {
    adapter.install()
    adapter.uninstall()
    expect(readConfig().hooks).toEqual({})
  })

  it("uninstall 在配置不存在时静默成功", () => {
    expect(() => adapter.uninstall()).not.toThrow()
  })

  it("install 写入的转发器烘焙了本 Agent 的映射表（键 = 写进 hook 的原生事件）", () => {
    adapter.install()
    const forwarder = fs.readFileSync(
      path.join(tmpRoot, "userData", "tomo", "tomo-forwarder.cjs"),
      "utf8",
    )
    const map = JSON.parse(/const MAP = (.+)\n/.exec(forwarder)![1])
    expect(Object.keys(map.cursor)).toEqual([...HOOK_EVENTS["cursor"]])
  })
})
