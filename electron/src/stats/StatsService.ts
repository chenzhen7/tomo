import type { PetInteractionKind } from "../../../src/shared/pet"
import {
  addLocalDays,
  computeStreak,
  dailyBuckets,
  dayKeyToDate,
  localDayKey,
  monthlyBuckets,
  outcomeToStat,
  rangeDays,
  STATS_RETENTION_DAYS,
  type BucketDef,
  type ChatBucket,
  type ChatStats,
  type CharacterActivity,
  type EventBucket,
  type EventStats,
  type PetStats,
  type SkipReasonSlice,
  type StatsRange,
  type StatsView,
  type VoiceStats,
  type WeeklyCharacter,
  type WeeklyReport,
} from "../../../src/shared/stats"
import type { AgentId, RecentEvent } from "../../../src/shared/types"
import type { StatsRepository } from "../database/repository/StatsRepository"

interface StatsServiceDeps {
  repo: StatsRepository
  /** 事件统计只跟当前 Agent 走（与运行状态页一致） */
  currentAgent: () => AgentId
  /** 测试注入固定时间；默认取系统时间 */
  now?: () => Date
}

const sum = (values: number[]): number => values.reduce((acc, n) => acc + n, 0)

/** 去掉空白后的字符数（Array.from 按码点算，避免 emoji 被拆成两半） */
function charCount(text: string): number {
  return Array.from(text.replace(/\s+/gu, "")).length
}

/**
 * 统计服务：写入明细流水 + 组装页面视图。
 *
 * 统计是非关键旁路——写入失败只 warn，绝不阻断播放、聊天或桌宠交互。
 * 分子表只存本地日/小时；聊天口径从 messages 现算。
 */
export class StatsService {
  private readonly repo: StatsRepository
  private readonly currentAgent: () => AgentId
  private readonly now: () => Date

  constructor(deps: StatsServiceDeps) {
    this.repo = deps.repo
    this.currentAgent = deps.currentAgent
    this.now = deps.now ?? (() => new Date())
    // 保留期只在启动（构造）时清理一次；失败不阻断启动
    const cutoff = localDayKey(addLocalDays(this.now(), -STATS_RETENTION_DAYS))
    try {
      this.repo.pruneBefore(cutoff)
    } catch (err) {
      console.warn("[stats] 清理过期明细失败：", err)
    }
  }

  /** 事件终态入流水；`queued` 被 outcomeToStat 过滤掉 */
  recordEvent(entry: RecentEvent): void {
    // 非当前 Agent 的事件在总线门控处就丢弃了；这里再挡一次，避免切换瞬间的竞态
    if (entry.agent !== this.currentAgent()) return
    const stat = outcomeToStat(entry.outcome)
    if (!stat) return
    const at = new Date(entry.at)
    try {
      this.repo.insertEvent({
        day: localDayKey(at),
        hour: at.getHours(),
        agent: entry.agent,
        event: entry.event,
        kind: stat.kind,
        reason: stat.reason,
      })
    } catch (err) {
      console.warn("[stats] 记录事件失败：", err)
    }
  }

  recordPetInteraction(kind: PetInteractionKind): void {
    try {
      this.repo.insertPetInteraction(localDayKey(this.now()), kind)
    } catch (err) {
      console.warn("[stats] 记录桌宠互动失败：", err)
    }
  }

  getView(range: StatsRange): StatsView {
    const now = this.now()
    const today = localDayKey(now)
    const weekDefs = dailyBuckets(7, now, "weekday")
    const weekStartDay = weekDefs[0].key
    const weekKeys = new Set(weekDefs.map((def) => def.key))
    const weekSinceIso = dayKeyToDate(weekStartDay).toISOString()

    const { bucketDefs, sinceIso, sinceDay } = this.resolveRange(range, now, today)

    // ---- 事件与桌宠（明细表，最多回溯保留窗口）
    const eventRows = this.repo.eventDays(sinceDay)
    const petRows = this.repo.petDays(sinceDay)
    const hourlyRows = this.repo.eventHours(sinceDay)
    const typeRows = this.repo.eventTypes(sinceDay)

    // ---- 聊天（从消息文档现算）
    const messageRows = this.repo.messageDays(sinceIso)
    const voiceRows = this.repo.voiceSegments(sinceIso)
    const stickerRows = this.repo.stickerCounts(sinceIso)
    const characterRows = this.repo.characterTotals(sinceIso)
    const averages = this.repo.replyAverages(sinceIso)
    const memories = this.repo.memoryCounts(sinceIso)
    const weekMemories = this.repo.memoryCounts(weekSinceIso)
    const sessions = this.repo.sessionCount(sinceIso)
    const weekSessions = this.repo.sessionCount(weekSinceIso)
    const allActiveDays = this.repo.messageActiveDays()
    const streak = computeStreak(allActiveDays, today)

    // ---- 事件
    const bucketKeyForDay = (day: string): string =>
      range === "all" ? day.slice(0, 7) : day

    const eventByKey = new Map<string, { played: number; skipped: number }>()
    const skipReasons = new Map<string, number>()
    let eventTotal = 0
    let playedTotal = 0
    let skippedTotal = 0
    for (const row of eventRows) {
      const key = bucketKeyForDay(row.day)
      const bucket = eventByKey.get(key) ?? { played: 0, skipped: 0 }
      const played = row.kind === "played" || row.kind === "ai-played"
      if (played) bucket.played += row.count
      else bucket.skipped += row.count
      eventByKey.set(key, bucket)
      eventTotal += row.count
      if (played) playedTotal += row.count
      else skippedTotal += row.count
      if (!played) {
        // 跳过原因：AI 失败聚成一片，保证「跳过总数 = 各片之和」
        const reason = row.kind === "skipped" ? (row.reason ?? "unknown") : "ai-error"
        skipReasons.set(reason, (skipReasons.get(reason) ?? 0) + row.count)
      }
    }

    const eventBuckets: EventBucket[] = bucketDefs.map((def) => {
      const bucket = eventByKey.get(def.key)
      return {
        ...def,
        played: bucket?.played ?? 0,
        skipped: bucket?.skipped ?? 0,
      }
    })

    const hourly = new Array<number>(24).fill(0)
    for (const row of hourlyRows) {
      if (row.hour >= 0 && row.hour < 24) hourly[row.hour] = row.count
    }

    const skipReasonSlices: SkipReasonSlice[] = [...skipReasons.entries()]
      .map(([reason, count]) => ({ reason, count }))
      .sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason))

    const events: EventStats = {
      total: eventTotal,
      played: playedTotal,
      skipped: skippedTotal,
      buckets: eventBuckets,
      skipReasons: skipReasonSlices,
      hourly,
      types: typeRows.map((row) => ({ event: row.event, count: row.count })),
    }

    // ---- 桌宠
    const petCounts = new Map<string, number>()
    for (const row of petRows) {
      petCounts.set(row.kind, (petCounts.get(row.kind) ?? 0) + row.count)
    }
    const pet: PetStats = {
      clicks: petCounts.get("click") ?? 0,
      drags: petCounts.get("drag") ?? 0,
      doubleClicks: petCounts.get("double-click") ?? 0,
      bubbles: petCounts.get("bubble") ?? 0,
      total: 0,
    }
    pet.total = pet.clicks + pet.drags + pet.doubleClicks + pet.bubbles

    // ---- 聊天
    const chatByKey = new Map<string, { messages: number; assistant: number }>()
    const chatDays = new Set<string>()
    const weekChatDays = new Set<string>()
    const weekCharacters = new Set<number>()
    const weeklyMessagesByCharacter = new Map<number, number[]>()
    let messagesTotal = 0
    let userTotal = 0
    let assistantTotal = 0
    let weekMessages = 0
    for (const row of messageRows) {
      const key = bucketKeyForDay(row.day)
      const bucket = chatByKey.get(key) ?? { messages: 0, assistant: 0 }
      bucket.messages += row.count
      if (row.role === "assistant") bucket.assistant += row.count
      chatByKey.set(key, bucket)

      chatDays.add(row.day)
      messagesTotal += row.count
      if (row.role === "user") userTotal += row.count
      else assistantTotal += row.count

      if (weekKeys.has(row.day)) {
        weekMessages += row.count
        weekChatDays.add(row.day)
        weekCharacters.add(row.characterId)
        const index = weekDefs.findIndex((def) => def.key === row.day)
        const sparkline = weeklyMessagesByCharacter.get(row.characterId) ?? new Array(7).fill(0)
        sparkline[index] += row.count
        weeklyMessagesByCharacter.set(row.characterId, sparkline)
      }
    }

    // 语音：段/字数/真实时长/按桶的有语音消息数
    const voiceMessageIds = new Set<number>()
    const voiceMessagesByBucket = new Map<string, Set<number>>()
    const voiceMessagesByCharacter = new Map<number, Set<number>>()
    const weekVoiceMessagesByCharacter = new Map<number, Set<number>>()
    let voiceChars = 0
    let voiceDurationMs = 0
    let weekVoiceDurationMs = 0
    for (const row of voiceRows) {
      const key = bucketKeyForDay(row.day)
      const bucket = voiceMessagesByBucket.get(key) ?? new Set<number>()
      bucket.add(row.messageId)
      voiceMessagesByBucket.set(key, bucket)

      const byCharacter = voiceMessagesByCharacter.get(row.characterId) ?? new Set<number>()
      byCharacter.add(row.messageId)
      voiceMessagesByCharacter.set(row.characterId, byCharacter)

      voiceMessageIds.add(row.messageId)
      voiceChars += charCount(row.text ?? "")
      if (row.durationMs !== null && Number.isFinite(row.durationMs) && row.durationMs > 0) {
        voiceDurationMs += row.durationMs
        if (weekKeys.has(row.day)) weekVoiceDurationMs += row.durationMs
      }
      if (weekKeys.has(row.day)) {
        const weekByCharacter =
          weekVoiceMessagesByCharacter.get(row.characterId) ?? new Set<number>()
        weekByCharacter.add(row.messageId)
        weekVoiceMessagesByCharacter.set(row.characterId, weekByCharacter)
      }
    }

    const chatBuckets: ChatBucket[] = bucketDefs.map((def) => {
      const bucket = chatByKey.get(def.key)
      return {
        ...def,
        messages: bucket?.messages ?? 0,
        assistant: bucket?.assistant ?? 0,
        voiceMessages: voiceMessagesByBucket.get(def.key)?.size ?? 0,
      }
    })

    const voice: VoiceStats = {
      segments: voiceRows.length,
      chars: voiceChars,
      durationMs: voiceDurationMs,
      replyShare: assistantTotal > 0 ? voiceMessageIds.size / assistantTotal : 0,
    }

    const characterActivities: CharacterActivity[] = characterRows.map((row) => ({
      characterId: row.characterId,
      name: row.name,
      messages: row.messages,
      sessions: row.sessions,
      voiceMessages: voiceMessagesByCharacter.get(row.characterId)?.size ?? 0,
      lastActiveAt: row.lastActiveAt,
    }))

    const chat: ChatStats = {
      buckets: chatBuckets,
      messages: messagesTotal,
      user: userTotal,
      assistant: assistantTotal,
      sessions,
      activeDays: allActiveDays.length,
      streak,
      voice,
      characters: characterActivities,
      expression: {
        stickersSent: sum(stickerRows.map((row) => row.count)),
        topSticker: stickerRows[0]
          ? { id: stickerRows[0].id, count: stickerRows[0].count }
          : null,
        memories: memories.total,
        newMemories: memories.created,
        avgReplyLength: averages.avgReplyLength,
        avgReasoningMs: averages.avgReasoningMs,
      },
    }

    // ---- 周报（固定最近 7 天，与范围无关）
    let weekAssistant = 0
    let weekPetTouches = 0
    for (const row of messageRows) {
      if (weekKeys.has(row.day) && row.role === "assistant") weekAssistant += row.count
    }
    for (const row of petRows) {
      if (row.day >= weekStartDay && row.kind !== "bubble") weekPetTouches += row.count
    }

    const weeklyCharacters: WeeklyCharacter[] = characterRows
      .map((row) => ({
        characterId: row.characterId,
        name: row.name,
        messages: sum(weeklyMessagesByCharacter.get(row.characterId) ?? [0]),
        voiceMessages: weekVoiceMessagesByCharacter.get(row.characterId)?.size ?? 0,
        sparkline: weeklyMessagesByCharacter.get(row.characterId) ?? new Array(7).fill(0),
      }))
      .filter((row) => row.messages > 0)
      .sort((a, b) => b.messages - a.messages)
      .slice(0, 3)

    const weekly: WeeklyReport = {
      startDay: weekStartDay,
      endDay: today,
      messages: weekMessages,
      assistant: weekAssistant,
      petTouches: weekPetTouches,
      activeDays: weekChatDays.size,
      streak,
      characterCount: weekCharacters.size,
      voiceDurationMs: weekVoiceDurationMs,
      newMemories: weekMemories.created,
      characters: weeklyCharacters,
    }

    // ---- KPI
    let todayEvents = 0
    let todayPlayed = 0
    let todayAiVoice = 0
    for (const row of eventRows) {
      if (row.day !== today) continue
      todayEvents += row.count
      if (row.kind === "played" || row.kind === "ai-played") todayPlayed += row.count
      if (row.kind === "ai-played") todayAiVoice += row.count
    }

    return {
      range,
      generatedAt: now.toISOString(),
      weekly,
      kpi: {
        todayEvents,
        todayPlayed,
        todayAiVoice,
        weekMessages,
        weekCharacters: weekCharacters.size,
        weekSessions,
        weekActiveDays: weekChatDays.size,
        streak,
      },
      events,
      pet,
      chat,
      empty: eventTotal === 0 && pet.total === 0 && messagesTotal === 0,
    }
  }

  /** 范围起点：7/30 天按日；全部从最早一条数据所在月按月 */
  private resolveRange(
    range: StatsRange,
    now: Date,
    today: string,
  ): { bucketDefs: BucketDef[]; sinceIso: string | null; sinceDay: string | null } {
    const days = rangeDays(range)
    if (days !== null) {
      const defs = dailyBuckets(days, now, days === 7 ? "weekday" : "date")
      const startDay = defs[0].key
      return {
        bucketDefs: defs,
        sinceDay: startDay,
        sinceIso: dayKeyToDate(startDay).toISOString(),
      }
    }

    const span = this.repo.messageSpan()
    const minStatDay = this.repo.minStatDay()
    const starts = [span.firstDay, minStatDay].filter(
      (day): day is string => day !== null,
    )
    if (starts.length === 0) {
      return { bucketDefs: [], sinceIso: null, sinceDay: null }
    }
    const startDay = starts.sort()[0]
    return {
      bucketDefs: monthlyBuckets(startDay, today),
      sinceDay: startDay,
      sinceIso: dayKeyToDate(startDay).toISOString(),
    }
  }
}
