/**
 * 送模型前的事件 raw 清洗（纯函数）。
 *
 * 六家 Agent 的 hook payload 形状各不相同，但大块内容（文件正文、补丁、工具输出）
 * 有共同的可识别键名。清洗只作用于送 prompt 的副本：内存与日志里的 raw 不裁剪。
 *
 * 规则（docs/tomo3.1-事件通知AI化实施计划.md §3.5）：
 * - 大小写不敏感地递归删除文件内容/补丁/工具输出等大字段；
 * - 每个字符串值截断到 200 字（路径也不例外，已由用户拍板）；
 * - 数组最多 10 项、递归深度 6，超出整棵丢弃；
 * - 序列化总长 2000 字，超出从尾部截断并标注。
 */

import path from "node:path"

import { eventMeta } from "../../../../src/shared/events"
import type { HookEnvelope } from "../../../../src/shared/types"

export const SANITIZE_FIELD_MAX = 200
export const SANITIZE_ARRAY_MAX = 10
export const SANITIZE_DEPTH_MAX = 6
export const SANITIZE_TOTAL_MAX = 2000

const TRUNCATED_SUFFIX = "…（已截断）"

/** 键名统一转小写后比对；蛇形与驼峰都靠小写化收敛（`tool_response` / `toolResponse` 各列一项） */
const DROP_KEYS = new Set(
  [
    // 路径 / 标识
    "transcript_path",
    "transcriptpath",
    "agent_transcript_path",
    "agenttranscriptpath",
    "session_id",
    "sessionid",
    "conversation_id",
    "conversationid",
    "generation_id",
    "generationid",
    "tool_use_id",
    "tooluseid",
    "tool_call_id",
    "toolcallid",
    "task_id",
    "taskid",
    "turn_id",
    "turnid",
    "hook_event_name",
    "hookeventname",
    "hookname",
    "permission_mode",
    "permissionmode",
    "stop_hook_active",
    "stophookactive",
    // 大块内容
    "diff",
    "patch",
    "patchtext",
    "content",
    "before",
    "after",
    "detail",
    "old_string",
    "oldstring",
    "new_string",
    "newstring",
    "edits",
    "tool_response",
    "toolresponse",
    "tool_result",
    "toolresult",
    "tool_output",
    "tooloutput",
    "result_json",
    "resultjson",
    "responsebody",
    "details",
    "cause",
    "permission_suggestions",
    "permissionsuggestions",
    "background_tasks",
    "backgroundtasks",
    "session_crons",
    "sessioncrons",
    "workspace_roots",
    "workspaceroots",
    // 媒体
    "imageurl",
    "image_url",
    "audiourl",
    "audio_url",
    "videourl",
    "video_url",
  ].map((key) => key.toLowerCase()),
)

/**
 * 清洗 raw 并序列化。返回的文本可直接拼进事件消息。
 * `undefined`/函数等 JSON 不可表达的值一律丢弃。
 */
export function sanitizeRaw(raw: unknown): string {
  const cleaned = sanitizeValue(raw, 0)
  const text = JSON.stringify(cleaned) ?? "null"
  const chars = [...text]
  if (chars.length <= SANITIZE_TOTAL_MAX) return text
  const keep = SANITIZE_TOTAL_MAX - [...TRUNCATED_SUFFIX].length
  return chars.slice(0, keep).join("") + TRUNCATED_SUFFIX
}

/**
 * 事件消息：元信息 + 清洗后的 raw（计划 §3.4）。
 * 不写 Agent 名字：角色自己就是那个 Agent，知道具体是哪家产品只会让台词出戏。
 * `now` 仅在信封没有 `at` 时使用；测试据此固定时间。
 */
export function renderEventMessage(
  env: HookEnvelope,
  now: Date = new Date(),
): string {
  const at = env.at ? new Date(env.at) : now
  const when = Number.isNaN(at.getTime()) ? now : at
  // 先统一分隔符：路径可能来自另一个平台（测试/跨平台复制），path.basename 只认本平台的
  const project = env.cwd ? path.basename(env.cwd.replace(/\\/g, "/")) : "未知"
  return [
    `【事件】${env.event}（${eventMeta(env.event).label}）`,
    `【项目】${project || "未知"}`,
    `【时间】${formatLocalTime(when)}`,
    "",
    sanitizeRaw(env.raw),
  ].join("\n")
}

function sanitizeValue(value: unknown, depth: number): unknown {
  if (depth > SANITIZE_DEPTH_MAX) return undefined
  if (value === null || typeof value === "number" || typeof value === "boolean") {
    return value
  }
  if (typeof value === "string") return truncateField(value)
  if (typeof value !== "object") return undefined

  if (Array.isArray(value)) {
    const items: unknown[] = []
    for (const item of value.slice(0, SANITIZE_ARRAY_MAX)) {
      const cleaned = sanitizeValue(item, depth + 1)
      if (cleaned !== undefined) items.push(cleaned)
    }
    return items
  }

  const out: Record<string, unknown> = {}
  for (const [key, child] of Object.entries(value)) {
    if (DROP_KEYS.has(key.toLowerCase())) continue
    const cleaned = sanitizeValue(child, depth + 1)
    if (cleaned !== undefined) out[key] = cleaned
  }
  return out
}

/** 按 Unicode 码点截断，避免把代理对切成半个字符 */
function truncateField(text: string): string {
  const chars = [...text]
  return chars.length <= SANITIZE_FIELD_MAX
    ? text
    : chars.slice(0, SANITIZE_FIELD_MAX).join("")
}

function formatLocalTime(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0")
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
    `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
  )
}
