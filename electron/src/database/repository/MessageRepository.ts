import { and, asc, desc, eq, gte, inArray, lt, sql } from "drizzle-orm"

import {
  isMessageData,
  isMessageRole,
  isMessageStatus,
  isPromptSlotSnapshot,
  messagePromptText,
  type MessageData,
  type MessageRole,
  type MessageStatus,
  type MessageSummary,
  type PromptSlotSnapshot,
} from "../../../../src/shared/chat"
import { messages, messagePrompts } from "../schema"
import { BaseRepository } from "./BaseRepository"

export interface MessageRow {
  id: number
  sessionId: number
  seq: number
  role: MessageRole
  status: MessageStatus
  data: MessageData
  /** 当前正文的生成时间；v8 之前的旧行为 null（统计直接忽略） */
  createdAt: string | null
}

/** 纯正文（列表预览等只看文字的地方用） */
export function messageContent(row: MessageRow): string {
  return row.data.content
}

/** Prompt / 摘要统一取「正文 + 贴纸标记」；纯贴纸消息不会被空正文过滤掉 */
export function messagePromptTextOf(row: MessageRow): string {
  return messagePromptText(row.data)
}

/** 解析 `messages.data`：形状不对直接报错，不让坏文档流进聊天流程 */
function parseData(raw: string, messageId: number): MessageData {
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch (e) {
    throw new Error(`消息 ${messageId} 的 data 不是合法 JSON`, { cause: e })
  }
  if (!isMessageData(value)) {
    throw new Error(`消息 ${messageId} 的 data 形状非法`)
  }
  return value
}

function toRow(row: typeof messages.$inferSelect): MessageRow {
  if (!isMessageRole(row.role)) {
    throw new Error(`消息 ${row.id} 的 role 非法：${row.role}`)
  }
  if (!isMessageStatus(row.status)) {
    throw new Error(`消息 ${row.id} 的 status 非法：${row.status}`)
  }
  return {
    id: row.id,
    sessionId: row.sessionId,
    seq: row.seq,
    role: row.role,
    status: row.status,
    data: parseData(row.data, row.id),
    createdAt: row.createdAt ?? null,
  }
}

/** 消息文档访问：整份 data 读写，不做字段级局部更新 */
export class MessageRepository extends BaseRepository {
  /** 会话内按 seq 升序（展示顺序的唯一事实源） */
  list(sessionId: number): MessageRow[] {
    return this.db
      .select()
      .from(messages)
      .where(eq(messages.sessionId, sessionId))
      .orderBy(asc(messages.seq))
      .all()
      .map(toRow)
  }

  /** 会话内 seq >= fromSeq 的消息（按 seq 升序），避免加载摘要锚点之前的旧历史 */
  listFrom(sessionId: number, fromSeq: number): MessageRow[] {
    return this.db
      .select()
      .from(messages)
      .where(and(eq(messages.sessionId, sessionId), gte(messages.seq, fromSeq)))
      .orderBy(asc(messages.seq))
      .all()
      .map(toRow)
  }

  get(id: number): MessageRow | null {
    const row = this.db.select().from(messages).where(eq(messages.id, id)).get()
    return row ? toRow(row) : null
  }

  /** 会话最后一条消息（重答只允许针对最后一条 assistant） */
  lastForSession(sessionId: number): MessageRow | null {
    const row = this.db
      .select()
      .from(messages)
      .where(eq(messages.sessionId, sessionId))
      .orderBy(desc(messages.seq))
      .limit(1)
      .get()
    return row ? toRow(row) : null
  }

  /** 会话内最后一条 user 消息（记忆来源 / 情绪语境；`beforeId` 限定在它之前） */
  lastUser(sessionId: number, beforeId?: number): MessageRow | null {
    const row = this.db
      .select()
      .from(messages)
      .where(
        and(
          eq(messages.sessionId, sessionId),
          eq(messages.role, "user"),
          ...(beforeId === undefined ? [] : [lt(messages.id, beforeId)]),
        ),
      )
      .orderBy(desc(messages.seq))
      .limit(1)
      .get()
    return row ? toRow(row) : null
  }

  /**
   * 会话里是否至少有过一轮完整聊天：一条 user + 一条 status=complete 的 assistant。
   * 失败/取消的占位不算，搭话不往没发生过对话的会话里开口。
   */
  hasCompletedRound(sessionId: number): boolean {
    const user = this.db
      .select({ id: messages.id })
      .from(messages)
      .where(
        and(eq(messages.sessionId, sessionId), eq(messages.role, "user")),
      )
      .limit(1)
      .get()
    if (!user) return false
    const assistant = this.db
      .select({ id: messages.id })
      .from(messages)
      .where(
        and(
          eq(messages.sessionId, sessionId),
          eq(messages.role, "assistant"),
          eq(messages.status, "complete"),
        ),
      )
      .limit(1)
      .get()
    return assistant !== undefined
  }

  /** 摘要书签：从后往前找第一条带 summary 的消息 */
  summaryAnchor(sessionId: number): MessageRow | null {
    const row = this.db
      .select()
      .from(messages)
      .where(
        and(
          eq(messages.sessionId, sessionId),
          sql`json_type(${messages.data}, '$.summary') IS NOT NULL`,
        ),
      )
      .orderBy(desc(messages.seq))
      .limit(1)
      .get()
    return row ? toRow(row) : null
  }

  /** 多个会话各自的最后一条消息（会话列表预览用，一次查询，不逐会话查） */
  lastForSessions(sessionIds: number[]): Map<number, MessageRow> {
    if (sessionIds.length === 0) return new Map()
    const latest = this.db
      .select({
        sessionId: messages.sessionId,
        seq: sql<number>`max(${messages.seq})`.as("max_seq"),
      })
      .from(messages)
      .where(inArray(messages.sessionId, sessionIds))
      .groupBy(messages.sessionId)
      .as("latest")
    const rows = this.db
      .select({ message: messages })
      .from(messages)
      .innerJoin(
        latest,
        and(
          eq(messages.sessionId, latest.sessionId),
          eq(messages.seq, latest.seq),
        ),
      )
      .all()
    return new Map(
      rows.map((row) => [row.message.sessionId, toRow(row.message)]),
    )
  }

  /** 启动恢复：找出所有遗留 streaming（崩溃/强退留下的） */
  listByStatus(status: MessageStatus): MessageRow[] {
    return this.db
      .select()
      .from(messages)
      .where(eq(messages.status, status))
      .orderBy(asc(messages.id))
      .all()
      .map(toRow)
  }

  /**
   * 追加一条消息；不传 seq 时取会话内最大序号 +1。
   * 主进程单线程写入，配合唯一索引足够防止重号。
   */
  create(
    sessionId: number,
    role: MessageRole,
    status: MessageStatus,
    data: MessageData,
    options: {
      seq?: number
      createdAt?: string
      /** 本轮 Prompt 快照；只写一次，详情按 `promptOf` 取 */
      prompt?: PromptSlotSnapshot[]
    } = {},
  ): number {
    const nextSeq =
      options.seq ??
      ((
        this.db
          .select({ max: sql<number>`COALESCE(MAX(${messages.seq}), 0)` })
          .from(messages)
          .where(eq(messages.sessionId, sessionId))
          .get()?.max ?? 0) as number) + 1
    return this.db.$client.transaction(() => {
      const row = this.db
        .insert(messages)
        .values({
          sessionId,
          seq: nextSeq,
          role,
          status,
          data: JSON.stringify(data),
          createdAt: options.createdAt ?? new Date().toISOString(),
        })
        .run()
      const id = Number(row.lastInsertRowid)
      if (options.prompt !== undefined) {
        this.db
          .insert(messagePrompts)
          .values({ messageId: id, prompt: JSON.stringify(options.prompt) })
          .run()
      }
      return id
    })()
  }

  /** 某条消息的 Prompt 快照；没有（用户消息 / 旧数据）返回 null */
  promptOf(messageId: number): PromptSlotSnapshot[] | null {
    const row = this.db
      .select({ prompt: messagePrompts.prompt })
      .from(messagePrompts)
      .where(eq(messagePrompts.messageId, messageId))
      .get()
    if (!row) return null
    let parsed: unknown
    try {
      parsed = JSON.parse(row.prompt)
    } catch (e) {
      throw new Error(`消息 ${messageId} 的 Prompt 快照不是合法 JSON`, {
        cause: e,
      })
    }
    if (!Array.isArray(parsed) || !parsed.every(isPromptSlotSnapshot)) {
      throw new Error(`消息 ${messageId} 的 Prompt 快照形状非法`)
    }
    return parsed
  }

  /** 重答复用同一条消息：快照随新一次生成替换（唯一会改写已存在快照的场景） */
  setPrompt(messageId: number, prompt: PromptSlotSnapshot[]) {
    const json = JSON.stringify(prompt)
    this.db
      .insert(messagePrompts)
      .values({ messageId, prompt: json })
      .onConflictDoUpdate({
        target: messagePrompts.messageId,
        set: { prompt: json },
      })
      .run()
  }

  update(
    id: number,
    patch: {
      data?: MessageData
      status?: MessageStatus
      /** 重答/编辑改写正文时刷新，让统计与时间戳归到这次生成 */
      createdAt?: string
    },
  ) {
    const set: Partial<typeof messages.$inferInsert> = {}
    if (patch.data !== undefined) set.data = JSON.stringify(patch.data)
    if (patch.status !== undefined) set.status = patch.status
    if (patch.createdAt !== undefined) set.createdAt = patch.createdAt
    if (Object.keys(set).length === 0) return
    this.db.update(messages).set(set).where(eq(messages.id, id)).run()
  }

  /**
   * 把摘要书签移到 `anchorId`：清掉该会话其它消息上的 summary，再写到新书签上。
   * 同一事务，避免中途崩溃出现两个书签。
   */
  setSummary(anchorId: number, summary: MessageSummary) {
    const anchor = this.get(anchorId)
    if (!anchor) throw new Error(`消息不存在：${anchorId}`)
    const client = this.db.$client
    client.transaction(() => {
      clearSummaries(client, anchor.sessionId)
      const row = client
        .prepare("SELECT data FROM messages WHERE id = ?")
        .get(anchorId) as { data: string } | undefined
      if (!row) throw new Error(`消息不存在：${anchorId}`)
      const data = parseData(row.data, anchorId)
      client
        .prepare("UPDATE messages SET data = ? WHERE id = ?")
        .run(JSON.stringify({ ...data, summary }), anchorId)
    })()
  }

  /** 清除整个会话的摘要（面板把正文清空时） */
  clearSummary(sessionId: number) {
    clearSummaries(this.db.$client, sessionId)
  }

  /** 删除消息；摘要若挂在这条消息上会随文档一起消失 */
  remove(id: number) {
    this.db.delete(messages).where(eq(messages.id, id)).run()
  }
}

/** 去掉会话内所有消息上的 summary 字段；用 SQLite JSON1 原地删，不重写整份文档 */
function clearSummaries(
  client: import("better-sqlite3").Database,
  sessionId: number,
) {
  client
    .prepare(
      `UPDATE messages SET data = json_remove(data, '$.summary')
       WHERE session_id = ?
         AND json_valid(data)
         AND json_type(data, '$.summary') IS NOT NULL`,
    )
    .run(sessionId)
}
