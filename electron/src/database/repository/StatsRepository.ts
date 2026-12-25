import type { MessageRole } from "../../../../src/shared/chat"
import { BaseRepository } from "./BaseRepository"

/**
 * 统计聚合查询：全部走 SQLite JSON1 原始 SQL。
 *
 * 为什么不把消息读进 JS 再算：`messages.data` 里的 `generation.prompt[]` 很大，
 * 而统计只需要正文/段/思考耗时。范围先由 `messages.created_at` 索引缩小，
 * 段再用 `json_each` 展开。
 *
 * 口径：
 * - 只统计 `status = 'complete'` 且 `created_at IS NOT NULL`（v8 之前的旧消息没有
 *   创建时间，直接忽略；用户已确认不做回填）。
 * - 日期分日一律 `date(created_at, 'localtime')`。
 * - 非法 JSON 用 `json_valid` 挡在 `scoped` CTE 里，绝不让它在 json_each 处抛错。
 */

/** 只缩范围、不解析 JSON：分日/角色/会话数这类查询够用。拆成全量/范围两条 SQL 让 SQLite 命中 created_at B-tree 索引 */
const SCOPED_ALL = `
scoped AS MATERIALIZED (
  SELECT id, session_id, role, created_at, data
  FROM messages
  WHERE status = 'complete'
    AND created_at IS NOT NULL
    AND json_valid(data)
)`

const SCOPED_SINCE = `
scoped AS MATERIALIZED (
  SELECT id, session_id, role, created_at, data
  FROM messages
  WHERE status = 'complete'
    AND created_at IS NOT NULL
    AND created_at >= @since
    AND json_valid(data)
)`

const parsedCte = (since: string | null) => `${since === null ? SCOPED_ALL : SCOPED_SINCE},
parsed AS MATERIALIZED (
  SELECT
    m.id AS message_id,
    m.session_id,
    m.role,
    m.created_at,
    s.character_id,
    json_extract(m.data, '$.content') AS content,
    json_extract(m.data, '$.reasoning.durationMs') AS reasoning_ms,
    m.data AS doc
  FROM scoped m
  JOIN sessions s ON s.id = m.session_id
)`

const scopedCte = (since: string | null) => (since === null ? SCOPED_ALL : SCOPED_SINCE)

export interface MessageDayRow {
  day: string
  characterId: number
  role: MessageRole
  count: number
}

export interface CharacterTotalRow {
  characterId: number
  name: string
  messages: number
  assistant: number
  sessions: number
  lastActiveAt: string
}

export interface VoiceSegmentRow {
  messageId: number
  characterId: number
  day: string
  text: string
  /** 只有 TTS 服务商返回或本地解析出的才存在 */
  durationMs: number | null
}

export interface StickerCountRow {
  id: string
  count: number
}

export interface ReplyAverages {
  avgReplyLength: number | null
  avgReasoningMs: number | null
}

export interface MemoryCounts {
  total: number
  created: number
}

export interface EventDayRow {
  day: string
  kind: string
  reason: string | null
  count: number
}

export interface EventHourRow {
  hour: number
  count: number
}

export interface EventTypeRow {
  event: string
  count: number
}

export interface PetDayRow {
  day: string
  kind: string
  count: number
}

/** 统计明细表的读写；不建外键，历史不随角色/会话删除而消失 */
export class StatsRepository extends BaseRepository {
  insertEvent(record: {
    day: string
    hour: number
    agent: string
    event: string
    kind: string
    reason: string | null
  }): void {
    this.db.$client
      .prepare(
        `INSERT INTO stat_events (day, hour, agent, event, kind, reason)
         VALUES (@day, @hour, @agent, @event, @kind, @reason)`,
      )
      .run(record)
  }

  insertPetInteraction(day: string, kind: string): void {
    this.db.$client
      .prepare("INSERT INTO stat_pet_interactions (day, kind) VALUES (?, ?)")
      .run(day, kind)
  }

  /** 启动时清理保留窗口之外的明细 */
  pruneBefore(cutoffDay: string): void {
    this.db.$client.prepare("DELETE FROM stat_events WHERE day < ?").run(cutoffDay)
    this.db.$client
      .prepare("DELETE FROM stat_pet_interactions WHERE day < ?")
      .run(cutoffDay)
  }

  /** 逐日逐角色的消息数（角色/role 维度；服务层再聚合） */
  messageDays(since: string | null): MessageDayRow[] {
    const stmt = this.db.$client.prepare(
      `WITH ${scopedCte(since)}
       SELECT date(m.created_at, 'localtime') AS day,
              s.character_id AS characterId,
              m.role AS role,
              COUNT(*) AS count
       FROM scoped m
       JOIN sessions s ON s.id = m.session_id
       GROUP BY day, s.character_id, m.role`,
    )
    return (since === null ? stmt.all() : stmt.all({ since })) as MessageDayRow[]
  }

  /** 范围内有消息的会话数（跨角色，不重复计） */
  sessionCount(since: string | null): number {
    const stmt = this.db.$client.prepare(
      `WITH ${scopedCte(since)}
       SELECT COUNT(DISTINCT session_id) AS count FROM scoped`,
    )
    const row = (since === null ? stmt.get() : stmt.get({ since })) as { count: number }
    return row.count
  }

  /** 全量活跃本地日（连续天数 / 累计活跃天；不受范围影响） */
  messageActiveDays(): string[] {
    const rows = this.db.$client
      .prepare(
        `SELECT DISTINCT date(created_at, 'localtime') AS day
         FROM messages
         WHERE status = 'complete' AND created_at IS NOT NULL AND json_valid(data)
         ORDER BY day DESC`,
      )
      .all() as { day: string }[]
    return rows.map((row) => row.day)
  }

  characterTotals(since: string | null): CharacterTotalRow[] {
    const stmt = this.db.$client.prepare(
      `WITH ${scopedCte(since)}
       SELECT s.character_id AS characterId,
              c.name AS name,
              COUNT(*) AS messages,
              SUM(CASE WHEN m.role = 'assistant' THEN 1 ELSE 0 END) AS assistant,
              COUNT(DISTINCT m.session_id) AS sessions,
              MAX(m.created_at) AS lastActiveAt
       FROM scoped m
       JOIN sessions s ON s.id = m.session_id
       JOIN characters c ON c.id = s.character_id
       GROUP BY s.character_id, c.name
       ORDER BY messages DESC, s.character_id ASC`,
    )
    return (since === null ? stmt.all() : stmt.all({ since })) as CharacterTotalRow[]
  }

  /** 语音段（只含挂了 voice.file 的文本段）；时长缺失由服务层忽略 */
  voiceSegments(since: string | null): VoiceSegmentRow[] {
    const stmt = this.db.$client.prepare(
      `WITH ${parsedCte(since)}
       SELECT p.message_id AS messageId,
              p.character_id AS characterId,
              date(p.created_at, 'localtime') AS day,
              json_extract(seg.value, '$.text') AS text,
              json_extract(seg.value, '$.voice.durationMs') AS durationMs
       FROM parsed p, json_each(p.doc, '$.segments') seg
       WHERE p.role = 'assistant'
         AND json_extract(seg.value, '$.kind') = 'text'
         AND json_extract(seg.value, '$.voice.file') IS NOT NULL
       ORDER BY p.message_id, seg.key`,
    )
    return (since === null ? stmt.all() : stmt.all({ since })) as VoiceSegmentRow[]
  }

  /** 角色发出的贴纸（sticker 段），按 id 计数 */
  stickerCounts(since: string | null): StickerCountRow[] {
    const stmt = this.db.$client.prepare(
      `WITH ${parsedCte(since)}
       SELECT json_extract(seg.value, '$.sticker.id') AS id,
              COUNT(*) AS count
       FROM parsed p, json_each(p.doc, '$.segments') seg
       WHERE p.role = 'assistant'
         AND json_extract(seg.value, '$.kind') = 'sticker'
       GROUP BY id
       ORDER BY count DESC, id ASC`,
    )
    return (since === null ? stmt.all() : stmt.all({ since })) as StickerCountRow[]
  }

  replyAverages(since: string | null): ReplyAverages {
    const stmt = this.db.$client.prepare(
      `WITH ${parsedCte(since)}
       SELECT AVG(length(p.content)) AS avgReplyLength,
              AVG(p.reasoning_ms) AS avgReasoningMs
       FROM parsed p
       WHERE p.role = 'assistant'`,
    )
    const row = (since === null ? stmt.get() : stmt.get({ since })) as {
      avgReplyLength: number | null
      avgReasoningMs: number | null
    }
    return {
      avgReplyLength: row.avgReplyLength,
      avgReasoningMs: row.avgReasoningMs,
    }
  }

  /** `total` = 全部 active 记忆；`created` = 范围内新增 */
  memoryCounts(since: string | null): MemoryCounts {
    if (since === null) {
      return this.db.$client
        .prepare(
          `SELECT
             COUNT(*) AS total,
             COUNT(*) AS created
           FROM memories
           WHERE status = 'active'`,
        )
        .get() as MemoryCounts
    }
    return this.db.$client
      .prepare(
        `SELECT
           COUNT(*) AS total,
           COALESCE(SUM(CASE WHEN created_at >= @since THEN 1 ELSE 0 END), 0) AS created
         FROM memories
         WHERE status = 'active'`,
      )
      .get({ since }) as MemoryCounts
  }

  /** 全部聊天消息的本地日期跨度（「全部」范围的起点） */
  messageSpan(): { firstDay: string | null; lastDay: string | null } {
    return this.db.$client
      .prepare(
        `SELECT MIN(date(created_at, 'localtime')) AS firstDay,
                MAX(date(created_at, 'localtime')) AS lastDay
         FROM messages
         WHERE status = 'complete' AND created_at IS NOT NULL AND json_valid(data)`,
      )
      .get() as { firstDay: string | null; lastDay: string | null }
  }

  /** 事件/桌宠明细最早的本地日（用于「全部」范围的起点） */
  minStatDay(): string | null {
    const row = this.db.$client
      .prepare(
        `SELECT MIN(day) AS day FROM (
           SELECT day FROM stat_events
           UNION ALL
           SELECT day FROM stat_pet_interactions
         )`,
      )
      .get() as { day: string | null }
    return row.day
  }

  eventDays(sinceDay: string | null): EventDayRow[] {
    if (sinceDay === null) {
      return this.db.$client
        .prepare(
          `SELECT day, kind, reason, COUNT(*) AS count
           FROM stat_events
           GROUP BY day, kind, reason`,
        )
        .all() as EventDayRow[]
    }
    return this.db.$client
      .prepare(
        `SELECT day, kind, reason, COUNT(*) AS count
         FROM stat_events
         WHERE day >= @sinceDay
         GROUP BY day, kind, reason`,
      )
      .all({ sinceDay }) as EventDayRow[]
  }

  eventHours(sinceDay: string | null): EventHourRow[] {
    if (sinceDay === null) {
      return this.db.$client
        .prepare(
          `SELECT hour, COUNT(*) AS count
           FROM stat_events
           GROUP BY hour`,
        )
        .all() as EventHourRow[]
    }
    return this.db.$client
      .prepare(
        `SELECT hour, COUNT(*) AS count
         FROM stat_events
         WHERE day >= @sinceDay
         GROUP BY hour`,
      )
      .all({ sinceDay }) as EventHourRow[]
  }

  eventTypes(sinceDay: string | null): EventTypeRow[] {
    if (sinceDay === null) {
      return this.db.$client
        .prepare(
          `SELECT event, COUNT(*) AS count
           FROM stat_events
           GROUP BY event
           ORDER BY count DESC, event ASC
           LIMIT 5`,
        )
        .all() as EventTypeRow[]
    }
    return this.db.$client
      .prepare(
        `SELECT event, COUNT(*) AS count
         FROM stat_events
         WHERE day >= @sinceDay
         GROUP BY event
         ORDER BY count DESC, event ASC
         LIMIT 5`,
      )
      .all({ sinceDay }) as EventTypeRow[]
  }

  petDays(sinceDay: string | null): PetDayRow[] {
    if (sinceDay === null) {
      return this.db.$client
        .prepare(
          `SELECT day, kind, COUNT(*) AS count
           FROM stat_pet_interactions
           GROUP BY day, kind`,
        )
        .all() as PetDayRow[]
    }
    return this.db.$client
      .prepare(
        `SELECT day, kind, COUNT(*) AS count
         FROM stat_pet_interactions
         WHERE day >= @sinceDay
         GROUP BY day, kind`,
      )
      .all({ sinceDay }) as PetDayRow[]
  }
}
