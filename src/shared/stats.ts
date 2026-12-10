/**
 * 统计页契约：范围、视图形状与日期分桶纯函数。
 *
 * 口径约定：
 * - 所有「日」都是**本地日**（YYYY-MM-DD），跨时区/DST 用本地日期构造器加减，
 *   不用毫秒算术（`+86400000` 会在 DST 那天多/少一小时）。
 * - 事件/桌宠明细最多回溯 `STATS_RETENTION_DAYS` 天；聊天按消息 `created_at` 全量可回溯。
 * - 周报固定最近 7 天，与本页范围切换无关。
 */

import type { AgentId, EventOutcome } from "./types"
import type { AbstractEvent } from "./events"

export type StatsRange = "7d" | "30d" | "all"

export const STATS_RANGES: { value: StatsRange; label: string }[] = [
  { value: "7d", label: "近 7 天" },
  { value: "30d", label: "近 30 天" },
  { value: "all", label: "全部" },
]

export function isStatsRange(value: unknown): value is StatsRange {
  return value === "7d" || value === "30d" || value === "all"
}

/** 事件/桌宠流水保留天数：只在启动时清理一次 */
export const STATS_RETENTION_DAYS = 180

// ---------------------------------------------------------------- 视图

export type EventStatKind = "played" | "ai-played" | "ai-error" | "skipped"

export interface StatsBucketBase {
  /** 日桶 = YYYY-MM-DD；月桶 = YYYY-MM */
  key: string
  label: string
}

export interface EventBucket extends StatsBucketBase {
  played: number
  skipped: number
}

export interface ChatBucket extends StatsBucketBase {
  messages: number
  assistant: number
  /** 有语音的 assistant 消息数（不是语音段数） */
  voiceMessages: number
}

export interface SkipReasonSlice {
  /** skipped 的原始原因码；AI 失败聚合为 `ai-error` */
  reason: string
  count: number
}

export interface EventTypeSlice {
  event: string
  count: number
}

export interface EventStats {
  total: number
  /** 固定音频 + AI 成功 */
  played: number
  /** 跳过 + AI 失败 */
  skipped: number
  buckets: EventBucket[]
  /** 已按 count 降序 */
  skipReasons: SkipReasonSlice[]
  /** 24 格，本地 0-23 点 */
  hourly: number[]
  /** Top 5，已按 count 降序 */
  types: EventTypeSlice[]
}

export interface PetStats {
  total: number
  clicks: number
  drags: number
  doubleClicks: number
  bubbles: number
}

export interface VoiceStats {
  segments: number
  /** 合成字数（去掉空白后的字符数） */
  chars: number
  /** 仅累计有真实时长的段；旧数据缺失直接忽略 */
  durationMs: number
  /** 有语音的 assistant 消息 / 全部 assistant 消息；无回复时为 0 */
  replyShare: number
}

export interface CharacterActivity {
  characterId: number
  name: string
  messages: number
  sessions: number
  voiceMessages: number
  /** ISO；该范围内没有消息时为 null */
  lastActiveAt: string | null
}

export interface ExpressionStats {
  stickersSent: number
  /** 库里只有 sticker_id，没有名字 */
  topSticker: { id: string; count: number } | null
  /** 当前长期记忆总条数（active） */
  memories: number
  /** 范围内新增 */
  newMemories: number
  /** assistant 平均正文长度（字符数）；无回复为 null */
  avgReplyLength: number | null
  /** assistant 平均思考耗时（ms）；无数据为 null */
  avgReasoningMs: number | null
}

export interface ChatStats {
  buckets: ChatBucket[]
  messages: number
  user: number
  assistant: number
  /** 范围内有消息的会话数 */
  sessions: number
  activeDays: number
  /** 活跃天数的当前连续值（固定口径：今天没消息则从昨天倒推） */
  streak: number
  voice: VoiceStats
  /** 按消息数降序 */
  characters: CharacterActivity[]
  expression: ExpressionStats
}

export interface WeeklyCharacter {
  characterId: number
  name: string
  messages: number
  voiceMessages: number
  /** 固定 7 天，最早在前 */
  sparkline: number[]
}

export interface WeeklyReport {
  /** 固定最近 7 个本地日 */
  startDay: string
  endDay: string
  messages: number
  /** assistant 消息数（“Agent 完成了 N 轮回复”） */
  assistant: number
  /** click + drag + double-click（不含气泡） */
  petTouches: number
  activeDays: number
  streak: number
  /** 本周有消息的角色数（characters 只列 Top 3） */
  characterCount: number
  voiceDurationMs: number
  newMemories: number
  /** Top 3，按消息数降序 */
  characters: WeeklyCharacter[]
}

export interface StatsKpi {
  todayEvents: number
  todayPlayed: number
  todayAiVoice: number
  weekMessages: number
  weekCharacters: number
  weekSessions: number
  weekActiveDays: number
  streak: number
}

export interface StatsView {
  range: StatsRange
  /** ISO */
  generatedAt: string
  weekly: WeeklyReport
  kpi: StatsKpi
  events: EventStats
  pet: PetStats
  chat: ChatStats
  /** 该范围内没有任何事件/桌宠/消息 */
  empty: boolean
}

// ---------------------------------------------------------------- 采集映射

export interface EventStatRecord {
  at: Date
  agent: AgentId
  event: AbstractEvent
  kind: EventStatKind
  reason: string | null
}

/**
 * 事件结局 → 统计行。`queued` 是中间态（同一事件稍后必有终态），返回 null 不记，
 * 否则一个事件会落两行；`non-voice` 本来就不参与音频，也不进语音统计。
 */
export function outcomeToStat(
  outcome: EventOutcome,
): { kind: EventStatKind; reason: string | null } | null {
  switch (outcome.kind) {
    case "played":
      return { kind: "played", reason: null }
    case "ai-played":
      return { kind: "ai-played", reason: null }
    case "ai-error":
      return { kind: "ai-error", reason: null }
    case "skipped":
      return { kind: "skipped", reason: outcome.reason }
    case "queued":
    case "non-voice":
      return null
  }
}

// ---------------------------------------------------------------- 日期纯函数

const pad2 = (value: number): string => String(value).padStart(2, "0")

/** 本地 YYYY-MM-DD */
export function localDayKey(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`
}

/** 本地 YYYY-MM */
export function localMonthKey(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}`
}

/** 当天本地 00:00 */
export function startOfLocalDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate())
}

/** 本地日期加减；用构造器而不是毫秒算术，DST 那天也落在同一个本地时刻 */
export function addLocalDays(date: Date, days: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days)
}

/** YYYY-MM-DD → 本地 00:00；格式非法直接报错，不猜 */
export function dayKeyToDate(day: string): Date {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day)
  if (!match) throw new Error(`非法的本地日期：${day}`)
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
  if (localDayKey(date) !== day) throw new Error(`非法的本地日期：${day}`)
  return date
}

export interface BucketDef {
  key: string
  label: string
}

const WEEKDAY_LABELS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"]

/** 最近 N 个本地日（含今天），最早在前 */
export function dailyBuckets(
  days: number,
  now: Date,
  style: "weekday" | "date",
): BucketDef[] {
  const buckets: BucketDef[] = []
  const today = startOfLocalDay(now)
  for (let offset = days - 1; offset >= 0; offset--) {
    const date = addLocalDays(today, -offset)
    buckets.push({
      key: localDayKey(date),
      label:
        style === "weekday"
          ? WEEKDAY_LABELS[date.getDay()]
          : `${date.getMonth() + 1}/${date.getDate()}`,
    })
  }
  return buckets
}

/** 覆盖 [fromDay, toDay] 的月桶（含首尾所在月），最早在前 */
export function monthlyBuckets(fromDay: string, toDay: string): BucketDef[] {
  const from = dayKeyToDate(fromDay)
  const to = dayKeyToDate(toDay)
  if (from > to) return []
  const buckets: BucketDef[] = []
  let year = from.getFullYear()
  let month = from.getMonth()
  while (year < to.getFullYear() || (year === to.getFullYear() && month <= to.getMonth())) {
    buckets.push({ key: `${year}-${pad2(month + 1)}`, label: `${year}/${month + 1}` })
    month += 1
    if (month === 12) {
      month = 0
      year += 1
    }
  }
  return buckets
}

export function rangeDays(range: StatsRange): number | null {
  if (range === "7d") return 7
  if (range === "30d") return 30
  return null
}

/**
 * 连续活跃天数：从今天倒推；今天还没消息则从昨天开始（不把“今天还没聊”算成断档）。
 * `days` 里有重复/乱序都无所谓，内部去重。
 */
export function computeStreak(days: Iterable<string>, today: string): number {
  const active = new Set(days)
  let cursor = dayKeyToDate(today)
  if (!active.has(today)) {
    cursor = addLocalDays(cursor, -1)
    if (!active.has(localDayKey(cursor))) return 0
  }
  let streak = 0
  while (active.has(localDayKey(cursor))) {
    streak += 1
    cursor = addLocalDays(cursor, -1)
  }
  return streak
}

/** 最忙的连续 N 小时窗口；全为 0 时返回 null */
export function pickBusiestHourWindow(
  hourly: number[],
  size = 3,
): { startHour: number; endHour: number } | null {
  if (hourly.length < size) return null
  let bestStart = -1
  let bestTotal = 0
  for (let start = 0; start + size <= hourly.length; start++) {
    let total = 0
    for (let i = start; i < start + size; i++) total += hourly[i]
    if (total > bestTotal) {
      bestTotal = total
      bestStart = start
    }
  }
  return bestStart < 0 ? null : { startHour: bestStart, endHour: bestStart + size }
}
