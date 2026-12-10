import fs from "node:fs"
import os from "node:os"
import path from "node:path"

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { HOOK_EVENTS } from "../../../src/shared/events"
import { QoderAdapter } from "./QoderAdapter"

let tmpRoot: string

beforeEach(() => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "tomo-qoder-"))
  vi.spyOn(os, "homedir").mockReturnValue(tmpRoot)
})

afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(tmpRoot, { recursive: true, force: true })
})

function makeAdapter() {
  return new QoderAdapter(path.join(tmpRoot, "userData"))
}

interface TestHookGroup {
  matcher?: string
  hooks: { type?: string; command: string; timeout?: number }[]
}

function readSettings(settingsPath: string) {
  return JSON.parse(fs.readFileSync(settingsPath, "utf8")) as {
    hooks?: Record<string, TestHookGroup[]>
  }
}

describe("QoderAdapter", () => {
  it("只装国际版时用 ~/.qoder", () => {
    fs.mkdirSync(path.join(tmpRoot, ".qoder"), { recursive: true })
    const adapter = makeAdapter()

    expect(adapter.configFile).toBe(path.join(tmpRoot, ".qoder", "settings.json"))
    expect(adapter.skillDir).toBe(path.join(tmpRoot, ".qoder", "skills"))
  })

  it("只有国内版时回退 ~/.qoder-cn", () => {
    fs.mkdirSync(path.join(tmpRoot, ".qoder-cn"), { recursive: true })
    const adapter = makeAdapter()

    expect(adapter.configFile).toBe(path.join(tmpRoot, ".qoder-cn", "settings.json"))
    expect(adapter.skillDir).toBe(path.join(tmpRoot, ".qoder-cn", "skills"))
  })

  it("两个目录都存在时优先国际版", () => {
    fs.mkdirSync(path.join(tmpRoot, ".qoder"), { recursive: true })
    fs.mkdirSync(path.join(tmpRoot, ".qoder-cn"), { recursive: true })

    expect(makeAdapter().configFile).toBe(path.join(tmpRoot, ".qoder", "settings.json"))
  })

  it("宿主未安装时跳过并回报警告，不凭空创建目录", () => {
    const adapter = makeAdapter()

    const result = adapter.install()

    expect(result.warnings?.[0]).toContain("未检测到 Qoder")
    expect(fs.existsSync(path.join(tmpRoot, ".qoder"))).toBe(false)
    expect(fs.existsSync(path.join(tmpRoot, ".qoder-cn"))).toBe(false)
  })

  it("install 写入 hook 事件，timeout 用秒", () => {
    fs.mkdirSync(path.join(tmpRoot, ".qoder"), { recursive: true })
    const adapter = makeAdapter()
    const settingsPath = path.join(tmpRoot, ".qoder", "settings.json")

    adapter.install()

    const cfg = readSettings(settingsPath)
    expect(Object.keys(cfg.hooks ?? {}).sort()).toEqual([...HOOK_EVENTS["qoder"]].sort())
    const sessionStart = cfg.hooks?.SessionStart[0]
    expect(sessionStart?.hooks[0].type).toBe("command")
    expect(sessionStart?.hooks[0].timeout).toBe(2)
    expect(sessionStart?.hooks[0].command).toContain("qoder SessionStart")
  })

  it("重复 install 不叠加 tomo 条目，用户条目原样保留", () => {
    fs.mkdirSync(path.join(tmpRoot, ".qoder"), { recursive: true })
    const settingsPath = path.join(tmpRoot, ".qoder", "settings.json")
    fs.writeFileSync(
      settingsPath,
      JSON.stringify({
        hooks: {
          PostToolUse: [{ matcher: "", hooks: [{ type: "command", command: "./audit.sh" }] }],
        },
      }),
    )
    const adapter = makeAdapter()

    adapter.install()
    adapter.install()

    const cfg = readSettings(settingsPath)
    expect(cfg.hooks?.PostToolUse).toHaveLength(2)
    expect(cfg.hooks?.PostToolUse[0].hooks[0].command).toBe("./audit.sh")
    expect(cfg.hooks?.SessionStart).toHaveLength(1)
  })

  it("uninstall 剥离 tomo 条目，保留用户条目", () => {
    fs.mkdirSync(path.join(tmpRoot, ".qoder"), { recursive: true })
    const settingsPath = path.join(tmpRoot, ".qoder", "settings.json")
    const adapter = makeAdapter()
    adapter.install()
    const cfg = readSettings(settingsPath)
    cfg.hooks?.PostToolUse.push({
      matcher: "",
      hooks: [{ type: "command", command: "./audit.sh" }],
    })
    fs.writeFileSync(settingsPath, JSON.stringify(cfg))

    adapter.uninstall()

    const after = readSettings(settingsPath)
    expect(after.hooks?.PostToolUse).toHaveLength(1)
    expect(after.hooks?.PostToolUse[0].hooks[0].command).toBe("./audit.sh")
    expect(after.hooks?.SessionStart).toBeUndefined()
  })

  it("配置损坏时 install 抛错（不覆盖用户配置）", () => {
    fs.mkdirSync(path.join(tmpRoot, ".qoder"), { recursive: true })
    fs.writeFileSync(path.join(tmpRoot, ".qoder", "settings.json"), "{ not json")

    expect(() => makeAdapter().install()).toThrow(/无法解析/)
  })
})
