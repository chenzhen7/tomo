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

import {
  characterThemeVars,
  sampleCharacterTheme,
  type CharacterTheme,
} from "@/chat/character-theme"
import { IconAction } from "@/components/icon-action"
import { PetPreview } from "@/components/pet-preview"
import { characterHue, relativeTime } from "@/components/stats/format"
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
import { loadPetSheet } from "@/lib/pet-sheet"
import { usePetSheet } from "@/lib/use-pet-sheet"
import { cn } from "@/lib/utils"
import { VOICE_EVENTS, type CharacterCardInfo } from "@/lib/types"

/**
 * 卡片预览实际只显示 103 CSS px 宽，按图集基准分辨率 1536 宽（单帧 192px）解码已足够；
 * 本机 4608×5616 的图集这样会少解 9 倍像素，一屏十几张卡片的解码压力随之消失。
 */
const CARD_SHEET_WIDTH = 1536

/**
 * 卡片配色用的角色主题色：与聊天主题同一套采样算法，同一图集只采样一次。
 * 读像素必须走 CORS，并且和卡片预览用同一个解码宽度——缓存键里 pixelAccess / decodeWidth
 * 一旦不一致，同一张图集就会被解码两次。采样本来就会缩到 128×128，用缩放后的图不影响结果。
 * 采样失败只影响配色，卡片本身已有可见的坏图状态，留痕即可。
 */
const tintCache = new Map<string, Promise<CharacterTheme | null>>()

function loadCoverImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.crossOrigin = "anonymous"
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error(`加载封面失败：${url}`))
    img.src = url
  })
}

function sampleTint(sourceUrl: string, isCover = false): Promise<CharacterTheme | null> {
  const cached = tintCache.get(sourceUrl)
  if (cached) return cached
  const task = (
    isCover
      ? loadCoverImage(sourceUrl).then((img) => sampleCharacterTheme(img))
      : loadPetSheet(sourceUrl, "sheet", {
          pixelAccess: true,
          decodeWidth: CARD_SHEET_WIDTH,
        }).then((sheet) => sampleCharacterTheme(sheet.image))
  ).catch((err: unknown) => {
    tintCache.delete(sourceUrl)
    throw err
  })
  tintCache.set(sourceUrl, task)
  return task
}

function useCharacterTint(sourceUrl: string | null, isCover = false): CharacterTheme | null {
  const [sampled, setSampled] = React.useState<{
    url: string
    theme: CharacterTheme | null
  } | null>(null)

  React.useEffect(() => {
    if (sourceUrl === null) return
    let cancelled = false
    void sampleTint(sourceUrl, isCover)
      .then((theme) => {
        if (!cancelled) setSampled({ url: sourceUrl, theme })
      })
      .catch((err: unknown) => {
        console.error(`[characters] 提取角色主题色失败: ${sourceUrl}`, err)
      })
    return () => {
      cancelled = true
    }
  }, [sourceUrl, isCover])

  // 带上 URL 一起判：换图集时旧的采样结果不能继续用
  return sampled !== null && sampled.url === sourceUrl ? sampled.theme : null
}

/**
 * 角色管理页的一张角色卡（画廊布局）。
 *
 * 宠物异常的两种情形在这里**必须一眼可辨**（决策 26）：
 * - 没身体：舞台只显示「首字」占位，跟真宠物差得远，但"能不能上桌面"这件事仍得有一行字
 *   说破——否则用户只会觉得这角色长得怪，而不知道是缺了宠物
 * - 图集损坏：几何判定只在渲染进程做得出（主进程不解码图片），所以这里读 `usePetSheet`
 * 两种情况都指向同一个出口——详情页的宠物栏（宠物配置的唯一入口）。
 *
 * 舞台底色由角色 id + 名字稳定取色（`characterHue`，与统计页头像同源），
 * 这样同一角色在任何页面的配色都一致，且不需要落库。
 */
export function CharacterCard({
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
  React.useEffect(() => {
    const el = stageRef.current
    if (!el) return
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries.some((e) => e.isIntersecting)
        setInView(visible)
        if (visible) setNearView(true)
      },
      { rootMargin: "200px" }
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  const isWebm = character.petBody?.kind === "webm"
  const webmCoverUrl = isWebm && character.petBody?.kind === "webm" ? character.petBody.coverUrl : null
  const webmIdleUrl =
    isWebm && character.petBody?.kind === "webm"
      ? (character.petBody.states.idle?.[0]?.url ?? null)
      : null

  React.useEffect(() => {
    const video = videoRef.current
    if (!video || !isWebm || !webmIdleUrl) return
    if (inView) {
      void video.play().catch((err) => {
        console.warn("[characters] 卡片视频播放失败:", err)
      })
    } else {
      video.pause()
    }
  }, [inView, isWebm, webmIdleUrl])

  // 预览与主题色采样都用 CORS、同一解码宽度：本地图集走 tomo-res（协议已回
  // Access-Control-Allow-Origin），两处同键才共用一份缩放后的解码（见 sampleTint 的说明）
  const sheetUrl = !isWebm && nearView ? character.petSheetUrl : null
  const { error } = usePetSheet(sheetUrl, "sheet", {
    pixelAccess: true,
    decodeWidth: CARD_SHEET_WIDTH,
  })
  const broken = !isWebm && character.hasBody && error !== null
  const round = !character.hasBody || broken
  // 有形象时用图里真实取到的主题色；没身体 / 坏图 / 采样未完成时退回稳定色相占位
  const tintSource = isWebm ? (nearView ? webmCoverUrl : null) : (character.hasBody && !broken ? sheetUrl : null)
  const tint = useCharacterTint(tintSource, isWebm)
  const tintVars = tint === null ? null : characterThemeVars(tint)
  const hue = tintVars
    ? Number(tintVars["--chat-h"])
    : characterHue(character.id, character.name)
  const chroma = tintVars ? tintVars["--chat-c"] : "0.11"

  return (
    <ContextMenu>
      <ContextMenuTrigger
        className={cn(
          "character-card group flex flex-col overflow-hidden rounded-2xl border transition-all",
          active
            ? "border-primary/40 shadow-sm ring-1 ring-primary/20"
            : "border-border hover:border-foreground/15 hover:shadow-sm",
        )}
        style={
          {
            "--character-h": String(hue),
            "--character-c": chroma,
          } as React.CSSProperties
        }
      >
        {/* 舞台：宠物站在角色色的浅晕里；底边对齐，同真机宠物窗口的取景一致。
            舞台直抵卡片上沿（卡片 overflow-hidden 负责切圆角），
            否则底色与边框之间会夹一条卡片底色，看着像标签而不是背景 */}
        <div
          ref={stageRef}
          className="relative flex h-36 items-end justify-center overflow-hidden"
          style={{
            backgroundImage: `radial-gradient(120% 90% at 50% 0%, oklch(0.68 ${chroma} ${hue} / 0.26), transparent 78%)`,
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

          {/* 未进入视口前不挂载：挂载即触发图集/视频请求 */}
          {nearView && (
            isWebm ? (
              webmIdleUrl ? (
                <video
                  ref={videoRef}
                  src={webmIdleUrl}
                  poster={webmCoverUrl ?? undefined}
                  muted
                  loop
                  playsInline
                  className="mb-2 h-28 w-[103px] object-contain"
                />
              ) : (
                <img
                  src={webmCoverUrl ?? undefined}
                  alt={character.name}
                  className="mb-2 h-28 w-[103px] object-contain"
                />
              )
            ) : (
              <PetPreview
                sheetUrl={sheetUrl}
                name={character.name}
                animate
                pixelAccess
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
}
