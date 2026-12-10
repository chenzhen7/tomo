/**
 * 长期记忆的共享契约：按角色隔离，模型通过 `memory_*` 工具主动读写。
 * 主进程校验与聊天窗口渲染共用这里的上限/规则，避免两边漂移。
 */

export const MEMORY_LIMITS = {
  descriptionChars: 80,
  contentChars: 4000,
  sourceExcerptChars: 200,
  /** 每个角色最多保留的条目数（active + archived） */
  maxEntriesPerCharacter: 200,
  /** 每轮注入索引的上限；超出按 updatedAt 倒序截断 */
  indexMaxEntries: 100,
  indexMaxChars: 2000,
  /** 模型写入后的轻提示撤销窗口；token 只存内存 */
  undoWindowMs: 5 * 60 * 1000,
  maxUndoTokens: 20,
} as const

export type MemoryStatus = "active" | "archived"

export function isMemoryStatus(value: unknown): value is MemoryStatus {
  return value === "active" || value === "archived"
}

/** 一条长期记忆（数据库行形状；characterId 用于隔离，不进入聊天窗口视图） */
export interface Memory {
  id: number
  characterId: number
  description: string
  content: string
  sourceSessionId: number | null
  sourceExcerpt: string | null
  status: MemoryStatus
  createdAt: string
  updatedAt: string
}

export interface MemoryEntryView {
  id: number
  description: string
  content: string
  sourceSessionId: number | null
  /** 来源会话已删除时为 null（source_excerpt 仍保留） */
  sourceSessionTitle: string | null
  sourceExcerpt: string | null
  status: MemoryStatus
  createdAt: string
  updatedAt: string
}

export interface MemoryPanelView {
  characterId: number
  /** 全局暂停开关；true = 不注入索引、不发送记忆工具 */
  paused: boolean
  entries: MemoryEntryView[]
}

export interface MemoryInput {
  description: string
  content: string
}

export const MEMORY_TOOL_NAMES = {
  read: "memory_read",
  write: "memory_write",
  update: "memory_update",
  delete: "memory_delete",
} as const

export type MemoryToolName =
  (typeof MEMORY_TOOL_NAMES)[keyof typeof MEMORY_TOOL_NAMES]

/** 按 Unicode 码位计数（emoji 不被算成两个） */
export function memoryCharCount(text: string): number {
  return Array.from(text).length
}

/** 描述是索引里的单行标签：折叠空白；正文保留换行，统一 CRLF */
export function normalizeMemoryDescription(text: string): string {
  return text.replace(/\s+/g, " ").trim()
}

export function normalizeMemoryContent(text: string): string {
  return text.replace(/\r\n?/g, "\n").trim()
}

/** 来源摘录只做展示：折叠成一行，截断到上限 */
export function normalizeSourceExcerpt(text: string): string {
  const collapsed = text.replace(/\s+/g, " ").trim()
  return Array.from(collapsed)
    .slice(0, MEMORY_LIMITS.sourceExcerptChars)
    .join("")
}

/**
 * 只匹配密钥/赋值形态，避免「密码」一词本身被误判。
 * 命中的文本一律拒绝写入，也不发往云模型。
 */
const SENSITIVE_PATTERNS: RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\b(?:sk|rk|pk)-[A-Za-z0-9_-]{16,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{20,}/i,
  /\b(?:api[_-]?key|secret|password|passwd|access[_-]?token|auth[_-]?token)\b\s*[:=]\s*\S{6,}/i,
  /(?:密码|密钥|私钥|令牌)\s*[:：=]\s*\S{6,}/,
]

export function containsSensitiveMemory(text: string): boolean {
  return SENSITIVE_PATTERNS.some((pattern) => pattern.test(text))
}

/** 允许 \t / \n；其余 C0 控制字符与 DEL 一律拒绝 */
function hasControlChars(text: string): boolean {
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0
    const allowed = code === 9 || code === 10 || code === 13
    if (!allowed && (code < 32 || code === 127)) return true
  }
  return false
}


/**
 * 校验并规范化一条记忆输入；合法返回 null，非法返回用户可读原因。
 * 手动编辑与模型工具共用同一套规则。
 */
export function memoryInputError(input: MemoryInput): string | null {
  const description = normalizeMemoryDescription(input.description)
  const content = normalizeMemoryContent(input.content)
  if (!description) return "记忆描述不能为空"
  if (!content) return "记忆正文不能为空"
  if (memoryCharCount(description) > MEMORY_LIMITS.descriptionChars) {
    return `记忆描述不能超过 ${MEMORY_LIMITS.descriptionChars} 字`
  }
  if (memoryCharCount(content) > MEMORY_LIMITS.contentChars) {
    return `记忆正文不能超过 ${MEMORY_LIMITS.contentChars} 字`
  }
  if (hasControlChars(description) || hasControlChars(content)) {
    return "记忆内容包含不支持的控制字符"
  }
  if (containsSensitiveMemory(description) || containsSensitiveMemory(content)) {
    return "记忆内容看起来包含密钥或敏感信息，请删除后再保存"
  }
  return null
}
