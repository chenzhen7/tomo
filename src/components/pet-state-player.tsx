import * as React from "react"

import { Alert02Icon, InformationCircleIcon, Loading03Icon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"

import { PetPreview } from "@/components/pet-preview"
import type { MarketPetBody } from "@/lib/market"
import { sheetStateOf } from "@/lib/pet-sheet"
import { usePetSheet } from "@/lib/use-pet-sheet"
import { cn } from "@/lib/utils"
import {
  classifyWebmAspect,
  type WebmAspectRatio,
} from "@/shared/webm-probe"
import {
  PET_STATE_FRAME_MS,
  PET_STATE_LABEL,
  PET_STATE_ROWS,
  WEBM_ALL_STATES,
  WEBM_STATE_LABEL,
  stateDurationMs,
  type PetState,
  type WebmState,
} from "@/shared/pet"
import {
  eventsDriving,
  INTERACTION_DRIVERS,
  isExtraActionKey,
  PET_STATE_KIND,
  WEBM_STATE_KIND,
  type ExtraActionKey,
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

const WEBM_STAGE_BOX_STYLE: Record<WebmAspectRatio, React.CSSProperties> = {
  "1:1": { width: "75%", height: "75%" },
  "3:4": { width: "75%", height: "100%" },
  "4:3": { width: "100%", height: "75%" },
}

/**
 * 方形等比基准展台（契约：docs/contracts/WebM宠物包格式.md §3）。
 * 1:1 占 75%×75%、3:4 占 75%×100%、4:3 占 100%×75%，均底边居中对齐，
 * 切换三种画幅时人物站姿大小与脚底基线恒定。
 *
 * 切换视频时在 `onLoadedData` 解码出首帧前显示通用 loading，不叠加双视频，
 * 避免残影、闪烁封面图或空白帧。
 */
export function WebmStage({
  videoUrl,
  posterUrl,
  alt,
  width,
  height,
  className,
}: {
  videoUrl: string | null
  posterUrl?: string | null
  alt: string
  width?: number
  height?: number
  className?: string
}) {
  const videoRef = React.useRef<HTMLVideoElement>(null)
  const knownAspect =
    width && height ? classifyWebmAspect({ width, height }) : null
  const [loaded, setLoaded] = React.useState<{
    url: string
    aspect: WebmAspectRatio | null
  } | null>(null)

  const hasVideo = videoUrl !== null
  // 卸载或切回静态封面时显式清空 src 并 load()，避免 Chromium 滞留软解管线与帧缓冲
  React.useEffect(() => {
    const video = videoRef.current
    if (!video) return
    return () => {
      video.pause()
      video.removeAttribute("src")
      video.load()
    }
  }, [hasVideo])

  const isReady = Boolean(videoUrl && loaded?.url === videoUrl)
  const resolvedAspect: WebmAspectRatio =
    knownAspect ?? (isReady ? loaded?.aspect : null) ?? "1:1"

  return (
    <div className={cn("relative shrink-0 overflow-visible", className)}>
      {videoUrl ? (
        <>
          <video
            ref={videoRef}
            src={videoUrl}
            muted
            loop
            autoPlay
            playsInline
            onLoadedData={(e) => {
              const v = e.currentTarget
              const detected =
                v.videoWidth > 0 && v.videoHeight > 0
                  ? classifyWebmAspect({ width: v.videoWidth, height: v.videoHeight })
                  : null
              setLoaded({ url: videoUrl, aspect: detected })
            }}
            style={WEBM_STAGE_BOX_STYLE[resolvedAspect]}
            className={cn(
              "absolute bottom-0 left-1/2 -translate-x-1/2 object-contain",
              isReady ? "visible" : "invisible",
            )}
          />
          {!isReady ? (
            <div
              role="status"
              aria-label="动作加载中"
              className="absolute inset-0 flex items-center justify-center text-muted-foreground"
            >
              <HugeiconsIcon icon={Loading03Icon} className="size-5 animate-spin" />
            </div>
          ) : null}
        </>
      ) : posterUrl ? (
        <img
          src={posterUrl}
          alt={alt}
          style={WEBM_STAGE_BOX_STYLE["1:1"]}
          className="absolute bottom-0 left-1/2 -translate-x-1/2 object-contain"
        />
      ) : null}
    </div>
  )
}

/** 市场详情把角色简介与动作列表并排展示，图集加载成功后才允许选动作。 */
export function PetStatePlayer({
  sheetUrl,
  webmBody,
  coverImageUrl,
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
  /** WebM 身体视频清单（市场详情用） */
  webmBody?: MarketPetBody | null
  /** WebM 静态封面图 URL */
  coverImageUrl?: string | null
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
  const [webmTarget, setWebmTarget] = React.useState<WebmState | ExtraActionKey>("idle")
  const [webmVariant, setWebmVariant] = React.useState(0)

  const isWebm = webmBody !== undefined && webmBody !== null
  // 坏图判定只在渲染进程做得出（主进程不解码图片），所以这里读同一份加载结果
  const { sheet, error } = usePetSheet(isWebm ? null : sheetUrl)
  const status = isWebm ? "ready" : sheetStateOf(sheetUrl, sheet, error)

  const webmClips =
    isWebm && !isExtraActionKey(webmTarget) ? (webmBody.states[webmTarget] ?? []) : []
  const activeVideoUrl = isWebm
    ? isExtraActionKey(webmTarget)
      ? webmBody.extras[Number(webmTarget.slice(6))] ?? null
      : webmClips[webmVariant % Math.max(1, webmClips.length)] ??
        webmBody.states.idle?.[0] ??
        null
    : null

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
      ) : isWebm ? (
        <WebmStage
          videoUrl={activeVideoUrl}
          posterUrl={coverImageUrl}
          alt={name}
          className="size-64"
        />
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

        {status === "ready" &&
          (isWebm ? (
            <div className="space-y-2.5">
              <div role="group" aria-label="选择预览动作" className="grid grid-cols-3 gap-2">
                {WEBM_ALL_STATES.map((action) => {
                  const clips = webmBody.states[action] ?? []
                  const available = clips.length > 0
                  const selected = webmTarget === action
                  const label = WEBM_STATE_LABEL[action]
                  const kindLabel = KIND_LABEL[WEBM_STATE_KIND[action]]
                  return (
                    <button
                      key={action}
                      type="button"
                      disabled={!available}
                      aria-pressed={selected}
                      onClick={() => {
                        setWebmTarget(action)
                        setWebmVariant(0)
                      }}
                      title={`${label} · ${kindLabel}`}
                      className={cn(
                        "flex flex-col items-center gap-0.5 rounded-xl border px-2.5 py-2 text-xs transition-colors",
                        !available && "cursor-not-allowed opacity-45",
                        selected
                          ? "border-primary bg-primary font-medium text-primary-foreground"
                          : "border-border text-muted-foreground hover:bg-muted hover:text-foreground",
                      )}
                    >
                      <span>{label}</span>
                      <span className="text-[11px] opacity-70">
                        {available ? (clips.length > 1 ? `${clips.length} 变体` : kindLabel) : "未提供"}
                      </span>
                    </button>
                  )
                })}
              </div>

              {webmClips.length > 1 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] text-muted-foreground">变体：</span>
                  {webmClips.map((url, i) => (
                    <button
                      key={url}
                      type="button"
                      onClick={() => setWebmVariant(i)}
                      className={cn(
                        "rounded-lg border px-2 py-0.5 text-[11px] transition-colors",
                        webmVariant === i
                          ? "border-primary bg-primary text-primary-foreground"
                          : "border-border text-muted-foreground hover:text-foreground",
                      )}
                    >
                      变体 {i + 1}
                    </button>
                  ))}
                </div>
              )}

              {webmBody.extras.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] text-muted-foreground">额外动作：</span>
                  {webmBody.extras.map((url, i) => {
                    const key: ExtraActionKey = `extra:${i}`
                    const selected = webmTarget === key
                    return (
                      <button
                        key={url}
                        type="button"
                        aria-pressed={selected}
                        onClick={() => {
                          setWebmTarget(key)
                          setWebmVariant(0)
                        }}
                        className={cn(
                          "rounded-lg border px-2 py-0.5 text-[11px] transition-colors",
                          selected
                            ? "border-primary bg-primary text-primary-foreground"
                            : "border-border text-muted-foreground hover:text-foreground",
                        )}
                      >
                        额外 {i + 1}
                      </button>
                    )
                  })}
                </div>
              )}
            </div>
          ) : (
            <PetStateChoices state={state} onChange={onChange} />
          ))}
      </div>
    </div>
  )
}
