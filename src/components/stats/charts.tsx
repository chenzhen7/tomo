import * as React from "react"

import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  Cell,
  Pie,
  PieChart,
  XAxis,
  YAxis,
} from "recharts"

import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@/components/ui/chart"
import { cn } from "@/lib/utils"

/** 统计图表：堆叠柱/趋势/甜甜圈用 shadcn chart（Recharts）；
 *  热力图、排行条、迷你趋势线没有对应形态，保持纯 HTML/SVG 自绘。
 *  全部零数据安全，不出现 NaN/Infinity。 */

/** 横轴统一抽稀策略：30 天/多月时避免标签挤成一团 */
const X_AXIS_PROPS = {
  tickLine: false,
  axisLine: false,
  tickMargin: 8,
  minTickGap: 16,
  interval: "preserveStartEnd",
} as const

interface BucketDatum {
  label: string
  played: number
  skipped: number
}

const EVENT_CONFIG = {
  played: { label: "已播放", color: "var(--stat-ink)" },
  skipped: { label: "跳过", color: "var(--stat-skip)" },
} satisfies ChartConfig

/** 堆叠柱：已播放（深）+ 跳过（浅），合计即每天收到的事件 */
export function StackedBars({ items }: { items: BucketDatum[] }) {
  return (
    <ChartContainer config={EVENT_CONFIG} className="aspect-auto h-36 w-full">
      <BarChart
        data={items}
        margin={{ top: 4, right: 2, bottom: 0, left: 2 }}
        barCategoryGap="22%"
      >
        <XAxis dataKey="label" {...X_AXIS_PROPS} />
        <YAxis hide />
        <ChartTooltip cursor={false} content={<ChartTooltipContent />} />
        <Bar
          dataKey="played"
          stackId="events"
          fill="var(--color-played)"
          maxBarSize={28}
        />
        <Bar
          dataKey="skipped"
          stackId="events"
          fill="var(--color-skipped)"
          maxBarSize={28}
          radius={[3, 3, 0, 0]}
        />
      </BarChart>
    </ChartContainer>
  )
}

/** 单线趋势（消息/语音）：面积 + 折线 */
export function TrendLine({
  items,
  color = "var(--stat-accent)",
}: {
  items: { label: string; value: number }[]
  color?: string
}) {
  // SVG 的 url(#id) 不能带 useId 的冒号
  const fillId = React.useId().replace(/:/g, "")
  const config = { value: { label: "消息", color } } satisfies ChartConfig

  if (items.length === 0) {
    return (
      <div className="flex h-32 items-center justify-center text-xs text-muted-foreground">
        还没有数据
      </div>
    )
  }

  return (
    <ChartContainer config={config} className="aspect-auto h-32 w-full">
      <AreaChart
        data={items}
        margin={{ top: 4, right: 2, bottom: 0, left: 2 }}
      >
        <defs>
          <linearGradient id={fillId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={color} stopOpacity="0.22" />
            <stop offset="100%" stopColor={color} stopOpacity="0" />
          </linearGradient>
        </defs>
        <XAxis dataKey="label" {...X_AXIS_PROPS} />
        <YAxis hide />
        <ChartTooltip
          cursor={false}
          content={<ChartTooltipContent indicator="line" />}
        />
        <Area
          dataKey="value"
          type="monotone"
          stroke={color}
          strokeWidth={1.5}
          fill={`url(#${fillId})`}
          dot={false}
          activeDot={{ r: 3, strokeWidth: 0 }}
        />
      </AreaChart>
    </ChartContainer>
  )
}

interface Slice {
  label: string
  value: number
  color: string
}

/** 甜甜圈：跳过原因占比（中空圆环 + 图例） */
export function Donut({ slices, unit }: { slices: Slice[]; unit: string }) {
  const total = slices.reduce((sum, slice) => sum + slice.value, 0)
  const config = Object.fromEntries(
    slices.map((slice) => [slice.label, { label: slice.label, color: slice.color }])
  ) satisfies ChartConfig

  return (
    <div className="flex items-center gap-5">
      <div className="relative size-28 shrink-0">
        {total > 0 ? (
          <ChartContainer config={config} className="aspect-auto size-full">
            <PieChart>
              <ChartTooltip
                cursor={false}
                content={<ChartTooltipContent nameKey="label" hideLabel />}
              />
              <Pie
                data={slices}
                dataKey="value"
                nameKey="label"
                innerRadius="60%"
                outerRadius="96%"
                strokeWidth={0}
                isAnimationActive={false}
              >
                {slices.map((slice) => (
                  <Cell key={slice.label} fill={slice.color} />
                ))}
              </Pie>
            </PieChart>
          </ChartContainer>
        ) : (
          <div className="size-full rounded-full bg-muted" role="img" aria-label="没有跳过的事件" />
        )}
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
          <span className="text-lg font-semibold tabular-nums">{total}</span>
          <span className="text-[10px] text-muted-foreground">{unit}</span>
        </div>
      </div>
      <ul className="flex min-w-0 flex-1 flex-col gap-1.5 text-xs">
        {slices.length === 0 ? (
          <li className="text-muted-foreground">没有跳过的事件</li>
        ) : (
          slices.map((slice) => (
            <li key={slice.label} className="flex items-center gap-2">
              <span
                className="size-2 shrink-0 rounded-full"
                style={{ background: slice.color }}
              />
              <span className="min-w-0 flex-1 truncate text-muted-foreground">
                {slice.label}
              </span>
              <span className="tabular-nums">{slice.value}</span>
            </li>
          ))
        )}
      </ul>
    </div>
  )
}

/** 24 小时热力条：越深越忙 */
export function HourlyHeatmap({ hourly }: { hourly: number[] }) {
  const max = Math.max(1, ...hourly)
  return (
    <div>
      <div className="flex gap-1">
        {hourly.map((value, hour) => {
          const percent = Math.round((value / max) * 70)
          return (
            <div
              key={hour}
              className="h-7 flex-1 rounded-[3px]"
              title={`${hour}:00 – ${hour + 1}:00 · ${value} 个事件`}
              style={{
                background:
                  value === 0
                    ? "var(--muted)"
                    : `color-mix(in oklch, var(--stat-accent) ${percent}%, var(--muted))`,
              }}
            />
          )
        })}
      </div>
      <div className="mt-1 flex justify-between text-[10px] text-muted-foreground tabular-nums">
        <span>0 点</span>
        <span>6 点</span>
        <span>12 点</span>
        <span>18 点</span>
        <span>23 点</span>
      </div>
    </div>
  )
}

/** 排行条：事件类型 Top 5 */
export function RankBars({
  items,
  emptyText = "还没有数据",
}: {
  items: { label: string; value: number }[]
  emptyText?: string
}) {
  if (items.length === 0) {
    return <p className="py-4 text-xs text-muted-foreground">{emptyText}</p>
  }
  const max = Math.max(1, ...items.map((item) => item.value))
  return (
    <ul className="flex flex-col gap-2.5">
      {items.map((item) => (
        <li key={item.label} className="flex items-center gap-3 text-xs">
          <span className="w-24 shrink-0 truncate text-muted-foreground" title={item.label}>
            {item.label}
          </span>
          <span className="h-2 flex-1 overflow-hidden rounded-full bg-muted">
            <span
              className="block h-full rounded-full bg-stat-accent"
              style={{ width: `${(item.value / max) * 100}%` }}
            />
          </span>
          <span className="w-10 shrink-0 text-right tabular-nums">{item.value}</span>
        </li>
      ))}
    </ul>
  )
}

/** 周报里的迷你趋势线 */
export function Sparkline({
  values,
  color,
  className,
}: {
  values: number[]
  color: string
  className?: string
}) {
  const max = Math.max(1, ...values)
  const points = values.map((value, index) => {
    const x = values.length <= 1 ? 32 : (index / (values.length - 1)) * 64
    const y = 18 - (value / max) * 14
    return `${x},${y}`
  })
  return (
    <svg
      viewBox="0 0 64 20"
      preserveAspectRatio="none"
      className={cn("h-5 w-16", className)}
      aria-hidden
    >
      <polyline
        points={points.join(" ")}
        fill="none"
        stroke={color}
        strokeWidth="1.5"
        strokeLinejoin="round"
        strokeLinecap="round"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  )
}
