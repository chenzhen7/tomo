import * as React from "react"

import {
  Download04Icon,
  Loading03Icon,
  MusicNote02Icon,
  PackageIcon,
  PlayIcon,
  Search01Icon,
  StopIcon,
  UserIcon,
  ZapIcon,
} from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { toast } from "sonner"

import { DownloadButton, LangFlag } from "@/components/market-common"
import { PetPreview } from "@/components/pet-preview"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { backend, toastError } from "@/lib/backend"
import {
  downloadAndImport,
  market,
  type MarketCharacterDetail,
  type MarketCharacterSummary,
  type MarketSort,
} from "@/lib/market"
import { formatSize, langLabel } from "@/lib/market-display"
import { useMarketPreview } from "@/lib/market-preview"
import { useTomoStore } from "@/lib/tomo-store"
import { cn } from "@/lib/utils"

import { MarketDetailPage } from "./market-detail-page"

/** 单个统计项：图标 + 数值（卡片紧凑模式），title 说明含义 */
function Stat({
  icon,
  label,
  value,
}: {
  icon: typeof ZapIcon
  label: string
  value: React.ReactNode
}) {
  return (
    <span className="flex shrink-0 items-center gap-1" title={label}>
      <HugeiconsIcon icon={icon} className="size-3.5" />
      <span className="font-medium text-foreground">{value}</span>
      <span className="sr-only">{label}</span>
    </span>
  )
}

/** 卡片统计组：作者 | 事件 音频 大小 下载 */
function MetaStats({ c }: { c: MarketCharacterSummary }) {
  return (
    <>
      <span className="flex min-w-0 items-center gap-1">
        <HugeiconsIcon icon={UserIcon} className="size-3.5 shrink-0" />
        <span className="truncate font-medium text-foreground">{c.author}</span>
      </span>
      <span className="h-3 w-px shrink-0 bg-border" />
      <Stat icon={ZapIcon} label="事件" value={c.eventCount} />
      <Stat icon={MusicNote02Icon} label="音频" value={c.audioCount} />
      <Stat icon={PackageIcon} label="大小" value={formatSize(c.packageSize)} />
      <Stat icon={Download04Icon} label="下载" value={c.downloads} />
    </>
  )
}

/**
 * 列表封面：**点一下开详情**——卡片上最大、最想让人互动的那块，指向最想知道的事。
 *
 * 它**不再兼任试听按钮**：64px 时那层蒙版无所谓，放大到 128px 之后中央的大播放钮会把整只
 * 宠物盖住，而"看清它长什么样、怎么动"正是放大封面的唯一目的（试听挪到了右下操作区）。
 *
 * 预览图 = 服务端裁下的整图第一行（idle 行），`kind="preview"` 让 `PetPreview` 按 idle 的
 * 节拍逐格轮播它——比静止首帧有信息量，又只有整图 1/9 的字节。所以列表上的宠物**只会呼吸
 * 眨眼、不会挥手**：那是列表该有的克制，一屏二十只拉整图是几 MB 起。拿不到 / 解不开时它
 * 自己退成首字占位，这里不再分叉。
 *
 * **不给 hover 描边**：整张卡本身已经会变色（`hover:bg-muted/50`），再给封面套一圈高亮
 * 是在同一块区域里叠第二层反馈，只会让人以为封面和卡片是两个控件。
 */
function ListCover({
  c,
  onOpen,
}: {
  c: MarketCharacterSummary
  onOpen: () => void
}) {
  const label = `查看 ${c.name} 的详情`
  const btnRef = React.useRef<HTMLButtonElement>(null)
  const videoRef = React.useRef<HTMLVideoElement>(null)
  const isWebm = c.bodyType === "webm"
  const [nearView, setNearView] = React.useState(false)
  const [inView, setInView] = React.useState(false)

  // PetDex 进入预加载区后加载并缓存；WebM 仅在真正可见时挂载自动播放，滑出即卸载释放解码器
  React.useEffect(() => {
    const el = btnRef.current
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

  const shouldPlayWebm = isWebm && inView && c.idleVideoUrl !== null
  React.useEffect(() => {
    const video = videoRef.current
    if (!shouldPlayWebm || !video) return
    return () => {
      video.pause()
      video.removeAttribute("src")
      video.load()
    }
  }, [shouldPlayWebm])

  return (
    <button
      ref={btnRef}
      type="button"
      aria-label={label}
      title={label}
      onClick={onOpen}
      className={cn(
        "h-32 shrink-0 cursor-pointer overflow-hidden rounded-xl",
        isWebm ? "aspect-square" : "aspect-[12/13]",
      )}
    >
      {isWebm ? (
        shouldPlayWebm && c.idleVideoUrl ? (
          <video
            ref={videoRef}
            src={c.idleVideoUrl}
            poster={c.coverImageUrl ?? undefined}
            autoPlay
            muted
            loop
            playsInline
            className="size-full object-contain"
          />
        ) : c.coverImageUrl ? (
          <img
            src={c.coverImageUrl}
            alt={c.name}
            loading="lazy"
            decoding="async"
            className="size-full object-contain"
          />
        ) : (
          <div className="flex size-full items-center justify-center bg-muted font-medium text-muted-foreground">
            {c.name.slice(0, 1)}
          </div>
        )
      ) : nearView ? (
        <PetPreview
          sheetUrl={c.coverUrl}
          name={c.name}
          kind="preview"
          animate
          className="size-full"
        />
      ) : (
        <div className="flex size-full items-center justify-center bg-muted font-medium text-muted-foreground select-none">
          {c.name.slice(0, 1)}
        </div>
      )}
    </button>
  )
}

/** 列表试听按钮：与「详情」「下载」并排。包内无音频（`previewAudioUrl` 为 null）时调用方不渲染它 */
function PreviewAudioButton({ url, volume }: { url: string; volume: number }) {
  // 仅订阅与自身 url 相关的状态，避免切换试听时重渲染全部卡片
  const active = useMarketPreview((s) => s.url === url)
  const buffering = useMarketPreview((s) => s.url === url && s.buffering)
  const play = useMarketPreview((s) => s.play)
  return (
    <Button variant="outline" size="sm" onClick={() => play(url, volume)}>
      <HugeiconsIcon
        icon={active ? (buffering ? Loading03Icon : StopIcon) : PlayIcon}
        className={cn("size-4", active && buffering && "animate-spin")}
      />
      {active ? "停止试听" : "试听"}
    </Button>
  )
}

/** 筛选栏独立组件：输入 keyword / tag 时不重渲染整页角色卡片 */
function MarketFilterBar({
  lang,
  sort,
  onLangChange,
  onSortChange,
  onApplyText,
}: {
  lang: string
  sort: MarketSort
  onLangChange: (lang: string) => void
  onSortChange: (sort: MarketSort) => void
  onApplyText: (keyword: string, tag: string) => void
}) {
  const [keywordInput, setKeywordInput] = React.useState("")
  const [tagInput, setTagInput] = React.useState("")

  return (
    <div className="mb-5 flex flex-wrap items-center gap-2">
      <form
        className="contents"
        onSubmit={(e) => {
          e.preventDefault()
          onApplyText(keywordInput.trim(), tagInput.trim())
        }}
      >
        <Input
          value={keywordInput}
          onChange={(e) => setKeywordInput(e.target.value)}
          placeholder="搜索名称 / 简介"
          className="w-44"
        />
        <Input
          value={tagInput}
          onChange={(e) => setTagInput(e.target.value)}
          placeholder="标签"
          className="w-28"
        />
        <Select value={lang} onValueChange={(v) => onLangChange(v ?? "all")}>
          <SelectTrigger className="w-28" aria-label="语言筛选">
            <SelectValue>
              {(value) => (
                <>
                  {value && value !== "all" && <LangFlag lang={value} />}
                  {langLabel(value ?? "all")}
                </>
              )}
            </SelectValue>
          </SelectTrigger>
          <SelectContent alignItemWithTrigger={false} align="start">
            <SelectItem value="all">全部语言</SelectItem>
            <SelectItem value="zh">
              <LangFlag lang="zh" />
              中文
            </SelectItem>
            <SelectItem value="ja">
              <LangFlag lang="ja" />
              日语
            </SelectItem>
            <SelectItem value="en">
              <LangFlag lang="en" />
              英语
            </SelectItem>
          </SelectContent>
        </Select>
        <Select
          value={sort}
          onValueChange={(v) => onSortChange((v as MarketSort | null) ?? "latest")}
        >
          <SelectTrigger className="w-28" aria-label="排序">
            <SelectValue>
              {(value) => (value === "downloads" ? "下载量" : "最新发布")}
            </SelectValue>
          </SelectTrigger>
          <SelectContent alignItemWithTrigger={false} align="start">
            <SelectItem value="latest">最新发布</SelectItem>
            <SelectItem value="downloads">下载量</SelectItem>
          </SelectContent>
        </Select>
        {/* 搜索按钮放在筛选栏末尾：文本条件点它（或回车）才生效 */}
        <Button type="submit" variant="outline" size="icon" aria-label="搜索">
          <HugeiconsIcon icon={Search01Icon} className="size-4" />
        </Button>
      </form>
    </div>
  )
}

/**
 * 角色库（市场）页：浏览/筛选/试听/下载其他用户上传的角色。
 * 下载 = 拉包文件（后缀由服务端决定，不参与判定）→ 主进程 buffer 导入（与本地导入同一管道），不记录来源。
 * 契约见《角色库公开接口契约》。
 */
export function MarketPage() {
  // ---- 筛选条件（角色全局，不提供 Agent 筛选） ----
  const [keyword, setKeyword] = React.useState("")
  const [tag, setTag] = React.useState("")
  const [lang, setLang] = React.useState<string>("all")
  const [sort, setSort] = React.useState<MarketSort>("latest")

  // ---- 列表状态（页码分页：加载更多 = pageNum+1，hasMore = 已加载数 < total） ----
  const [items, setItems] = React.useState<MarketCharacterSummary[]>([])
  const [total, setTotal] = React.useState(0)
  const [pageNum, setPageNum] = React.useState(1)
  const [loading, setLoading] = React.useState(true)
  const [loadingMore, setLoadingMore] = React.useState(false)
  const [loadFailed, setLoadFailed] = React.useState(false)
  const [retryTick, setRetryTick] = React.useState(0)

  // ---- 详情 / 下载 ----
  /** 非 null = 详情页占满主区域（列表状态保留，返回时不用重新拉） */
  const [detailId, setDetailId] = React.useState<string | null>(null)
  const [detail, setDetail] = React.useState<MarketCharacterDetail | null>(null)
  const [detailLoading, setDetailLoading] = React.useState(false)
  const [downloadingId, setDownloadingId] = React.useState<string | null>(null)

  // ---- 试听音量（直接读全局 store 缓存的设置视图，不再重复请求） ----
  const volume = useTomoStore((s) => s.settings?.guard.volume ?? 0.8)

  // 离开市场页停掉试听（播放中唯一的页面级停止时机；筛选离屏、进/出详情页均不停）
  React.useEffect(() => () => useMarketPreview.getState().stop(), [])

  const query = React.useMemo(
    () => ({
      keyword: keyword || undefined,
      tag: tag || undefined,
      lang: lang === "all" ? undefined : lang,
      sort,
    }),
    [keyword, tag, lang, sort]
  )

  // 筛选变化 = 重新加载：render 期间调整 state（react 规则禁止在 effect 里同步 setState）
  const [prevQuery, setPrevQuery] = React.useState(query)
  if (prevQuery !== query) {
    setPrevQuery(query)
    setLoading(true)
    setLoadFailed(false)
  }

  React.useEffect(() => {
    let cancelled = false
    market()
      .list({ ...query, pageNum: 1 })
      .then((r) => {
        if (cancelled) return
        setItems(r.items)
        setTotal(r.total)
        setPageNum(1)
        setLoading(false)
      })
      .catch((err) => {
        if (cancelled) return
        setLoadFailed(true)
        setLoading(false)
        toastError("加载角色库")(err)
      })
    return () => {
      cancelled = true
    }
  }, [query, retryTick])

  // 详情按 id 拉取：取消标记防止「返回后又点开另一只」时旧响应覆盖新页面
  React.useEffect(() => {
    if (detailId === null) return
    let cancelled = false
    market()
      .detail(detailId)
      .then((d) => {
        if (!cancelled) setDetail(d)
      })
      .catch((err) => {
        if (cancelled) return
        toastError("加载角色详情")(err)
        setDetailId(null)
      })
      .finally(() => {
        if (!cancelled) setDetailLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [detailId])

  const retry = () => {
    setLoading(true)
    setLoadFailed(false)
    setRetryTick((t) => t + 1)
  }

  /** 文本条件（关键词/标签）点搜索或回车才生效；下拉条件即改即生效 */
  const applyTextFilters = React.useCallback((nextKeyword: string, nextTag: string) => {
    setKeyword(nextKeyword)
    setTag(nextTag)
  }, [])

  const loadMore = () => {
    const next = pageNum + 1
    setLoadingMore(true)
    market()
      .list({ ...query, pageNum: next })
      .then((r) => {
        setItems((prev) => [...prev, ...r.items])
        setTotal(r.total)
        setPageNum(next)
      })
      .catch(toastError("加载更多"))
      .finally(() => setLoadingMore(false))
  }

  const openDetail = (id: string) => {
    setDetail(null)
    setDetailLoading(true)
    setDetailId(id)
  }

  const closeDetail = () => {
    setDetailId(null)
    setDetail(null)
  }

  const download = (c: MarketCharacterSummary) => {
    if (downloadingId) return
    setDownloadingId(c.id)
    downloadAndImport(c)
      .then(() => toast.success(`已导入「${c.name}」，可在角色管理中查看`))
      .catch(toastError("下载角色"))
      .finally(() => setDownloadingId(null))
  }

  if (detailId !== null) {
    return (
      <MarketDetailPage
        key={detailId}
        detail={detail}
        loading={detailLoading}
        volume={volume}
        downloading={detail !== null && downloadingId === detail.id}
        busy={downloadingId !== null}
        onDownload={() => {
          if (detail) download(detail)
        }}
        onBack={closeDetail}
      />
    )
  }

  return (
    <div className="mx-auto max-w-5xl px-6 py-6">
      <p className="mb-4 text-sm text-muted-foreground">
        浏览社区上传的角色包，下载后自动导入为本地角色。角色包由用户上传，音频版权归原作者所有，仅限个人学习使用。
        {/* 上传走市场落地页（系统浏览器），客户端不做上传表单 */}
        <button
          type="button"
          className="cursor-pointer text-primary underline-offset-4 hover:underline"
          onClick={() =>
            backend().openUploadPage().catch(toastError("打开上传页面"))
          }
        >
          如何上传角色包？
        </button>
      </p>

      {/* ---- 筛选栏 ---- */}
      <MarketFilterBar
        lang={lang}
        sort={sort}
        onLangChange={setLang}
        onSortChange={setSort}
        onApplyText={applyTextFilters}
      />

      {/* ---- 列表 ---- */}
      {loading ? (
        <div className="flex items-center justify-center gap-2 py-16 text-sm text-muted-foreground">
          <HugeiconsIcon icon={Loading03Icon} className="size-4 animate-spin" />
          正在加载角色库…
        </div>
      ) : loadFailed ? (
        <div className="flex flex-col items-center gap-3 rounded-2xl border border-dashed border-border py-12">
          <p className="text-sm text-muted-foreground">
            加载失败，请检查网络后重试。
          </p>
          <Button variant="outline" onClick={retry}>
            重试
          </Button>
        </div>
      ) : items.length === 0 ? (
        <div className="flex flex-col items-center gap-2 rounded-2xl border border-dashed border-border py-12 text-center">
          <p className="text-sm text-muted-foreground">
            没有符合条件的角色，换个筛选试试。
          </p>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-1 gap-4">
            {items.map((c) => (
              <div
                key={c.id}
                className="flex gap-4 rounded-2xl border border-border bg-card p-4 transition-colors hover:bg-muted/50"
              >
                {/* 封面（点开详情）；试听在右下与「详情」「下载」并排 */}
                <ListCover c={c} onOpen={() => openDetail(c.id)} />
                <div className="flex min-w-0 flex-1 flex-col">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-sm font-medium">
                      {c.name}
                    </span>
                  </div>
                  <p className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">
                    {c.description}
                  </p>
                  {/* 标签行：语言标签带头（国旗 + secondary 底色与自由标签区分），普通标签跟随 */}
                  <div className="mt-1.5 flex flex-wrap gap-1">
                    <Badge variant="secondary" className="gap-1 text-xs">
                      <LangFlag lang={c.lang} />
                      {langLabel(c.lang)}
                    </Badge>
                    {c.tags.slice(0, 4).map((t) => (
                      <Badge key={t} variant="outline" className="text-xs">
                        {t}
                      </Badge>
                    ))}
                  </div>
                  <div className="mt-auto flex items-center justify-between gap-2 pt-2">
                    <div className="flex min-w-0 items-center gap-2.5 text-xs text-muted-foreground">
                      <MetaStats c={c} />
                    </div>
                    <div className="flex shrink-0 gap-1">
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => openDetail(c.id)}
                      >
                        详情
                      </Button>
                      {/* 试听夹在中间：它既不进详情、也不落盘，是这三个里唯一的"先听听看"，
                          两边各是一个真正的去处（看/拿） */}
                      {c.previewAudioUrl && (
                        <PreviewAudioButton
                          url={c.previewAudioUrl}
                          volume={volume}
                        />
                      )}
                      <DownloadButton
                        downloading={downloadingId === c.id}
                        busy={downloadingId !== null}
                        size="sm"
                        label="下载"
                        onDownload={() => download(c)}
                      />
                    </div>
                  </div>
                </div>
              </div>
            ))}
          </div>
          {items.length < total && (
            <div className="mt-5 flex justify-center">
              <Button
                variant="outline"
                disabled={loadingMore}
                onClick={loadMore}
              >
                {loadingMore && (
                  <HugeiconsIcon
                    icon={Loading03Icon}
                    className="size-4 animate-spin"
                  />
                )}
                加载更多
              </Button>
            </div>
          )}
        </>
      )}
    </div>
  )
}
