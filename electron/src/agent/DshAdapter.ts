import { spawn, spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

import type { AgentAdapter, HookInstallResult } from "./AgentAdapter"
import { buildDshPluginSource } from "./plugin-source"

const PLUGIN_NAME = "tomo-dsh"
const BUNDLE_ID = "tomo-bridge"
const PROFILES = ["web", "desktop"] as const
/** plugin add/remove 会走 pnpm，上游写锁等待上限 120s；留出余量后由后台任务自行超时 */
const COMMAND_TIMEOUT_MS = 300_000
/** 没有全局 dsh CLI 时给用户的手动命令：钉在已验证的 0.2 家族 */
const NPX_PACKAGE = "@deepseek-ai/dsh@0.2.0-rc.2"
const STATUS_FILE = "dsh-install-status.json"

interface CommandResult {
  code: number
  stdout: string
  stderr: string
}

/**
 * DeepSeek Harness（experimental）：bundle 插件，装在 `$DSH_HOME/profiles/<profile>`
 * （web 与 desktop 两个载体）。插件目录先暂存在 tomo 的 userData 下，再由
 * `dsh plugin --profile <p> add <目录>` 链接进 profile。
 *
 * `dsh plugin add/remove` 会调 pnpm，首次可能跑几十秒，而 `AgentAdapter.install()`
 * 是同步接口、激活还要求「装完才动指针」。因此这里**只做同步的暂存与检查**，CLI 放后台
 * 执行：失败写日志并落状态文件，下次激活/启动经 warnings 带出；不阻塞主进程。
 *
 * 版本闸门交给 bundle 的 `engines.dsh`：不在支持范围内的宿主会拒绝安装，错误原样回报。
 */
export class DshAdapter implements AgentAdapter {
  readonly id = "deepseek-harness" as const
  private userDataDir: string
  private running = false
  /** 后台安装/卸载任务；测试用它等待落盘结果 */
  protected background: Promise<void> | null = null

  constructor(userDataDir: string) {
    this.userDataDir = userDataDir
  }

  private get dshHome() {
    const override = process.env.DSH_HOME?.trim()
    return path.resolve(override || path.join(os.homedir(), ".dsh"))
  }

  get configDir() {
    return this.dshHome
  }

  /** 两个 profile 各自独立；UI「打开配置目录」固定选 web 侧 */
  get configFile() {
    return this.profilePackageJson("web")
  }

  /** DSH 官方用户级 skill 根：<DSH_HOME>/skills */
  get skillDir() {
    return path.join(this.dshHome, "skills")
  }

  private get stagedDir() {
    return path.join(this.userDataDir, "tomo", "dsh-plugin")
  }

  private profilePackageJson(profile: (typeof PROFILES)[number]) {
    return path.join(this.dshHome, "profiles", profile, "package.json")
  }

  install(): HookInstallResult {
    const warnings = this.consumeStatusWarnings()
    const hasCli = this.hasDshCommand()
    if (!fs.existsSync(this.dshHome) && !hasCli) {
      warnings.push(
        `未检测到 DeepSeek Harness（${this.dshHome} 不存在且找不到 dsh 命令），跳过插件安装`,
      )
      return { warnings }
    }

    const stagedChanged = this.writeStagedPlugin()

    if (!hasCli) {
      warnings.push(
        `未找到 dsh CLI；插件已暂存到 ${this.stagedDir}，请手动运行：${this.manualCommands("add").join("；")}`,
      )
      return { warnings }
    }

    const installedAll = PROFILES.every((profile) => this.profileHasPlugin(profile))
    if (!installedAll) {
      warnings.push(
        "DeepSeek Harness 插件正在后台安装（首次可能需要几十秒）；完成后重启 DSH 生效",
      )
    } else if (stagedChanged) {
      warnings.push("DeepSeek Harness 插件已更新，后台重新链接中；完成后重启 DSH 生效")
    }
    // 内容没变且两侧都已登记：启动/重复激活不必再跑 pnpm
    if ((!installedAll || stagedChanged) && !this.running) {
      this.startBackground(this.installProfiles())
    }
    return { warnings }
  }

  uninstall(): void {
    if (this.running) {
      console.warn("[tomo] DeepSeek Harness 插件正在后台安装，本次跳过卸载")
      return
    }
    const targets = PROFILES.filter((profile) => this.profileHasPlugin(profile))
    if (targets.length === 0) {
      fs.rmSync(this.stagedDir, { recursive: true, force: true })
      return
    }
    if (!this.hasDshCommand()) {
      console.warn(
        `[tomo] 未找到 dsh CLI，无法从 profile 移除 ${PLUGIN_NAME}；请手动运行：` +
          this.manualCommands("remove", targets).join("；"),
      )
      return
    }
    this.startBackground(this.removeProfiles(targets))
  }

  private startBackground(task: Promise<void>) {
    this.running = true
    this.background = task
      .catch((e) => {
        console.warn("[tomo] DeepSeek Harness 后台任务失败", e)
      })
      .finally(() => {
        this.running = false
      })
  }

  private async installProfiles() {
    const warnings: string[] = []
    let ok = 0
    for (const profile of PROFILES) {
      const result = await this.runPluginCommand(
        this.commandLine(["dsh", "plugin", "--profile", profile, "add", this.stagedDir]),
      )
      if (result.code === 0) {
        ok += 1
        continue
      }
      if (isCommandMissing(result)) {
        warnings.push(
          `未找到 dsh CLI；插件已暂存到 ${this.stagedDir}，请手动运行：${this.manualCommands("add").join("；")}`,
        )
        break
      }
      warnings.push(`DeepSeek Harness（${profile}）插件安装失败：${describeFailure(result)}`)
    }
    if (warnings.length === 0 && ok < PROFILES.length) {
      warnings.push("DeepSeek Harness 插件安装失败：web / desktop 均未成功")
    } else if (ok > 0 && ok < PROFILES.length) {
      warnings.push(
        `DeepSeek Harness 插件只在 ${ok}/${PROFILES.length} 个 profile 安装成功，稍后激活会重试`,
      )
    }
    this.recordStatus(warnings)
  }

  private async removeProfiles(targets: readonly (typeof PROFILES)[number][]) {
    const warnings: string[] = []
    let allRemoved = true
    for (const profile of targets) {
      const result = await this.runPluginCommand(
        this.commandLine(["dsh", "plugin", "--profile", profile, "remove", PLUGIN_NAME]),
      )
      if (result.code !== 0) {
        allRemoved = false
        warnings.push(
          `DeepSeek Harness（${profile}）插件移除失败：${describeFailure(result)}`,
        )
      }
    }
    if (allRemoved) {
      fs.rmSync(this.stagedDir, { recursive: true, force: true })
    }
    this.recordStatus(warnings)
  }

  /** 只在内容变化时写盘；返回是否有变化（决定要不要重跑 pnpm） */
  private writeStagedPlugin(): boolean {
    const files: Record<string, string> = {
      "package.json": JSON.stringify(this.buildPackageJson(), null, 2),
      "cordis.patch.yml": this.buildPatch(),
      "index.js": buildDshPluginSource(path.join(this.userDataDir, "runtime.json")),
    }
    fs.mkdirSync(this.stagedDir, { recursive: true })
    let changed = false
    for (const [name, content] of Object.entries(files)) {
      const file = path.join(this.stagedDir, name)
      let current: string | null = null
      try {
        current = fs.readFileSync(file, "utf8")
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e
      }
      if (current !== content) {
        fs.writeFileSync(file, content)
        changed = true
      }
    }
    return changed
  }

  private buildPackageJson() {
    return {
      name: PLUGIN_NAME,
      version: "1.0.0",
      private: true,
      type: "module",
      main: "./index.js",
      files: ["index.js", "cordis.patch.yml"],
      // 官方版本闸门：预发布版本必须与同 tuple 的 comparator 配对，不能写成一条跨 minor 的范围
      engines: { dsh: ">=0.2.0-rc.2 <0.3.0-0 || >=0.1.0-rc.6 <0.2.0-0" },
      dsh: { bundle: { patch: "./cordis.patch.yml" } },
    }
  }

  private buildPatch() {
    return `- insert:\n    - id: ${BUNDLE_ID}\n      name: ${PLUGIN_NAME}\n      config: {}\n`
  }

  /** profile 里是否登记了 tomo 插件；profile 不存在 = 没装，读不懂 = 可能有，交给 CLI 处理 */
  private profileHasPlugin(profile: (typeof PROFILES)[number]): boolean {
    let raw: string
    try {
      raw = fs.readFileSync(this.profilePackageJson(profile), "utf8")
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return false
      return true
    }
    try {
      const doc = JSON.parse(raw) as {
        dependencies?: Record<string, unknown>
        dsh?: { profile?: { bundles?: unknown } }
      }
      const dependency = !!doc.dependencies && Object.hasOwn(doc.dependencies, PLUGIN_NAME)
      const bundles = doc.dsh?.profile?.bundles
      return dependency || (Array.isArray(bundles) && bundles.includes(PLUGIN_NAME))
    } catch {
      // 读不懂的 profile 清单：按「可能有」处理，让 CLI remove 去落结论
      return true
    }
  }

  /** 走 shell 是为了在 Windows 上能执行 npm 的 dsh.cmd；参数全部按平台转义 */
  private commandLine(argv: readonly string[]): string {
    if (process.platform === "win32") {
      return argv
        .map((arg) => (/[\s"&<>|^]/.test(arg) ? `"${arg.replace(/"/g, '""')}"` : arg))
        .join(" ")
    }
    return argv.map((arg) => `'${arg.replace(/'/g, `'\\''`)}'`).join(" ")
  }

  protected hasDshCommand(): boolean {
    const probe = spawnSync(process.platform === "win32" ? "where" : "which", ["dsh"], {
      encoding: "utf8",
      timeout: 1500,
      windowsHide: true,
    })
    return !probe.error && probe.status === 0 && String(probe.stdout ?? "").trim().length > 0
  }

  /** 后台执行一条 CLI 命令；spawn 不接受同步等待，绝不阻塞主进程 */
  protected runPluginCommand(commandLine: string): Promise<CommandResult> {
    return new Promise((resolve) => {
      let settled = false
      let stdout = ""
      let stderr = ""
      const finish = (result: CommandResult) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve({ ...result, stdout, stderr })
      }
      const child = spawn(commandLine, {
        shell: true,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, DSH_HOME: this.dshHome },
      })
      const timer = setTimeout(() => {
        try {
          child.kill()
        } catch (e) {
          console.warn("[tomo] 终止 DeepSeek Harness 后台命令失败", e)
        }
        finish({ code: 124, stdout: "", stderr: "命令超时" })
      }, COMMAND_TIMEOUT_MS)
      child.stdout?.on("data", (chunk) => (stdout += chunk))
      child.stderr?.on("data", (chunk) => (stderr += chunk))
      child.on("error", (e) =>
        finish({ code: 127, stdout: "", stderr: e.message }),
      )
      child.on("close", (code) => finish({ code: code ?? 1, stdout: "", stderr: "" }))
    })
  }

  private manualCommands(
    verb: "add" | "remove",
    profiles: readonly (typeof PROFILES)[number][] = PROFILES,
  ): string[] {
    return profiles.map((profile) => {
      const argv = ["npx", NPX_PACKAGE, "plugin", "--profile", profile, verb]
      argv.push(verb === "add" ? this.stagedDir : PLUGIN_NAME)
      if (process.platform === "win32") {
        return `$env:DSH_HOME=${psQuote(this.dshHome)}; ${argv
          .map((arg, index) => (index === 0 ? arg : psArg(arg)))
          .join(" ")}`
      }
      return `DSH_HOME=${this.commandLine([this.dshHome])} ${this.commandLine(argv)}`
    })
  }

  private recordStatus(warnings: string[]) {
    if (warnings.length === 0) {
      fs.rmSync(this.statusFile, { force: true })
      return
    }
    fs.mkdirSync(path.dirname(this.statusFile), { recursive: true })
    fs.writeFileSync(
      this.statusFile,
      JSON.stringify({ at: new Date().toISOString(), warnings }, null, 2),
    )
    for (const warning of warnings) {
      console.warn(`[tomo] DeepSeek Harness：${warning}`)
    }
  }

  private get statusFile() {
    return path.join(this.userDataDir, "tomo", STATUS_FILE)
  }

  private consumeStatusWarnings(): string[] {
    let raw: string
    try {
      raw = fs.readFileSync(this.statusFile, "utf8")
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return []
      throw e
    }
    fs.rmSync(this.statusFile, { force: true })
    try {
      const parsed = JSON.parse(raw) as { warnings?: unknown }
      return Array.isArray(parsed.warnings)
        ? parsed.warnings.filter((w): w is string => typeof w === "string")
        : []
    } catch (e) {
      return [`读取 DeepSeek Harness 安装状态失败：${e instanceof Error ? e.message : String(e)}`]
    }
  }
}

function isCommandMissing(result: CommandResult): boolean {
  return /not recognized|not found|不是内部或外部命令|无法将|command not found/i.test(
    result.stderr,
  )
}

function describeFailure(result: CommandResult): string {
  const detail = result.stderr.trim().split(/\r?\n/)[0] || result.stdout.trim().split(/\r?\n/)[0]
  return detail || `退出码 ${result.code}`
}

function psQuote(value: string): string {
  return `'${value.replace(/'/g, "''")}'`
}

/** 只给需要转义的 token 加引号，命令保持可读 */
function psArg(value: string): string {
  return /[\s"'`$&|<>;]/.test(value) || value.startsWith("@") ? psQuote(value) : value
}
