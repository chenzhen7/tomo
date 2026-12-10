import fs from "node:fs"
import os from "node:os"
import path from "node:path"

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { DshAdapter } from "./DshAdapter"

/** 后台 CLI 换成可控结果；hasDshCommand 默认指向成功路径 */
class TestAdapter extends DshAdapter {
  cli = true
  calls: string[] = []
  results: Array<{ code: number; stdout: string; stderr: string }> = []

  protected override hasDshCommand(): boolean {
    return this.cli
  }

  protected override runPluginCommand(commandLine: string) {
    this.calls.push(commandLine)
    return Promise.resolve(
      this.results.shift() ?? { code: 0, stdout: "", stderr: "" },
    )
  }

  async wait() {
    await this.background
  }
}

let tmpRoot: string
let dshHome: string
let userData: string
let adapter: TestAdapter

beforeEach(() => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "tomo-dsh-"))
  dshHome = path.join(tmpRoot, ".dsh")
  userData = path.join(tmpRoot, "userData")
  vi.stubEnv("DSH_HOME", dshHome)
  adapter = new TestAdapter(userData)
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  fs.rmSync(tmpRoot, { recursive: true, force: true })
})

function readStagedFile(name: string): string {
  return fs.readFileSync(path.join(userData, "tomo", "dsh-plugin", name), "utf8")
}

/** POSIX 上 commandLine 会给每个参数加单引号，断言前去掉才能跨平台比较 */
function unquote(line: string): string {
  return line.replace(/'/g, "")
}

function writeProfile(profile: string, doc: unknown) {
  const file = path.join(dshHome, "profiles", profile, "package.json")
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(doc))
}

describe("DshAdapter", () => {
  it("配置路径与 skillDir", () => {
    expect(adapter.configDir).toBe(dshHome)
    expect(adapter.configFile).toBe(
      path.join(dshHome, "profiles", "web", "package.json"),
    )
    expect(adapter.skillDir).toBe(path.join(dshHome, "skills"))
  })

  it("宿主与 CLI 都不存在时跳过安装并回报警告", () => {
    adapter.cli = false

    const result = adapter.install()

    expect(result?.warnings?.join("")).toContain("未检测到 DeepSeek Harness")
    expect(fs.existsSync(path.join(userData, "tomo", "dsh-plugin"))).toBe(false)
  })

  it("没有 dsh CLI 时只暂存插件并给出手动 npx 命令", () => {
    fs.mkdirSync(dshHome, { recursive: true })
    adapter.cli = false

    const result = adapter.install()

    const text = unquote(result?.warnings?.join("\n") ?? "")
    expect(text).toContain("未找到 dsh CLI")
    expect(text).toContain("plugin --profile web add")
    expect(text).toContain("plugin --profile desktop add")
    expect(adapter.calls).toHaveLength(0)

    const pkg = JSON.parse(readStagedFile("package.json"))
    expect(pkg.name).toBe("tomo-dsh")
    expect(pkg.engines.dsh).toContain(">=0.2.0-rc.2 <0.3.0-0")
    expect(pkg.dsh.bundle.patch).toBe("./cordis.patch.yml")

    const patch = readStagedFile("cordis.patch.yml")
    expect(patch).toContain("id: tomo-bridge")
    expect(patch).toContain("name: tomo-dsh")

    const src = readStagedFile("index.js")
    expect(src).toContain('const AGENT = "deepseek-harness"')
    expect(src).toContain("export function apply(ctx)")
    expect(src).toContain("session/created")
    expect(src).toContain("approval/request")
  })

  it("有 CLI 时后台按 web → desktop 顺序安装，不阻塞 install 返回", async () => {
    fs.mkdirSync(dshHome, { recursive: true })

    const result = adapter.install()

    expect(result?.warnings?.join("")).toContain("正在后台安装")
    await adapter.wait()

    expect(adapter.calls).toHaveLength(2)
    expect(unquote(adapter.calls[0])).toContain("--profile web add")
    expect(unquote(adapter.calls[1])).toContain("--profile desktop add")
    expect(fs.existsSync(path.join(userData, "tomo", "dsh-install-status.json"))).toBe(false)
  })

  it("内容未变且两侧都已登记时不再重跑 pnpm", async () => {
    fs.mkdirSync(dshHome, { recursive: true })
    adapter.install()
    await adapter.wait()
    writeProfile("web", { dependencies: { "tomo-dsh": "file:staged" } })
    writeProfile("desktop", { dependencies: { "tomo-dsh": "file:staged" } })
    adapter.calls = []

    const result = adapter.install()

    expect(result?.warnings).toEqual([])
    expect(adapter.calls).toHaveLength(0)
  })

  it("单侧失败：结果落状态文件，下次 install 经 warnings 带出", async () => {
    fs.mkdirSync(dshHome, { recursive: true })
    adapter.results = [
      { code: 0, stdout: "", stderr: "" },
      { code: 1, stdout: "", stderr: "desktop app is running" },
    ]

    adapter.install()
    await adapter.wait()

    const status = JSON.parse(
      fs.readFileSync(
        path.join(userData, "tomo", "dsh-install-status.json"),
        "utf8",
      ),
    )
    expect(status.warnings.join("\n")).toContain("desktop app is running")

    adapter.results = [
      { code: 0, stdout: "", stderr: "" },
      { code: 0, stdout: "", stderr: "" },
    ]
    const warnings = adapter.install()?.warnings ?? []
    await adapter.wait()

    expect(warnings.join("\n")).toContain("desktop app is running")
    expect(fs.existsSync(path.join(userData, "tomo", "dsh-install-status.json"))).toBe(false)
  })

  it("uninstall 只移除登记了 tomo-dsh 的 profile，成功后删除暂存目录", async () => {
    fs.mkdirSync(dshHome, { recursive: true })
    adapter.install()
    await adapter.wait()
    writeProfile("web", { dependencies: { "tomo-dsh": "file:staged" } })
    writeProfile("desktop", { dsh: { profile: { bundles: ["tomo-dsh"] } } })
    adapter.calls = []

    adapter.uninstall()
    await adapter.wait()

    expect(adapter.calls).toHaveLength(2)
    expect(unquote(adapter.calls[0])).toContain("--profile web remove tomo-dsh")
    expect(unquote(adapter.calls[1])).toContain("--profile desktop remove tomo-dsh")
    expect(fs.existsSync(path.join(userData, "tomo", "dsh-plugin"))).toBe(false)
  })

  it("没有 CLI 时 uninstall 不删暂存目录，并给出手动 remove 命令", () => {
    fs.mkdirSync(dshHome, { recursive: true })
    adapter.cli = false
    adapter.install()
    writeProfile("web", { dependencies: { "tomo-dsh": "file:staged" } })
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})

    adapter.uninstall()

    expect(fs.existsSync(path.join(userData, "tomo", "dsh-plugin"))).toBe(true)
    expect(unquote(warn.mock.calls.join("\n"))).toContain(
      "plugin --profile web remove tomo-dsh",
    )
  })
})
