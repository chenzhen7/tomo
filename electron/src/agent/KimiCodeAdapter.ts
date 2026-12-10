import fs from "node:fs"
import os from "node:os"
import path from "node:path"

import { HOOK_EVENTS } from "../../../src/shared/events"
import type { AgentAdapter } from "./AgentAdapter"
import { buildForwarderSource } from "./forwarder"

/**
 * TOML 双引号字符串转义：Windows 反斜杠路径须转义，内嵌双引号须转义。
 */
function tomlEscape(s: string): string {
  return s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')
}

/**
 * Kimi Code 适配器：把 tomo 转发 hook 写入/移出 ~/.kimi-code/config.toml。
 * 配置是 TOML 的 [[hooks]] 数组（非 JSON），因此不做 JSON 解析，采用「块级文本编辑」：
 * - 按行切分，`[[hooks]]` 表头开始一个块，遇到下一个顶层表（[[…] 或 […]）结束
 * - 剥离：command 含 `tomo-forwarder` 的块整块移除（marker 识别，与 JSON 适配器一致）
 * - 注入：文件末尾追加 [[hooks]] 块（TOML 允许数组表分散定义，追加到末尾安全）
 * - 保留：用户其他内容（其他表、注释、其他 hook 块）逐字节原样
 * 容错：文件不存在/空 → 视为空配置；本适配器不做完整 TOML 语法校验（块级切分逐行处理天然不会失败），
 * 用户既有内容的合法性问题由 Kimi CLI 自身判定，tomo 不擅自改写非 tomo 内容。
 * hook 命令工作目录是会话项目目录，故 command 用绝对路径指向共享转发器。
 */
export class KimiCodeAdapter implements AgentAdapter {
  readonly id = "kimi-code" as const
  private userDataDir: string

  constructor(userDataDir: string) {
    this.userDataDir = userDataDir
  }

  get configDir() {
    return path.join(os.homedir(), ".kimi-code")
  }

  get settingsPath() {
    return path.join(this.configDir, "config.toml")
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
    return `node "${this.forwarderPath}" kimi-code`
  }

  /** 读出原文；不存在视为空串 */
  private readRaw(): string {
    try {
      return fs.readFileSync(this.settingsPath, "utf8")
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return ""
      throw new Error(`无法读取 ${this.settingsPath}：${e instanceof Error ? e.message : String(e)}`, {
        cause: e,
      })
    }
  }

  /** 块级切分：返回「属于 tomo 的 [[hooks]] 块」的行范围 */
  private tomoHookRanges(lines: string[]): [number, number][] {
    const ranges: [number, number][] = []
    let i = 0
    let inHooksBlock = false
    let blockStart = 0
    let isTomo = false
    for (; i < lines.length; i++) {
      const trimmed = lines[i].trim()
      if (trimmed === "[[hooks]]") {
        // 上一个块收尾（当前块开始后标记重置）
        if (inHooksBlock && isTomo) ranges.push([blockStart, i])
        inHooksBlock = true
        blockStart = i
        isTomo = false
        continue
      }
      if (inHooksBlock) {
        if (trimmed.startsWith("[") && trimmed !== "[[hooks]]") {
          // 遇到其他顶层表：当前块结束
          if (isTomo) ranges.push([blockStart, i])
          inHooksBlock = false
          continue
        }
        if (/^command\s*=/.test(trimmed)) {
          // 剥离识别只看 command 值是否含 marker；行内直接查找即可（不解析引号转义）
          if (trimmed.includes("tomo-forwarder")) isTomo = true
        }
      }
    }
    if (inHooksBlock && isTomo) ranges.push([blockStart, lines.length])
    return ranges
  }

  /** 剥离 tomo 块并在末尾追加注入块 */
  private edit(raw: string, events: string[]): string {
    const lines = raw.split(/\r?\n/)
    const ranges = this.tomoHookRanges(lines)
    const removed = new Set<number>()
    for (const [start, end] of ranges) {
      for (let n = start; n < end; n++) removed.add(n)
    }
    const keptLines = lines.filter((_, n) => !removed.has(n))
    const blocks = events
      .map(
        (e) =>
          `[[hooks]]\nevent = ${JSON.stringify(e)}\ncommand = "${tomlEscape(this.commandFor())}"\ntimeout = 2`,
      )
      .join("\n")
    // JSON.stringify 会给 event 加双引号且转义，TOML 双引号字符串兼容（无控制字符）
    let out = keptLines.join("\n")
    if (out.length > 0 && !out.endsWith("\n")) out += "\n"
    if (blocks.length > 0) out += (out.length > 0 ? "\n" : "") + blocks + "\n"
    return out
  }

  install(): void {
    fs.mkdirSync(path.dirname(this.forwarderPath), { recursive: true })
    fs.writeFileSync(this.forwarderPath, buildForwarderSource())
    fs.mkdirSync(this.configDir, { recursive: true })
    const raw = this.readRaw()
    fs.writeFileSync(this.settingsPath, this.edit(raw, [...HOOK_EVENTS["kimi-code"]]))
  }

  uninstall(): void {
    const raw = this.readRaw()
    if (raw === "") return
    const edited = this.edit(raw, [])
    fs.writeFileSync(this.settingsPath, edited)
  }
}