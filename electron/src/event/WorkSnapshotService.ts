/**
 * 工作快照：给聊天 Prompt 提供「用户最近在忙什么」的背景（决策 19 / 实施计划 §6.5）。
 *
 * **只留摘要，不留原始内容**：项目名（cwd basename）、文件名（basename）、文件类别、
 * 工具类别、失败与回合计数。不读也不存完整路径、命令、工具输入/输出、错误正文——
 * `raw` 只在提取这几个已确认的跨 Agent 字段时看一眼。
 *
 * 纯内存态，按当前 Agent 一份；启动为空，切换 Agent 时由装配层 reset。
 * 新鲜度在读取时按「当前时间」算，所以快照会随时间自然降级：
 *   - 未结束且 ≤30 分钟：完整快照
 *   - ≤2 小时（含刚结束）：只剩项目名 + 最近活跃
 *   - >2 小时：不注入
 * 是否注入由调用方按设置决定（关闭 = 整段不注入），本文件不做字段级裁剪。
 */

import type { AbstractEvent } from "../../../src/shared/events"
import type { HookEnvelope } from "../../../src/shared/types"

const THIRTY_MINUTES_MS = 30 * 60 * 1000
const TWO_HOURS_MS = 2 * 60 * 60 * 1000

export type RecentFileKind = "code" | "config" | "docs" | "other"

export type ToolCategory = "edit" | "read" | "shell" | "search" | "other"

/** 新鲜度档位：stale（>2 小时）不产出快照，直接用 null 表示 */
export type WorkSnapshotTier = "full" | "project"

export interface WorkSnapshot {
  /** full = 完整快照；project = 只剩项目名与最近活跃 */
  tier: WorkSnapshotTier
  /** cwd 的 basename；未知则省略 */
  project?: string
  /** 以下字段只在 full 档出现 */
  recentFileKind?: RecentFileKind
  /** 文件 basename */
  recentFile?: string
  toolCategory?: ToolCategory
  consecutiveFailures?: number
  sessionMinutes?: number
  completedTurns?: number
  lastEvent?: AbstractEvent
  lastActiveMinutesAgo: number
  /** true = 会话已结束（只够降级成「项目名 + 最近活跃」） */
  ended: boolean
}

interface WorkState {
  startedAt: number
  lastActiveAt: number
  ended: boolean
  project: string | null
  recentFile: string | null
  recentFileKind: RecentFileKind | null
  toolCategory: ToolCategory | null
  consecutiveFailures: number
  completedTurns: number
  lastEvent: AbstractEvent | null
}

const EXTENSION_KIND: Record<string, RecentFileKind> = {
  // 代码
  js: "code",
  mjs: "code",
  cjs: "code",
  ts: "code",
  tsx: "code",
  jsx: "code",
  py: "code",
  java: "code",
  kt: "code",
  kts: "code",
  go: "code",
  rs: "code",
  c: "code",
  h: "code",
  cpp: "code",
  hpp: "code",
  cs: "code",
  rb: "code",
  php: "code",
  swift: "code",
  vue: "code",
  svelte: "code",
  html: "code",
  htm: "code",
  css: "code",
  scss: "code",
  less: "code",
  sql: "code",
  sh: "code",
  bash: "code",
  ps1: "code",
  // 配置
  json: "config",
  jsonc: "config",
  yaml: "config",
  yml: "config",
  toml: "config",
  ini: "config",
  env: "config",
  conf: "config",
  config: "config",
  lock: "config",
  xml: "config",
  // 文档
  md: "docs",
  mdx: "docs",
  txt: "docs",
  rst: "docs",
  adoc: "docs",
}

const EDIT_TOOLS = new Set([
  "edit",
  "write",
  "multiedit",
  "str_replace_editor",
  "apply_patch",
  "patch",
  "notebookedit",
])

const READ_TOOLS = new Set(["read", "view", "notebookread", "cat"])

const SHELL_TOOLS = new Set([
  "bash",
  "shell",
  "exec",
  "command",
  "run",
  "terminal",
  "execute",
])

const SEARCH_TOOLS = new Set([
  "grep",
  "glob",
  "search",
  "find",
  "ls",
  "list",
  "webfetch",
  "websearch",
  "codesearch",
])

export class WorkSnapshotService {
  private state: WorkState | null = null
  private readonly now: () => Date

  constructor(options: { now?: () => Date } = {}) {
    this.now = options.now ?? (() => new Date())
  }

  /** 收到一个事件（已在装配层过完「当前 Agent」门控） */
  handle(env: HookEnvelope) {
    const now = this.now().getTime()
    const raw = isRecord(env.raw) ? env.raw : null
    const cwd = env.cwd ?? stringField(raw, "cwd")

    // 会话已结束时又来事件 = 该 Agent 没发 session-start 就恢复了：按新会话重开
    if (!this.state || this.state.ended || env.event === "session-start") {
      this.state = {
        startedAt: now,
        lastActiveAt: now,
        ended: false,
        project: cwd ? baseName(cwd) : null,
        recentFile: null,
        recentFileKind: null,
        toolCategory: null,
        consecutiveFailures: 0,
        completedTurns: 0,
        lastEvent: null,
      }
    }

    const state = this.state
    state.lastActiveAt = now
    state.lastEvent = env.event
    if (cwd) state.project = baseName(cwd)

    if (env.event === "session-end") {
      state.ended = true
      return
    }

    const toolName = toolNameOf(raw)
    const filePath = filePathOf(raw)
    const hasTool = toolName !== null || filePath !== null

    switch (env.event) {
      case "post-tool-use":
        if (hasTool) this.trackTool(state, toolName, filePath)
        state.consecutiveFailures = 0
        return
      case "post-tool-use-failure":
        if (hasTool) this.trackTool(state, toolName, filePath)
        state.consecutiveFailures += 1
        return
      case "file-edited":
        this.trackFile(state, filePath)
        return
      case "turn-complete":
        state.completedTurns += 1
        state.consecutiveFailures = 0
        return
      case "turn-failure":
      case "session-error":
        state.consecutiveFailures += 1
        return
      default:
        return
    }
  }

  /** 切换当前 Agent：上一家的工作背景作废，不带到下一家 */
  reset() {
    this.state = null
  }

  /**
   * 当前新鲜度下的快照；超过 2 小时返回 null。
   * 降级档只给项目名与最近活跃时间，不冒充「正在」。
   */
  snapshot(): WorkSnapshot | null {
    const state = this.state
    if (!state) return null
    const now = this.now().getTime()
    const age = Math.max(0, now - state.lastActiveAt)
    if (age > TWO_HOURS_MS) return null

    const lastActiveMinutesAgo = Math.floor(age / 60_000)
    const project = state.project ?? undefined

    if (state.ended || age > THIRTY_MINUTES_MS) {
      return {
        tier: "project",
        ...(project !== undefined ? { project } : {}),
        lastActiveMinutesAgo,
        ended: state.ended,
      }
    }

    return {
      tier: "full",
      ...(project !== undefined ? { project } : {}),
      ...(state.recentFileKind !== null
        ? { recentFileKind: state.recentFileKind }
        : {}),
      ...(state.recentFile !== null ? { recentFile: state.recentFile } : {}),
      ...(state.toolCategory !== null
        ? { toolCategory: state.toolCategory }
        : {}),
      consecutiveFailures: state.consecutiveFailures,
      sessionMinutes: Math.max(
        0,
        Math.floor((now - state.startedAt) / 60_000),
      ),
      completedTurns: state.completedTurns,
      ...(state.lastEvent !== null ? { lastEvent: state.lastEvent } : {}),
      lastActiveMinutesAgo,
      ended: state.ended,
    }
  }

  /**
   * 给 Prompt 槽位 5 的正文（不含 `<work_context>` 标签，由组装器包）。
   * 没有可注入内容（从没收到事件 / 超过 2 小时）返回 null。
   */
  formatForPrompt(): string | null {
    const snapshot = this.snapshot()
    if (!snapshot) return null

    const lines: string[] = []
    if (snapshot.project) {
      lines.push(`project: ${snapshot.project}`)
    }
    if (snapshot.tier === "full") {
      if (snapshot.recentFileKind) {
        lines.push(`recent_file_kind: ${snapshot.recentFileKind}`)
      }
      if (snapshot.recentFile) {
        lines.push(`recent_file: ${snapshot.recentFile}`)
      }
      if (snapshot.toolCategory) {
        lines.push(`tool_category: ${snapshot.toolCategory}`)
      }
      lines.push(`consecutive_failures: ${snapshot.consecutiveFailures ?? 0}`)
      lines.push(`session_minutes: ${snapshot.sessionMinutes ?? 0}`)
      lines.push(`completed_turns: ${snapshot.completedTurns ?? 0}`)
      if (snapshot.lastEvent) lines.push(`last_event: ${snapshot.lastEvent}`)
    }
    lines.push(`last_active_minutes_ago: ${snapshot.lastActiveMinutesAgo}`)

    return lines.length > 0 ? lines.join("\n") : null
  }

  private trackTool(
    state: WorkState,
    toolName: string | null,
    filePath: string | null,
  ) {
    if (toolName) state.toolCategory = categoryOfTool(toolName)
    if (filePath) this.trackFile(state, filePath)
  }

  private trackFile(state: WorkState, filePath: string | null) {
    if (!filePath) return
    const name = baseName(filePath)
    if (!name) return
    state.recentFile = name
    state.recentFileKind = kindOfFile(name)
  }
}

function toolNameOf(raw: Record<string, unknown> | null): string | null {
  return (
    stringField(raw, "tool_name") ??
    stringField(raw, "toolName") ??
    stringField(raw, "tool")
  )
}

function filePathOf(raw: Record<string, unknown> | null): string | null {
  return (
    nestedString(raw, "tool_input", "file_path") ??
    nestedString(raw, "tool_input", "filePath") ??
    nestedString(raw, "tool_input", "path") ??
    nestedString(raw, "tool_response", "filePath") ??
    nestedString(raw, "tool_response", "file_path") ??
    nestedString(raw, "tool_response", "path") ??
    nestedString(raw, "properties", "args", "filePath") ??
    nestedString(raw, "properties", "args", "file_path") ??
    nestedString(raw, "properties", "args", "path") ??
    // opencode 的 file.edited 把路径放在 properties.file
    nestedString(raw, "properties", "file") ??
    stringField(raw, "filePath") ??
    stringField(raw, "file_path") ??
    stringField(raw, "file")
  )
}

/** 读顶层字段；opencode 的原生事件是 `{ type, properties }`，属性下沉一层 */
function stringField(
  raw: Record<string, unknown> | null,
  key: string,
): string | null {
  if (!raw) return null
  const top = raw[key]
  if (typeof top === "string" && top.length > 0) return top
  const properties = raw.properties
  if (isRecord(properties)) {
    const nested = properties[key]
    if (typeof nested === "string" && nested.length > 0) return nested
  }
  return null
}

function nestedString(
  raw: Record<string, unknown> | null,
  ...keys: string[]
): string | null {
  if (!raw) return null
  let node: unknown = raw
  for (const key of keys) {
    if (!isRecord(node)) return null
    node = node[key]
  }
  return typeof node === "string" && node.length > 0 ? node : null
}

function categoryOfTool(name: string): ToolCategory {
  const key = name.toLowerCase().replace(/[^a-z_]/g, "")
  if (EDIT_TOOLS.has(key)) return "edit"
  if (READ_TOOLS.has(key)) return "read"
  if (SHELL_TOOLS.has(key)) return "shell"
  if (SEARCH_TOOLS.has(key)) return "search"
  return "other"
}

function kindOfFile(name: string): RecentFileKind {
  const dot = name.lastIndexOf(".")
  if (dot < 0 || dot === name.length - 1) return "other"
  const ext = name.slice(dot + 1).toLowerCase()
  return EXTENSION_KIND[ext] ?? "other"
}

/** 同时认 `/` 与 `\`：cwd / file_path 的写法随 Agent 与平台不同 */
function baseName(p: string): string {
  const parts = p.replace(/\\/g, "/").split("/").filter(Boolean)
  return parts.at(-1) ?? ""
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v)
}
