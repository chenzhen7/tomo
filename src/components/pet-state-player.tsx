import * as React from "react"

import { Alert02Icon, InformationCircleIcon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"

import { PetPreview } from "@/components/pet-preview"
import { sheetStateOf } from "@/lib/pet-sheet"
import { usePetSheet } from "@/lib/use-pet-sheet"
import { cn } from "@/lib/utils"
import {
  PET_STATE_FRAME_MS,
  PET_STATE_LABEL,
  PET_STATE_ROWS,
  stateDurationMs,
  type PetState,
} from "@/shared/pet"
import {
  eventsDriving,
  INTERACTION_DRIVERS,
  PET_STATE_KIND,
  type PetStateKind,
} from "@/shared/pet-action"

const KIND_LABEL: Record<PetStateKind, string> = {
  base: "基础态",
  transient: "瞬时态",
  drag: "拖拽态",
}

/**
 * 毫秒 → 秒。规范表的单位是 ms，但界面上「840」要用户自己去换算，看不懂；
 * 固定一位小数是为了让九个格子的数字等宽对齐（0.7s / 1.0s / 1.2s 竖着看成一列）。
 */
function seconds(ms: number): string {
  return `${(ms / 1000).toFixed(1)}s`
}

/**
 * 状态格的悬停说明：**事件源与事件之外的来源都要报**（契约 §4）。
 *
 * 只报事件不算撒谎，但**隐瞒了一半**——`waving` 不只是 `session-start` 的，
 * 用户点一下宠物它也会挥手、闲着没事也会自己挥。两句都是反查出来的
 * （`eventsDriving` / `INTERACTION_DRIVERS`），不手写。
 */
function stateTitle(
  kind: PetStateKind,
  driving: readonly string[],
  interaction: readonly string[],
): string {
  const sources = [
    ...(driving.length > 0 ? [`由 ${driving.join("、")} 触发`] : []),
    ...(interaction.length > 0 ? [`${interaction.join("、")}时播放`] : []),
  ]
  return [KIND_LABEL[kind], ...sources].join(" · ")
}

/**
 * 提示框：一个图标 + 一段话。本地角色详情页与市场详情**同一个意思长得一样**
 * （「为什么没有宠物」在两处是同一句话），所以样式也只留一份。
 */
export function PetNotice({
  variant = "info",
  align = "start",
  children,
}: {
  variant?: "info" | "error"
  /** 多行文字时图标对齐首行；一行文字旁边带按钮时行高被按钮撑大，居中才不会显得偏高 */
  align?: "start" | "center"
  children: React.ReactNode
}) {
  return (
    <div
      className={cn(
        "flex gap-2 rounded-xl border px-3 py-2.5 text-xs leading-relaxed",
        align === "center" && "items-center",
        variant === "error"
          ? "border-destructive/40"
          : "border-border text-muted-foreground",
      )}
    >
      <HugeiconsIcon
        icon={variant === "error" ? Alert02Icon : InformationCircleIcon}
        className={cn(
          "size-3.5 shrink-0",
          align === "start" && "mt-0.5",
          variant === "error" && "text-destructive",
        )}
      />
      <span className="min-w-0">{children}</span>
    </div>
  )
}

/** 市场详情只列动作参数，本地角色另附每个动作的首帧。 */
export function PetStateChoices({
  state,
  onChange,
  thumbnailUrl,
}: {
  state: PetState
  onChange: (next: PetState) => void
  thumbnailUrl?: string
}) {
  return (
    <div
      role="group"
      aria-label="选择预览动作"
      className={thumbnailUrl ? "pet-studio-choices" : "grid grid-cols-3 gap-2"}
    >
      {PET_STATE_ROWS.map((action) => {
        const selected = state === action
        const label = PET_STATE_LABEL[action]
        const timing = `${PET_STATE_FRAME_MS[action].length} 帧 · ${seconds(stateDurationMs(action))}`
        const sources = stateTitle(PET_STATE_KIND[action], eventsDriving(action), INTERACTION_DRIVERS[action])
        return (
          <button
            key={action}
            type="button"
            aria-pressed={selected}
            aria-label={label}
            aria-description={`${timing}，${sources}`}
            onClick={() => onChange(action)}
            title={`${label} · ${timing}\n${sources}`}
            className={thumbnailUrl ? "pet-studio-choice" : cn(
              "flex flex-col items-center gap-0.5 rounded-xl border px-3 py-2 text-xs transition-colors",
              selected
                ? "border-primary bg-primary font-medium text-primary-foreground"
                : "border-border text-muted-foreground hover:bg-muted hover:text-foreground",
            )}
          >
            {thumbnailUrl && (
              <span aria-hidden="true">
                <PetPreview sheetUrl={thumbnailUrl} name={label} state={action} className="size-9" />
              </span>
            )}
            <span>{label}</span>
            {!thumbnailUrl && <span className="text-xs tabular-nums opacity-70">{timing}</span>}
          </button>
        )
      })}
    </div>
  )
}

/** 市场详情把角色简介与动作列表并排展示，图集加载成功后才允许选动作。 */
export function PetStatePlayer({
  sheetUrl,
  name,
  state,
  onChange,
  children,
  notice,
  emptyCaption = "还没有宠物",
  emptyAction,
}: {
  /** 图集 URL；`null` = 没有图集（不是加载失败） */
  sheetUrl: string | null
  /** 角色名，仅用于无图/坏图时的首字占位与无障碍标签 */
  name: string
  /** 当前选中的动作（受控） */
  state: PetState
  onChange: (state: PetState) => void
  /** 右栏、说明与格子之上的调用方内容（名称 / 简介 / 规格…） */
  children?: React.ReactNode
  /** **没有图集时**右栏的说明；其余三态不渲染它（解不开由组件自己报原因） */
  notice?: React.ReactNode
  /** 无图时左边空框里的第二行 */
  emptyCaption?: string
  /** 无图时左边空框里的动作——入口贴着它作用的对象 */
  emptyAction?: React.ReactNode
}) {
  // 坏图判定只在渲染进程做得出（主进程不解码图片），所以这里读同一份加载结果
  const { sheet, error } = usePetSheet(sheetUrl)
  const status = sheetStateOf(sheetUrl, sheet, error)

  return (
    <div className="flex items-start gap-5">
      {status === "loading" ? (
        /* 骨架而不是空白：几百 KB 的整图要下几秒，空框看着就是坏了 */
        <div className="aspect-[12/13] h-65 shrink-0 animate-pulse rounded-2xl bg-muted" />
      ) : status === "missing" ? (
        <div className="flex aspect-[12/13] h-65 shrink-0 select-none flex-col items-center justify-center gap-3 rounded-2xl border border-dashed border-border text-muted-foreground">
          <span className="flex flex-col items-center gap-1.5">
            <span className="text-2xl font-medium opacity-40">{name.slice(0, 1)}</span>
            <span className="text-xs">{emptyCaption}</span>
          </span>
          {emptyAction}
        </div>
      ) : status === "broken" ? (
        <div className="flex aspect-[12/13] h-65 shrink-0 flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-destructive/50 text-destructive">
          <HugeiconsIcon icon={Alert02Icon} className="size-6" />
          <span className="text-xs">图集无法渲染</span>
        </div>
      ) : (
        /* 只画宠物，不铺底色：那层底色是给"框"用的，而宠物窗口里本来就什么都没有——
           桌面上看到的就是这只宠物浮在桌面背景上，这里预览的也该是同一件事 */
        <PetPreview
          sheetUrl={sheetUrl}
          name={name}
          state={state}
          animate
          className="aspect-[12/13] h-65"
        />
      )}

      <div className="flex min-w-0 flex-1 flex-col gap-3">
        {children}
        {status === "missing" ? notice : null}
        {status === "broken" ? (
          <PetNotice variant="error">
            <b className="font-medium text-destructive">{error}</b>
          </PetNotice>
        ) : null}

        {status === "ready" && <PetStateChoices state={state} onChange={onChange} />}
      </div>
    </div>
  )
}
