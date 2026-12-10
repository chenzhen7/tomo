import * as React from "react"
import { toast } from "sonner"

import {
  Add01Icon,
  Call02Icon,
  Delete02Icon,
  MessageAdd01Icon,
  PencilEdit01Icon,
} from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { chatBackend } from "@/lib/chat-backend"
import { errorText } from "@/lib/errors"
import { cn } from "@/lib/utils"
import type { ChatCharacter, SessionView } from "@/shared/chat"

import { formatUpdated, groupOf, type SessionGroup } from "./session-time"

/** 顶栏历史入口：查看角色名下的全部会话，点选即切换 */
export function SessionHistoryDialog({
  open,
  onOpenChange,
  character,
  currentSessionId,
  onSelect,
  onNewSession,
  onRename,
  onDelete,
  onCall,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  character: ChatCharacter | null
  currentSessionId: number | null
  onSelect: (session: SessionView) => void
  onNewSession: () => void
  onRename: (session: SessionView) => void
  onDelete: (session: SessionView) => void
  /** 用这条会话打电话（会话即通话的上下文） */
  onCall: (session: SessionView) => void
}) {
  const characterId = character?.id ?? null
  const [sessions, setSessions] = React.useState<SessionView[] | null>(null)
  const [error, setError] = React.useState<string | null>(null)
  const requestRef = React.useRef(0)

  const refresh = React.useCallback(() => {
    if (characterId === null) return
    const requestId = requestRef.current + 1
    requestRef.current = requestId
    setSessions(null)
    setError(null)
    chatBackend()
      .listSessions(characterId)
      .then((list) => {
        if (requestId === requestRef.current) setSessions(list)
      })
      .catch((err: unknown) => {
        if (requestId !== requestRef.current) return
        console.error("[chat] 读取会话历史失败:", err)
        setError(errorText(err))
        toast.error(`读取会话历史失败：${errorText(err)}`)
      })
  }, [characterId])

  React.useEffect(() => {
    if (!open) return
    // 放到宏任务里：effect 体内同步 setState 会触发级联渲染告警
    const timer = setTimeout(refresh, 0)
    return () => clearTimeout(timer)
  }, [open, refresh])

  const now = new Date()
  const groups: Array<{ label: SessionGroup; items: SessionView[] }> = []
  for (const session of sessions ?? []) {
    const label = groupOf(session.updatedAt, now)
    const last = groups.at(-1)
    if (last && last.label === label) last.items.push(session)
    else groups.push({ label, items: [session] })
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[80vh] flex-col gap-4 sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>历史会话</DialogTitle>
          <DialogDescription>
            {character
              ? `${character.name} 的全部会话，点选即可切换。`
              : "选择一个角色后可查看历史会话。"}
          </DialogDescription>
        </DialogHeader>

        <button
          type="button"
          className="flex w-full shrink-0 items-center gap-2 rounded-2xl border border-border px-3 py-2 text-left text-sm text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground"
          onClick={onNewSession}
        >
          <HugeiconsIcon icon={Add01Icon} className="size-4" />
          新建会话
        </button>

        <div className="-mx-2 min-h-0 flex-1 overflow-y-auto px-2">
          {error ? (
            <div className="px-3 py-8 text-center text-xs text-muted-foreground">
              读取失败：{error}
            </div>
          ) : sessions === null ? (
            <div className="px-3 py-8 text-center text-xs text-muted-foreground">
              正在加载…
            </div>
          ) : sessions.length === 0 ? (
            <div className="px-3 py-8 text-center text-xs text-muted-foreground">
              <HugeiconsIcon
                icon={MessageAdd01Icon}
                className="mx-auto mb-2 size-5 opacity-50"
              />
              还没有会话
            </div>
          ) : (
            groups.map((group) => (
              <div key={group.label}>
                <div className="px-2.5 pt-2 pb-1 text-[11px] font-medium tracking-wide text-muted-foreground">
                  {group.label}
                </div>
                <div className="flex flex-col gap-0.5">
                  {group.items.map((session) => {
                    const current = session.id === currentSessionId
                    return (
                      <div
                        key={session.id}
                        className={cn(
                          "group/item relative rounded-xl transition-colors",
                          current ? "bg-muted/70" : "hover:bg-muted/60",
                        )}
                      >
                        <button
                          type="button"
                          className="flex w-full flex-col items-start gap-0.5 px-2.5 py-2 text-left"
                          onClick={() => onSelect(session)}
                        >
                          <span className="flex w-full min-w-0 items-center gap-2 pr-16">
                            <span className="min-w-0 truncate text-sm">
                              {session.title}
                            </span>
                            {current && (
                              <span className="shrink-0 rounded-full bg-background px-1.5 py-0.5 text-[10px] text-muted-foreground">
                                当前
                              </span>
                            )}
                          </span>
                          <span className="w-full truncate text-[11px] text-muted-foreground">
                            {formatUpdated(session.updatedAt, now)}
                            {session.preview ? ` · ${session.preview}` : ""}
                          </span>
                        </button>
                        <div className="pointer-events-none absolute top-1/2 right-1 flex -translate-y-1/2 items-center opacity-0 transition-opacity group-focus-within/item:pointer-events-auto group-focus-within/item:opacity-100 group-hover/item:pointer-events-auto group-hover/item:opacity-100">
                          <button
                            type="button"
                            aria-label="用这条会话打电话"
                            title="打电话"
                            className="rounded-lg p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                            onClick={() => onCall(session)}
                          >
                            <HugeiconsIcon
                              icon={Call02Icon}
                              className="size-3.5"
                            />
                          </button>
                          <button
                            type="button"
                            aria-label="重命名会话"
                            title="重命名"
                            className="rounded-lg p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                            onClick={() => onRename(session)}
                          >
                            <HugeiconsIcon
                              icon={PencilEdit01Icon}
                              className="size-3.5"
                            />
                          </button>
                          <button
                            type="button"
                            aria-label="删除会话"
                            title="删除"
                            className="rounded-lg p-1 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                            onClick={() => onDelete(session)}
                          >
                            <HugeiconsIcon
                              icon={Delete02Icon}
                              className="size-3.5"
                            />
                          </button>
                        </div>
                      </div>
                    )
                  })}
                </div>
              </div>
            ))
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
