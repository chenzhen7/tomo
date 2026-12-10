/**
 * 搭话契约（唯一事实源）：每日上限、静默窗口、轮询/抖动时长、各亲密挡位的沉默间隔，
 * 以及 Prompt 指令与时间格式化纯函数。规则见 docs/contracts/搭话契约.md。
 *
 * 主进程调度器、设置仓储与单元测试共用本文件；不要在任何一侧另写一份数字。
 */

import { AFFINITY_STAGES, type AffinityStage } from "./affinity"

/** 每位用户每天最多发起几次搭话；同时是「最多尝试几次」的硬上限（失败也扣） */
export const NUDGE_DAILY_LIMIT = 3

/** 本地时间 00:00–08:00 不发送；静默期内调度器连检查都不做 */
export const NUDGE_QUIET_START_HOUR = 0
export const NUDGE_QUIET_END_HOUR = 8

/** 调度器轮询间隔 */
export const NUDGE_TICK_MS = 10 * 60 * 1000

/** 到期后再随机等待的上限，让多条搭话自然错开、时间更像真人 */
export const NUDGE_JITTER_MAX_MS = 15 * 60 * 1000

/** 各挡位「沉默满多久才允许搭话」；关系越近间隔越短 */
export const NUDGE_INTERVAL_HOURS: Record<AffinityStage, number> = {
  acquaintance: 48,
  familiar: 36,
  close: 24,
  trusted: 12,
  intimate: 8,
  bonded: 6,
}

/** 每日额度分桶：本地日期 + 已消耗次数 */
export interface NudgeBudget {
  day: string
  count: number
}

export function nudgeIntervalMs(stage: AffinityStage): number {
  return NUDGE_INTERVAL_HOURS[stage] * 60 * 60 * 1000
}

/** 本地时间是否落在静默窗口内（含起点、不含终点） */
export function isNudgeQuietAt(at: Date): boolean {
  const hour = at.getHours()
  return hour >= NUDGE_QUIET_START_HOUR && hour < NUDGE_QUIET_END_HOUR
}

/** 本地日期键（YYYY-MM-DD），每日额度按它分桶 */
export function localDayKey(at: Date): string {
  return `${at.getFullYear()}-${pad2(at.getMonth() + 1)}-${pad2(at.getDate())}`
}

/** 本地时间 `YYYY-MM-DD HH:mm`（与历史消息时间前缀同口径） */
export function formatLocalDateTime(at: Date): string {
  return (
    `${at.getFullYear()}-${pad2(at.getMonth() + 1)}-${pad2(at.getDate())} ` +
    `${pad2(at.getHours())}:${pad2(at.getMinutes())}`
  )
}

/**
 * 间隔时长的人话：不足 1 小时按分钟（普通聊天里常有秒回），
 * 不足 48 小时按小时，之后按天。调用方保证差值非负。
 */
export function formatGapDuration(durationMs: number): string {
  const minutes = Math.max(1, Math.floor(durationMs / 60_000))
  if (minutes < 60) return `${minutes} 分钟`
  const hours = Math.floor(minutes / 60)
  return hours < 48 ? `${hours} 小时` : `${Math.floor(hours / 24)} 天`
}

/** 普通聊天只在间隔达到这个时长才注入时间上下文；连续对话不打扰模型 */
export const TIME_CONTEXT_MIN_GAP_HOURS = 6

/**
 * 本轮时间上下文（尾部【系统指令】块）。历史消息不再逐条带时间戳，
 * 模型只从这里获得「现在」与「距上次用户开口」的时间感。
 * 没有可用的上一条用户消息（首轮、时间缺失）时只给当前时间。
 */
export function buildTimeContext(input: {
  now: Date
  lastUserAt?: string | null
}): string {
  const lines = ["【系统指令】", `现在是 ${formatLocalDateTime(input.now)}。`]
  if (input.lastUserAt) {
    const lastUserAt = parseLastUserAt(input.lastUserAt)
    const gap = Math.max(0, input.now.getTime() - lastUserAt.getTime())
    lines.push(
      `上次和用户说话是 ${formatLocalDateTime(lastUserAt)}，（隔了约 ${formatGapDuration(gap)}）。`,
    )
  }
  return lines.join("\n")
}

/**
 * 普通聊天的时间上下文：间隔不足阈值、或没有上一条用户消息（首轮）时返回 null。
 * 搭话不经过这里——它总是需要时间上下文。
 */
export function buildChatTimeContext(input: {
  now: Date
  lastUserAt?: string | null
}): string | null {
  if (!input.lastUserAt) return null
  const lastUserAt = parseLastUserAt(input.lastUserAt)
  const gap = Math.max(0, input.now.getTime() - lastUserAt.getTime())
  if (gap < TIME_CONTEXT_MIN_GAP_HOURS * 3_600_000) return null
  return buildTimeContext(input)
}

function parseLastUserAt(value: string): Date {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) {
    throw new Error(`上次用户消息时间非法：${value}`)
  }
  return date
}

/**
 * 主动搭话的尾部系统指令 = 时间上下文 + 主动开口要求。
 * 措辞由产品确认（docs/contracts/搭话契约.md §4）。
 */
export function buildProactiveInstruction(input: {
  now: Date
  lastUserAt: string
}): string {
  return [
    buildTimeContext(input),
    "请主动发起一次对话：像真人一样自然开口，一到两句话，符合你的人格；",
    "可以提到记忆或之前聊过的事；",
  ].join("\n")
}

/** 挡位序号：超期比例同分时，关系更近的先发 */
export function nudgeStageIndex(stage: AffinityStage): number {
  return AFFINITY_STAGES.indexOf(stage)
}

/**
 * 超期比例 = 沉默时长 ÷ 挡位间隔。跨挡位比较「谁更该被想起」，
 * 让 12 小时没说话的羁绊和 4 天没说话的初识处在同一把尺子上。
 * 时间非法或还没到期返回 null。
 */
export function nudgeOverdueRatio(input: {
  lastUserAt: string
  stage: AffinityStage
  now: Date
}): number | null {
  const lastUserAt = new Date(input.lastUserAt)
  if (Number.isNaN(lastUserAt.getTime())) return null
  const interval = nudgeIntervalMs(input.stage)
  const silence = input.now.getTime() - lastUserAt.getTime()
  if (silence < interval) return null
  return silence / interval
}

/** 调度器与 ChatService 共用的「额度已用完」哨兵：它不该进错误日志 */
export class NudgeBudgetExhaustedError extends Error {
  constructor() {
    super("今日搭话次数已用完")
    this.name = "NudgeBudgetExhaustedError"
  }
}

function pad2(value: number): string {
  return String(value).padStart(2, "0")
}
