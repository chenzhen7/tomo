import fs from "node:fs"
import os from "node:os"
import path from "node:path"

import { HOOK_EVENTS } from "../../../src/shared/events"
import type { AgentId } from "../../../src/shared/types"
import type { AgentAdapter } from "./AgentAdapter"
import { buildForwarderSource } from "./forwarder"
import { readJsonObject, writeJsonObject } from "./json-config"

type Handler = { type?: string; command?: string; timeout?: number }
type MatcherGroup = { matcher?: string; hooks?: Handler[] }

const TOMO_HOOK = "tomo"
const MARKER = "tomo-forwarder"
/** 工具事件在 Antigravity 里要包一层 matcher 组，其余事件直接挂 handler 数组 */
const TOOL_EVENTS = new Set(["PreToolUse", "PostToolUse"])

function isObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v)
}

function isTomoHandler(v: unknown): boolean {
  return isObject(v) && typeof v.command === "string" && v.command.includes(MARKER)
}

/**
 * Google Antigravity（App / CLI / IDE 共用同一份全局 hooks.json）。
 *
 * 与其它 Agent 的两点结构差异：
 * - 顶层是「hook 名字 → 定义」，不是 `{ hooks: {...} }`；tomo 占用 `tomo` 这个定义。
 * - 工具事件（PreToolUse/PostToolUse）的 handler 包在 `{ matcher, hooks[] }` 里，
 *   其余事件直接是 handler 数组。
 *
 * 载荷里没有事件名字段，所以命令必须把原生事件名作为 argv[3] 传给转发器。
 */
export class AntigravityAdapter implements AgentAdapter {
  readonly id: AgentId = "antigravity"
  private readonly userDataDir: string

  constructor(userDataDir: string) {
    this.userDataDir = userDataDir
  }

  get configDir() {
    return path.join(os.homedir(), ".gemini", "config")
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

  private handlerFor(native: string): Handler {
    return {
      type: "command",
      command: `node "${this.forwarderPath}" ${this.id} ${native}`,
      // Antigravity 的 timeout 单位是秒（默认 30）
      timeout: 2,
    }
  }

  install(): void {
    fs.mkdirSync(this.forwarderDir, { recursive: true })
    fs.writeFileSync(this.forwarderPath, buildForwarderSource())
    fs.rmSync(path.join(this.forwarderDir, "spool.jsonl"), { force: true })

    const config = readJsonObject(this.configFile)
    this.strip(config)

    const definition: Record<string, unknown> = { enabled: true }
    for (const event of HOOK_EVENTS.antigravity) {
      const handler = this.handlerFor(event)
      definition[event] = TOOL_EVENTS.has(event)
        ? [{ matcher: "", hooks: [handler] }]
        : [handler]
    }
    config[TOMO_HOOK] = definition
    writeJsonObject(this.configFile, config)
  }

  uninstall(): void {
    const config = readJsonObject(this.configFile)
    if (this.strip(config)) writeJsonObject(this.configFile, config)
    // 转发器是各 Agent 共用的单文件，卸载单个 Agent 不删除它
  }

  /** 删除 tomo 拥有的定义，并清掉其它定义里被复制过去的 tomo handler；返回是否有改动 */
  private strip(config: Record<string, unknown>): boolean {
    let changed = false
    if (TOMO_HOOK in config) {
      delete config[TOMO_HOOK]
      changed = true
    }
    for (const definition of Object.values(config)) {
      if (!isObject(definition)) continue
      for (const [event, entries] of Object.entries(definition)) {
        if (event === "enabled" || !Array.isArray(entries)) continue
        const kept = entries
          .map((entry) => {
            if (!isObject(entry)) return entry
            if (Array.isArray(entry.hooks)) {
              const hooks = entry.hooks.filter((h) => !isTomoHandler(h))
              if (hooks.length !== entry.hooks.length) changed = true
              return { ...(entry as MatcherGroup), hooks }
            }
            if (isTomoHandler(entry)) {
              changed = true
              return null
            }
            return entry
          })
          .filter((entry) => entry !== null)
          // 剥空之后的 matcher 组一并丢弃
          .filter(
            (entry) =>
              !(isObject(entry) && Array.isArray(entry.hooks) && entry.hooks.length === 0),
          )
        if (kept.length !== entries.length) changed = true
        if (kept.length === 0) {
          delete definition[event]
          changed = true
        } else {
          definition[event] = kept
        }
      }
    }
    return changed
  }
}
