import * as React from "react"

import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { cn } from "@/lib/utils"
import type {
  CharacterActivity,
  ExpressionStats,
  PetStats,
  StatsKpi,
  VoiceStats,
  WeeklyReport,
} from "@/lib/types"

import { Sparkline } from "./charts"
import {
  characterColor,
  characterInitial,
  fmtAverage,
  fmtDurationMs,
  fmtNumber,
  fmtSeconds,
  fmtShare,
  relativeTime,
  weekRangeLabel,
} from "./format"

/** 分区标题 */
export function SectionHead({ title, hint }: { title: string; hint: string }) {
  return (
    <div className="mt-2 flex flex-wrap items-baseline gap-x-3 gap-y-1">
      <h2 className="text-base font-semibold">{title}</h2>
      <span className="text-xs text-muted-foreground">{hint}</span>
    </div>
  )
}

/** 周报：固定最近 7 天的叙事总结 + Top 3 角色 */
export function WeeklyHero({ weekly }: { weekly: WeeklyReport }) {
  const hasData = weekly.messages > 0 || weekly.petTouches > 0 || weekly.voiceDurationMs > 0

  return (
    <div className="overflow-hidden rounded-4xl bg-gradient-to-br from-stat-accent/12 via-card to-stat-warm/10 p-6 shadow-md ring-1 ring-foreground/5 dark:ring-foreground/10">
      <div className="flex flex-col gap-6 lg:flex-row lg:items-start lg:justify-between">
        <div className="min-w-0">
          <div className="text-xs font-medium tracking-wide text-stat-accent">
            本周小报 · {weekRangeLabel(weekly.startDay, weekly.endDay)}
          </div>
          <h2 className="mt-2 text-xl leading-relaxed font-semibold sm:text-2xl">
            {hasData ? (
              <>
                你和 {weekly.characterCount} 位角色聊了{" "}
                <em className="font-semibold not-italic text-stat-accent">
                  {fmtNumber(weekly.messages)}
                </em>{" "}
                句，
                <br className="hidden sm:block" />
                Agent 完成了{" "}
                <em className="font-semibold not-italic text-stat-accent">
                  {fmtNumber(weekly.assistant)}
                </em>{" "}
                轮回复，桌宠被你戳了{" "}
                <em className="font-semibold not-italic text-stat-accent">
                  {fmtNumber(weekly.petTouches)}
                </em>{" "}
                次。
              </>
            ) : (
              "这一周还没有记录，和角色说句话或让 Agent 跑一轮试试。"
            )}
          </h2>
          <p className="mt-2 text-xs text-muted-foreground">
            这些数字只留在你的电脑里，不上传、不参与任何排行。
          </p>
          <div className="mt-4 flex flex-wrap gap-2 text-xs">
            <Chip>活跃 {weekly.activeDays} / 7 天</Chip>
            <Chip>连续 {weekly.streak} 天</Chip>
            <Chip>语音 {fmtDurationMs(weekly.voiceDurationMs)}</Chip>
            <Chip>新记忆 +{weekly.newMemories} 条</Chip>
          </div>
        </div>

        <div className="w-full shrink-0 lg:w-72">
          <div className="mb-2 text-xs text-muted-foreground">本周角色</div>
          {weekly.characters.length === 0 ? (
            <p className="text-xs text-muted-foreground">还没有聊天记录</p>
          ) : (
            <ul className="flex flex-col gap-2">
              {weekly.characters.map((character) => {
                const color = characterColor(character.characterId, character.name)
                return (
                  <li key={character.characterId} className="flex items-center gap-2.5">
                    <span
                      className="flex size-8 shrink-0 items-center justify-center rounded-full text-xs font-medium text-white/90"
                      style={{ background: color }}
                    >
                      {characterInitial(character.name)}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-medium">{character.name}</div>
                      <div className="truncate text-[11px] text-muted-foreground tabular-nums">
                        {character.messages} 条 · {character.voiceMessages} 段语音
                      </div>
                    </div>
                    <Sparkline values={character.sparkline} color={color} />
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      </div>
    </div>
  )
}

function Chip({ children }: { children: React.ReactNode }) {
  return (
    <span className="rounded-full bg-background/70 px-2.5 py-1 text-muted-foreground ring-1 ring-foreground/5 dark:bg-background/40 dark:ring-foreground/10">
      {children}
    </span>
  )
}

export function KpiRow({ kpi }: { kpi: StatsKpi }) {
  const items = [
    {
      value: kpi.todayEvents,
      unit: "个事件",
      label: "今日收到的事件",
      detail: `已播放 ${fmtNumber(kpi.todayPlayed)} 次`,
    },
    {
      value: kpi.todayPlayed,
      unit: "次播放",
      label: "今日播放的声音",
      detail: `其中 AI 语音 ${fmtNumber(kpi.todayAiVoice)} 条`,
    },
    {
      value: kpi.weekMessages,
      unit: "条消息",
      label: "本周聊天消息",
      detail: `来自 ${kpi.weekCharacters} 位角色 · ${kpi.weekSessions} 个会话`,
    },
    {
      value: kpi.streak,
      unit: "天",
      label: "连续使用",
      detail: `本周活跃 ${kpi.weekActiveDays} / 7 天`,
      accent: true,
    },
  ]

  return (
    <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
      {items.map((item) => (
        <Card key={item.label} size="sm">
          <CardContent>
            <div
              className={cn(
                "text-2xl font-semibold tabular-nums",
                item.accent && "text-stat-accent"
              )}
            >
              {fmtNumber(item.value)}{" "}
              <span className="text-xs font-normal text-muted-foreground">{item.unit}</span>
            </div>
            <div className="mt-1 text-xs text-muted-foreground">{item.label}</div>
            <div className="mt-0.5 text-[11px] text-muted-foreground/80">{item.detail}</div>
          </CardContent>
        </Card>
      ))}
    </div>
  )
}

export function PetCard({ pet, rangeLabel }: { pet: PetStats; rangeLabel: string }) {
  return (
    <Card size="sm">
      <CardContent>
        <CardDescription>桌宠互动 · {rangeLabel}</CardDescription>
        <div className="mt-1 text-2xl font-semibold tabular-nums">
          {fmtNumber(pet.total)} <span className="text-xs font-normal text-muted-foreground">次</span>
        </div>
        <div className="mt-3 flex flex-col gap-1.5 text-xs">
          <StatRow label="被戳一下" value={pet.clicks} />
          <StatRow label="被拖动" value={pet.drags} />
          <StatRow label="双击打开快速聊天" value={pet.doubleClicks} />
        </div>
        <p className="mt-3 text-[11px] text-muted-foreground">
          另有 {fmtNumber(pet.bubbles)} 条台词气泡上屏
        </p>
      </CardContent>
    </Card>
  )
}

export function VoiceCard({ voice, rangeLabel }: { voice: VoiceStats; rangeLabel: string }) {
  const voiceShare = voice.replyShare
  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle>语音</CardTitle>
        <CardDescription>{rangeLabel}的合成与占比</CardDescription>
      </CardHeader>
      <CardContent>
        <div className="text-2xl font-semibold tabular-nums">
          {fmtNumber(voice.segments)}{" "}
          <span className="text-xs font-normal text-muted-foreground">段语音</span>
        </div>
        <div className="mt-3 flex h-2 overflow-hidden rounded-full bg-muted">
          <span
            className="h-full bg-stat-warm"
            style={{ width: `${Math.min(100, voiceShare * 100)}%` }}
          />
        </div>
        <div className="mt-1.5 flex items-center justify-between text-[11px] text-muted-foreground">
          <span>语音回复 {fmtShare(voiceShare)}</span>
          <span>文字 {fmtShare(1 - voiceShare)}</span>
        </div>
        <div className="mt-3 flex flex-col gap-1.5 text-xs">
          <StatRow label="合成字数" value={`${fmtNumber(voice.chars)} 字`} />
          <StatRow label="音频时长" value={fmtDurationMs(voice.durationMs)} />
        </div>
      </CardContent>
    </Card>
  )
}

export function CharacterTable({
  characters,
  rangeLabel,
  className,
}: {
  characters: CharacterActivity[]
  rangeLabel: string
  className?: string
}) {
  return (
    <Card size="sm" className={className}>
      <CardHeader>
        <CardTitle>角色活跃</CardTitle>
        <CardDescription>{rangeLabel} · 按消息数排列</CardDescription>
      </CardHeader>
      <CardContent>
        {characters.length === 0 ? (
          <p className="py-3 text-xs text-muted-foreground">还没有聊天记录</p>
        ) : (
          <div className="flex flex-col">
            <div className="grid grid-cols-[minmax(0,1fr)_44px_44px_56px] items-center gap-2 border-b border-border pb-1.5 text-[11px] text-muted-foreground">
              <span>角色</span>
              <span className="text-right">消息</span>
              <span className="text-right">语音</span>
              <span className="text-right">最近</span>
            </div>
            {characters.map((character) => (
              <div
                key={character.characterId}
                className="grid grid-cols-[minmax(0,1fr)_44px_44px_56px] items-center gap-2 py-2 text-xs"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span
                    className="flex size-7 shrink-0 items-center justify-center rounded-full text-[11px] font-medium text-white/90"
                    style={{
                      background: characterColor(character.characterId, character.name),
                    }}
                  >
                    {characterInitial(character.name)}
                  </span>
                  <div className="min-w-0">
                    <div className="truncate font-medium">{character.name}</div>
                    <div className="text-[10px] text-muted-foreground">
                      {character.sessions} 个会话
                    </div>
                  </div>
                </div>
                <span className="text-right tabular-nums">{fmtNumber(character.messages)}</span>
                <span className="text-right tabular-nums text-muted-foreground">
                  {character.voiceMessages}
                </span>
                <span className="text-right text-[11px] text-muted-foreground">
                  {relativeTime(character.lastActiveAt)}
                </span>
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  )
}

export function ExpressionCard({
  expression,
  rangeLabel,
  className,
}: {
  expression: ExpressionStats
  rangeLabel: string
  className?: string
}) {
  return (
    <Card size="sm" className={className}>
      <CardHeader>
        <CardTitle>表达方式</CardTitle>
        <CardDescription>{rangeLabel}的贴纸、记忆与回复节奏</CardDescription>
      </CardHeader>
      <CardContent>
        <div className="flex flex-col gap-1.5 text-xs">
          <StatRow label="发出的贴纸" value={`${fmtNumber(expression.stickersSent)} 张`} />
          <StatRow
            label="最常用"
            value={
              expression.topSticker
                ? `${expression.topSticker.id} ×${expression.topSticker.count}`
                : "—"
            }
          />
          <StatRow label="长期记忆" value={`${fmtNumber(expression.memories)} 条`} />
          <StatRow label="新增记忆" value={`+${fmtNumber(expression.newMemories)} 条`} />
          <StatRow label="平均回复长度" value={fmtAverage(expression.avgReplyLength)} />
          <StatRow label="平均思考耗时" value={fmtSeconds(expression.avgReasoningMs)} />
        </div>
      </CardContent>
    </Card>
  )
}

function StatRow({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <span className="text-muted-foreground">{label}</span>
      <span className="shrink-0 tabular-nums">{value}</span>
    </div>
  )
}
