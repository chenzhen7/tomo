import fs from "node:fs"
import os from "node:os"
import path from "node:path"

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { HOOK_EVENTS } from "../../../src/shared/events"
import { KimiCodeAdapter } from "./KimiCodeAdapter"

/** 适配器写入 ~/.kimi-code/config.toml，测试把 homedir 指向临时目录隔离。 */
let tmpRoot: string
let adapter: KimiCodeAdapter
let settingsPath: string

beforeEach(() => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "tomo-kimi-"))
  vi.spyOn(os, "homedir").mockReturnValue(tmpRoot)
  adapter = new KimiCodeAdapter(path.join(tmpRoot, "userData"))
  settingsPath = path.join(tmpRoot, ".kimi-code", "config.toml")
})

afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(tmpRoot, { recursive: true, force: true })
})

function readRaw(): string {
  return fs.readFileSync(settingsPath, "utf8")
}

describe("KimiCodeAdapter", () => {
  it("skillDir 派生为 <configDir>/skills", () => {
    expect(adapter.skillDir).toBe(path.join(adapter.configDir, "skills"))
  })
  it("install 首次写入 [[hooks]] 块（绝对路径转发器 + timeout = 2）", () => {
    adapter.install()

    const raw = readRaw()
    expect(raw).toContain('event = "Stop"')
    expect(raw).toContain('event = "SessionStart"')
    expect(raw).toContain('command = "node \\"')
    expect(raw).toContain('tomo-forwarder.cjs')
    expect(raw).toContain('timeout = 2')
    expect(raw).toContain("kimi-code")
  })

  it("install 保留用户已有内容（其他表、注释、其他 hook 块）", () => {
    fs.mkdirSync(path.dirname(settingsPath), { recursive: true })
    fs.writeFileSync(
      settingsPath,
      [
        "# 用户注释",
        "",
        "[model]",
        'default = "kimi-k2"',
        "",
        "[[hooks]]",
        'event = "PreToolUse"',
        'matcher = "Bash"',
        'command = "node ~/.kimi-code/hooks/block.sh"',
        'timeout = 5',
        "",
      ].join("\n"),
    )

    adapter.install()

    const raw = readRaw()
    // 用户内容逐字节保留
    expect(raw).toContain("# 用户注释")
    expect(raw).toContain('[model]')
    expect(raw).toContain('default = "kimi-k2"')
    expect(raw).toContain('matcher = "Bash"')
    expect(raw).toContain('command = "node ~/.kimi-code/hooks/block.sh"')
    expect(raw).toContain('timeout = 5')
    // tomo 块追加
    expect(raw).toContain('event = "Stop"')
  })

  it("重复 install 不叠加 tomo 块（先剥后装）", () => {
    adapter.install()
    adapter.install()

    const raw = readRaw()
    expect(raw.match(/event = "Stop"/g)).toHaveLength(1)
    expect(raw.match(/event = "SessionEnd"/g)).toHaveLength(1)
  })

  it("uninstall 剥离 tomo 块但保留用户块", () => {
    adapter.install()
    fs.appendFileSync(settingsPath, "\n[[hooks]]\nevent = \"Notification\"\ncommand = \"terminal-notifier -title Kimi -message done\"\n")

    adapter.uninstall()

    const raw = readRaw()
    expect(raw).not.toContain("tomo-forwarder")
    expect(raw).toContain('event = "Notification"')
    expect(raw).toContain("terminal-notifier")
  })

  it("uninstall 全部剥离后仅剩用户内容或为空", () => {
    adapter.install()
    adapter.uninstall()
    expect(readRaw()).not.toContain("tomo-forwarder")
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
    expect(Object.keys(map["kimi-code"])).toEqual([...HOOK_EVENTS["kimi-code"]])
  })
})
