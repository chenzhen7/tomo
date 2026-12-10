import fs from "node:fs"
import os from "node:os"
import path from "node:path"

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { PiAdapter } from "./PiAdapter"

let tmpRoot: string
let adapter: PiAdapter
let agentDir: string
let extensionDir: string

beforeEach(() => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "tomo-pi-"))
  vi.spyOn(os, "homedir").mockReturnValue(tmpRoot)
  agentDir = path.join(tmpRoot, ".pi", "agent")
  extensionDir = path.join(agentDir, "extensions", "tomo")
  adapter = new PiAdapter(path.join(tmpRoot, "userData"))
})

afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(tmpRoot, { recursive: true, force: true })
})

describe("PiAdapter", () => {
  it("配置路径与 skillDir（官方用户级 skills 路径）", () => {
    expect(adapter.configDir).toBe(agentDir)
    expect(adapter.configFile).toBe(path.join(extensionDir, "index.js"))
    expect(adapter.skillDir).toBe(path.join(tmpRoot, ".agents", "skills"))
  })

  it("宿主不存在时跳过安装并回报警告，不凭空创建 ~/.pi", () => {
    const result = adapter.install()

    expect(result?.warnings?.[0]).toContain("未检测到 Pi")
    expect(fs.existsSync(path.join(tmpRoot, ".pi"))).toBe(false)
  })

  it("install 写入扩展源码与归属标记（runtime 路径已烘焙）", () => {
    fs.mkdirSync(agentDir, { recursive: true })

    expect(adapter.install()).toEqual({})

    const src = fs.readFileSync(adapter.configFile, "utf8")
    expect(src).toContain("export default function (pi)")
    expect(src).toContain(
      JSON.stringify(path.join(tmpRoot, "userData", "runtime.json")),
    )
    const marker = JSON.parse(
      fs.readFileSync(path.join(extensionDir, ".tomo-managed.json"), "utf8"),
    )
    expect(marker).toMatchObject({ app: "tomo", integration: "pi", managed: true })
  })

  it("重复 install 幂等", () => {
    fs.mkdirSync(agentDir, { recursive: true })
    adapter.install()
    const first = fs.readFileSync(adapter.configFile, "utf8")

    adapter.install()

    expect(fs.readFileSync(adapter.configFile, "utf8")).toBe(first)
  })

  it("同名目录但没有 tomo 标记时抛错，不覆盖用户内容", () => {
    fs.mkdirSync(extensionDir, { recursive: true })
    fs.writeFileSync(path.join(extensionDir, "user-extension.js"), "// mine")

    expect(() => adapter.install()).toThrow(/不是 tomo 管理的 Pi 扩展/)
    expect(fs.existsSync(path.join(extensionDir, "user-extension.js"))).toBe(true)
  })

  it("空目录视为未占用，可以直接安装", () => {
    fs.mkdirSync(agentDir, { recursive: true })
    fs.mkdirSync(extensionDir, { recursive: true })

    expect(() => adapter.install()).not.toThrow()
    expect(fs.existsSync(adapter.configFile)).toBe(true)
  })

  it("uninstall 删除带标记的扩展目录", () => {
    fs.mkdirSync(agentDir, { recursive: true })
    adapter.install()

    adapter.uninstall()

    expect(fs.existsSync(extensionDir)).toBe(false)
  })

  it("uninstall 不删除别人的同名目录，只告警", () => {
    fs.mkdirSync(extensionDir, { recursive: true })
    fs.writeFileSync(path.join(extensionDir, "user-extension.js"), "// mine")
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})

    adapter.uninstall()

    expect(fs.existsSync(path.join(extensionDir, "user-extension.js"))).toBe(true)
    expect(warn).toHaveBeenCalled()
  })
})
