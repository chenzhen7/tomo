/** 统计页的展示纯函数：数字、时长、相对时间、配色与文案映射 */

import { eventMeta } from "@/lib/types"

const numberFormat = new Intl.NumberFormat("zh-CN")

export function fmtNumber(value: number): string {
  return numberFormat.format(value)
}

/** 0..1 → 百分比；0 保留 0% */
export function fmtShare(share: number): string {
  if (!Number.isFinite(share) || share <= 0) return "0%"
  return `${Math.round(share * 100)}%`
}

export function fmtDurationMs(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "0 分钟"
  const minutes = Math.round(ms / 60_000)
  if (minutes < 1) return "不到 1 分钟"
  if (minutes < 60) return `${minutes} 分钟`
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return rest === 0 ? `${hours} 小时` : `${hours} 小时 ${rest} 分钟`
}

/** 思考耗时：秒，保留一位小数 */
export function fmtSeconds(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return "—"
  return `${(ms / 1000).toFixed(1)} 秒`
}

export function fmtAverage(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "—"
  return `${Math.round(value)} 字`
}

/** ISO → 相对时间（角色表的「最近」） */
export function relativeTime(iso: string | null): string {
  if (!iso) return "—"
  const sec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000))
  if (sec < 60) return "刚刚"
  const min = Math.floor(sec / 60)
  if (min < 60) return `${min} 分钟前`
  const hour = Math.floor(min / 60)
  if (hour < 24) return `${hour} 小时前`
  return `${Math.floor(hour / 24)} 天前`
}

/** YYYY-MM-DD → 「11 月 5 日」 */
export function dayLabel(day: string): string {
  const [, month, date] = day.split("-")
  if (!month || !date) return day
  return `${Number(month)} 月 ${Number(date)} 日`
}

/** 周报的日期区间文案 */
export function weekRangeLabel(startDay: string, endDay: string): string {
  if (!startDay || !endDay) return ""
  return `${dayLabel(startDay)} – ${dayLabel(endDay)}`
}

/** 角色的稳定色相（0–360）：同一角色在各页配色一致，卡片舞台的背景光晕也用它 */
export function characterHue(characterId: number, name: string): number {
  let hash = characterId * 67
  for (const char of name) hash = (hash + char.codePointAt(0)!) * 31
  return ((hash % 360) + 360) % 360
}

/** 角色头像底色：按 id 稳定取色，同一角色各页一致 */
export function characterColor(characterId: number, name: string): string {
  return `oklch(0.68 0.11 ${characterHue(characterId, name)})`
}

/** 角色头像里的首字 */
export function characterInitial(name: string): string {
  return Array.from(name)[0] ?? "?"
}

const SKIP_REASON_LABELS: Record<string, string> = {
  debounce: "同事件防抖",
  cooldown: "播放间隔",
  "no-audio": "无音频绑定",
  "no-character": "未激活角色",
  muted: "已静音",
  "queue-full": "队列已满",
  "ai-error": "AI 语音失败",
  unknown: "其他",
}

export function skipReasonLabel(reason: string): string {
  return SKIP_REASON_LABELS[reason] ?? reason
}

export function eventTypeLabel(event: string): string {
  return eventMeta(event).label
}
