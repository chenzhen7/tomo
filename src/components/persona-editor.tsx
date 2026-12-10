import * as React from "react"

import { UserIcon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { toast } from "sonner"

import { Badge } from "@/components/ui/badge"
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
import { cn } from "@/lib/utils"
import { PERSONA_MAX_LENGTH } from "@/shared/chat"

type ConfirmKind = "import" | "reset"

/**
 * 人格的读写入口。管理窗口与聊天窗口各自的 preload 不同，由调用方注入；
 * 两处落的是同一张 `characters.persona`，不存在第二份数据。
 */
export interface PersonaEditorApi {
  /** 整段保存；null/空白 = 清除并回退内核提示词。返回落库后的人格 */
  setPersona: (
    characterId: number,
    persona: string | null
  ) => Promise<string | null>
  /** 导入角色卡；用户取消返回 null */
  importCard: (characterId: number) => Promise<string | null>
}

/**
 * 角色人格：默认是一张文档卡片——标题行（状态 + 编辑）、正文、卡脚（字数 + 导入 / 清除）；
 * 角色详情页传 `framed={false}`，直接铺在页面上。没有人格时中间是居中空态；
 * 点「编辑」整块换成文本框，保存/取消就在底部，不再把保存栏钉到视口底部。
 * 展示态高度跟内容走，长人格才封顶滚动。
 *
 * 编辑态必须填满可用高度（flex-1）而不是跟内容定高：文本框本身要高，容器矮时只能让
 * 文本框收缩并在内部滚动——否则它按最小高度撑出去，会盖到卡脚上。
 *
 * 两个入口（角色详情页 / 聊天窗口弹窗）共用这一份，落库仍是同一段整段保存。
 * 人格就是一段发给模型的提示词；空白等价于没有自定义人格，Prompt 回退内核提示词。
 */
export function PersonaEditor({
  characterId,
  characterName,
  persona,
  onChange,
  api,
  framed = true,
}: {
  characterId: number
  characterName: string
  persona: string | null
  /** 保存/导入/重置成功后回传最新人格（父页面同步本地视图） */
  onChange: (persona: string | null) => void
  api: PersonaEditorApi
  /** 是否套文档卡片外框；角色详情页直接铺在页面上，不做卡片包裹 */
  framed?: boolean
}) {
  const [editing, setEditing] = React.useState(false)
  const [draft, setDraft] = React.useState(() => persona ?? "")
  const [busy, setBusy] = React.useState(false)
  const [confirm, setConfirm] = React.useState<ConfirmKind | null>(null)

  const dirty = draft.trim() !== (persona ?? "").trim()

  /** 进编辑态时草稿从落库值起步，不带上次取消留下的残留 */
  const startEdit = () => {
    setDraft(persona ?? "")
    setEditing(true)
  }

  const cancelEdit = () => {
    setDraft(persona ?? "")
    setEditing(false)
  }

  const save = () => {
    const next = draft.trim() || null
    setBusy(true)
    void api
      .setPersona(characterId, next)
      .then((saved) => {
        setDraft(saved ?? "")
        onChange(saved)
        setEditing(false)
        toast.success(saved ? "人格已保存" : "人格已清除")
      })
      .catch(toastError("保存人格"))
      .finally(() => setBusy(false))
  }

  const runImport = () => {
    setConfirm(null)
    setBusy(true)
    void api
      .importCard(characterId)
      .then((imported) => {
        // null = 用户取消了文件选择；成功时角色卡必定带回一段人格文本
        if (imported === null) return
        setDraft(imported)
        onChange(imported)
        setEditing(false)
        toast.success("人格已导入")
      })
      .catch(toastError("导入角色卡"))
      .finally(() => setBusy(false))
  }

  const runReset = () => {
    setConfirm(null)
    setBusy(true)
    void api
      .setPersona(characterId, null)
      .then((saved) => {
        setDraft(saved ?? "")
        onChange(saved)
        setEditing(false)
        toast.success("人格已清除")
      })
      .catch(toastError("清除人格"))
      .finally(() => setBusy(false))
  }

  const startImport = () => {
    if (dirty || persona !== null) setConfirm("import")
    else runImport()
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <article
        className={cn(
          "flex max-h-full min-h-0 flex-col",
          framed &&
            "overflow-hidden rounded-2xl border border-border bg-card",
          editing && "flex-1"
        )}
      >
        <header
          className={cn(
            "flex flex-none items-center gap-2.5",
            framed ? "border-b border-border px-5 py-3.5" : "pb-3"
          )}
        >
          <HugeiconsIcon
            icon={UserIcon}
            className="size-4 text-muted-foreground"
          />
          <h3 className="text-sm font-semibold">人格设定</h3>
          <Badge variant="outline">
            {persona === null ? "未设置" : "已启用"}
          </Badge>
          {!editing && persona !== null && (
            <Button
              variant="outline"
              size="sm"
              className="ml-auto"
              onClick={startEdit}
              disabled={busy}
            >
              编辑
            </Button>
          )}
        </header>

        {editing ? (
          <>
            <div
              className={cn(
                "flex min-h-0 flex-1 flex-col",
                framed ? "px-4 pt-4" : "pt-1"
              )}
            >
              {/* 文档内直接书写：不要 Textarea 的边框/底色，也不让它按内容撑高（长文要卡内滚动） */}
              <textarea
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                placeholder={`例如：你是「${characterName}」，住在用户电脑里的角色。用短句说话，偶尔吐槽，但不要跳出角色解释设定。`}
                aria-label="人格"
                maxLength={PERSONA_MAX_LENGTH}
                className={cn(
                  "min-h-0 w-full flex-1 resize-none bg-transparent py-0 text-sm leading-[1.95] outline-none placeholder:text-muted-foreground",
                  framed ? "px-2" : "px-0"
                )}
              />
            </div>
            <footer
              className={cn(
                "flex flex-none items-center gap-3 border-t border-border",
                framed ? "bg-muted/40 px-5 py-3" : "pt-3"
              )}
            >
              <span className="text-xs text-muted-foreground">
                {dirty ? "未保存" : "没有修改"}
              </span>
              <span className="ml-auto text-xs text-muted-foreground tabular-nums">
                {draft.length} / {PERSONA_MAX_LENGTH}
              </span>
              <Button
                variant="ghost"
                size="sm"
                onClick={cancelEdit}
                disabled={busy}
              >
                取消
              </Button>
              <Button size="sm" onClick={save} disabled={busy || !dirty}>
                保存人格
              </Button>
            </footer>
          </>
        ) : persona === null ? (
          <div className="flex min-h-[380px] flex-1 flex-col items-center justify-center px-6 py-10 text-center">
            <span className="mb-3.5 flex size-11 items-center justify-center rounded-xl border border-dashed border-border text-muted-foreground">
              <HugeiconsIcon icon={UserIcon} className="size-5" />
            </span>
            <p className="text-sm font-medium">还没有自定义人格</p>
            <p className="mt-1 max-w-xs text-xs leading-5 text-muted-foreground">
              不写时，聊天使用内置内核提示词回复。写一段话，决定它怎么说话、怎么理解你。
            </p>
            <div className="mt-4 flex gap-2">
              <Button size="sm" onClick={startEdit} disabled={busy}>
                写一段人格
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={startImport}
                disabled={busy}
              >
                导入角色卡
              </Button>
            </div>
          </div>
        ) : (
          <>
            <div
              className={cn(
                "min-h-0 flex-1 overflow-y-auto",
                framed ? "px-8 pt-7 pb-8" : "py-2"
              )}
            >
              <p className="max-w-[64ch] text-sm leading-[1.95] whitespace-pre-wrap text-foreground/90">
                {persona}
              </p>
            </div>
            <footer
              className={cn(
                "flex flex-none items-center gap-3 border-t border-border",
                framed ? "bg-muted/40 px-5 py-3" : "pt-3"
              )}
            >
              <span className="text-xs text-muted-foreground tabular-nums">
                {persona.length} 字 · 保存后从下一条消息开始生效
              </span>
              <div className="ml-auto flex items-center gap-0.5">
                <Button
                  variant="ghost"
                  size="xs"
                  onClick={startImport}
                  disabled={busy}
                >
                  导入角色卡
                </Button>
                <Button
                  variant="ghost"
                  size="xs"
                  className="text-muted-foreground hover:text-destructive"
                  onClick={() => setConfirm("reset")}
                  disabled={busy}
                >
                  清除
                </Button>
              </div>
            </footer>
          </>
        )}
      </article>

      <Dialog
        open={confirm !== null}
        onOpenChange={(open) => !open && setConfirm(null)}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {confirm === "import" ? "导入角色卡" : "清除人格"}
            </DialogTitle>
            <DialogDescription>
              {confirm === "import"
                ? "导入会整段替换当前人格（包括未保存的修改），且无法恢复。继续吗？"
                : "当前人格会被清除，之后聊天使用内置内核提示词。继续吗？"}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirm(null)}>
              取消
            </Button>
            <Button onClick={confirm === "import" ? runImport : runReset}>
              继续
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
