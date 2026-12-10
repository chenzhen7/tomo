import fs from "node:fs"
import path from "node:path"

import { HOOK_EVENTS } from "../../../src/shared/events"
import type { AgentId } from "../../../src/shared/types"
import type { AgentAdapter, HookInstallResult } from "./AgentAdapter"
import { buildForwarderSource } from "./forwarder"

export interface HookEntry {
  type?: string
  command?: string
  async?: boolean
  /** Gemini 单位毫秒，Grok / Antigravity 单位秒——每个适配器自己决定 */
  timeout?: number
}

interface HookGroup {
  matcher?: string
  hooks?: HookEntry[]
}

type HooksShape = Record<string, HookGroup[]>

/**
 * 薄转发器源码的公共部分：两个 Agent 的 hook 事件都经同一份 tomo-forwarder.cjs 转发。
 * 命令形态统一为 `node "…\tomo-forwarder.cjs" <agent>`——身份走 argv，事件从 stdin 的 hook_event_name 读。
 * Codex 的信任按 command 哈希记录，全部事件共用一个 command 意味着只需信任一次，且事件集增删不触发重新信任。
 */
export interface JsonHooksConfig {
  /** 配置文件路径（~/.claude/settings.json / ~/.codex/hooks.json） */
  settingsPath: string
  /** 识别「这是 tomo 的 hook」的标记：command 字符串包含它即剥离 */
  marker: string
  /** 配置目录；省略时取 settingsPath 的父目录（Grok 的配置文件在 hooks/ 子目录下，需要显式指定） */
  configDir?: string
}

/** 共享的 JSON hooks 配置读写：读→剥 tomo 条目→注入事件组→写回（保留用户其他字段） */
export abstract class JsonHooksAdapter implements AgentAdapter {
  readonly id: AgentId
  protected userDataDir: string
  protected config: JsonHooksConfig

  constructor(id: AgentId, userDataDir: string, config: JsonHooksConfig) {
    this.id = id
    this.userDataDir = userDataDir
    this.config = config
  }

  get configDir() {
    return this.config.configDir ?? path.dirname(this.config.settingsPath)
  }

  get settingsPath() {
    return this.config.settingsPath
  }

  get configFile() {
    return this.config.settingsPath
  }

  get skillDir() {
    return path.join(this.configDir, "skills")
  }

  protected get forwarderDir() {
    return path.join(this.userDataDir, "tomo")
  }

  protected get forwarderPath() {
    return path.join(this.forwarderDir, "tomo-forwarder.cjs")
  }

  /**
   * 命令默认只带 Agent id，事件从 stdin 读（Codex 的信任按 command 哈希记录，共用一条命令只需信任一次）。
   * 载荷里不带事件名的 Agent（Antigravity）由适配器覆盖 `handlerFor` 传入 native，作为 argv[3]。
   */
  protected commandFor(native?: string) {
    return `node "${this.forwarderPath}" ${this.id}${native ? ` ${native}` : ""}`
  }

  /** 单个事件处理器；默认形态与历史输出逐字节一致（事件名走 stdin） */
  protected handlerFor(native: string): HookEntry {
    // 子类（Grok / Gemini）覆盖本方法，把 native 写进 argv[3]
    void native
    return { type: "command", command: this.commandFor(), async: true }
  }

  protected groupFor(native: string): HookGroup {
    return { matcher: "", hooks: [this.handlerFor(native)] }
  }

  /** 读取 JSON 配置；不存在视为空对象；损坏则抛错（不擅自覆盖用户配置） */
  protected readJson(): Record<string, unknown> {
    try {
      const raw = fs.readFileSync(this.config.settingsPath, "utf8")
      const parsed: unknown = JSON.parse(raw)
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>
      }
      throw new Error("配置顶层不是对象")
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return {}
      throw new Error(
        `无法解析 ${this.config.settingsPath}：${e instanceof Error ? e.message : String(e)}`,
        { cause: e },
      )
    }
  }

  private writeJson(data: Record<string, unknown>) {
    fs.mkdirSync(path.dirname(this.config.settingsPath), { recursive: true })
    fs.writeFileSync(this.config.settingsPath, JSON.stringify(data, null, 2))
  }

  /** settings.hooks 必须是对象；类型不符直接抛错，不擅自覆盖 */
  private readHooks(settings: Record<string, unknown>): HooksShape {
    const value = settings.hooks
    if (value === undefined) return {}
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new Error(`无法解析 ${this.config.settingsPath}：hooks 不是对象`)
    }
    return value as HooksShape
  }

  /** 移除所有 tomo 注入的条目，返回是否有过改动 */
  protected stripTomoHooks(hooks: Record<string, HookGroup[]>): boolean {
    let changed = false
    for (const event of Object.keys(hooks)) {
      const groups = hooks[event]
      if (!Array.isArray(groups)) {
        throw new Error(`无法解析 ${this.config.settingsPath}：hooks.${event} 不是数组`)
      }
      const kept = groups
        .map((g) => {
          if (!Array.isArray(g.hooks)) return g
          const keptHooks = g.hooks.filter(
            (h) => !(typeof h.command === "string" && h.command.includes(this.config.marker)),
          )
          if (keptHooks.length !== g.hooks.length) changed = true
          return { ...g, hooks: keptHooks }
        })
        .filter((g) => !Array.isArray(g.hooks) || g.hooks.length > 0)
      if (kept.length !== groups.length) changed = true
      if (kept.length === 0) {
        delete hooks[event]
        changed = true
      } else {
        hooks[event] = kept
      }
    }
    return changed
  }

  install(): void | HookInstallResult {
    fs.mkdirSync(this.forwarderDir, { recursive: true })
    fs.writeFileSync(this.forwarderPath, buildForwarderSource())
    // 旧版转发器的 spool 机制已移除，清掉可能残留的积压文件
    fs.rmSync(path.join(this.forwarderDir, "spool.jsonl"), { force: true })
    const settings = this.readJson()
    const hooks = this.readHooks(settings)
    this.stripTomoHooks(hooks)
    for (const event of HOOK_EVENTS[this.id]) {
      const groups = (hooks[event] ??= [])
      groups.push(this.groupFor(event))
    }
    settings.hooks = hooks
    this.writeJson(settings)
  }

  uninstall(): void {
    const settings = this.readJson()
    const hooks = this.readHooks(settings)
    if (this.stripTomoHooks(hooks)) {
      settings.hooks = hooks
      this.writeJson(settings)
    }
    // 转发器是所有 command-hook Agent 共用的单文件，卸载单个 Agent 绝不能删它——
    // 否则其它 Agent 已装的 hook 会指向不存在的文件（Cursor/Kimi/Copilot 一直如此）。
  }
}