import { spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

import { HOOK_EVENTS } from "../../../src/shared/events"
import type { AgentAdapter, HookInstallResult } from "./AgentAdapter"
import {
  assertPluginDirOwned,
  buildMinimaxHookSource,
  removeTomoDir,
  writeTomoMarker,
} from "./plugin-source"

const PLUGIN_NAME = "tomo-state"
/** 官方 v0.4 规范：脚本路径必须用宿主展开的 ${PLUGIN_ROOT}，不能写绝对路径 */
const SCRIPT_ARG = "${PLUGIN_ROOT}/io.minimax.mcode/hooks/scripts/tomo-hook.mjs"
const HOOK_TIMEOUT_SECONDS = 5

/**
 * MiniMax Code：本地插件目录 `<dataDir>/plugins/tomo-state/`（mcode 0.4.0+ 的
 * Claude Code 兼容布局）。hooks 内联在 `.claude-plugin/plugin.json`，命令走 exec 形式
 * （`command` + `args`，不经 shell，Windows 路径不加引号也安全），脚本只回 `{}` 并旁路投递。
 *
 * 数据目录按 MiniMax 自己的优先级解析：MINIMAX_DATA_DIR → MAVIS_DATA_DIR → ~/.minimax。
 * 目录不存在视为未安装：跳过并回报警告，不凭空创建。装上之后还要在 MiniMax 里启用——
 * 检测到 mcode CLI 就自动执行 `mcode plugin enable tomo-state@local`，否则给出手动指引。
 */
export class MinimaxAdapter implements AgentAdapter {
  readonly id = "minimax" as const
  private userDataDir: string

  constructor(userDataDir: string) {
    this.userDataDir = userDataDir
  }

  private get dataDir() {
    for (const key of ["MINIMAX_DATA_DIR", "MAVIS_DATA_DIR"]) {
      const value = process.env[key]?.trim()
      if (value) return value
    }
    return path.join(os.homedir(), ".minimax")
  }

  get configDir() {
    return this.dataDir
  }

  private get pluginDir() {
    return path.join(this.dataDir, "plugins", PLUGIN_NAME)
  }

  get configFile() {
    return path.join(this.pluginDir, ".claude-plugin", "plugin.json")
  }

  private get scriptPath() {
    return path.join(
      this.pluginDir,
      "io.minimax.mcode",
      "hooks",
      "scripts",
      "tomo-hook.mjs",
    )
  }

  get skillDir() {
    return path.join(this.dataDir, "skills")
  }

  install(): HookInstallResult {
    if (!fs.existsSync(this.dataDir)) {
      return { warnings: [`未检测到 MiniMax Code（${this.dataDir} 不存在），跳过插件安装`] }
    }
    assertPluginDirOwned(this.pluginDir, this.id, "MiniMax 插件")
    fs.mkdirSync(path.dirname(this.configFile), { recursive: true })
    fs.mkdirSync(path.dirname(this.scriptPath), { recursive: true })
    // 先落归属标记：后续任何一步失败，目录仍能被下一次 install 认领（不会把自己锁在门外）
    writeTomoMarker(this.pluginDir, this.id)
    fs.writeFileSync(this.configFile, JSON.stringify(this.buildManifest(), null, 2))
    fs.writeFileSync(
      this.scriptPath,
      buildMinimaxHookSource(path.join(this.userDataDir, "runtime.json")),
    )
    return { warnings: this.enablePlugin() }
  }

  uninstall(): void {
    removeTomoDir(this.pluginDir, this.id, "MiniMax 插件")
  }

  private buildManifest() {
    const handler = {
      type: "command",
      command: "node",
      args: [SCRIPT_ARG],
      // v0.4 规范里 timeout 单位是秒
      timeout: HOOK_TIMEOUT_SECONDS,
    }
    const hooks: Record<string, unknown> = {}
    for (const event of HOOK_EVENTS.minimax) {
      hooks[event] = [{ matcher: "*", hooks: [handler] }]
    }
    return {
      name: PLUGIN_NAME,
      version: "1.0.0",
      description: "把 MiniMax Code 的生命周期事件转发给 tomo 桌宠",
      hooks,
    }
  }

  /** 启用失败不算安装失败：文件已经写好，只把「去面板启用」的指引回给 UI */
  protected enablePlugin(): string[] {
    const selector = `${PLUGIN_NAME}@local`
    const result = spawnSync("mcode", ["plugin", "enable", selector], {
      encoding: "utf8",
      timeout: 3000,
      windowsHide: true,
      shell: process.platform === "win32",
    })
    if (!result.error && result.status === 0) return []
    const detail = String(result.stderr || result.stdout || "")
      .trim()
      .split(/\r?\n/)[0]
    const notFound =
      (result.error as NodeJS.ErrnoException | undefined)?.code === "ENOENT" ||
      /not recognized|not found|不是内部或外部命令|无法将/i.test(detail)
    if (notFound) {
      return [
        `未找到 mcode CLI，请在 MiniMax Code 插件面板启用 ${PLUGIN_NAME}（或运行 mcode plugin enable ${selector}）`,
      ]
    }
    return [
      `启用 ${PLUGIN_NAME} 失败${detail ? `：${detail}` : ""}，请在插件面板手动启用`,
    ]
  }
}
