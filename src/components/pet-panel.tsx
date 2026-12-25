import * as React from "react"

import { Alert02Icon, Folder01Icon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"

import { PetPreview } from "@/components/pet-preview"
import { PetNotice, WebmStage } from "@/components/pet-state-player"
import { classifyWebmAspect } from "@/shared/webm-probe"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { backend, toastError } from "@/lib/backend"
import { sheetStateOf } from "@/lib/pet-sheet"
import { usePetSheet } from "@/lib/use-pet-sheet"
import { cn } from "@/lib/utils"
import { eventMeta, type CharacterInfo } from "@/lib/types"
import {
  PET_SHEET_COLUMNS,
  PET_STATE_FRAME_MS,
  PET_STATE_LABEL,
  PET_STATE_ROWS,
  WEBM_ALL_STATES,
  WEBM_STATE_LABEL,
  deriveSheetGeometry,
  webmSemanticPetState,
  stateDurationMs,
  type PetState,
  type WebmState,
} from "@/shared/pet"
import {
  eventsDriving,
  INTERACTION_DRIVERS,
  isExtraActionKey,
  PET_STATE_KIND,
  WEBM_INTERACTION_DRIVERS,
  WEBM_STATE_KIND,
  type ExtraActionKey,
  type PetStateKind,
} from "@/shared/pet-action"

/**
 * 规格里的「来源」是**格式的定义**，不是查出来的：tomo 的身体段按定义就是 PetDex 标准包
 * ——`pet.json` + `spritesheet.(webp|png)` 两个文件，名字与位置都由 PetDex 钉死
 * （`CharacterBodyService` 也只认这两个）。
 */
/** 与 CharacterDetailPage 共用同一限宽解码键，原始宽高改由主进程文件头元数据提供 */
const DETAIL_SHEET_WIDTH = 2304

const BODY_SOURCE = "PetDex 标准包"

const KIND_LABEL: Record<PetStateKind, string> = {
  base: "基础态",
  transient: "瞬时态",
  drag: "拖拽态",
}

function seconds(ms: number): string {
  return `${(ms / 1000).toFixed(1)}s`
}

/**
 * 角色详情页的「宠物形象」栏（默认栏）。
 *
 * 左侧是中性点阵画布上的大尺寸动态预览（四态诚实：加载中 / 未配置 / 图集损坏 / 就绪），
 * 右侧是 9 种状态的动作切换与当前选中动作的触发来源说明，底部一行收拢图集技术规格。
 * 「更换宠物」只在详情页有入口（决策 26），点击后打开 `AddPetDialog`。
 */
export function PetPanel({
  character,
  onPickBody,
}: {
  character: CharacterInfo
  /** 交给页面去做：它持有视图，换完要把新的 petSheetUrl / hasBody 写回去 */
  onPickBody: () => void
}) {
  const [previewState, setPreviewState] = React.useState<PetState>("idle")
  const [webmTarget, setWebmTarget] = React.useState<WebmState | ExtraActionKey>("idle")
  const [webmVariant, setWebmVariant] = React.useState(0)

  const webmBody = character.petBody?.kind === "webm" ? character.petBody : null
  const petdexMeta = character.petBody?.kind === "petdex" ? character.petBody.meta : undefined
  const sheetUrl = webmBody ? null : character.petSheetUrl
  // 预览与详情页共用限宽缓存条目；规格栏优先读取主进程探测的原始宽高
  const { sheet, error } = usePetSheet(sheetUrl, "sheet", {
    decodeWidth: DETAIL_SHEET_WIDTH,
  })
  const status = webmBody ? "ready" : sheetStateOf(sheetUrl, sheet, error)
  const hasBody = character.hasBody

  // WebM 当前选中动作的视频与元信息
  const webmClips = webmBody && !isExtraActionKey(webmTarget) ? (webmBody.states[webmTarget] ?? []) : []
  const webmActiveClip = webmBody
    ? isExtraActionKey(webmTarget)
      ? webmBody.extras[Number(webmTarget.slice(6))] ?? null
      : webmClips[webmVariant % Math.max(1, webmClips.length)] ?? webmBody.states.idle?.[0] ?? null
    : null

  const activeLabel = webmBody
    ? isExtraActionKey(webmTarget)
      ? `额外 ${Number(webmTarget.slice(6)) + 1}`
      : WEBM_STATE_LABEL[webmTarget]
    : PET_STATE_LABEL[previewState]
  const activeKind: PetStateKind = webmBody
    ? isExtraActionKey(webmTarget)
      ? "transient"
      : WEBM_STATE_KIND[webmTarget]
    : PET_STATE_KIND[previewState]
  const webmSemantic = webmBody && !isExtraActionKey(webmTarget) ? webmSemanticPetState(webmTarget) : null
  const activeDriving = webmBody
    ? webmSemantic
      ? eventsDriving(webmSemantic)
      : []
    : eventsDriving(previewState)
  const activeInteractions = webmBody
    ? isExtraActionKey(webmTarget)
      ? ["点击宠物", "空闲小动作"]
      : WEBM_INTERACTION_DRIVERS[webmTarget]
    : INTERACTION_DRIVERS[previewState]
  const activeFrames = PET_STATE_FRAME_MS[previewState].length
  const activeDuration = webmBody
    ? seconds(webmActiveClip?.durationMs ?? 0)
    : seconds(stateDurationMs(previewState))

  const activeClipWidth = webmActiveClip?.width ?? webmBody?.meta.width ?? 0
  const activeClipHeight = webmActiveClip?.height ?? webmBody?.meta.height ?? 0
  const activeClipAspect =
    activeClipWidth > 0 && activeClipHeight > 0
      ? classifyWebmAspect({ width: activeClipWidth, height: activeClipHeight })
      : null

  // 解出来才有得报，坏图时整块不出现（几何算不出来正是坏图的定义）
  const rawMetaGeo = petdexMeta
    ? deriveSheetGeometry(petdexMeta.width, petdexMeta.height)
    : null
  const specWidth = rawMetaGeo && petdexMeta ? petdexMeta.width : sheet?.width ?? 0
  const specHeight = rawMetaGeo && petdexMeta ? petdexMeta.height : sheet?.height ?? 0
  const specGeo = rawMetaGeo ?? sheet?.geo ?? null

  const spec = webmBody
    ? [
        {
          label: "当前分辨率",
          value: activeClipAspect
            ? `${activeClipWidth} × ${activeClipHeight} (${activeClipAspect})`
            : `${activeClipWidth} × ${activeClipHeight}`,
        },
        { label: "视频编码", value: webmBody.meta.codec },
        {
          label: "动作数",
          value: `${Object.keys(webmBody.states).length} 态 + ${webmBody.extras.length} 额外`,
        },
        { label: "包格式", value: "tomo-webm" },
      ]
    : sheet && specGeo
      ? [
          { label: "图集尺寸", value: `${specWidth} × ${specHeight}` },
          { label: "网格布局", value: `${PET_SHEET_COLUMNS} 列 × ${specGeo.rows} 行` },
          { label: "单帧尺寸", value: `${specGeo.frameW} × ${specGeo.frameH}` },
          { label: "包格式", value: BODY_SOURCE },
        ]
      : null

  return (
    <section className="overflow-hidden rounded-2xl border border-border bg-card">
      <div className="grid grid-cols-1 md:grid-cols-[272px_minmax(0,1fr)]">
        {/* 左侧展台：中性点阵底板，不引入角色氛围色 */}
        <div
          className="flex flex-col items-center justify-between gap-4 border-b border-border bg-muted/25 p-6 md:border-r md:border-b-0"
          style={{
            backgroundImage:
              "radial-gradient(var(--border) 1px, transparent 1px)",
            backgroundSize: "16px 16px",
          }}
        >
          <div className="flex flex-1 items-center justify-center">
            {status === "loading" ? (
              <div className="aspect-[12/13] h-56 shrink-0 animate-pulse rounded-2xl bg-muted" />
            ) : status === "missing" ? (
              <div className="flex aspect-[12/13] h-56 shrink-0 flex-col items-center justify-center gap-3 rounded-2xl border border-dashed border-border bg-background/80 px-4 text-center text-muted-foreground select-none">
                <span className="flex flex-col items-center gap-1">
                  <span className="text-2xl font-medium opacity-40">
                    {character.name.slice(0, 1)}
                  </span>
                  <span className="text-xs">还没有宠物</span>
                </span>
                <span className="flex flex-col items-center gap-1.5">
                  <Button size="sm" onClick={onPickBody}>
                    <HugeiconsIcon icon={Folder01Icon} className="size-4" />
                    添加宠物
                  </Button>
                  <button
                    type="button"
                    className="cursor-pointer text-xs text-primary underline-offset-4 hover:underline"
                    onClick={() =>
                      backend()
                        .openPetdexGallery()
                        .catch(toastError("打开 PetDex"))
                    }
                  >
                    或去 PetDex 找一只 →
                  </button>
                </span>
              </div>
            ) : status === "broken" ? (
              <div className="flex aspect-[12/13] h-56 shrink-0 flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-destructive/50 bg-background/85 text-destructive">
                <HugeiconsIcon icon={Alert02Icon} className="size-6" />
                <span className="text-xs">图集无法渲染</span>
              </div>
            ) : webmBody ? (
              <WebmStage
                videoUrl={webmActiveClip?.url ?? null}
                posterUrl={webmBody.coverUrl}
                alt={character.name}
                width={webmActiveClip?.width}
                height={webmActiveClip?.height}
                className="size-56"
              />
            ) : (
              <PetPreview
                sheetUrl={sheetUrl}
                name={character.name}
                state={previewState}
                animate
                decodeWidth={DETAIL_SHEET_WIDTH}
                className="aspect-[12/13] h-56"
              />
            )}
          </div>

          {status === "ready" && (
            <div className="inline-flex items-center gap-1.5 rounded-full border border-border bg-background/90 px-3 py-1 text-[11px] text-muted-foreground tabular-nums backdrop-blur-sm">
              <span className="font-medium text-foreground">
                {activeLabel}
              </span>
              <span aria-hidden="true" className="opacity-40">
                ·
              </span>
              <span>{KIND_LABEL[activeKind]}</span>
              <span aria-hidden="true" className="opacity-40">
                ·
              </span>
              <span>
                {webmBody ? activeDuration : `${activeFrames} 帧 / ${activeDuration}`}
              </span>
            </div>
          )}
        </div>

        {/* 右侧控制区：动作九宫格 + 选中动作触发来源 */}
        <div className="flex min-w-0 flex-col gap-4 p-5">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h2 className="text-sm font-semibold">动作预览</h2>
              <p className="mt-0.5 text-xs text-muted-foreground">
                {status === "ready"
                  ? "点击切换桌宠在桌面上的 9 种姿态，下方同步显示触发来源"
                  : "配置 PetDex 标准图集后即可预览全部 9 种桌宠动作"}
              </p>
            </div>
            {hasBody && (
              <Button variant="outline" size="sm" onClick={onPickBody}>
                <HugeiconsIcon icon={Folder01Icon} className="size-4" />
                {error !== null ? "换一只" : "更换宠物"}
              </Button>
            )}
          </div>

          {status === "missing" && (
            <PetNotice>
              没有宠物，<b className="font-medium text-foreground">桌面上不会出现这只角色</b>
              （语音仍然照常播）。
            </PetNotice>
          )}

          {status === "broken" && (
            <PetNotice variant="error">
              <b className="font-medium text-destructive">{error}</b>
            </PetNotice>
          )}

          {status === "ready" && (
            <>
              {webmBody ? (
                <>
                  <div
                    role="group"
                    aria-label="选择预览动作"
                    className="grid grid-cols-3 gap-2"
                  >
                    {WEBM_ALL_STATES.map((action) => {
                      const clips = webmBody.states[action] ?? []
                      const available = clips.length > 0
                      const selected = webmTarget === action
                      const label = WEBM_STATE_LABEL[action]
                      const timing = available
                        ? clips.length > 1
                          ? `${clips.length} 变体 · ${seconds(clips[0].durationMs)}`
                          : seconds(clips[0].durationMs)
                        : "可选未提供"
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
                          className={cn(
                            "flex flex-col items-start gap-0.5 rounded-xl border px-3 py-2 text-left transition-colors",
                            !available && "cursor-not-allowed opacity-45",
                            selected
                              ? "border-foreground bg-foreground text-background"
                              : "border-border bg-background text-foreground hover:border-foreground/25 hover:bg-muted/50",
                          )}
                        >
                          <span className="text-xs font-medium">{label}</span>
                          <span
                            className={cn(
                              "text-[11px] tabular-nums",
                              selected ? "text-background/70" : "text-muted-foreground",
                            )}
                          >
                            {timing}
                          </span>
                        </button>
                      )
                    })}
                  </div>

                  {webmClips.length > 1 && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[11px] text-muted-foreground">变体切换：</span>
                      {webmClips.map((clip, i) => (
                        <button
                          key={clip.url}
                          type="button"
                          onClick={() => setWebmVariant(i)}
                          className={cn(
                            "rounded-lg border px-2 py-0.5 text-[11px] tabular-nums transition-colors",
                            webmVariant === i
                              ? "border-foreground bg-foreground text-background"
                              : "border-border bg-background text-muted-foreground hover:text-foreground",
                          )}
                        >
                          变体 {i + 1}（{seconds(clip.durationMs)}）
                        </button>
                      ))}
                    </div>
                  )}

                  {webmBody.extras.length > 0 && (
                    <div className="space-y-1.5">
                      <div className="text-[11px] font-medium text-muted-foreground">
                        额外动作（自动并入点击与空闲轮换池）
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {webmBody.extras.map((clip, i) => {
                          const key: ExtraActionKey = `extra:${i}`
                          const selected = webmTarget === key
                          return (
                            <button
                              key={clip.url}
                              type="button"
                              aria-pressed={selected}
                              onClick={() => {
                                setWebmTarget(key)
                                setWebmVariant(0)
                              }}
                              className={cn(
                                "rounded-lg border px-2.5 py-1 text-xs tabular-nums transition-colors",
                                selected
                                  ? "border-foreground bg-foreground text-background"
                                  : "border-border bg-background text-foreground hover:bg-muted/50",
                              )}
                            >
                              额外 {i + 1} · {seconds(clip.durationMs)}
                            </button>
                          )
                        })}
                      </div>
                    </div>
                  )}
                </>
              ) : (
                <div
                  role="group"
                  aria-label="选择预览动作"
                  className="grid grid-cols-3 gap-2"
                >
                  {PET_STATE_ROWS.map((action) => {
                    const selected = previewState === action
                    const label = PET_STATE_LABEL[action]
                    const timing = `${PET_STATE_FRAME_MS[action].length} 帧 · ${seconds(stateDurationMs(action))}`
                    return (
                      <button
                        key={action}
                        type="button"
                        aria-pressed={selected}
                        onClick={() => setPreviewState(action)}
                        className={cn(
                          "flex flex-col items-start gap-0.5 rounded-xl border px-3 py-2 text-left transition-colors",
                          selected
                            ? "border-foreground bg-foreground text-background"
                            : "border-border bg-background text-foreground hover:border-foreground/25 hover:bg-muted/50",
                        )}
                      >
                        <span className="text-xs font-medium">{label}</span>
                        <span
                          className={cn(
                            "text-[11px] tabular-nums",
                            selected
                              ? "text-background/70"
                              : "text-muted-foreground",
                          )}
                        >
                          {timing}
                        </span>
                      </button>
                    )
                  })}
                </div>
              )}

              {/* 把原本藏在 title tooltip 里的触发规则直接呈现在页面上 */}
              <div className="mt-auto rounded-xl border border-border/80 bg-muted/30 px-3.5 py-3">
                <div className="flex items-center gap-2">
                  <span className="text-xs font-medium">
                    {activeLabel}
                  </span>
                  <Badge variant="outline" className="h-4.5 px-1.5 text-[10px]">
                    {KIND_LABEL[activeKind]}
                  </Badge>
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                  {activeDriving.map((event) => {
                    const meta = eventMeta(event)
                    return (
                      <span
                        key={event}
                        title={event}
                        className="rounded-md border border-border bg-background px-1.5 py-0.5 text-[11px] text-foreground/85"
                      >
                        {meta.label}
                      </span>
                    )
                  })}
                  {activeInteractions.map((source) => (
                    <span
                      key={source}
                      className="rounded-md bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground"
                    >
                      {source}
                    </span>
                  ))}
                  {activeDriving.length === 0 && activeInteractions.length === 0 && (
                    <span className="text-[11px]">无自动触发源</span>
                  )}
                </div>
              </div>
            </>
          )}
        </div>
      </div>

      {/* 底部技术规格条：低视觉权重，不喧宾夺主 */}
      {spec && (
        <dl className="grid grid-cols-2 gap-x-6 gap-y-2 border-t border-border bg-muted/20 px-5 py-3 sm:grid-cols-4">
          {spec.map((cell) => (
            <div key={cell.label} className="min-w-0">
              <dt className="text-[11px] text-muted-foreground">{cell.label}</dt>
              <dd className="mt-0.5 truncate text-xs font-medium tabular-nums">
                {cell.value}
              </dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  )
}
