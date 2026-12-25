import * as React from "react"
import { toast } from "sonner"

import {
  Delete02Icon,
  ImageAdd01Icon,
  PencilEdit01Icon,
} from "@hugeicons/core-free-icons"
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
import { toastError } from "@/lib/backend"
import {
  stickerIdError,
  STICKER_MAX_PER_CHARACTER,
  type StickerImportResult,
  type StickerView,
} from "@/shared/chat"

/** 管理操作的数据来源（聊天窗口的 preload） */
export interface StickerPanelApi {
  list(characterId: number): Promise<StickerView[]>
  import(characterId: number): Promise<StickerImportResult | null>
  delete(characterId: number, stickerId: string): Promise<StickerView[]>
  rename(
    characterId: number,
    stickerId: string,
    nextId: string,
  ): Promise<StickerView[]>
}

/**
 * 角色表情包管理（聊天窗口内）：角色自带的贴纸，只存在本机、不进角色包。
 * 支持多选图片导入 / 改名 / 硬删除；ID 就是模型选图用的语义名。
 *
 * 版式是图片墙而不是卡片网格：贴纸大多带透明底，外框与底板只会把画面切碎。
 * 图片直接铺在页面上，文件名压在图片下方，删除与改名入口悬停时才出现。
 */
export function StickerPanel({
  characterId,
  api,
}: {
  characterId: number
  api: StickerPanelApi
}) {
  const [stickers, setStickers] = React.useState<StickerView[] | null>(null)
  const [busy, setBusy] = React.useState(false)
  const [deleteTarget, setDeleteTarget] = React.useState<StickerView | null>(
    null,
  )
  const [preview, setPreview] = React.useState<StickerView | null>(null)
  /** 正在内联改名的贴纸；draft 与 id 一起存，避免两个 state 互相踩 */
  const [rename, setRename] = React.useState<{
    id: string
    draft: string
  } | null>(null)
  const renameInputRef = React.useRef<HTMLInputElement>(null)
  /** 一次只提交一个改名；Esc 取消后吞掉紧随其后的 blur */
  const renameBusyRef = React.useRef(false)
  const renameCancelledRef = React.useRef(false)

  const reload = React.useCallback(() => {
    setBusy(true)
    void api
      .list(characterId)
      .then(setStickers)
      .catch(toastError("加载角色表情包"))
      .finally(() => setBusy(false))
  }, [api, characterId])

  // 进入 Tab / 换角色时刷新：聊天窗口也可能导入、删除或改名过。
  // 放到宏任务里，避免 effect 体内同步 setState 触发级联渲染告警
  React.useEffect(() => {
    const timer = setTimeout(reload, 0)
    return () => clearTimeout(timer)
  }, [reload])

  const importImages = () => {
    setBusy(true)
    void api
      .import(characterId)
      .then((result) => {
        if (result === null) return
        if (result.imported.length > 0) {
          toast.success(`已导入 ${result.imported.length} 张表情包`)
        }
        if (result.errors.length > 0) {
          toast.error(
            `有 ${result.errors.length} 张没有导入：\n${result.errors.join("\n")}`,
          )
        }
        if (result.imported.length === 0 && result.errors.length === 0) {
          toast.warning("没有可导入的图片")
        }
        reload()
      })
      .catch(toastError("导入角色表情包"))
      .finally(() => setBusy(false))
  }

  const confirmDelete = () => {
    const target = deleteTarget
    if (!target) return
    setDeleteTarget(null)
    setBusy(true)
    void api
      .delete(characterId, target.id)
      .then((next) => {
        setStickers(next)
        toast.success("表情包已删除")
      })
      .catch(toastError("删除表情包"))
      .finally(() => setBusy(false))
  }

  const startRename = (sticker: StickerView) => {
    if (busy) return
    setDeleteTarget(null)
    renameCancelledRef.current = false
    setRename({ id: sticker.id, draft: sticker.id })
  }

  const cancelRename = () => {
    renameCancelledRef.current = true
    setRename(null)
  }

  const refocusRename = () => {
    requestAnimationFrame(() => renameInputRef.current?.focus())
  }

  /** Enter / 失焦提交；校验失败与后端拒绝都保留输入框，方便直接改 */
  const commitRename = () => {
    const editing = rename
    if (editing === null) return
    if (renameCancelledRef.current) {
      renameCancelledRef.current = false
      return
    }
    if (renameBusyRef.current) return
    const current = stickers?.find((sticker) => sticker.id === editing.id)
    if (!current) {
      setRename(null)
      return
    }
    const next = editing.draft.trim()
    if (next === "" || next === current.id) {
      setRename(null)
      return
    }
    const error = stickerIdError(next)
    if (error !== null) {
      toast.error(error)
      refocusRename()
      return
    }

    renameBusyRef.current = true
    setBusy(true)
    let failed = false
    void api
      .rename(characterId, current.id, next)
      .then((updated) => {
        setStickers(updated)
        setRename((cur) => (cur?.id === current.id ? null : cur))
        toast.success("表情包名字已修改")
      })
      .catch((err: unknown) => {
        failed = true
        toastError("修改表情包名字")(err)
      })
      .finally(() => {
        renameBusyRef.current = false
        setBusy(false)
        // 等 disabled 解除后再把焦点还回输入框
        if (failed) refocusRename()
      })
  }

  const count = stickers?.length ?? 0

  return (
    <div className="flex min-h-0 w-full flex-1 flex-col gap-5">
      <div className="flex shrink-0 items-center justify-end gap-3">
        {stickers !== null && (
          <span className="text-xs tabular-nums text-muted-foreground">
            {count} / {STICKER_MAX_PER_CHARACTER}
          </span>
        )}
        <Button
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={importImages}
        >
          <HugeiconsIcon icon={ImageAdd01Icon} data-icon="inline-start" />
          导入图片
        </Button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {stickers === null ? (
          <div className="flex h-full items-center justify-center text-xs text-muted-foreground">
            正在加载…
          </div>
        ) : stickers.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 text-center">
            <span className="flex size-12 items-center justify-center rounded-full bg-muted text-muted-foreground">
              <HugeiconsIcon icon={ImageAdd01Icon} className="size-5" />
            </span>
            <div>
              <p className="text-sm font-medium">还没有角色表情包</p>
              <p className="mt-1 text-xs text-muted-foreground">
                导入几张图片，聊天时就有图可发了。
              </p>
            </div>
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={importImages}
            >
              <HugeiconsIcon icon={ImageAdd01Icon} data-icon="inline-start" />
              导入图片
            </Button>
          </div>
        ) : (
          <div className="grid grid-cols-6 gap-x-3 gap-y-4">
          {stickers.map((sticker) => {
            const editing = rename?.id === sticker.id
            return (
              <div
                key={sticker.id}
                className="group/thumb flex min-w-0 flex-col gap-1.5"
              >
                <div className="relative aspect-square overflow-hidden rounded-2xl transition-colors group-hover/thumb:bg-muted/60">
                  <img
                    src={sticker.url}
                    alt={sticker.id}
                    title={sticker.id}
                    loading="lazy"
                    decoding="async"
                    draggable={false}
                    className="size-full object-contain p-1"
                  />
                  <button
                    type="button"
                    aria-label={`预览 ${sticker.id}`}
                    onClick={() => setPreview(sticker)}
                    className="absolute inset-0 cursor-zoom-in rounded-2xl focus-visible:ring-2 focus-visible:ring-foreground/40 focus-visible:ring-inset focus-visible:outline-none"
                  />
                  <div className="absolute top-1.5 right-1.5 z-10 hidden h-[26px] items-center rounded-full bg-black/70 p-0.5 shadow-sm ring-1 ring-white/15 backdrop-blur-md group-hover/thumb:flex group-focus-within/thumb:flex">
                    <button
                      type="button"
                      title="修改名字"
                      disabled={busy || editing}
                      onClick={() => startRename(sticker)}
                      className="grid h-[22px] w-6 place-items-center rounded-full text-white/70 hover:bg-white/10 hover:text-white focus-visible:bg-white/10 focus-visible:text-white focus-visible:outline-none disabled:opacity-40"
                    >
                      <HugeiconsIcon
                        icon={PencilEdit01Icon}
                        className="size-3.5"
                      />
                    </button>
                    <button
                      type="button"
                      title="删除"
                      disabled={busy || editing}
                      onClick={() => setDeleteTarget(sticker)}
                      className="relative grid h-[22px] w-6 place-items-center rounded-full text-white/70 before:absolute before:top-1 before:-left-[3px] before:bottom-1 before:w-px before:bg-white/15 hover:bg-destructive/15 hover:text-destructive focus-visible:bg-destructive/15 focus-visible:text-destructive focus-visible:outline-none disabled:opacity-40"
                    >
                      <HugeiconsIcon icon={Delete02Icon} className="size-3.5" />
                    </button>
                  </div>
                </div>
                {editing ? (
                  <input
                    ref={renameInputRef}
                    value={rename.draft}
                    onChange={(e) =>
                      setRename((cur) =>
                        cur === null ? cur : { ...cur, draft: e.target.value },
                      )
                    }
                    onBlur={commitRename}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault()
                        commitRename()
                      }
                      if (e.key === "Escape") {
                        e.preventDefault()
                        cancelRename()
                      }
                    }}
                    disabled={busy}
                    autoFocus
                    spellCheck={false}
                    aria-label="表情包名字"
                    className="w-full rounded-md border border-border bg-background px-1 py-0.5 text-center text-[11px] outline-none focus:border-foreground/40 disabled:opacity-40"
                  />
                ) : (
                  <button
                    type="button"
                    title="点击修改名字"
                    disabled={busy}
                    onClick={() => startRename(sticker)}
                    className="w-full truncate px-0.5 text-center text-[11px] text-muted-foreground transition-colors hover:text-foreground hover:underline hover:underline-offset-2 disabled:opacity-40"
                  >
                    {sticker.id}
                  </button>
                )}
              </div>
            )
          })}
          </div>
        )}
      </div>

      <Dialog
        open={preview !== null}
        onOpenChange={(open) => !open && setPreview(null)}
      >
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>表情包预览</DialogTitle>
            <DialogDescription>{preview ? `名字：${preview.id}` : null}</DialogDescription>
          </DialogHeader>
          {preview && (
            <img
              src={preview.url}
              alt={preview.id}
              className="max-h-[70vh] w-full rounded-xl bg-muted/30 object-contain"
            />
          )}
        </DialogContent>
      </Dialog>

      <Dialog
        open={deleteTarget !== null}
        onOpenChange={(open) => !open && setDeleteTarget(null)}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>删除表情包</DialogTitle>
            <DialogDescription>
              「{deleteTarget?.id}
              」会从表情包库里删除，图片文件一并删除；引用它的旧消息将无法再显示。之后可以重新导入同名的图片。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleteTarget(null)}>
              取消
            </Button>
            <Button variant="destructive" onClick={confirmDelete}>
              删除
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
