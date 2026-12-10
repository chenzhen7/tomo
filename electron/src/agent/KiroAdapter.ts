import fs from "node:fs"
import os from "node:os"
import path from "node:path"

import { HOOK_EVENTS } from "../../../src/shared/events"
import type { AgentAdapter, HookInstallResult } from "./AgentAdapter"
import { buildForwarderSource } from "./forwarder"
import { readJsonObject, writeJsonObject } from "./json-config"

const MARKER = "tomo-forwarder"

/**
 * Kiro（IDE 与 CLI v3 共用）：全局 hooks 是 ~/.kiro/hooks/ 下的独立 JSON 文件，
 * 每份文档形如 `{ version: "v1", hooks: [{ name, trigger, action }] }`。
 * tomo 只写自己的 tomo.json，用户在同目录放的其它 hook 文件一概不碰。
 *
 * 只写基础 trigger（SessionStart / UserPromptSubmit / PostToolUse / Stop）：
 * 新 trigger 在旧版 CLI 上会让整份文件校验失败，少几个事件好过一条都不生效。
 * 不做版本闸门——~/.kiro 存在即视为已安装（与 clawd-on-desk 的宿主判定一致）；
 * 宿主不存在时跳过并回报警告，绝不替用户凭空创建 ~/.kiro。
 */
export class KiroAdapter implements AgentAdapter {
  readonly id = "kiro" as const
  private userDataDir: string

  constructor(userDataDir: string) {
    this.userDataDir = userDataDir
  }

  get configDir() {
    return path.join(os.homedir(), ".kiro")
  }

  get configFile() {
    return path.join(this.configDir, "hooks", "tomo.json")
  }

  get skillDir() {
    return path.join(this.configDir, "skills")
  }

  private get forwarderPath() {
    return path.join(this.userDataDir, "tomo", "tomo-forwarder.cjs")
  }

  /** trigger 走 argv[3]：Kiro 的 stdin 字段面官方未完整给出，不依赖它 */
  private commandFor(trigger: string) {
    return `node "${this.forwarderPath}" kiro ${trigger}`
  }

  install(): HookInstallResult {
    if (!fs.existsSync(this.configDir)) {
      return { warnings: [`未检测到 Kiro（${this.configDir} 不存在），跳过 hook 安装`] }
    }
    fs.mkdirSync(path.dirname(this.forwarderPath), { recursive: true })
    fs.writeFileSync(this.forwarderPath, buildForwarderSource())

    const doc = this.readDocument()
    const hooks = this.foreignHooks(doc)
    for (const trigger of HOOK_EVENTS["kiro"]) {
      hooks.push({
        name: `Tomo ${trigger}`,
        trigger,
        action: { type: "command", command: this.commandFor(trigger) },
      })
    }
    writeJsonObject(this.configFile, { ...doc, version: "v1", hooks })
    return {}
  }

  uninstall(): void {
    if (!fs.existsSync(this.configFile)) return
    const doc = this.readDocument()
    const hooks = this.foreignHooks(doc)
    // 整个文件都是 tomo 建的 → 直接删掉；用户还加过别的字段就只剥自己的条目
    const onlyVersionAndHooks = Object.keys(doc).every((key) => key === "version" || key === "hooks")
    if (hooks.length === 0 && onlyVersionAndHooks) {
      fs.rmSync(this.configFile, { force: true })
      return
    }
    writeJsonObject(this.configFile, { ...doc, hooks })
  }

  /** 不存在视为空文档；version / hooks 类型不符直接抛错，不擅自覆盖 */
  private readDocument(): Record<string, unknown> {
    const doc = readJsonObject(this.configFile)
    if (doc.version !== undefined && doc.version !== "v1") {
      throw new Error(`无法解析 ${this.configFile}：不支持的 version`)
    }
    if (doc.hooks !== undefined && !Array.isArray(doc.hooks)) {
      throw new Error(`无法解析 ${this.configFile}：hooks 不是数组`)
    }
    return doc
  }

  /** 用户条目原样保留，只剔除 tomo 自己写过的 */
  private foreignHooks(doc: Record<string, unknown>): unknown[] {
    const hooks = doc.hooks
    if (!Array.isArray(hooks)) return []
    return hooks.filter((entry) => !this.isTomoHook(entry))
  }

  private isTomoHook(entry: unknown): boolean {
    if (!entry || typeof entry !== "object") return false
    const action = (entry as { action?: unknown }).action
    if (!action || typeof action !== "object") return false
    const { type, command } = action as { type?: unknown; command?: unknown }
    return type === "command" && typeof command === "string" && command.includes(MARKER)
  }
}
