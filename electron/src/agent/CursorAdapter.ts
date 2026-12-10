import fs from "node:fs"
import os from "node:os"
import path from "node:path"

import { HOOK_EVENTS } from "../../../src/shared/events"
import type { AgentAdapter } from "./AgentAdapter"
import { buildForwarderSource } from "./forwarder"

/** Cursor 配置里每个事件的注入条目（扁平结构，无 matcher 不过滤，failOpen 绝不阻断 agent loop） */
interface CursorHookDef {
  command: string
  timeout: number
  failClosed: boolean
}

type CursorHooksShape = Record<string, CursorHookDef[]>

/** 配置文件整体：version + hooks（保留用户其他顶层字段不在此列，读时透传） */
interface CursorConfig {
  version: number
  hooks: CursorHooksShape
}

/**
 * Cursor 适配器：把 tomo 转发 hook 写入/移出 ~/.cursor/hooks.json（用户级，全局生效）。
 * 与 Claude/Codex 的嵌套结构不同，Cursor 是「事件名 → 扁平命令数组」：
 *   { "version": 1, "hooks": { "stop": [{ "command": "...", "timeout": 2, "failClosed": false }] } }
 * 共用同一份 tomo-forwarder.cjs（命令为绝对路径），只做 JSON 配置读写。
 * Cursor 监听 hooks.json 自动重载，无需重启。
 */
export class CursorAdapter implements AgentAdapter {
  readonly id = "cursor" as const
  private userDataDir: string

  constructor(userDataDir: string) {
    this.userDataDir = userDataDir
  }

  get configDir() {
    return path.join(os.homedir(), ".cursor")
  }

  get settingsPath() {
    return path.join(this.configDir, "hooks.json")
  }

  get configFile() {
    return this.settingsPath
  }

  get skillDir() {
    return path.join(this.configDir, "skills")
  }

  private get forwarderPath() {
    return path.join(this.userDataDir, "tomo", "tomo-forwarder.cjs")
  }

  private commandFor() {
    return `node "${this.forwarderPath}" cursor`
  }

  /** 读取 JSON 配置；不存在视为空配置（补 version: 1）；损坏则抛错（不擅自覆盖用户配置） */
  private readConfig(): CursorConfig {
    try {
      const raw = fs.readFileSync(this.settingsPath, "utf8")
      const parsed: unknown = JSON.parse(raw)
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const o = parsed as Record<string, unknown>
        const hooks = (o.hooks ?? {}) as CursorHooksShape
        return { version: typeof o.version === "number" ? o.version : 1, hooks }
      }
      throw new Error("配置顶层不是对象")
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") {
        return { version: 1, hooks: {} }
      }
      throw new Error(
        `无法解析 ${this.settingsPath}：${e instanceof Error ? e.message : String(e)}`,
        { cause: e },
      )
    }
  }

  /** 移除所有 tomo 注入的条目，返回是否有过改动 */
  private stripTomoHooks(hooks: CursorHooksShape): boolean {
    let changed = false
    for (const event of Object.keys(hooks)) {
      const defs = hooks[event]
      const kept = defs.filter(
        (d) => !(typeof d.command === "string" && d.command.includes("tomo-forwarder")),
      )
      if (kept.length !== defs.length) changed = true
      if (kept.length === 0) {
        delete hooks[event]
        changed = true
      } else {
        hooks[event] = kept
      }
    }
    return changed
  }

  install(): void {
    fs.mkdirSync(path.dirname(this.forwarderPath), { recursive: true })
    fs.writeFileSync(this.forwarderPath, buildForwarderSource())
    const config = this.readConfig()
    this.stripTomoHooks(config.hooks)
    for (const event of HOOK_EVENTS.cursor) {
      const defs = (config.hooks[event] ??= [])
      defs.push({ command: this.commandFor(), timeout: 2, failClosed: false })
    }
    fs.mkdirSync(this.configDir, { recursive: true })
    fs.writeFileSync(this.settingsPath, JSON.stringify(config, null, 2))
  }

  uninstall(): void {
    const config = this.readConfig()
    if (this.stripTomoHooks(config.hooks)) {
      fs.writeFileSync(this.settingsPath, JSON.stringify(config, null, 2))
    }
    // 转发器为共享文件（Claude/Codex 复用），卸载 cursor 不删；仅当无人使用时由其他适配器处理
  }
}