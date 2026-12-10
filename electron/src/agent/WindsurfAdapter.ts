import fs from "node:fs"
import os from "node:os"
import path from "node:path"

import { HOOK_EVENTS } from "../../../src/shared/events"
import type { AgentId } from "../../../src/shared/types"
import type { AgentAdapter } from "./AgentAdapter"
import { buildForwarderSource } from "./forwarder"
import { readJsonObject, writeJsonObject } from "./json-config"

type WindsurfEntry = {
  command?: string
  /** Windows 专用；省略时 Windsurf 用 powershell -Command 执行 command */
  powershell?: string
  show_output?: boolean
  working_directory?: string
}

const MARKER = "tomo-forwarder"

function isObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v)
}

function isTomoEntry(v: unknown): boolean {
  if (!isObject(v)) return false
  return (
    (typeof v.command === "string" && v.command.includes(MARKER)) ||
    (typeof v.powershell === "string" && v.powershell.includes(MARKER))
  )
}

/**
 * Windsurf 经典 Cascade hooks（~/.codeium/windsurf/hooks.json）。
 *
 * 注意：2026-11 起官方英文文档已跳转 Devin Local（新形态是 .devin/hooks.v1.json），
 * 本适配器只覆盖仍在使用 Cascade 的 Windsurf IDE / JetBrains 插件用户。
 *
 * 结构是扁平的 `{ hooks: { event: [ {command, show_output, ...} ] } }`：
 * 没有 matcher、没有 timeout，pre-hook 用退出码 2 阻断（转发器恒退出 0）。
 */
export class WindsurfAdapter implements AgentAdapter {
  readonly id: AgentId = "windsurf"
  private readonly userDataDir: string

  constructor(userDataDir: string) {
    this.userDataDir = userDataDir
  }

  get configDir() {
    return path.join(os.homedir(), ".codeium", "windsurf")
  }

  get configFile() {
    return path.join(this.configDir, "hooks.json")
  }

  get skillDir() {
    return path.join(this.configDir, "skills")
  }

  private get forwarderDir() {
    return path.join(this.userDataDir, "tomo")
  }

  private get forwarderPath() {
    return path.join(this.forwarderDir, "tomo-forwarder.cjs")
  }

  private commandFor(native: string) {
    return `node "${this.forwarderPath}" ${this.id} ${native}`
  }

  install(): void {
    fs.mkdirSync(this.forwarderDir, { recursive: true })
    fs.writeFileSync(this.forwarderPath, buildForwarderSource())
    fs.rmSync(path.join(this.forwarderDir, "spool.jsonl"), { force: true })

    const config = readJsonObject(this.configFile)
    const hooks = this.hooksOf(config)
    this.strip(hooks)
    for (const event of HOOK_EVENTS.windsurf) {
      const entries = (hooks[event] ??= [])
      if (!Array.isArray(entries)) {
        throw new Error(`无法解析 ${this.configFile}：hooks.${event} 不是数组`)
      }
      entries.push({ command: this.commandFor(event), show_output: false })
    }
    config.hooks = hooks
    writeJsonObject(this.configFile, config)
  }

  uninstall(): void {
    const config = readJsonObject(this.configFile)
    const hooks = this.hooksOf(config)
    if (this.strip(hooks)) {
      config.hooks = hooks
      writeJsonObject(this.configFile, config)
    }
    // 转发器是各 Agent 共用的单文件，卸载单个 Agent 不删除它
  }

  private hooksOf(config: Record<string, unknown>): Record<string, WindsurfEntry[]> {
    const value = config.hooks
    if (value === undefined) return {}
    if (!isObject(value)) {
      throw new Error(`无法解析 ${this.configFile}：hooks 不是对象`)
    }
    return value as Record<string, WindsurfEntry[]>
  }

  /** 移除 tomo 注入的条目；返回是否有改动 */
  private strip(hooks: Record<string, WindsurfEntry[]>): boolean {
    let changed = false
    for (const event of Object.keys(hooks)) {
      const entries = hooks[event]
      if (!Array.isArray(entries)) {
        throw new Error(`无法解析 ${this.configFile}：hooks.${event} 不是数组`)
      }
      const kept = entries.filter((entry) => !isTomoEntry(entry))
      if (kept.length !== entries.length) changed = true
      if (kept.length === 0) {
        delete hooks[event]
        changed = true
      } else {
        hooks[event] = kept
      }
    }
    return changed
  }
}
