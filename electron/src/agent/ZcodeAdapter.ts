import fs from "node:fs"
import os from "node:os"
import path from "node:path"

import { HOOK_EVENTS } from "../../../src/shared/events"
import type { AgentAdapter, HookInstallResult } from "./AgentAdapter"
import { buildForwarderSource } from "./forwarder"
import { readJsonObject, writeJsonObject } from "./json-config"

const MARKER = "tomo-forwarder"
/** 单个 hook 进程的上限：node 冷启动 + 转发器的 2s HTTP 上限，8s 留足余量 */
const HOOK_TIMEOUT_MS = 8000

/**
 * ZCode：config 文件 hooks 写 ~/.zcode/cli/config.json 的 `hooks.events.<Event>`，
 * 与 Claude / Qwen 的 `hooks.<Event>` 不同构（这是两种不同的载体，别混）。
 *
 * 三条官方语义：
 * - `hooks.enabled` 默认 false，不写就不加载；缺失时补 true，用户显式 false 则保留
 *   （它是全局开关，改它会连带启用用户自己的其它 hook）；
 * - `type: "process"` 不经 shell，command / args 分开写，Windows 路径更稳；
 * - 缺省 matcher 即匹配全部工具，state-only 事件不需要 matcher。
 */
export class ZcodeAdapter implements AgentAdapter {
  readonly id = "zcode" as const
  private userDataDir: string

  constructor(userDataDir: string) {
    this.userDataDir = userDataDir
  }

  get configDir() {
    return path.join(os.homedir(), ".zcode")
  }

  get configFile() {
    return path.join(this.configDir, "cli", "config.json")
  }

  get skillDir() {
    return path.join(this.configDir, "skills")
  }

  private get forwarderPath() {
    return path.join(this.userDataDir, "tomo", "tomo-forwarder.cjs")
  }

  install(): HookInstallResult {
    if (!fs.existsSync(this.configDir)) {
      return { warnings: [`未检测到 ZCode（${this.configDir} 不存在），跳过 hook 安装`] }
    }
    fs.mkdirSync(path.dirname(this.forwarderPath), { recursive: true })
    fs.writeFileSync(this.forwarderPath, buildForwarderSource())

    const doc = readJsonObject(this.configFile)
    const hooks = this.readHooks(doc)
    const explicitlyDisabled = hooks.enabled === false
    if (hooks.enabled === undefined) hooks.enabled = true
    const events = this.readEvents(hooks)
    for (const event of HOOK_EVENTS["zcode"]) {
      const entries = this.foreignEntries(events[event])
      entries.push(this.entryFor(event, explicitlyDisabled))
      events[event] = entries
    }
    hooks.events = events
    doc.hooks = hooks
    writeJsonObject(this.configFile, doc)

    return explicitlyDisabled
      ? {
          warnings: [
            "ZCode 的 hooks.enabled 已显式设为 false，tomo 保留该设置；config 文件里的 hook 不会执行",
          ],
        }
      : {}
  }

  uninstall(): void {
    if (!fs.existsSync(this.configFile)) return
    const doc = readJsonObject(this.configFile)
    const hooks = this.readHooks(doc)
    const events = this.readEvents(hooks)

    let changed = false
    for (const [event, entries] of Object.entries(events)) {
      const kept = this.foreignEntries(entries)
      if (kept.length === entries.length) continue
      changed = true
      if (kept.length > 0) events[event] = kept
      else delete events[event]
    }
    if (!changed) return

    if (Object.keys(events).length === 0) {
      delete hooks.events
      // enabled 只在「没有别的 config hooks 可启用」时才移除；用户显式 false 永远保留
      if (hooks.enabled !== false) delete hooks.enabled
      if (Object.keys(hooks).length === 0) delete doc.hooks
      else doc.hooks = hooks
    } else {
      hooks.events = events
      doc.hooks = hooks
    }
    writeJsonObject(this.configFile, doc)
  }

  /** hooks 必须是对象；enabled 必须是布尔——类型不符直接抛错，不擅自改写用户开关 */
  private readHooks(doc: Record<string, unknown>): Record<string, unknown> {
    const value = doc.hooks
    if (value === undefined) return {}
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new Error(`无法解析 ${this.configFile}：hooks 不是对象`)
    }
    const hooks = value as Record<string, unknown>
    if (hooks.enabled !== undefined && typeof hooks.enabled !== "boolean") {
      throw new Error(`无法解析 ${this.configFile}：hooks.enabled 不是布尔值`)
    }
    if (
      hooks.events !== undefined &&
      (!hooks.events || typeof hooks.events !== "object" || Array.isArray(hooks.events))
    ) {
      throw new Error(`无法解析 ${this.configFile}：hooks.events 不是对象`)
    }
    return hooks
  }

  private readEvents(hooks: Record<string, unknown>): Record<string, unknown[]> {
    if (hooks.events === undefined) return {}
    const events = hooks.events as Record<string, unknown>
    for (const [event, entries] of Object.entries(events)) {
      if (!Array.isArray(entries)) {
        throw new Error(`无法解析 ${this.configFile}：hooks.events.${event} 不是数组`)
      }
    }
    return events as Record<string, unknown[]>
  }

  /** 用户条目原样保留；同一条目里混着 tomo hook 时只摘掉自己那条 */
  private foreignEntries(entries: unknown[] | undefined): unknown[] {
    if (!Array.isArray(entries)) return []
    const kept: unknown[] = []
    for (const entry of entries) {
      if (!entry || typeof entry !== "object") {
        kept.push(entry)
        continue
      }
      const hooks = (entry as { hooks?: unknown }).hooks
      if (!Array.isArray(hooks)) {
        kept.push(entry)
        continue
      }
      const rest = hooks.filter((hook) => !this.isTomoHook(hook))
      if (rest.length === hooks.length) kept.push(entry)
      else if (rest.length > 0) kept.push({ ...entry, hooks: rest })
    }
    return kept
  }

  private isTomoHook(hook: unknown): boolean {
    if (!hook || typeof hook !== "object") return false
    const { command, args } = hook as { command?: unknown; args?: unknown }
    if (typeof command === "string" && command.includes(MARKER)) return true
    return Array.isArray(args) && args.some((arg) => typeof arg === "string" && arg.includes(MARKER))
  }

  /**
   * `enabled: false` 只写在 hook 对象上（entry 级的 enabled 是非法字段）；
   * 缺省即启用，所以用户显式关闭时才写 false，正常安装不写。
   */
  private entryFor(event: string, disabled: boolean): unknown {
    const hook: Record<string, unknown> = {
      type: "process",
      command: "node",
      args: [this.forwarderPath, "zcode", event],
      timeoutMs: HOOK_TIMEOUT_MS,
    }
    if (disabled) hook.enabled = false
    return { hooks: [hook] }
  }
}
