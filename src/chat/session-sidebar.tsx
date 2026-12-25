import * as React from "react"
import { toast } from "sonner"

import {
  Add01Icon,
  Call02Icon,
  Cancel01Icon,
  Search01Icon,
  Settings01Icon,
} from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"

import { PetAvatar } from "@/components/pet-avatar"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { errorText } from "@/lib/errors"
import { cn } from "@/lib/utils"
import type {
  ChatCharacter,
  ChatSearchResponse,
  SessionView,
} from "@/shared/chat"

import { formatUpdated } from "./session-time"

function SessionSidebarImpl({
  characters,
  viewedId,
  disabled,
  onSelectCharacter,
  onNewSession,
  onSelectSession,
  onSearch,
  onOpenSettings,
  onCallCharacter,
}: {
  characters: ChatCharacter[]
  viewedId: number | null
  disabled: boolean
  onSelectCharacter: (character: ChatCharacter) => void
  onNewSession: (characterId: number) => void
  onSelectSession: (session: SessionView) => void
  onSearch: (query: string) => Promise<ChatSearchResponse>
  onOpenSettings: () => void
  /** 列表行里的拨号入口：用该角色当前会话打电话 */
  onCallCharacter: (character: ChatCharacter) => void
}) {
  const [query, setQuery] = React.useState("")
  const searchRef = React.useRef<HTMLInputElement>(null)
  const listRef = React.useRef<HTMLDivElement>(null)
  const [results, setResults] = React.useState<ChatSearchResponse | null>(null)
  const [searching, setSearching] = React.useState(false)
  const [searchError, setSearchError] = React.useState<string | null>(null)
  const searchTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(
    null,
  )
  /** 只认最后一次搜索；清空/改词后旧响应直接丢弃 */
  const searchRequestRef = React.useRef(0)

  React.useEffect(
    () => () => {
      if (searchTimerRef.current) clearTimeout(searchTimerRef.current)
    },
    [],
  )

  /** 输入即搜：停顿 150ms 再发 IPC，避免逐键请求 */
  const changeQuery = (value: string) => {
    setQuery(value)
    if (searchTimerRef.current) {
      clearTimeout(searchTimerRef.current)
      searchTimerRef.current = null
    }
    const q = value.trim()
    if (!q) {
      searchRequestRef.current += 1
      setResults(null)
      setSearching(false)
      setSearchError(null)
      return
    }
    setSearching(true)
    const requestId = searchRequestRef.current + 1
    searchRequestRef.current = requestId
    searchTimerRef.current = setTimeout(() => {
      searchTimerRef.current = null
      onSearch(q)
        .then((response) => {
          if (requestId !== searchRequestRef.current) return
          setResults(response)
          setSearchError(null)
        })
        .catch((err: unknown) => {
          if (requestId !== searchRequestRef.current) return
          console.error("[chat] 搜索失败:", err)
          setResults(null)
          setSearchError(errorText(err))
          toast.error(`搜索失败：${errorText(err)}`)
        })
        .finally(() => {
          if (requestId === searchRequestRef.current) setSearching(false)
        })
    }, 150)
  }

  // 「/」聚焦搜索；正在输入时不抢键
  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey) {
        return
      }
      const target = event.target
      if (
        target instanceof HTMLElement &&
        (target.isContentEditable ||
          target.closest("input, textarea, [contenteditable='true']"))
      ) {
        return
      }
      event.preventDefault()
      searchRef.current?.focus()
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [])

  /**
   * 从桌宠、快捷聊天等入口进来时，正在看的角色可能排在列表下方、首屏看不见。
   * 用 layout effect 在绘制前滚过去，避免先露出顶部再跳；nearest 对已经可见的行是空操作。
   */
  React.useLayoutEffect(() => {
    // 搜索模式下列表被结果替换，没有可定位的行；清空搜索后再补一次
    if (viewedId === null || query.trim()) return
    const row = listRef.current?.querySelector<HTMLElement>(
      `[data-character-id="${viewedId}"]`,
    )
    row?.scrollIntoView({ block: "nearest" })
  }, [viewedId, query])

  const normalized = query.trim()
  const now = new Date()

  return (
    <aside className="flex w-[320px] shrink-0 flex-col border-r border-border bg-sidebar text-sidebar-foreground">
      <div className="relative mx-3 mt-3 mb-2">
        <HugeiconsIcon
          icon={Search01Icon}
          className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
        />
        <Input
          ref={searchRef}
          type="text"
          value={query}
          onChange={(event) => changeQuery(event.target.value)}
          placeholder="搜索角色或对话…"
          aria-label="搜索角色或会话"
          autoComplete="off"
          disabled={characters.length === 0}
          className="pl-9 pr-9"
        />
        {query ? (
          <button
            type="button"
            aria-label="清空搜索"
            onClick={() => {
              changeQuery("")
              searchRef.current?.focus()
            }}
            className="absolute top-1/2 right-2 grid size-6 -translate-y-1/2 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <HugeiconsIcon icon={Cancel01Icon} className="size-3.5" />
          </button>
        ) : (
          <kbd className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 rounded border border-border px-1 text-[10px] leading-4 text-muted-foreground/60">
            /
          </kbd>
        )}
      </div>

      <div ref={listRef} className="flex-1 overflow-y-auto px-2 pb-3">
        {characters.length === 0 ? (
          <div className="px-3 py-8 text-center text-xs text-muted-foreground">
            先在管理界面创建或导入一个角色。
          </div>
        ) : normalized ? (
          <SearchResults
            normalized={normalized}
            searching={searching}
            results={results}
            error={searchError}
            now={now}
            onSelectCharacter={onSelectCharacter}
            onSelectSession={onSelectSession}
          />
        ) : (
          <div className="flex flex-col gap-1">
            {characters.map((character) => (
              <CharacterRow
                key={character.id}
                character={character}
                selected={character.id === viewedId}
                now={now}
                disabled={disabled}
                onSelect={() => onSelectCharacter(character)}
                onNewSession={() => onNewSession(character.id)}
                onCall={() => onCallCharacter(character)}
              />
            ))}
          </div>
        )}
      </div>

      <div className="border-t border-border px-2 py-1.5">
        <Button
          variant="ghost"
          size="sm"
          className="w-full justify-start gap-2"
          onClick={onOpenSettings}
        >
          <HugeiconsIcon icon={Settings01Icon} className="size-4" />
          设置
        </Button>
      </div>
    </aside>
  )
}

export const SessionSidebar = React.memo(SessionSidebarImpl)

/**
 * 视图内才请求头像：侧边栏可能一次列出几十个角色。
 * 头像走 `loadPetAvatar` 的缩略图——整张图集可达 26MP，一屏十几行逐张解整图会把首次进入卡住。
 * 顶栏头像共用同一份缩略图缓存（见 `PetAvatar`）。
 */
function SidebarAvatar({
  character,
  className,
}: {
  character: ChatCharacter
  className: string
}) {
  const ref = React.useRef<HTMLDivElement>(null)
  const [nearView, setNearView] = React.useState(false)
  React.useEffect(() => {
    const el = ref.current
    if (!el) return
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return
        setNearView(true)
        observer.disconnect()
      },
      { rootMargin: "200px" },
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  return (
    <div
      ref={ref}
      className={cn("shrink-0 overflow-hidden rounded-xl", className)}
    >
      <PetAvatar
        url={character.petSheetUrl}
        petBody={character.petBody}
        name={character.name}
        enabled={nearView}
      />
    </div>
  )
}

/** 一行一个角色：名字 + 当前会话的最后一条消息预览 + 时间 */
function CharacterRow({
  character,
  selected,
  now,
  disabled,
  onSelect,
  onNewSession,
  onCall,
}: {
  character: ChatCharacter
  selected: boolean
  now: Date
  disabled: boolean
  onSelect: () => void
  onNewSession: () => void
  onCall: () => void
}) {
  const current = character.currentSession
  return (
    <div
      role="button"
      tabIndex={0}
      data-character-id={character.id}
      aria-current={selected ? "true" : undefined}
      onClick={onSelect}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault()
          onSelect()
        }
      }}
      className={cn(
        "group cursor-default rounded-2xl px-2.5 py-2 transition-colors",
        selected
          ? "bg-sidebar-accent text-sidebar-accent-foreground"
          : "hover:bg-muted/60",
      )}
    >
      <div className="relative flex items-center gap-2">
        <SidebarAvatar character={character} className="size-8" />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="min-w-0 flex-1 truncate text-sm font-semibold">
              {character.name}
            </span>
            {current?.unread && (
              <span
                aria-label="有未读消息"
                title="有未读消息"
                className="size-1.5 shrink-0 rounded-full bg-primary"
              />
            )}
            {current && (
              <span className="shrink-0 text-[10px] tabular-nums text-muted-foreground transition-opacity group-focus-within:opacity-0 group-hover:opacity-0">
                {formatUpdated(current.updatedAt, now)}
              </span>
            )}
          </div>
          <div className="mt-0.5 truncate text-[11px] text-muted-foreground">
            {current ? current.preview || "还没有消息" : "还没有会话"}
          </div>
        </div>
        <div className="pointer-events-none absolute top-0 right-0 flex items-center opacity-0 transition-opacity group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100">
          <button
            type="button"
            aria-label="给该角色打电话"
            title="打电话"
            disabled={disabled}
            className="rounded-lg p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
            onClick={(event) => {
              event.stopPropagation()
              onCall()
            }}
          >
            <HugeiconsIcon icon={Call02Icon} className="size-3.5" />
          </button>
          <button
            type="button"
            aria-label="新建会话"
            title="新建会话"
            disabled={disabled}
            className="rounded-lg p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
            onClick={(event) => {
              event.stopPropagation()
              onNewSession()
            }}
          >
            <HugeiconsIcon icon={Add01Icon} className="size-3.5" />
          </button>
        </div>
      </div>
    </div>
  )
}

/** 全局搜索结果：角色名命中在前，会话标题命中在后 */
function SearchResults({
  normalized,
  searching,
  results,
  error,
  now,
  onSelectCharacter,
  onSelectSession,
}: {
  normalized: string
  searching: boolean
  results: ChatSearchResponse | null
  error: string | null
  now: Date
  onSelectCharacter: (character: ChatCharacter) => void
  onSelectSession: (session: SessionView) => void
}) {
  if (searching && results === null) {
    return (
      <div className="px-3 py-8 text-center text-xs text-muted-foreground">
        搜索中…
      </div>
    )
  }
  if (error) {
    return (
      <div className="px-3 py-8 text-center text-xs text-muted-foreground">
        搜索失败
      </div>
    )
  }
  const characterMatches = results?.characterMatches ?? []
  const sessionMatches = results?.sessionMatches ?? []
  if (characterMatches.length === 0 && sessionMatches.length === 0) {
    return (
      <div className="px-3 py-8 text-center text-xs text-muted-foreground">
        没有匹配的「{normalized}」
      </div>
    )
  }
  return (
    <div className="flex flex-col gap-3">
      {characterMatches.length > 0 && (
        <div>
          <div className="px-3 pt-2 pb-1 text-[11px] font-medium tracking-wide text-muted-foreground">
            角色
          </div>
          <div className="flex flex-col gap-1">
            {characterMatches.map((character) => (
              <SearchRow
                key={`character-${character.id}`}
                character={character}
                title={character.name}
                subtitle={
                  character.currentSession
                    ? `当前：${character.currentSession.title}`
                    : "还没有会话"
                }
                onClick={() => onSelectCharacter(character)}
              />
            ))}
          </div>
        </div>
      )}
      {sessionMatches.length > 0 && (
        <div>
          <div className="px-3 pt-2 pb-1 text-[11px] font-medium tracking-wide text-muted-foreground">
            会话
          </div>
          <div className="flex flex-col gap-1">
            {sessionMatches.map(({ character, session }) => (
              <SearchRow
                key={`session-${session.id}`}
                character={character}
                title={session.title}
                subtitle={`${character.name} · ${formatUpdated(session.updatedAt, now)}`}
                preview={session.preview}
                onClick={() => onSelectSession(session)}
              />
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

function SearchRow({
  character,
  title,
  subtitle,
  preview,
  onClick,
}: {
  character: ChatCharacter
  title: string
  subtitle: string
  preview?: string
  onClick: () => void
}) {
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onClick}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault()
          onClick()
        }
      }}
      className="cursor-default rounded-2xl px-2.5 py-2 transition-colors hover:bg-muted/60"
    >
      <div className="flex items-center gap-2">
        <SidebarAvatar character={character} className="size-7" />
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm">{title}</div>
          <div className="truncate text-[11px] text-muted-foreground">
            {preview ? `${subtitle} · ${preview}` : subtitle}
          </div>
        </div>
      </div>
    </div>
  )
}
