import * as React from "react"

import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { backend, toastError } from "@/lib/backend"
import {
  STATS_RANGES,
  type StatsRange,
  type StatsView,
} from "@/lib/types"
import { cn } from "@/lib/utils"
import { pickBusiestHourWindow } from "@/shared/stats"
import {
  CharacterTable,
  ExpressionCard,
  KpiRow,
  PetCard,
  SectionHead,
  VoiceCard,
  WeeklyHero,
} from "@/components/stats/cards"
import {
  Donut,
  HourlyHeatmap,
  RankBars,
  StackedBars,
  TrendLine,
} from "@/components/stats/charts"
import {
  eventTypeLabel,
  skipReasonLabel,
} from "@/components/stats/format"

const RANGE_LABEL: Record<StatsRange, string> = {
  "7d": "近 7 天",
  "30d": "近 30 天",
  all: "全部",
}

/** 跳过原因环每片的颜色，按切片顺序循环 */
const SLICE_COLORS = [
  "var(--stat-ink)",
  "var(--stat-accent)",
  "var(--stat-warm)",
  "var(--stat-green)",
  "var(--stat-rose)",
  "var(--chart-3)",
]

/** 统计页：本周小报 + 事件与桌宠 + 聊天与语音（数据只在本机计算） */
export function StatsPage() {
  const [range, setRange] = React.useState<StatsRange>("7d")
  const [view, setView] = React.useState<StatsView | null>(null)
  const [failed, setFailed] = React.useState(false)
  // 请求序号：切范围/聚焦可能并发，晚到的旧响应不能覆盖新范围的数据
  const requestRef = React.useRef(0)
  const lastLoadedAtRef = React.useRef(0)

  const load = React.useCallback(() => {
    const requestId = ++requestRef.current
    lastLoadedAtRef.current = Date.now()
    void backend()
      .getStatsView(range)
      .then((next) => {
        if (requestId !== requestRef.current) return
        setView(next)
        setFailed(false)
      })
      .catch((err) => {
        if (requestId !== requestRef.current) return
        setFailed(true)
        console.error("[stats] 加载统计失败:", err)
        toastError("加载统计")(err)
      })
  }, [range])

  React.useEffect(() => {
    load()
  }, [load])

  // 窗口重新聚焦时节流刷新（10s 冷却）：避免切窗口频繁阻塞主进程跑统计 SQL
  React.useEffect(() => {
    const onFocus = () => {
      if (Date.now() - lastLoadedAtRef.current < 10_000) return
      load()
    }
    window.addEventListener("focus", onFocus)
    return () => window.removeEventListener("focus", onFocus)
  }, [load])

  const rangeLabel = RANGE_LABEL[range]
  // 切范围后旧视图还在：用「视图范围 ≠ 当前范围」表示更新中，不必维护 loading 状态
  const loading = view !== null && view.range !== range
  const busiest = view ? pickBusiestHourWindow(view.events.hourly) : null

  return (
    <div className="flex min-h-full flex-col">
      <header className="sticky top-0 z-10 flex flex-wrap items-center justify-between gap-3 border-b border-border bg-background/95 px-6 py-3 backdrop-blur">
        <div>
          <div className="flex items-baseline gap-2">
            <h1 className="text-base font-semibold">统计</h1>
            {loading && (
              <span className="text-[11px] text-muted-foreground">更新中…</span>
            )}
          </div>
          <p className="text-xs text-muted-foreground">
            事件、桌宠、聊天与语音的使用记录 · 只存在本机
          </p>
        </div>
        <div
          className="flex items-center gap-1 rounded-lg bg-muted p-1"
          role="group"
          aria-label="统计范围"
        >
          {STATS_RANGES.map((option) => (
            <button
              key={option.value}
              type="button"
              onClick={() => setRange(option.value)}
              aria-pressed={range === option.value}
              className={cn(
                "rounded-md px-2.5 py-1 text-xs transition-colors",
                range === option.value
                  ? "bg-background font-medium text-foreground shadow-sm"
                  : "text-muted-foreground hover:text-foreground"
              )}
            >
              {option.label}
            </button>
          ))}
        </div>
      </header>

      {view === null ? (
        <div className="flex flex-1 items-center justify-center p-10 text-sm text-muted-foreground">
          {failed
            ? "统计加载失败，切换范围或重新打开本页时会重试。"
            : "正在读取本机记录…"}
        </div>
      ) : (
        <div className="mx-auto flex w-full max-w-5xl flex-col gap-4 px-6 py-6">
          <WeeklyHero weekly={view.weekly} />
          <KpiRow kpi={view.kpi} />

          <SectionHead title="事件与桌宠" hint="Agent 的工作节奏，以及宠物的反应" />
          <div className="grid gap-4 lg:grid-cols-3">
            <ChartCard
              className="lg:col-span-2"
              title="事件趋势"
              description={`每天收到的事件 · ${rangeLabel}`}
              action={
                <div className="flex items-center gap-3 text-[11px] text-muted-foreground">
                  <LegendDot color="var(--stat-ink)" label="已播放" />
                  <LegendDot color="var(--stat-skip)" label="跳过" />
                </div>
              }
            >
              <StackedBars
                items={view.events.buckets.map((bucket) => ({
                  label: bucket.label,
                  played: bucket.played,
                  skipped: bucket.skipped,
                }))}
              />
            </ChartCard>

            <ChartCard
              title="跳过原因"
              description={`收到但没发声 · ${rangeLabel}`}
            >
              <Donut
                unit="次"
                slices={view.events.skipReasons.map((slice, index) => ({
                  label: skipReasonLabel(slice.reason),
                  value: slice.count,
                  color: SLICE_COLORS[index % SLICE_COLORS.length],
                }))}
              />
            </ChartCard>
          </div>

          <ChartCard
            title="工作时段"
            description={`${rangeLabel}事件发生的小时分布`}
            action={
              busiest && (
                <span className="rounded-full bg-muted px-2.5 py-1 text-[11px] text-muted-foreground">
                  最忙 {busiest.startHour}–{busiest.endHour} 点
                </span>
              )
            }
          >
            <HourlyHeatmap hourly={view.events.hourly} />
          </ChartCard>

          <div className="grid gap-4 md:grid-cols-2">
            <PetCard pet={view.pet} rangeLabel={rangeLabel} />
            <ChartCard title="事件类型" description={`${rangeLabel} Top 5`}>
              <div className="pt-1">
                <RankBars
                  emptyText="还没有收到事件"
                  items={view.events.types.map((type) => ({
                    label: eventTypeLabel(type.event),
                    value: type.count,
                  }))}
                />
              </div>
            </ChartCard>
          </div>

          <SectionHead title="聊天与语音" hint="和角色说了多少话，用什么方式说" />
          <div className="grid gap-4 lg:grid-cols-3">
            <ChartCard
              className="lg:col-span-2"
              title="消息趋势"
              description={`每天发出的消息 · ${rangeLabel}`}
              action={
                <div className="flex items-center gap-3 text-[11px] text-muted-foreground">
                  <LegendDot color="var(--stat-accent)" label="消息" />
                </div>
              }
            >
              <TrendLine
                items={view.chat.buckets.map((bucket) => ({
                  label: bucket.label,
                  value: bucket.messages,
                }))}
              />
            </ChartCard>

            <VoiceCard voice={view.chat.voice} rangeLabel={rangeLabel} />
          </div>

          <div className="grid gap-4 lg:grid-cols-5">
            <CharacterTable
              className="lg:col-span-3"
              characters={view.chat.characters}
              rangeLabel={rangeLabel}
            />
            <ExpressionCard
              className="lg:col-span-2"
              expression={view.chat.expression}
              rangeLabel={rangeLabel}
            />
          </div>

          <p className="mt-2 text-[11px] leading-relaxed text-muted-foreground">
            事件与桌宠明细保留最近 180 天；聊天按消息创建时间统计，内容与语音取当前选中的消息版本。
            所有数字只在本机计算，不上传。
          </p>
        </div>
      )}
    </div>
  )
}

function ChartCard({
  title,
  description,
  action,
  className,
  children,
}: {
  title: string
  description: string
  action?: React.ReactNode
  className?: string
  children: React.ReactNode
}) {
  return (
    <Card size="sm" className={className}>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        <CardDescription>{description}</CardDescription>
        {action && <CardAction>{action}</CardAction>}
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  )
}

function LegendDot({ color, label }: { color: string; label: string }) {
  return (
    <span className="flex items-center gap-1">
      <span className="size-2 rounded-full" style={{ background: color }} />
      {label}
    </span>
  )
}
