import * as React from "react"
import { toast } from "sonner"

import { Delete02Icon, PencilEdit01Icon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import { chatBackend } from "@/lib/chat-backend"
import { errorText } from "@/lib/errors"
import {
  MEMORY_LIMITS,
  memoryCharCount,
  type MemoryEntryView,
  type MemoryPanelView,
  type MemoryStatus,
} from "@/shared/memory"

/** 记忆面板的数据来源：聊天窗口与管理窗口各有自己的 preload */
export interface MemoryPanelApi {
  view: (characterId: number) => Promise<MemoryPanelView>
  create: (
    characterId: number,
    input: { description: string; content: string },
  ) => Promise<MemoryPanelView>
  update: (
    characterId: number,
    id: number,
    input: { description: string; content: string },
  ) => Promise<MemoryPanelView>
  setStatus: (
    characterId: number,
    id: number,
    status: MemoryStatus,
  ) => Promise<MemoryPanelView>
  remove: (characterId: number, id: number) => Promise<MemoryPanelView>
  clear: (characterId: number) => Promise<MemoryPanelView>
  setPaused: (characterId: number, paused: boolean) => Promise<MemoryPanelView>
}

/** 聊天窗口：接口显式作用于当前查看的角色（与激活指针无关） */
const chatMemoryApi: MemoryPanelApi = {
  view: (characterId) => chatBackend().listMemories(characterId),
  create: (characterId, input) => chatBackend().createMemory(characterId, input),
  update: (characterId, id, input) =>
    chatBackend().updateMemory(characterId, id, input),
  setStatus: (characterId, id, status) =>
    chatBackend().setMemoryStatus(characterId, id, status),
  remove: (characterId, id) => chatBackend().deleteMemory(characterId, id),
  clear: (characterId) => chatBackend().clearMemories(characterId),
  setPaused: (characterId, paused) =>
    chatBackend().setMemoryToolsPaused(characterId, paused),
}

const timeText = (iso: string) => {
  const date = new Date(iso)
  return Number.isNaN(date.getTime())
    ? iso
    : date.toLocaleString("zh-CN", {
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      })
}

type Editing = {
  id: number | null
  description: string
  content: string
  /** 只读来源：模型写入时自动记录；手动新增两项均为 null，不展示来源区 */
  sourceSessionId: number | null
  sourceSessionTitle: string | null
  sourceExcerpt: string | null
}

/**
 * 记忆管理面板：聊天窗口内是 Dialog，角色详情页里是常驻内容。
 * 模型写入后聊天窗口会递增 version，面板据此重新拉取；
 * 详情页没有跨窗口推送，切换 tab 重新挂载即刷新。
 */
export function MemoryPanel({
  open,
  onOpenChange,
  characterId,
  characterName,
  version,
  onOpenSession,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  characterId: number | null
  characterName: string
  version: number
  onOpenSession: (sessionId: number) => void
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[80vh] flex-col sm:max-w-2xl">
        <MemoryPanelBody
          variant="dialog"
          open={open}
          characterId={characterId}
          characterName={characterName}
          version={version}
          onOpenSession={onOpenSession}
        />
      </DialogContent>
    </Dialog>
  )
}

/** 面板本体；两处入口只有外框和头部标题不同，数据与交互完全共用 */
export function MemoryPanelBody({
  variant,
  open = true,
  characterId,
  characterName,
  version = 0,
  onOpenSession,
  api = chatMemoryApi,
}: {
  variant: "dialog" | "page"
  /** 弹窗关闭后不再拉取；页面内是常驻内容，默认 true */
  open?: boolean
  characterId: number | null
  characterName: string
  version?: number
  /** 管理页没有会话视图，不传时来源会话只展示标题 */
  onOpenSession?: (sessionId: number) => void
  api?: MemoryPanelApi
}) {
  const [view, setView] = React.useState<MemoryPanelView | null>(null)
  const [loadError, setLoadError] = React.useState<string | null>(null)
  const [busy, setBusy] = React.useState(false)
  const [editing, setEditing] = React.useState<Editing | null>(null)
  const [confirming, setConfirming] = React.useState<number | "clear" | null>(
    null,
  )

  const refresh = React.useCallback(async () => {
    if (characterId === null) return
    try {
      setView(await api.view(characterId))
      setLoadError(null)
    } catch (err) {
      setLoadError(errorText(err))
    }
  }, [api, characterId])

  React.useEffect(() => {
    if (!open) return
    // 放到宏任务里：effect 体内同步 setState 会触发级联渲染告警
    const timer = setTimeout(() => {
      void refresh()
    }, 0)
    return () => clearTimeout(timer)
  }, [open, refresh, version, characterId])

  const run = async (
    action: string,
    task: () => Promise<MemoryPanelView>,
  ): Promise<boolean> => {
    setBusy(true)
    try {
      setView(await task())
      return true
    } catch (err) {
      console.error(`[chat] ${action}失败:`, err)
      toast.error(`${action}失败：${errorText(err)}`)
      return false
    } finally {
      setBusy(false)
    }
  }

  // 面板打开的前提是有角色；characterId 为 null 时不做任何写操作
  const currentId = characterId
  const togglePaused = () => {
    if (!view || currentId === null) return
    void run(view.paused ? "启用记忆工具" : "暂停记忆工具", () =>
      api.setPaused(currentId, !view.paused),
    )
  }

  const save = async () => {
    if (!editing || currentId === null) return
    const input = {
      description: editing.description,
      content: editing.content,
    }
    const ok = await run("保存记忆", () =>
      editing.id === null
        ? api.create(currentId, input)
        : api.update(currentId, editing.id, input),
    )
    if (ok) setEditing(null)
  }

  const entries = view?.entries ?? []
  const paused = view?.paused ?? false
  const activeEntries = entries.filter((entry) => entry.status === "active")
  const archivedEntries = entries.filter((entry) => entry.status === "archived")
  // 启用在前、停用在后；组内保持最近更新优先
  const sortedEntries = [...activeEntries, ...archivedEntries]
  const title = editing
    ? editing.id === null
      ? "新增记忆"
      : "编辑记忆"
    : `记忆 · ${characterName}`

  const isPage = variant === "page"

  return (
    <>
        {variant === "dialog" ? (
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
          </DialogHeader>
        ) : editing ? (
          <div className="shrink-0 text-sm font-semibold">{title}</div>
        ) : null}

        {editing ? (
          <div
            className={
              isPage
                ? "flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto rounded-2xl border border-border bg-card p-5"
                : "flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-1"
            }
          >
            <div className="space-y-1.5">
              <Label htmlFor="memory-field-description">描述</Label>
              <Input
                id="memory-field-description"
                value={editing.description}
                maxLength={MEMORY_LIMITS.descriptionChars}
                placeholder="一句话描述（索引里显示的内容）"
                onChange={(event) =>
                  setEditing({ ...editing, description: event.target.value })
                }
              />
              <div className="text-right text-[10px] text-muted-foreground">
                {memoryCharCount(editing.description)}/
                {MEMORY_LIMITS.descriptionChars}
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="memory-field-content">正文</Label>
              <Textarea
                id="memory-field-content"
                value={editing.content}
                maxLength={MEMORY_LIMITS.contentChars}
                placeholder="记忆正文"
                className="min-h-48"
                onChange={(event) =>
                  setEditing({ ...editing, content: event.target.value })
                }
              />
              <div className="text-right text-[10px] text-muted-foreground">
                {memoryCharCount(editing.content)}/
                {MEMORY_LIMITS.contentChars}
              </div>
            </div>
            {(editing.sourceSessionId !== null ||
              editing.sourceExcerpt !== null) && (
              <div className="border-t border-border pt-3">
                <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
                  <span className="shrink-0">来自会话：</span>
                  {editing.sourceSessionId !== null &&
                  editing.sourceSessionTitle !== null ? (
                    onOpenSession ? (
                      <button
                        type="button"
                        className="min-w-0 cursor-pointer truncate border-b border-border pb-0.5 text-xs font-medium text-foreground/80 transition-colors hover:border-foreground/40 hover:text-foreground"
                        onClick={() => {
                          const sessionId = editing.sourceSessionId
                          if (sessionId === null) return
                          setEditing(null)
                          onOpenSession(sessionId)
                        }}
                      >
                        {editing.sourceSessionTitle}{" "}
                        <span className="text-[10px] opacity-65">↗</span>
                      </button>
                    ) : (
                      <span className="min-w-0 truncate text-xs font-medium text-foreground/80">
                        {editing.sourceSessionTitle}
                      </span>
                    )
                  ) : (
                    <span>来源会话已删除</span>
                  )}
                </div>
                {editing.sourceExcerpt && (
                  <div className="mt-2 text-[11.5px] leading-relaxed text-muted-foreground">
                    “{editing.sourceExcerpt}”
                  </div>
                )}
              </div>
            )}
            <div className="flex justify-end gap-2">
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => setEditing(null)}
              >
                取消
              </Button>
              <Button size="sm" disabled={busy} onClick={() => void save()}>
                保存
              </Button>
            </div>
          </div>
        ) : (
          <>
            <div
              className={
                isPage
                  ? "flex shrink-0 items-center justify-between gap-3 rounded-2xl border border-border bg-card px-4 py-3"
                  : "flex items-center justify-between gap-3 rounded-xl border border-border px-3 py-2"
              }
            >
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <span
                  className={`size-1.5 rounded-full ${paused ? "bg-muted-foreground/50" : "bg-[var(--stat-green)]"}`}
                />
                <span>
                  {paused
                    ? "记忆工具已暂停"
                    : "记忆工具已启用 · 每轮注入索引"}
                </span>
              </div>
              <label className="flex items-center gap-2 text-[11px] text-muted-foreground">
                <span>{paused ? "关闭" : "开启"}</span>
                <Switch
                  checked={!paused}
                  disabled={busy || view === null}
                  aria-label="记忆工具开关"
                  onCheckedChange={() => togglePaused()}
                />
              </label>
            </div>

            <div
              className={
                isPage
                  ? "flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl border border-border bg-card"
                  : "flex min-h-0 flex-1 flex-col"
              }
            >
              <div className="min-h-0 flex-1 overflow-y-auto">
                {loadError ? (
                  <div className="py-10 text-center text-sm text-destructive">
                    {loadError}
                  </div>
                ) : entries.length === 0 ? (
                  <div className="flex h-full min-h-48 flex-col items-center justify-center gap-2 px-6 py-12 text-center">
                    <p className="text-sm font-medium">还没有长期记忆</p>
                    <p className="text-xs text-muted-foreground">
                      模型会在聊天中主动写入，也可以手动新增。
                    </p>
                  </div>
                ) : (
                  <>
                    <div
                      className={`sticky top-0 z-10 grid grid-cols-[minmax(0,1.8fr)_84px_64px_112px] items-center gap-3 border-b border-border py-2 text-[10px] tracking-wider text-muted-foreground uppercase ${
                        isPage
                          ? "bg-muted/40 px-4 backdrop-blur-sm"
                          : "bg-popover px-3"
                      }`}
                    >
                      <span>记忆</span>
                      <span>更新时间</span>
                      <span className="text-right">状态</span>
                      <span className="text-right">操作</span>
                    </div>
                    {sortedEntries.map((entry) => (
                      <MemoryRow
                        key={entry.id}
                        entry={entry}
                        isPage={isPage}
                        busy={busy}
                        confirming={confirming === entry.id}
                        onEdit={() =>
                          setEditing({
                            id: entry.id,
                            description: entry.description,
                            content: entry.content,
                            sourceSessionId: entry.sourceSessionId,
                            sourceSessionTitle: entry.sourceSessionTitle,
                            sourceExcerpt: entry.sourceExcerpt,
                          })
                        }
                        onConfirm={() => setConfirming(entry.id)}
                        onCancel={() => setConfirming(null)}
                        onDelete={() => {
                          if (currentId === null) return
                          setConfirming(null)
                          void run("删除记忆", () =>
                            api.remove(currentId, entry.id),
                          )
                        }}
                        onToggleStatus={() => {
                          if (currentId === null) return
                          void run(
                            entry.status === "active" ? "停用记忆" : "启用记忆",
                            () =>
                              api.setStatus(
                                currentId,
                                entry.id,
                                entry.status === "active"
                                  ? "archived"
                                  : "active",
                              ),
                          )
                        }}
                      />
                    ))}
                  </>
                )}
              </div>

              <div
                className={
                  isPage
                    ? "flex shrink-0 items-center justify-between gap-2 border-t border-border bg-muted/20 px-4 py-3"
                    : "flex items-center justify-between gap-2 border-t border-border pt-3"
                }
              >
                <div className="text-xs text-muted-foreground tabular-nums">
                  共 {entries.length} 条 · 启用 {activeEntries.length} 条
                </div>
                <div className="flex items-center gap-2">
                  {confirming === "clear" ? (
                    <>
                      <span className="text-xs text-muted-foreground">
                        清空该角色的全部记忆？
                      </span>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={busy}
                        onClick={() => setConfirming(null)}
                      >
                        取消
                      </Button>
                      <Button
                        size="sm"
                        variant="destructive"
                        disabled={busy}
                        onClick={() => {
                          if (currentId === null) return
                          setConfirming(null)
                          void run("清空记忆", () => api.clear(currentId))
                        }}
                      >
                        确认清空
                      </Button>
                    </>
                  ) : (
                    <>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={busy || entries.length === 0}
                        onClick={() => setConfirming("clear")}
                      >
                        清空全部
                      </Button>
                      <Button
                        size="sm"
                        disabled={busy}
                        onClick={() =>
                          setEditing({
                            id: null,
                            description: "",
                            content: "",
                            sourceSessionId: null,
                            sourceSessionTitle: null,
                            sourceExcerpt: null,
                          })
                        }
                      >
                        新增记忆
                      </Button>
                    </>
                  )}
                </div>
              </div>
            </div>
          </>
        )}
    </>
  )
}

function MemoryRow({
  entry,
  isPage,
  busy,
  confirming,
  onEdit,
  onConfirm,
  onCancel,
  onDelete,
  onToggleStatus,
}: {
  entry: MemoryEntryView
  isPage: boolean
  busy: boolean
  confirming: boolean
  onEdit: () => void
  onConfirm: () => void
  onCancel: () => void
  onDelete: () => void
  onToggleStatus: () => void
}) {
  const archived = entry.status === "archived"
  return (
    <div
      className={`grid grid-cols-[minmax(0,1.8fr)_84px_64px_112px] items-center gap-3 border-b border-border/60 py-2.5 text-xs hover:bg-muted/30 ${
        isPage ? "px-4" : "px-3"
      }`}
    >
      <div className={`min-w-0 ${archived ? "opacity-60" : ""}`}>
        <div className="truncate text-[13px] font-medium">
          {entry.description}
        </div>
        <div className="mt-0.5 truncate text-[11px] text-muted-foreground">
          {entry.content}
        </div>
      </div>
      <div className="text-[10px] tabular-nums text-muted-foreground">
        {timeText(entry.updatedAt)}
      </div>
      <div className="flex justify-end">
        <Switch
          checked={!archived}
          disabled={busy}
          aria-label={archived ? "启用记忆" : "停用记忆"}
          onCheckedChange={onToggleStatus}
        />
      </div>
      <div className="flex items-center justify-end gap-0.5">
        {confirming ? (
          <>
            <button
              type="button"
              className="rounded-md px-1.5 py-1 text-[10px] text-muted-foreground hover:bg-muted"
              onClick={onCancel}
            >
              取消
            </button>
            <button
              type="button"
              className="rounded-md bg-destructive/15 px-1.5 py-1 text-[10px] text-destructive disabled:opacity-40"
              disabled={busy}
              onClick={onDelete}
            >
              确认
            </button>
          </>
        ) : (
          <>
            <RowAction
              label="编辑"
              disabled={busy}
              onClick={onEdit}
              icon={PencilEdit01Icon}
            />
            <RowAction
              label="删除"
              disabled={busy}
              onClick={onConfirm}
              icon={Delete02Icon}
            />
          </>
        )}
      </div>
    </div>
  )
}

function RowAction({
  label,
  disabled,
  onClick,
  icon,
}: {
  label: string
  disabled: boolean
  onClick: () => void
  icon: typeof PencilEdit01Icon
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40"
    >
      <HugeiconsIcon icon={icon} className="size-3.5" />
    </button>
  )
}
