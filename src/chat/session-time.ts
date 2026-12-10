const DAY_MS = 24 * 60 * 60 * 1000

export type SessionGroup = "今天" | "昨天" | "更早"

function startOfDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
}

/** 相差几个本地日历日；非法日期返回 null。四舍五入兜住夏令时的 23/25 小时 */
function daysSince(date: Date, now: Date): number | null {
  if (Number.isNaN(date.getTime())) return null
  return Math.round((startOfDay(now) - startOfDay(date)) / DAY_MS)
}

/** 会话列表按本地日历日分组；日期坏掉归「更早」 */
export function groupOf(iso: string, now: Date): SessionGroup {
  const days = daysSince(new Date(iso), now)
  if (days === null) return "更早"
  if (days <= 0) return "今天"
  if (days === 1) return "昨天"
  return "更早"
}

/**
 * 今天/昨天只给时刻（组标题已经说明了日子），更早给月/日。
 * 手写补零而不是 toLocale*：列表宽度固定，输出必须与运行环境的 locale 无关。
 */
export function formatUpdated(iso: string, now: Date): string {
  const date = new Date(iso)
  const days = daysSince(date, now)
  if (days === null) return ""
  const pad = (value: number) => String(value).padStart(2, "0")
  return days <= 1
    ? `${pad(date.getHours())}:${pad(date.getMinutes())}`
    : `${pad(date.getMonth() + 1)}/${pad(date.getDate())}`
}

/**
 * 消息流里的时间条（微信式）：同一天只给时刻，昨天加「昨天」，更早给日期，跨年再补年份。
 * 手写补零而不是 toLocale*：输出必须与运行环境的 locale 无关。
 */
export function formatMessageTime(iso: string, now: Date): string {
  const date = new Date(iso)
  const days = daysSince(date, now)
  if (days === null) return ""
  const pad = (value: number) => String(value).padStart(2, "0")
  const clock = `${pad(date.getHours())}:${pad(date.getMinutes())}`
  if (days <= 0) return clock
  if (days === 1) return `昨天 ${clock}`
  const monthDay = `${date.getMonth() + 1}月${date.getDate()}日`
  return date.getFullYear() === now.getFullYear()
    ? `${monthDay} ${clock}`
    : `${date.getFullYear()}年${monthDay} ${clock}`
}

/** 微信与上一条间隔超过 5 分钟才画一条时间 */
export const MESSAGE_TIME_GAP_MS = 5 * 60 * 1000

/** 首条、跨天或与上一条间隔够久时，在这条消息上方居中画时间 */
export function shouldShowMessageTime(
  currentIso: string,
  previousIso: string | null,
): boolean {
  const current = new Date(currentIso)
  if (Number.isNaN(current.getTime())) return false
  if (previousIso === null) return true
  const previous = new Date(previousIso)
  if (Number.isNaN(previous.getTime())) return true
  if (daysSince(current, previous) !== 0) return true
  return current.getTime() - previous.getTime() >= MESSAGE_TIME_GAP_MS
}
