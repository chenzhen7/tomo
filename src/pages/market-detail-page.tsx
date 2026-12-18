import * as React from "react"

import {
  ArrowLeft01Icon,
  Calendar01Icon,
  Download04Icon,
  Loading03Icon,
  MusicNote02Icon,
  PackageIcon,
  PlayIcon,
  StopIcon,
  UserIcon,
  ZapIcon,
} from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"

import { DownloadButton, LangFlag } from "@/components/market-common"
import { PetNotice, PetStatePlayer } from "@/components/pet-state-player"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { parsePublishedAt, type MarketCharacterDetail } from "@/lib/market"
import { formatSize, langLabel } from "@/lib/market-display"
import { useMarketPreview } from "@/lib/market-preview"
import { parsePersonaBlocks } from "@/lib/persona-text"
import { eventMeta } from "@/lib/types"
import { type PetState } from "@/shared/pet"
import { cn } from "@/lib/utils"

type Tab = "persona" | "voice"

/**
 * 角色库详情页：整页占据应用主区域（列表 → 详情 → 返回），不再用弹窗。
 *
 * 上半是宠物形象 + 九态格子与标题简介；角色信息仍按原来的六项平铺在页签上方，
 * 只是不再套卡片。下半把「人格 / 语音」收进页签，内容按编辑式排版铺开——
 * 不锁固定高度，让正文和试听列表自然流动。页签吸顶，读到长人格时也能直接切走。
 */
export function MarketDetailPage({
  detail,
  loading,
  volume,
  downloading,
  busy,
  onDownload,
  onBack,
}: {
  detail: MarketCharacterDetail | null
  loading: boolean
  volume: number
  downloading: boolean
  busy: boolean
  onDownload: () => void
  onBack: () => void
}) {
  const [state, setState] = React.useState<PetState>("idle")
  const [tab, setTab] = React.useState<Tab>("persona")
  const tabId = React.useId()
  const scrollRef = React.useRef<HTMLDivElement>(null)
  const sectionRef = React.useRef<HTMLElement>(null)

  const persona = detail?.persona ?? null
  // 存量角色没有 persona：不渲染一个点不动的人格页签，直接停在语音
  const activeTab: Tab = persona === null ? "voice" : tab

  const tabs = (
    persona === null
      ? ([{ key: "voice", label: "语音" }] as const)
      : ([
          { key: "persona", label: "人格" },
          { key: "voice", label: "语音" },
        ] as const)
  )

  const prevTabRef = React.useRef<Tab | null>(null)
  React.useEffect(() => {
    // 详情到达前不记页签：加载期 activeTab 先按「没有 persona」落在语音，
    // 等详情到达再切到人格，会被误判成一次真实切换、停掉列表里正在试听的音频。
    if (loading) return
    // 面板卸载后试听 chip 的停止按钮也一起没了；从语音页切走时要主动停掉。
    // 首次进入不算切换——列表里正在试听的音频不该因为打开详情就被打断。
    if (prevTabRef.current === "voice" && activeTab !== "voice") {
      useMarketPreview.getState().stop()
    }
    // 已经在内容区里（页签区顶部已滚出滚动容器）时，切页签后把它顶回来；
    // 否则从长人格切到较短的内容，浏览器会把滚动位置夹在底部，只剩版权行。
    // 还没往下读时不动滚动，免得点一下页签就把上面的宠物预览甩走。
    const scroller = scrollRef.current
    const section = sectionRef.current
    if (
      prevTabRef.current !== null &&
      scroller &&
      section &&
      section.getBoundingClientRect().top < scroller.getBoundingClientRect().top
    ) {
      section.scrollIntoView({ block: "start" })
    }
    prevTabRef.current = activeTab
  }, [activeTab, loading])

  if (loading || !detail) return <DetailSkeleton onBack={onBack} />

  const selectTab = (next: Tab) => {
    if (next === "persona" && persona === null) return
    setTab(next)
  }

  // 页签右侧只补人格字数；语音段数已经印在页签上，不重复
  const tabMeta =
    activeTab === "persona" && persona !== null
      ? `${persona.length.toLocaleString()} 字`
      : null

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <header className="flex h-14 shrink-0 items-center gap-3 border-b border-border px-6">
        <BackButton onBack={onBack} />
        <span className="text-xs text-muted-foreground">/</span>
        <span className="truncate text-sm font-medium">{detail.name}</span>
        <span className="ml-auto shrink-0 text-xs text-muted-foreground">
          角色详情
        </span>
      </header>

      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-6 py-6">
          <PetStatePlayer
            sheetUrl={detail.spritesheetUrl}
            webmBody={detail.bodyType === "webm" ? detail.petBody : null}
            coverImageUrl={detail.coverImageUrl}
            name={detail.name}
            state={state}
            onChange={setState}
            emptyCaption="还没有图集"
            notice={<PetNotice>该角色为早期上传，没有可预览的宠物图集。</PetNotice>}
          >
            <div className="min-w-0 space-y-2">
              <h1 className="text-lg leading-none font-semibold">{detail.name}</h1>
              <p className="text-sm leading-relaxed whitespace-pre-wrap text-muted-foreground">
                {detail.description}
              </p>
              <TagRow tags={detail.tags} lang={detail.lang} />
            </div>
          </PetStatePlayer>

          <div className="grid grid-cols-6 gap-x-3">
            <MetaItem icon={UserIcon} label="作者" value={detail.author} />
            <MetaItem icon={ZapIcon} label="事件" value={detail.eventCount} />
            <MetaItem icon={MusicNote02Icon} label="音频" value={detail.audioCount} />
            <MetaItem
              icon={PackageIcon}
              label="大小"
              value={formatSize(detail.packageSize)}
            />
            <MetaItem icon={Download04Icon} label="下载" value={detail.downloads} />
            <MetaItem
              icon={Calendar01Icon}
              label="发布时间"
              value={parsePublishedAt(detail.publishedAt).toLocaleDateString()}
            />
          </div>

          <section ref={sectionRef} className="min-w-0">
            <div
              role="tablist"
              aria-label="人格与语音"
              className="sticky top-0 z-10 -mx-6 flex items-stretch gap-6 border-b border-border bg-background px-6 pt-1"
              onKeyDown={(e) => {
                if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return
                e.preventDefault()
                const index = tabs.findIndex((t) => t.key === activeTab)
                const delta = e.key === "ArrowRight" ? 1 : -1
                const next = tabs[(index + delta + tabs.length) % tabs.length]
                if (next) {
                  selectTab(next.key)
                  // 键盘切换时焦点跟着页签走，否则焦点停在 tabIndex=-1 的旧按钮上
                  document.getElementById(`${tabId}-${next.key}-tab`)?.focus()
                }
              }}
            >
              {tabs.map((t) => (
                <button
                  key={t.key}
                  type="button"
                  role="tab"
                  id={`${tabId}-${t.key}-tab`}
                  aria-selected={activeTab === t.key}
                  aria-controls={`${tabId}-panel`}
                  tabIndex={activeTab === t.key ? 0 : -1}
                  onClick={() => selectTab(t.key)}
                  className={cn(
                    "-mb-px flex items-center gap-1.5 border-b-2 px-0.5 pt-3 pb-2.5 text-sm transition-colors",
                    activeTab === t.key
                      ? "border-foreground font-medium text-foreground"
                      : "border-transparent text-muted-foreground hover:text-foreground"
                  )}
                >
                  {t.label}
                  {t.key === "voice" && (
                    <span className="text-[11px] tabular-nums text-muted-foreground">
                      {detail.audioCount}
                    </span>
                  )}
                </button>
              ))}
              {tabMeta !== null && (
                <span className="ml-auto self-center pb-2 text-[11px] tabular-nums text-muted-foreground">
                  {tabMeta}
                </span>
              )}
            </div>

            <div
              id={`${tabId}-panel`}
              role="tabpanel"
              aria-labelledby={`${tabId}-${activeTab}-tab`}
              className="min-w-0 pt-6"
            >
              {activeTab === "persona" && persona !== null ? (
                <PersonaBody text={persona} />
              ) : (
                <VoiceSection detail={detail} volume={volume} />
              )}
            </div>
          </section>

          <p className="text-xs text-muted-foreground">
            角色包由用户上传，音频版权归原作者所有，仅限个人学习使用。
          </p>
        </div>
      </div>

      <footer className="flex shrink-0 items-center justify-end border-t border-border px-6 py-3">
        <DownloadButton
          downloading={downloading}
          busy={busy}
          label="下载并导入"
          onDownload={onDownload}
        />
      </footer>
    </div>
  )
}

function BackButton({ onBack }: { onBack: () => void }) {
  return (
    <Button
      variant="ghost"
      size="sm"
      onClick={onBack}
      className="-ml-2 text-muted-foreground"
    >
      <HugeiconsIcon icon={ArrowLeft01Icon} className="size-4" />
      角色库
    </Button>
  )
}

function DetailSkeleton({ onBack }: { onBack: () => void }) {
  return (
    <div className="flex h-full flex-col">
      <div className="flex h-14 shrink-0 items-center border-b border-border px-5">
        <BackButton onBack={onBack} />
      </div>
      <div className="flex flex-1 items-center justify-center gap-2 text-sm text-muted-foreground">
        <HugeiconsIcon icon={Loading03Icon} className="size-4 animate-spin" />
        正在加载角色详情…
      </div>
    </div>
  )
}

/** 元信息格：原来的六列排列，现在直接平铺在页签上方，不再套卡片 */
function MetaItem({
  icon,
  label,
  value,
}: {
  icon: typeof ZapIcon
  label: string
  value: React.ReactNode
}) {
  return (
    <div className="min-w-0">
      <div className="flex items-center gap-1 text-xs text-muted-foreground">
        <HugeiconsIcon icon={icon} className="size-3.5" />
        {label}
      </div>
      <div className="mt-0.5 truncate pl-[1.125rem] text-sm font-medium">
        {value}
      </div>
    </div>
  )
}

function TagRow({ tags, lang }: { tags: string[]; lang: string }) {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <Badge variant="secondary" className="gap-1 font-normal">
        <LangFlag lang={lang} />
        {langLabel(lang)}
      </Badge>
      {tags.map((t) => (
        <Badge key={t} variant="outline" className="text-xs font-normal">
          {t}
        </Badge>
      ))}
    </div>
  )
}

function VoiceSection({
  detail,
  volume,
}: {
  detail: MarketCharacterDetail
  volume: number
}) {
  if (!detail.events || detail.events.length === 0) {
    return (
      <p className="text-xs text-muted-foreground">
        该角色为早期上传，暂无逐事件试听数据。
      </p>
    )
  }

  return (
    <div>
      {detail.events.map((e) => {
        const meta = eventMeta(e.event)
        return (
          <div key={e.event} className="border-b border-border/60 py-4">
            <div
              className="flex items-baseline gap-2"
              title={meta.description || e.event}
            >
              <span className="text-[13px] font-medium">{meta.label}</span>
              <span className="text-[11px] tabular-nums text-muted-foreground">
                {e.audios.length}
              </span>
              {meta.description !== "" && (
                <span className="ml-auto hidden max-w-[55%] truncate pl-4 text-[11px] text-muted-foreground/70 sm:block">
                  {meta.description}
                </span>
              )}
            </div>
            {e.audios.length > 0 && (
              <div className="mt-2.5 flex flex-wrap gap-1.5">
                {e.audios.map((a) => (
                  <AudioChip
                    key={a.url}
                    label={a.label}
                    url={a.url}
                    volume={volume}
                  />
                ))}
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}

/** 试听 chip：名称 + 播放钮，播放中高亮；点击 toggle（与列表试听共用同一个播放器） */
function AudioChip({
  label,
  url,
  volume,
}: {
  label: string
  url: string
  volume: number
}) {
  const playingUrl = useMarketPreview((s) => s.url)
  const buffering = useMarketPreview((s) => s.buffering)
  const play = useMarketPreview((s) => s.play)
  const active = playingUrl === url

  return (
    <button
      type="button"
      onClick={() => play(url, volume)}
      className={cn(
        "group flex max-w-full items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition-colors",
        active
          ? "border-primary bg-primary/10 text-primary"
          : "border-border text-muted-foreground hover:border-foreground/25 hover:bg-muted hover:text-foreground"
      )}
    >
      <HugeiconsIcon
        icon={active ? (buffering ? Loading03Icon : StopIcon) : PlayIcon}
        className={cn("size-3 shrink-0", active && buffering && "animate-spin")}
      />
      <span className="truncate">{label}</span>
    </button>
  )
}

/** 人格阅读排版：只识别【小节】与行首列表，其余按空行分段；不做 Markdown 渲染 */
function PersonaBody({ text }: { text: string }) {
  const blocks = React.useMemo(() => parsePersonaBlocks(text), [text])
  const firstHeading = blocks.findIndex((b) => b.kind === "heading")

  return (
    <div className="max-w-[62ch] text-[15px] leading-[1.95] text-foreground/85">
      {blocks.map((block, i) => {
        if (block.kind === "heading") {
          return (
            <h3
              key={i}
              className={cn(
                "mb-2 flex items-center gap-2.5 text-[11.5px] font-semibold tracking-[0.11em] text-foreground",
                i === firstHeading ? "mt-0" : "mt-7"
              )}
            >
              <span className="h-px w-4 bg-foreground/25" />
              {block.text}
            </h3>
          )
        }
        if (block.kind === "bullet") {
          return (
            <div key={i} className="flex gap-2.5 py-0.5">
              <span className="mt-0.5 text-muted-foreground select-none">
                ·
              </span>
              <p className="min-w-0 whitespace-pre-wrap">{block.text}</p>
            </div>
          )
        }
        return (
          <p key={i} className="mt-2 whitespace-pre-wrap first:mt-0">
            {block.text}
          </p>
        )
      })}
    </div>
  )
}
