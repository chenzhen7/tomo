import fs from "node:fs"
import os from "node:os"
import path from "node:path"

import { HOOK_EVENTS } from "../../../src/shared/events"
import type { AgentAdapter } from "./AgentAdapter"
import { buildForwarderSource } from "./forwarder"

/** Copilot hooks 文件里每个事件的注入条目（扁平结构；command 跨平台复制到 bash/powershell） */
interface CopilotHookDef {
  type: "command"
  command: string
  /** Copilot 超时恒 fail-open：即便 preToolUse 也能在超时后放行工具调用 */
  timeoutSec: number
}

type CopilotHooksShape = Record<string, CopilotHookDef[]>

/** 配置文件整体：version + hooks（保留用户其他顶层字段不在此列，读时透传） */
interface CopilotConfig {
  version: number
  hooks: CopilotHooksShape
}

/**
 * Copilot CLI 适配器：把 tomo 转发 hook 写入/移出 ~/.copilot/hooks/tomo.json（用户级 hooks 目录）。
 * Copilot 用户级 hooks 目录下任意 *.json 文件都会加载，tomo 独占 tomo.json，不与用户其他 hooks 文件混写。
 * 配置是扁平结构（事件名 → hook 条目数组，与 Cursor 同型，非 Claude/Codex 的嵌套 settings.json）：
 *   { "version": 1, "hooks": { "SessionStart": [{ "type": "command", "command": "...", "timeoutSec": 2 }] } }
 * 事件名用 PascalCase（VS Code compatible format）：payload 走 snake_case（hook_event_name / cwd…），
 * 与共享转发器 tomo-forwarder.cjs 的读取逻辑完全兼容，无需独立转发器。
 * timeoutSec 设 2s：Copilot 命令 hook 超时恒 fail-open，缓解 preToolUse fail-closed 语义（见 COPILOT_EVENTS 注释）。
 */
export class CopilotAdapter implements AgentAdapter {
  readonly id = "copilot" as const
  private userDataDir: string

  constructor(userDataDir: string) {
    this.userDataDir = userDataDir
  }

  get configDir() {
    return path.join(os.homedir(), ".copilot")
  }

  get settingsPath() {
    return path.join(this.configDir, "hooks", "tomo.json")
  }

  get configFile() {
    return this.settingsPath
  }

  // skillDir 基于 configDir 而非 configFile——configFile 在 hooks/ 子目录下，反推会多退一层
  get skillDir() {
    return path.join(this.configDir, "skills")
  }

  private get forwarderPath() {
    return path.join(this.userDataDir, "tomo", "tomo-forwarder.cjs")
  }

  private commandFor() {
    return `node "${this.forwarderPath}" copilot`
  }

  /** 读取 JSON 配置；不存在视为空配置（补 version: 1）；损坏则抛错（不擅自覆盖用户配置） */
  private readConfig(): CopilotConfig {
    try {
      const raw = fs.readFileSync(this.settingsPath, "utf8")
      const parsed: unknown = JSON.parse(raw)
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const o = parsed as Record<string, unknown>
        const hooks = (o.hooks ?? {}) as CopilotHooksShape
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
  private stripTomoHooks(hooks: CopilotHooksShape): boolean {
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
    for (const event of HOOK_EVENTS.copilot) {
      const defs = (config.hooks[event] ??= [])
      defs.push({ type: "command", command: this.commandFor(), timeoutSec: 2 })
    }
    fs.mkdirSync(path.dirname(this.settingsPath), { recursive: true })
    fs.writeFileSync(this.settingsPath, JSON.stringify(config, null, 2))
  }

  uninstall(): void {
    const config = this.readConfig()
    if (this.stripTomoHooks(config.hooks)) {
      fs.writeFileSync(this.settingsPath, JSON.stringify(config, null, 2))
    }
    // 转发器为共享文件（Claude/Codex/Cursor/Kimi 复用），卸载 copilot 不删；仅当无人使用时由其他适配器处理
  }
}
