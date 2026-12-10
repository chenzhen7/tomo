import fs from "node:fs"
import os from "node:os"
import path from "node:path"

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { HOOK_EVENTS } from "../../../src/shared/events"
import { MinimaxAdapter } from "./MinimaxAdapter"

/** 自动 enable 会真的拉起 mcode；测试把它换成可控的返回值 */
class TestAdapter extends MinimaxAdapter {
  enableResult: string[] = []
  enableCalls = 0

  protected override enablePlugin(): string[] {
    this.enableCalls += 1
    return this.enableResult
  }
}

let tmpRoot: string
let dataDir: string
let adapter: TestAdapter
let pluginDir: string

beforeEach(() => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "tomo-minimax-"))
  dataDir = path.join(tmpRoot, ".minimax")
  pluginDir = path.join(dataDir, "plugins", "tomo-state")
  vi.stubEnv("MINIMAX_DATA_DIR", dataDir)
  vi.stubEnv("MAVIS_DATA_DIR", "")
  adapter = new TestAdapter(path.join(tmpRoot, "userData"))
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  fs.rmSync(tmpRoot, { recursive: true, force: true })
})

function readManifest() {
  return JSON.parse(fs.readFileSync(adapter.configFile, "utf8"))
}

describe("MinimaxAdapter", () => {
  it("数据目录按 MINIMAX_DATA_DIR 解析；配置路径与 skillDir", () => {
    expect(adapter.configDir).toBe(dataDir)
    expect(adapter.configFile).toBe(
      path.join(pluginDir, ".claude-plugin", "plugin.json"),
    )
    expect(adapter.skillDir).toBe(path.join(dataDir, "skills"))
  })

  it("MINIMAX_DATA_DIR 缺失时回退 MAVIS_DATA_DIR", () => {
    vi.stubEnv("MINIMAX_DATA_DIR", "")
    vi.stubEnv("MAVIS_DATA_DIR", path.join(tmpRoot, "mavis"))

    expect(adapter.configDir).toBe(path.join(tmpRoot, "mavis"))
  })

  it("宿主不存在时跳过安装并回报警告，不凭空创建数据目录", () => {
    const result = adapter.install()

    expect(result?.warnings?.[0]).toContain("未检测到 MiniMax Code")
    expect(fs.existsSync(dataDir)).toBe(false)
    expect(adapter.enableCalls).toBe(0)
  })

  it("install 写内联 hooks 清单、hook 脚本与归属标记", () => {
    fs.mkdirSync(dataDir, { recursive: true })

    adapter.install()

    const manifest = readManifest()
    expect(manifest.name).toBe("tomo-state")
    expect(Object.keys(manifest.hooks).sort()).toEqual(
      [...HOOK_EVENTS.minimax].sort(),
    )
    expect(manifest.hooks.SessionStart).toEqual([
      {
        matcher: "*",
        hooks: [
          {
            type: "command",
            command: "node",
            args: ["${PLUGIN_ROOT}/io.minimax.mcode/hooks/scripts/tomo-hook.mjs"],
            timeout: 5,
          },
        ],
      },
    ])

    const scriptPath = path.join(
      pluginDir,
      "io.minimax.mcode",
      "hooks",
      "scripts",
      "tomo-hook.mjs",
    )
    const script = fs.readFileSync(scriptPath, "utf8")
    expect(script).toContain('const AGENT = "minimax"')
    expect(script).toContain("raw.hook_event_name")

    const marker = JSON.parse(
      fs.readFileSync(path.join(pluginDir, ".tomo-managed.json"), "utf8"),
    )
    expect(marker).toMatchObject({
      app: "tomo",
      integration: "minimax",
      managed: true,
    })
  })

  it("重复 install 幂等，且每次都会尝试 enable（插件可能被用户禁用）", () => {
    fs.mkdirSync(dataDir, { recursive: true })
    adapter.install()
    const first = fs.readFileSync(adapter.configFile, "utf8")

    adapter.install()

    expect(fs.readFileSync(adapter.configFile, "utf8")).toBe(first)
    expect(adapter.enableCalls).toBe(2)
  })

  it("enable 失败只回报警告，不影响已写入的插件文件", () => {
    fs.mkdirSync(dataDir, { recursive: true })
    adapter.enableResult = ["未找到 mcode CLI"]

    const result = adapter.install()

    expect(result?.warnings).toEqual(["未找到 mcode CLI"])
    expect(fs.existsSync(adapter.configFile)).toBe(true)
  })

  it("同名目录但没有 tomo 标记时抛错，不覆盖用户插件", () => {
    fs.mkdirSync(pluginDir, { recursive: true })
    fs.writeFileSync(path.join(pluginDir, "keep.txt"), "mine")

    expect(() => adapter.install()).toThrow(/不是 tomo 管理的 MiniMax 插件/)
    expect(fs.existsSync(path.join(pluginDir, "keep.txt"))).toBe(true)
  })

  it("uninstall 删除带标记的插件目录", () => {
    fs.mkdirSync(dataDir, { recursive: true })
    adapter.install()

    adapter.uninstall()

    expect(fs.existsSync(pluginDir)).toBe(false)
  })

  it("uninstall 不删除别人的同名目录，只告警", () => {
    fs.mkdirSync(pluginDir, { recursive: true })
    fs.writeFileSync(path.join(pluginDir, "keep.txt"), "mine")
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})

    adapter.uninstall()

    expect(fs.existsSync(path.join(pluginDir, "keep.txt"))).toBe(true)
    expect(warn).toHaveBeenCalled()
  })
})
