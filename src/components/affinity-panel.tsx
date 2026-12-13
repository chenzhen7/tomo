import * as React from "react"

import {
  BubbleChatIcon,
  Calendar01Icon,
  CheckmarkCircle02Icon,
  HeartIcon,
  LockKeyIcon,
} from "@hugeicons/core-free-icons"
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react"
import { toast } from "sonner"

import { PetPreview } from "@/components/pet-preview"
import { errorText } from "@/lib/errors"
import { cn } from "@/lib/utils"
import {
  AFFINITY_STAGE_META,
  AFFINITY_STAGES,
  type AffinityPanelView,
} from "@/shared/affinity"

export interface AffinityPanelApi {
  view: (characterId: number) => Promise<AffinityPanelView>
}

/**
 * 角色详情页「关系」栏：阶段、总分、到下一阶段的进度、累计轮数/活跃天数与 14 项里程碑。
 *
 * 每次切到该栏重新挂载即重新拉取；不做跨窗口订阅（在聊天窗口互动后，回来切一次就刷新）。
 */
export function AffinityPanelBody({
  characterId,
  characterName,
  sheetUrl,
  api,
}: {
  characterId: number
  characterName: string
  sheetUrl: string | null
  api: AffinityPanelApi
}) {
  const [view, setView] = React.useState<AffinityPanelView | null>(null)
  const [error, setError] = React.useState<string | null>(null)

  React.useEffect(() => {
    let cancelled = false
    void api
      .view(characterId)
      .then((next) => {
        if (!cancelled) setView(next)
      })
      .catch((err: unknown) => {
        if (cancelled) return
        console.error("[affinity] 加载关系失败:", err)
        setError(errorText(err))
        toast.error(`加载关系失败：${errorText(err)}`)
      })
    return () => {
      cancelled = true
    }
  }, [api, characterId])

  if (error) {
    return (
      <div
        role="alert"
        className="rounded-xl border border-destructive/25 bg-card px-5 py-4 text-sm text-destructive"
      >
        关系数据加载失败：{error}
      </div>
    )
  }
  if (!view) {
    return (
      <div
        role="status"
        className="rounded-xl border bg-card px-5 py-4 text-sm text-muted-foreground"
      >
        正在加载关系…
      </div>
    )
  }

  const achievedCount = view.milestones.filter(
    (m) => m.achievedAt !== null,
  ).length
  const currentStageIndex = AFFINITY_STAGES.indexOf(view.stage)
  const nextStage = AFFINITY_STAGES[currentStageIndex + 1]

  return (
    <div className="@container space-y-6">
      <section className="overflow-hidden rounded-2xl border border-border bg-card">
        <div className="space-y-5 p-5 @lg:p-6">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex min-w-0 items-center gap-3.5">
              <div className="relative shrink-0">
                <PetPreview
                  sheetUrl={sheetUrl}
                  name={characterName}
                  className="size-13 rounded-2xl border bg-muted/30 p-1 text-lg"
                />
                <span
                  aria-hidden="true"
                  className="absolute -right-1 -bottom-1 grid size-5 place-items-center rounded-full bg-card text-stat-rose ring-1 ring-border"
                >
                  <HugeiconsIcon icon={HeartIcon} className="size-3" />
                </span>
              </div>
              <div className="min-w-0">
                <p
                  className="truncate text-xs text-muted-foreground"
                  title={characterName}
                >
                  与 {characterName} 的关系阶段
                </p>
                <h2 className="mt-0.5 text-2xl leading-tight font-semibold tracking-tight">
                  {AFFINITY_STAGE_META[view.stage].label}
                </h2>
              </div>
            </div>
            <div className="ml-auto text-right">
              <p className="text-xs text-muted-foreground">亲密度</p>
              <p className="mt-1 text-3xl leading-none font-semibold tracking-tight tabular-nums">
                {view.score}
              </p>
            </div>
          </div>

          <div>
            <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 text-xs text-muted-foreground">
              <span>
                {nextStage
                  ? `距离「${AFFINITY_STAGE_META[nextStage].label}」还差 ${view.toNext} 分`
                  : "已达到最高阶段"}
              </span>
              {view.nextThreshold !== null && (
                <span className="tabular-nums">
                  目标 {view.nextThreshold} 分
                </span>
              )}
            </div>
            <div
              role="progressbar"
              aria-label="当前关系阶段进度"
              aria-valuenow={view.progressPercent}
              aria-valuemin={0}
              aria-valuemax={100}
              className="h-1.5 overflow-hidden rounded-full bg-muted"
            >
              <div
                className="h-full rounded-full bg-stat-rose transition-[width] duration-300"
                style={{ width: `${view.progressPercent}%` }}
              />
            </div>
          </div>

          {/* 6 阶段路线刻度：清晰呈现当前在关系曲线中的位置 */}
          <ol
            aria-label="关系阶段路线"
            className="grid grid-cols-6 gap-1.5 pt-1"
          >
            {AFFINITY_STAGES.map((stage, index) => {
              const reached = index <= currentStageIndex
              const current = index === currentStageIndex
              const meta = AFFINITY_STAGE_META[stage]
              return (
                <li
                  key={stage}
                  className={cn(
                    "rounded-xl border px-2.5 py-2 text-center transition-colors",
                    current
                      ? "border-foreground/30 bg-muted/60"
                      : reached
                        ? "border-border bg-background"
                        : "border-border/60 bg-muted/20 opacity-60",
                  )}
                >
                  <div
                    className={cn(
                      "text-xs",
                      current
                        ? "font-semibold text-foreground"
                        : reached
                          ? "font-medium text-foreground/85"
                          : "text-muted-foreground",
                    )}
                  >
                    {meta.label}
                  </div>
                  <div className="mt-0.5 text-[10px] text-muted-foreground tabular-nums">
                    {meta.threshold}
                  </div>
                </li>
              )
            })}
          </ol>
        </div>

        <dl className="grid grid-cols-2 divide-x border-t bg-muted/20 py-3">
          <Stat
            icon={BubbleChatIcon}
            label="对话轮数"
            value={view.chatRounds}
            unit="轮"
          />
          <Stat
            icon={Calendar01Icon}
            label="活跃天数"
            value={view.activeDays}
            unit="天"
          />
        </dl>
      </section>

      <section>
        <div className="mb-3 flex items-baseline justify-between gap-3">
          <h3 className="text-base font-semibold">里程碑</h3>
          <span className="text-xs text-muted-foreground tabular-nums">
            已达成{" "}
            <strong className="font-semibold text-foreground">
              {achievedCount}
            </strong>{" "}
            / {view.milestones.length}
          </span>
        </div>
        <ul className="grid gap-2.5 @min-[36rem]:grid-cols-2">
          {view.milestones.map((milestone) => {
            const { achievedAt } = milestone
            const achieved = achievedAt !== null
            return (
              <li
                key={milestone.key}
                className={cn(
                  "flex items-start gap-3 rounded-xl border bg-card p-3.5",
                  achieved && "border-stat-green/30"
                )}
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    "grid size-8 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground",
                    achieved && "bg-stat-green/12 text-stat-green"
                  )}
                >
                  <HugeiconsIcon
                    icon={achieved ? CheckmarkCircle02Icon : LockKeyIcon}
                    className="size-4"
                  />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline justify-between gap-2">
                    <h4 className="text-sm font-medium">{milestone.label}</h4>
                    <span className="shrink-0 text-xs font-medium tabular-nums">
                      +{milestone.points} 分
                    </span>
                  </div>
                  <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                    {milestone.description}
                  </p>
                  <p className="mt-2 text-xs text-muted-foreground tabular-nums">
                    {achieved ? (
                      <time dateTime={achievedAt}>
                        {formatDay(achievedAt)} 达成
                      </time>
                    ) : (
                      "未达成"
                    )}
                  </p>
                </div>
              </li>
            )
          })}
        </ul>
      </section>
    </div>
  )
}

function Stat({
  icon,
  label,
  value,
  unit,
}: {
  icon: IconSvgElement
  label: string
  value: number
  unit: string
}) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 px-4 @lg:px-6">
      <dt className="flex items-center gap-2 text-xs text-muted-foreground">
        <HugeiconsIcon icon={icon} className="size-4" aria-hidden="true" />
        {label}
      </dt>
      <dd className="text-base font-semibold tabular-nums">
        {value}{" "}
        <span className="text-xs font-normal text-muted-foreground">
          {unit}
        </span>
      </dd>
    </div>
  )
}

function formatDay(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ""
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(
    date.getDate()
  ).padStart(2, "0")}`
}
