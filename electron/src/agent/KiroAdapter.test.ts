import fs from "node:fs"
import os from "node:os"
import path from "node:path"

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { HOOK_EVENTS } from "../../../src/shared/events"
import { KiroAdapter } from "./KiroAdapter"

let tmpRoot: string
let adapter: KiroAdapter
let hooksPath: string

beforeEach(() => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "tomo-kiro-"))
  vi.spyOn(os, "homedir").mockReturnValue(tmpRoot)
  adapter = new KiroAdapter(path.join(tmpRoot, "userData"))
  hooksPath = path.join(tmpRoot, ".kiro", "hooks", "tomo.json")
})

afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(tmpRoot, { recursive: true, force: true })
})

interface TestKiroHook {
  name?: string
  trigger?: string
  action?: { type?: string; command?: string }
}

function readHooksFile(): { version?: string; hooks: TestKiroHook[]; extra?: string } {
  return JSON.parse(fs.readFileSync(hooksPath, "utf8"))
}

describe("KiroAdapter", () => {
  it("宿主未安装时跳过并回报警告，不凭空创建 ~/.kiro", () => {
    const result = adapter.install()

    expect(result.warnings?.[0]).toContain("未检测到 Kiro")
    expect(fs.existsSync(path.join(tmpRoot, ".kiro"))).toBe(false)
  })

  it("install 写入 v1 文档与基础 trigger，command 显式带 trigger", () => {
    fs.mkdirSync(path.join(tmpRoot, ".kiro"), { recursive: true })

    adapter.install()

    const doc = readHooksFile()
    expect(doc.version).toBe("v1")
    expect(doc.hooks.map((h) => h.trigger).sort()).toEqual([...HOOK_EVENTS["kiro"]].sort())
    const sessionStart = doc.hooks.find((h) => h.trigger === "SessionStart")
    expect(sessionStart?.name).toBe("Tomo SessionStart")
    expect(sessionStart?.action?.type).toBe("command")
    expect(sessionStart?.action?.command).toContain("kiro SessionStart")
  })

  it("install 保留文件里已有的非 tomo 条目", () => {
    fs.mkdirSync(path.dirname(hooksPath), { recursive: true })
    fs.writeFileSync(
      hooksPath,
      JSON.stringify({
        version: "v1",
        extra: "keep-me",
        hooks: [
          {
            name: "user hook",
            trigger: "SessionStart",
            action: { type: "command", command: "./audit.sh" },
          },
        ],
      }),
    )

    adapter.install()

    const doc = readHooksFile()
    expect(doc.extra).toBe("keep-me")
    expect(doc.hooks.filter((h) => h.action?.command === "./audit.sh")).toHaveLength(1)
    expect(doc.hooks.filter((h) => h.trigger === "SessionStart")).toHaveLength(2)
  })

  it("重复 install 不叠加 tomo 条目", () => {
    fs.mkdirSync(path.join(tmpRoot, ".kiro"), { recursive: true })

    adapter.install()
    adapter.install()

    const doc = readHooksFile()
    expect(doc.hooks).toHaveLength(HOOK_EVENTS["kiro"].length)
  })

  it("uninstall 后文件只剩 tomo 内容时直接删除", () => {
    fs.mkdirSync(path.join(tmpRoot, ".kiro"), { recursive: true })
    adapter.install()

    adapter.uninstall()

    expect(fs.existsSync(hooksPath)).toBe(false)
  })

  it("uninstall 保留用户条目与其它字段", () => {
    fs.mkdirSync(path.dirname(hooksPath), { recursive: true })
    fs.writeFileSync(
      hooksPath,
      JSON.stringify({
        version: "v1",
        extra: "keep-me",
        hooks: [
          {
            name: "user hook",
            trigger: "Stop",
            action: { type: "command", command: "./audit.sh" },
          },
        ],
      }),
    )
    adapter.install()

    adapter.uninstall()

    const doc = readHooksFile()
    expect(doc.extra).toBe("keep-me")
    expect(doc.hooks).toHaveLength(1)
    expect(doc.hooks[0].action?.command).toBe("./audit.sh")
  })

  it("不支持的 version 抛错", () => {
    fs.mkdirSync(path.dirname(hooksPath), { recursive: true })
    fs.writeFileSync(hooksPath, JSON.stringify({ version: "v2", hooks: [] }))

    expect(() => adapter.install()).toThrow(/不支持的 version/)
  })

  it("hooks 不是数组时抛错", () => {
    fs.mkdirSync(path.dirname(hooksPath), { recursive: true })
    fs.writeFileSync(hooksPath, JSON.stringify({ version: "v1", hooks: {} }))

    expect(() => adapter.install()).toThrow(/hooks 不是数组/)
  })

  it("配置损坏时 install 抛错（不覆盖用户配置）", () => {
    fs.mkdirSync(path.dirname(hooksPath), { recursive: true })
    fs.writeFileSync(hooksPath, "{ not json")

    expect(() => adapter.install()).toThrow(/无法解析/)
  })
})
