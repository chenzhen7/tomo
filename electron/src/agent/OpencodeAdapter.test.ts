import fs from "node:fs"
import os from "node:os"
import path from "node:path"

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { OpencodeAdapter } from "./OpencodeAdapter"

/** 适配器把插件写入 ~/.config/opencode/plugins/，测试把 homedir 指向临时目录隔离。 */
let tmpRoot: string
let adapter: OpencodeAdapter

beforeEach(() => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "tomo-opencode-"))
  vi.spyOn(os, "homedir").mockReturnValue(tmpRoot)
  adapter = new OpencodeAdapter(path.join(tmpRoot, "userData"))
})

afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(tmpRoot, { recursive: true, force: true })
})

describe("OpencodeAdapter", () => {
  it("skillDir 派生为 <configDir>/skills", () => {
    expect(adapter.skillDir).toBe(path.join(adapter.configDir, "skills"))
  })
  it("install 写入自包含插件文件（含 runtime 路径、agent 常量）", () => {
    adapter.install()

    const pluginPath = path.join(tmpRoot, ".config", "opencode", "plugins", "tomo-opencode-plugin.cjs")
    expect(fs.existsSync(pluginPath)).toBe(true)

    const src = fs.readFileSync(pluginPath, "utf8")
    expect(src).toContain('const AGENT = "opencode"')
    // runtime.json 绝对路径烘焙进源码
    expect(src).toContain(path.join(tmpRoot, "userData", "runtime.json").replace(/\\/g, "\\\\"))
  })

  it("uninstall 删除插件文件", () => {
    adapter.install()
    expect(fs.existsSync(adapter.pluginPath)).toBe(true)

    adapter.uninstall()

    expect(fs.existsSync(adapter.pluginPath)).toBe(false)
  })

  it("uninstall 在插件不存在时静默成功", () => {
    expect(() => adapter.uninstall()).not.toThrow()
  })
})