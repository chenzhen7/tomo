import * as React from "react"

import {
  MusicNote01Icon,
  RefreshIcon,
  Search01Icon,
  Tick02Icon,
} from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { errorText } from "@/lib/errors"
import type { TtsVoice } from "@/lib/types"
import { cn } from "@/lib/utils"
import type { TtsVoicePage } from "@/shared/tts"

/** 输入停顿后再打服务商：Fish 的列表接口按标题查询，按键即发会打爆限流 */
const SEARCH_DEBOUNCE_MS = 350

/**
 * 语音弹窗里的二级「选择音色」弹窗。
 *
 * 外层只有一个 voiceId 输入框，入口按钮负责拉取服务商列表；这里点中一行即回填并关闭，
 * 没有二次确认，所以搜索也只负责过滤列表，不阻断「找不到就直接手填」这条路。
 *
 * 搜索会带关键词重新请求服务商：Fish 按 title 做服务端查询，其余厂商忽略关键词并
 * 返回全量，再由本地过滤兜底——只拉一页时靠本地过滤是搜不到库里的音色的。
 * Fish 的列表另有分页，滚到底部用「加载更多」按页追加。
 */
export function VoicePickerDialog({
  open,
  onOpenChange,
  entryId,
  entryLabel,
  currentVoiceId,
  listVoices,
  onPick,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  entryId: string
  /** 列表来源说明，如「Fish Audio · s2.1-pro」 */
  entryLabel: string
  currentVoiceId: string
  /** 音色列表来源；聊天窗口与管理窗口各自的 preload */
  listVoices: (
    entryId: string,
    query?: string,
    page?: number,
  ) => Promise<TtsVoicePage>
  /** 点中一行立即回填外层输入框；关闭弹窗由调用方完成 */
  onPick: (voice: TtsVoice) => void
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        forceOverlay
        className="flex h-[85vh] max-h-[42rem] flex-col gap-4 sm:max-w-2xl"
      >
        {/* 只在打开时挂载：关闭即卸载，下次打开直接拿到全新的搜索状态 */}
        {open && entryId ? (
          <VoiceSearchPanel
            entryId={entryId}
            entryLabel={entryLabel}
            currentVoiceId={currentVoiceId}
            listVoices={listVoices}
            onPick={onPick}
            onClose={() => onOpenChange(false)}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  )
}

function VoiceSearchPanel({
  entryId,
  entryLabel,
  currentVoiceId,
  listVoices,
  onPick,
  onClose,
}: {
  entryId: string
  entryLabel: string
  currentVoiceId: string
  listVoices: (
    entryId: string,
    query?: string,
    page?: number,
  ) => Promise<TtsVoicePage>
  onPick: (voice: TtsVoice) => void
  onClose: () => void
}) {
  const [voices, setVoices] = React.useState<TtsVoice[]>([])
  const [query, setQuery] = React.useState("")
  /** 当前列表对应的搜索词；和 query 不等说明还在等新结果 */
  const [loadedTerm, setLoadedTerm] = React.useState("")
  const [loadError, setLoadError] = React.useState<string | null>(null)
  /** 挂载后立刻拉第一页，初始就是加载中 */
  const [loading, setLoading] = React.useState(true)
  const [loadingMore, setLoadingMore] = React.useState(false)
  const [page, setPage] = React.useState(1)
  const [hasMore, setHasMore] = React.useState(false)
  // 只认最后一次请求的结果，避免快速输入时旧响应覆盖新结果
  const requestSeq = React.useRef(0)

  const fetchPage = React.useCallback(
    (
      term: string,
      pageNumber: number,
      mode: "replace" | "append",
      notify: boolean,
    ) => {
      const seq = ++requestSeq.current
      if (mode === "replace") {
        setLoading(true)
        // 换搜索词/刷新会作废在途的「加载更多」，否则按钮会一直停在加载中
        setLoadingMore(false)
      } else {
        setLoadingMore(true)
      }
      setLoadError(null)
      void listVoices(entryId, term || undefined, pageNumber)
        .then((result) => {
          if (seq !== requestSeq.current) return
          if (mode === "replace") {
            setVoices(result.voices)
          } else {
            // 热度排序在两次请求之间可能变动，按 voiceId 去重再追加
            setVoices((prev) => {
              const seen = new Set(prev.map((voice) => voice.voiceId))
              return [
                ...prev,
                ...result.voices.filter((voice) => !seen.has(voice.voiceId)),
              ]
            })
          }
          setPage(result.page)
          setHasMore(result.hasMore)
          setLoadedTerm(term)
        })
        .catch((err: unknown) => {
          if (seq !== requestSeq.current) return
          console.error(
            `[chat] 拉取音色失败（搜索词「${term || "空"}」，第 ${pageNumber} 页）:`,
            err,
          )
          const message = errorText(err)
          if (mode === "append") {
            toast.error(`加载更多音色失败：${message}`)
            return
          }
          setLoadedTerm(term)
          setLoadError(message)
          // 自动搜索失败只写在弹窗里；手动刷新才用 toast，避免连续输入弹一串
          if (notify) toast.error(`拉取音色失败：${message}`)
        })
        .finally(() => {
          if (seq !== requestSeq.current) return
          if (mode === "replace") setLoading(false)
          else setLoadingMore(false)
        })
    },
    [entryId, listVoices],
  )

  // 面板每次打开都是新实例，挂载后拉第一页。放进 tick：fetchPage 会同步进入 loading，
  // effect 体内直接调用会触发 react-hooks/set-state-in-effect。
  React.useEffect(() => {
    const timer = setTimeout(() => fetchPage("", 1, "replace", false), 0)
    return () => clearTimeout(timer)
  }, [fetchPage])

  // 输入即搜：停顿后带关键词重新请求，不再要求用户去点刷新按钮
  React.useEffect(() => {
    const term = query.trim()
    if (term === loadedTerm) return
    const timer = setTimeout(
      () => fetchPage(term, 1, "replace", false),
      SEARCH_DEBOUNCE_MS,
    )
    return () => clearTimeout(timer)
  }, [query, loadedTerm, fetchPage])

  const loadMore = () => {
    if (loading || loadingMore || !hasMore) return
    // 搜索词还在防抖/请求中时，下一页属于旧关键词，先不追加
    if (query.trim() !== loadedTerm) return
    fetchPage(loadedTerm, page + 1, "append", false)
  }

  // 本地过滤既负责非 Fish 厂商（服务端忽略关键词），也让输入时立刻收窄旧结果
  const keyword = query.trim().toLowerCase()
  const filtered = keyword
    ? voices.filter(
        (voice) =>
          voice.voiceId.toLowerCase().includes(keyword) ||
          voice.label.toLowerCase().includes(keyword) ||
          (voice.note ?? "").toLowerCase().includes(keyword),
      )
    : voices

  const searching = loading || query.trim() !== loadedTerm

  return (
    <>
      <DialogHeader>
        <DialogTitle>选择音色</DialogTitle>
        <DialogDescription>列表来自 {entryLabel}。</DialogDescription>
      </DialogHeader>

      <div className="flex items-center gap-2">
        <div className="relative flex-1">
          <HugeiconsIcon
            icon={Search01Icon}
            className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            className="pl-9"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索音色名称或 voiceId…"
            aria-label="搜索音色"
            autoFocus
          />
        </div>
        <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
          {filtered.length}
          {hasMore ? "+" : ""} 个
        </span>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="刷新音色列表"
          title="按当前搜索词重新拉取"
          disabled={loading}
          onClick={() => fetchPage(query.trim(), 1, "replace", true)}
        >
          <HugeiconsIcon
            icon={RefreshIcon}
            className={cn("size-4", loading && "animate-spin")}
          />
        </Button>
      </div>

      <div
        className="-mx-1 min-h-0 flex-1 overflow-y-auto p-1"
        aria-busy={searching}
      >
        {loadError !== null ? (
          <div className="flex flex-col gap-1 rounded-xl border border-destructive/40 px-3 py-3 text-xs leading-relaxed">
            <span className="text-destructive">拉取音色失败：{loadError}</span>
          </div>
        ) : filtered.length === 0 ? (
          <p className="py-6 text-center text-xs leading-relaxed text-muted-foreground">
            {searching
              ? keyword
                ? "正在搜索音色…"
                : "正在拉取音色…"
              : keyword
                ? "没有匹配的音色，换个关键词试试。"
                : "服务商没有返回音色，关掉弹窗直接手填 voiceId 即可。"}
          </p>
        ) : (
          <>
            <ul className="flex flex-col gap-0.5">
              {filtered.map((voice) => {
                const selected = voice.voiceId === currentVoiceId
                return (
                  <li key={voice.voiceId}>
                    <button
                      type="button"
                      onClick={() => onPick(voice)}
                      className={cn(
                        "flex w-full cursor-pointer items-center gap-3 rounded-xl px-2 py-2 text-left transition-colors hover:bg-muted",
                        selected && "bg-muted/60",
                      )}
                    >
                      <VoiceCover url={voice.coverUrl} />
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className="truncate text-sm font-medium">
                          {voice.label}
                        </span>
                        {voice.note !== undefined && (
                          <span className="truncate text-xs text-muted-foreground">
                            {voice.note}
                          </span>
                        )}
                      </span>
                      <span className="max-w-[45%] shrink-0 truncate font-mono text-[11px] text-muted-foreground">
                        {voice.voiceId}
                      </span>
                      {selected && (
                        <HugeiconsIcon
                          icon={Tick02Icon}
                          className="size-4 shrink-0 text-primary"
                        />
                      )}
                    </button>
                  </li>
                )
              })}
            </ul>
            {hasMore && (
              <div className="px-1 pt-2 pb-1">
                <Button
                  type="button"
                  variant="outline"
                  className="w-full"
                  disabled={loadingMore}
                  onClick={loadMore}
                >
                  {loadingMore ? "加载更多…" : "加载更多"}
                </Button>
              </div>
            )}
          </>
        )}
      </div>

      <DialogFooter className="items-center sm:justify-end">
        <Button variant="outline" onClick={onClose}>
          取消
        </Button>
      </DialogFooter>
    </>
  )
}

/**
 * 服务商封面；没有封面或图片加载失败时退回占位图标。
 * Fish 的部分模型封面是三方 CDN 的相对路径，已在主进程拼成完整 URL。
 */
function VoiceCover({ url }: { url?: string }) {
  const [failed, setFailed] = React.useState(false)

  if (!url || failed) {
    return (
      <span className="flex size-12 shrink-0 items-center justify-center rounded-xl bg-muted text-muted-foreground">
        <HugeiconsIcon icon={MusicNote01Icon} className="size-5" />
      </span>
    )
  }

  return (
    <img
      src={url}
      alt=""
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className="size-12 shrink-0 rounded-xl bg-muted object-cover"
    />
  )
}
