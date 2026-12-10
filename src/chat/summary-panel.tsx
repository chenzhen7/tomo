import * as React from "react"
import { toast } from "sonner"

import { RefreshIcon, SparklesIcon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Textarea } from "@/components/ui/textarea"
import { chatBackend } from "@/lib/chat-backend"
import { errorText } from "@/lib/errors"
import type { SummaryPanelView } from "@/shared/chat"

/**
 * 摘要面板：显示/编辑书签摘要，可立即摘要、可重建。
 * 后台任务成功/失败会推事件，面板自己订阅并刷新（不依赖 App 的消息流状态）。
 */
export function SummaryPanel({
  sessionId,
  open,
  onOpenChange,
}: {
  sessionId: number | null
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const [view, setView] = React.useState<SummaryPanelView | null>(null)
  const [loadError, setLoadError] = React.useState<string | null>(null)
  const [busy, setBusy] = React.useState<"absorb" | "rebuild" | null>(null)
  const [draft, setDraft] = React.useState("")

  const refresh = React.useCallback(async () => {
    if (sessionId === null) return
    try {
      const next = await chatBackend().getSummary(sessionId)
      setView(next)
      setDraft(next.summary?.text ?? "")
      setLoadError(null)
    } catch (err) {
      setLoadError(errorText(err))
    }
  }, [sessionId])

  React.useEffect(() => {
    if (!open) return
    // 放到宏任务里：effect 体内同步 setState 会触发 react-hooks 的级联渲染告警
    const timer = setTimeout(() => {
      void refresh()
    }, 0)
    return () => clearTimeout(timer)
  }, [open, refresh])

  React.useEffect(() => {
    if (!open || sessionId === null) return
    return chatBackend().onStreamEvent((event) => {
      if (event.type !== "summary" && event.type !== "summaryError") return
      if (event.sessionId !== sessionId) return
      if (event.type === "summaryError") {
        // 后台失败不弹 toast（不是用户操作触发），在面板里显示原因
        console.error("[chat] 后台摘要失败:", event.message)
      }
      void refresh()
    })
  }, [open, sessionId, refresh])

  const running = view?.running ?? false
  const summary = view?.summary ?? null
  const disabled = running || busy !== null

  const save = () => {
    if (sessionId === null || !view || running) return
    const text = draft.trim()
    if (text === (summary?.text ?? "")) return
    void chatBackend()
      .editSummary(sessionId, text)
      .then((next) => {
        setView(next)
        setDraft(next.summary?.text ?? "")
        toast.success(text ? "摘要已保存" : "摘要已清除")
      })
      .catch((err: unknown) => {
        toast.error(`保存摘要失败：${errorText(err)}`)
        setDraft(summary?.text ?? "")
      })
  }

  const absorb = () => {
    if (sessionId === null) return
    setBusy("absorb")
    void chatBackend()
      .absorbSummary(sessionId)
      .then((next) => {
        setView(next)
        setDraft(next.summary?.text ?? "")
        toast.success("已摘要最新的消息")
      })
      .catch((err: unknown) => {
        toast.error(`立即摘要失败：${errorText(err)}`)
      })
      .finally(() => setBusy(null))
  }

  const rebuild = () => {
    if (sessionId === null) return
    setBusy("rebuild")
    void chatBackend()
      .rebuildSummary(sessionId)
      .then((next) => {
        setView(next)
        setDraft(next.summary?.text ?? "")
        toast.success("摘要已重建")
      })
      .catch((err: unknown) => {
        toast.error(`重建摘要失败：${errorText(err)}`)
      })
      .finally(() => setBusy(null))
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>会话摘要</DialogTitle>
          <DialogDescription>
            摘要覆盖书签之前的全部消息；书签及之后的消息始终原样发送。不会删除任何消息。
          </DialogDescription>
        </DialogHeader>

        {loadError && (
          <div className="rounded-xl bg-destructive/10 px-3 py-2 text-xs text-destructive">
            加载摘要失败：{loadError}
          </div>
        )}

        {!view && !loadError && (
          <div className="py-8 text-center text-sm text-muted-foreground">
            正在加载…
          </div>
        )}

        {view && (
          <div className="-mx-1 flex max-h-[55vh] flex-col gap-3 overflow-y-auto px-1">
            <StatusLine
              running={running}
              pending={view.pending}
              error={view.error}
            />

            {view.anchorSeq !== null && (
              <div className="text-xs text-muted-foreground">
                书签在第 {view.anchorSeq} 条消息之前，共 {view.coveredCount} 条已摘要
              </div>
            )}

            {summary ? (
              <>
                <Textarea
                  value={draft}
                  onChange={(event) => setDraft(event.target.value)}
                  onBlur={save}
                  readOnly={running || busy !== null}
                  className="min-h-64 text-sm"
                  placeholder="摘要正文"
                />
                <div className="text-xs text-muted-foreground">
                  {summary.model || "未知模型"} · {formatTime(summary.updatedAt)}
                  {running ? " · 生成中，暂不可编辑" : " · 失焦保存"}
                </div>
              </>
            ) : (
              <div className="rounded-xl border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">
                还没有摘要。上下文估算占用达到阈值后会在后台自动生成。
              </div>
            )}
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            关闭
          </Button>
          <Button variant="outline" onClick={absorb} disabled={disabled}>
            <HugeiconsIcon icon={SparklesIcon} data-icon="inline-start" />
            {busy === "absorb" ? "摘要中…" : "立即摘要"}
          </Button>
          <Button onClick={rebuild} disabled={disabled || !summary}>
            <HugeiconsIcon icon={RefreshIcon} data-icon="inline-start" />
            {busy === "rebuild" ? "重建中…" : "重建摘要"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function StatusLine({
  running,
  pending,
  error,
}: {
  running: boolean
  pending: boolean
  error: string | null
}) {
  const items: Array<{ text: string; tone: "muted" | "error" }> = []
  if (running) items.push({ text: "后台生成中…", tone: "muted" })
  if (pending) items.push({ text: "有新一批消息排队", tone: "muted" })
  if (error) items.push({ text: `上次失败：${error}`, tone: "error" })
  if (items.length === 0) items.push({ text: "状态正常", tone: "muted" })

  return (
    <div className="flex flex-wrap gap-1.5">
      {items.map((item) => (
        <span
          key={item.text}
          className={
            item.tone === "error"
              ? "rounded-full bg-destructive/10 px-2 py-0.5 text-[11px] text-destructive"
              : "rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground"
          }
        >
          {item.text}
        </span>
      ))}
    </div>
  )
}

function formatTime(iso: string): string {
  const date = new Date(iso)
  return Number.isNaN(date.getTime())
    ? iso
    : date.toLocaleString("zh-CN", { hour12: false })
}
