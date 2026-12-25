import {
  Chat01Icon,
  CheckmarkCircle01Icon,
  Copy01Icon,
  Delete02Icon,
  FolderOpenIcon,
  MoreHorizontalIcon,
  PencilEdit02Icon,
  StopCircleIcon,
  UserCircleIcon,
} from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"

import * as React from "react"

import { IconAction } from "@/components/icon-action"
import { PetPreview } from "@/components/pet-preview"
import { relativeTime } from "@/components/stats/format"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { usePetSheet } from "@/lib/use-pet-sheet"
import { cn } from "@/lib/utils"
import { VOICE_EVENTS, type CharacterCardInfo } from "@/lib/types"

/**
 * 卡片预览实际只显示 103 CSS px 宽，按图集基准分辨率 1536 宽（单帧 192px）解码已足够；
 * 本机 4608×5616 的图集这样会少解 9 倍像素，一屏十几张卡片的解码压力随之消失。
 */
const CARD_SHEET_WIDTH = 1536

/**
 * 角色管理页的一张角色卡（画廊布局）。
 *
 * 宠物异常的两种情形在这里**必须一眼可辨**（决策 26）：
 * - 没身体：舞台只显示「首字」占位，跟真宠物差得远，但"能不能上桌面"这件事仍得有一行字
 *   说破——否则用户只会觉得这角色长得怪，而不知道是缺了宠物
 * - 图集损坏：几何判定只在渲染进程做得出（主进程不解码图片），所以这里读 `usePetSheet`
 * 两种情况都指向同一个出口——详情页的宠物栏（宠物配置的唯一入口）。
 *
 * 舞台底色与详情页宠物栏一致，使用中性点阵，不跟随角色形象换色。
 */
export const CharacterCard = React.memo(function CharacterCard({
  character,
  active,
  onActivate,
  onDeactivate,
  onChat,
  onEdit,
  onRename,
  onCopy,
  onDelete,
  onOpenFolder,
}: {
  character: CharacterCardInfo
  active: boolean
  onActivate: () => void
  onDeactivate: () => void
  onChat: () => void
  onEdit: () => void
  onRename: () => void
  onCopy: () => void
  onDelete: () => void
  onOpenFolder: () => void
}) {
  // 视图外不解码图集：一屏十几张卡片若同时解码，26MP 级的图集会把渲染进程压满
  // （本机 15 个角色里有 6 张 4608×5616）。进入 rootMargin 后置一次就断开，
  // 之后滚动回来直接命中 `loadPetSheet` 的模块缓存，不会重复加载
  const stageRef = React.useRef<HTMLDivElement>(null)
  const videoRef = React.useRef<HTMLVideoElement>(null)
  const [nearView, setNearView] = React.useState(false)
  const [inView, setInView] = React.useState(false)
  const isWebm = character.petBody?.kind === "webm"
  const webmCoverUrl = isWebm && character.petBody?.kind === "webm" ? character.petBody.coverUrl : null
  const webmIdleUrl =
    isWebm && character.petBody?.kind === "webm"
      ? (character.petBody.states.idle?.[0]?.url ?? null)
      : null

  // PetDex 进入预加载区后保持挂载（命中缓存）；WebM 仅在真正可见时挂载自动播放，滑出即卸载释放解码器
  React.useEffect(() => {
    const el = stageRef.current
    if (!el) return
    const nearObserver = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setNearView(true)
          nearObserver.disconnect()
        }
      },
      { rootMargin: "200px" },
    )
    nearObserver.observe(el)
    if (!isWebm) return () => nearObserver.disconnect()
    const viewObserver = new IntersectionObserver((entries) => {
      setInView(entries.some((e) => e.isIntersecting))
    })
    viewObserver.observe(el)
    return () => {
      nearObserver.disconnect()
      viewObserver.disconnect()
    }
  }, [isWebm])

  const shouldPlayWebm = isWebm && inView && webmIdleUrl !== null
  React.useEffect(() => {
    const video = videoRef.current
    if (!shouldPlayWebm || !video) return
    return () => {
      video.pause()
      video.removeAttribute("src")
      video.load()
    }
  }, [shouldPlayWebm])

  // 预览解码走 tomo-res 协议；两个调用方必须用同一 decodeWidth 才能共用一个缓存键
  const sheetUrl = !isWebm && nearView ? character.petSheetUrl : null
  const { error } = usePetSheet(sheetUrl, "sheet", {
    decodeWidth: CARD_SHEET_WIDTH,
  })
  const broken = !isWebm && character.hasBody && error !== null
  const round = !character.hasBody || broken

  return (
    <ContextMenu>
      <ContextMenuTrigger
        className={cn(
          "group flex flex-col overflow-hidden rounded-2xl border bg-card transition-all",
          active
            ? "border-primary/40 shadow-sm ring-1 ring-primary/20"
            : "border-border hover:border-foreground/15 hover:shadow-sm",
        )}
      >
        {/* 舞台：与角色详情页宠物栏同一套中性点阵底板；底边对齐，同真机宠物窗口的取景一致。
            舞台直抵卡片上沿（卡片 overflow-hidden 负责切圆角），
            否则底色与边框之间会夹一条卡片底色，看着像标签而不是背景 */}
        <div
          ref={stageRef}
          className="relative flex h-36 items-end justify-center overflow-hidden bg-muted/25"
          style={{
            backgroundImage:
              "radial-gradient(var(--border) 1px, transparent 1px)",
            backgroundSize: "16px 16px",
          }}
        >
          {active && (
            <Badge
              variant="secondary"
              className="absolute top-2 left-2 bg-background/85 backdrop-blur"
            >
              使用中
            </Badge>
          )}

          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <button
                  type="button"
                  aria-label={`「${character.name}」的更多操作`}
                  className="absolute top-1.5 right-1.5 rounded-lg p-1.5 text-muted-foreground opacity-0 transition hover:bg-background/70 hover:text-foreground focus-visible:opacity-100 focus-visible:outline-none aria-expanded:opacity-100 group-hover:opacity-100"
                />
              }
            >
              <HugeiconsIcon icon={MoreHorizontalIcon} className="size-4" />
            </DropdownMenuTrigger>
            <DropdownMenuContent>
              {/* 打开聊天 / 角色详情只在卡片按钮上；启用/停用卡片与菜单都有 */}
              {active ? (
                <DropdownMenuItem onClick={onDeactivate}>
                  <HugeiconsIcon icon={StopCircleIcon} />
                  停用
                </DropdownMenuItem>
              ) : (
                <DropdownMenuItem onClick={onActivate}>
                  <HugeiconsIcon icon={CheckmarkCircle01Icon} />
                  启用
                </DropdownMenuItem>
              )}
              <DropdownMenuItem onClick={onRename}>
                <HugeiconsIcon icon={PencilEdit02Icon} />
                重命名
              </DropdownMenuItem>
              <DropdownMenuItem onClick={onCopy}>
                <HugeiconsIcon icon={Copy01Icon} />
                复制
              </DropdownMenuItem>
              <DropdownMenuItem onClick={onOpenFolder}>
                <HugeiconsIcon icon={FolderOpenIcon} />
                在文件管理器中显示
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onClick={onDelete}>
                <HugeiconsIcon icon={Delete02Icon} />
                删除
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>

          {/* 未进入视口前不挂载；WebM 在视口内自动播放，滑出视口卸载释放解码器 */}
          {nearView && (
            isWebm ? (
              shouldPlayWebm && webmIdleUrl ? (
                <video
                  ref={videoRef}
                  src={webmIdleUrl}
                  poster={webmCoverUrl ?? undefined}
                  autoPlay
                  muted
                  loop
                  playsInline
                  className="mb-2 h-28 w-[103px] object-contain"
                />
              ) : (
                <img
                  src={webmCoverUrl ?? undefined}
                  alt={character.name}
                  loading="lazy"
                  decoding="async"
                  className="mb-2 h-28 w-[103px] object-contain"
                />
              )
            ) : (
              <PetPreview
                sheetUrl={sheetUrl}
                name={character.name}
                animate
                decodeWidth={CARD_SHEET_WIDTH}
                className={round ? "mb-4 size-16" : "mb-2 h-28 w-[103px]"}
              />
            )
          )}
        </div>

        <div className="flex min-w-0 flex-1 flex-col px-3.5 pt-3 pb-3.5">
          <div className="flex items-baseline gap-2">
            <span className="truncate text-sm font-semibold">
              {character.name}
            </span>
            <span className="ml-auto shrink-0 text-[11px] text-muted-foreground">
              {character.lastUsedAt === null
                ? "从未使用"
                : relativeTime(character.lastUsedAt)}
            </span>
          </div>
          <p className="mt-0.5 truncate text-xs text-muted-foreground">
            {character.personaExcerpt ?? "还没有写人设"}
          </p>

          {/* 有异的一律给出口（详情页宠物栏）；正常时不占位 */}
          {broken ? (
            <button
              type="button"
              onClick={onEdit}
              className="mt-1 self-start text-xs text-destructive underline-offset-2 transition-colors hover:underline"
            >
              图集损坏 · 换一只
            </button>
          ) : !character.hasBody ? (
            <button
              type="button"
              onClick={onEdit}
              className="mt-1 self-start text-xs text-muted-foreground underline-offset-2 transition-colors hover:text-foreground hover:underline"
            >
              还没有宠物 · 配一只
            </button>
          ) : null}

          <div
            className="mt-2.5 flex gap-1"
            title={`语音事件 ${character.voiceBound} / ${VOICE_EVENTS.length}`}
          >
            {VOICE_EVENTS.map((event, i) => (
              <span
                key={event}
                aria-hidden
                className={cn(
                  "h-1 flex-1 rounded-full",
                  i < character.voiceBound
                    ? "bg-[var(--stat-green)]"
                    : "bg-muted",
                )}
              />
            ))}
          </div>
          <p className="mt-1.5 text-[11px] text-muted-foreground">
            语音 {character.voiceBound} / {VOICE_EVENTS.length} · 聊天{" "}
            {character.chatSessions} 个会话
          </p>

          <div className="mt-auto flex items-center gap-1.5 pt-3">
            {/* 激活指针同一时间只有一个角色；打开聊天只定位聊天窗口，不改指针 */}
            <Button
              variant="secondary"
              size="sm"
              className="flex-1"
              onClick={active ? onDeactivate : onActivate}
            >
              <HugeiconsIcon
                icon={active ? StopCircleIcon : CheckmarkCircle01Icon}
                className={cn(
                  "size-4",
                  active
                    ? "text-[var(--stat-rose)]"
                    : "text-[var(--stat-green)]",
                )}
              />
              {active ? "停用" : "启用"}
            </Button>
            <IconAction icon={Chat01Icon} label="打开聊天" onClick={onChat} />
            <IconAction icon={UserCircleIcon} label="角色详情" onClick={onEdit} />
          </div>
        </div>
      </ContextMenuTrigger>

      <ContextMenuContent>
        {/* 与「⋯」菜单同一套：打开聊天 / 角色详情只在卡片按钮上，菜单里不重复 */}
        {active ? (
          <ContextMenuItem onClick={onDeactivate}>
            <HugeiconsIcon icon={StopCircleIcon} />
            停用
          </ContextMenuItem>
        ) : (
          <ContextMenuItem onClick={onActivate}>
            <HugeiconsIcon icon={CheckmarkCircle01Icon} />
            启用
          </ContextMenuItem>
        )}
        <ContextMenuItem onClick={onRename}>
          <HugeiconsIcon icon={PencilEdit02Icon} />
          重命名
        </ContextMenuItem>
        <ContextMenuItem onClick={onCopy}>
          <HugeiconsIcon icon={Copy01Icon} />
          复制
        </ContextMenuItem>
        <ContextMenuItem onClick={onOpenFolder}>
          <HugeiconsIcon icon={FolderOpenIcon} />
          在文件管理器中显示
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem variant="destructive" onClick={onDelete}>
          <HugeiconsIcon icon={Delete02Icon} />
          删除
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
})
