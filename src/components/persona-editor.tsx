import * as React from "react"

import { PencilEdit02Icon, UserIcon } from "@hugeicons/core-free-icons"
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
import { toastError } from "@/lib/backend"
import { parsePersonaBlocks } from "@/lib/persona-text"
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
 * 角色人格文档卡片：顶栏操作条（状态 / 字数 / 导入 / 清除 / 编辑）+ 正文阅读或编辑区。
 *
 * 阅读态按 `parsePersonaBlocks` 排版（识别【小节】与行首列表，其余原样分段），
 * 高度随内容自然延展、超长时在卡内滚动；编辑态填满可用高度（flex-1）并支持 Ctrl/Cmd+S 保存。
 * 两个入口（角色详情页 / 聊天窗口弹窗）共用这一份，落库仍是同一段整段保存。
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
  /** 弹窗内使用较紧凑的内边距；角色详情页传 false 以获得更舒展的阅读宽度与留白 */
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
          "flex max-h-full min-h-0 flex-col overflow-hidden rounded-2xl border border-border bg-card",
          editing && "flex-1",
        )}
      >
        <header className="flex flex-none flex-wrap items-center gap-2 border-b border-border bg-muted/20 px-5 py-3">
          <HugeiconsIcon
            icon={UserIcon}
            className="size-4 text-muted-foreground"
          />
          <h3 className="text-sm font-semibold">人格设定</h3>
          {persona === null ? (
            <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">
              使用默认内核
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-background px-2 py-0.5 text-[11px] text-foreground">
              <span className="size-1.5 rounded-full bg-[var(--stat-green)]" />
              已自定义 · {persona.length.toLocaleString()} 字
            </span>
          )}

          {!editing && persona !== null && (
            <div className="ml-auto flex items-center gap-1">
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
              <Button
                variant="outline"
                size="sm"
                className="ml-1"
                onClick={startEdit}
                disabled={busy}
              >
                <HugeiconsIcon icon={PencilEdit02Icon} className="size-3.5" />
                编辑
              </Button>
            </div>
          )}
        </header>

        {editing ? (
          <>
            <div
              className={cn(
                "flex min-h-0 flex-1 flex-col",
                framed ? "px-5 pt-4" : "px-7 pt-5",
              )}
            >
              {/* 文档内直接书写：不让它按内容撑高，长文在卡内滚动 */}
              <textarea
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (
                    (event.metaKey || event.ctrlKey) &&
                    event.key.toLowerCase() === "s"
                  ) {
                    event.preventDefault()
                    if (!busy && dirty) save()
                  }
                }}
                placeholder={`例如：你是「${characterName}」，住在用户电脑里的角色。用短句说话，偶尔吐槽，但不要跳出角色解释设定。`}
                aria-label="人格"
                maxLength={PERSONA_MAX_LENGTH}
                className="min-h-0 w-full flex-1 resize-none bg-transparent py-0 text-sm leading-[1.95] outline-none placeholder:text-muted-foreground"
              />
            </div>
            <footer className="flex flex-none items-center gap-3 border-t border-border bg-muted/20 px-5 py-3">
              <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <span
                  aria-hidden="true"
                  className={cn(
                    "size-1.5 rounded-full",
                    dirty ? "bg-[var(--stat-warm)]" : "bg-muted-foreground/40",
                  )}
                />
                {dirty ? "有未保存修改" : "没有修改"}
              </span>
              <span className="ml-auto text-xs text-muted-foreground tabular-nums">
                {draft.length.toLocaleString()} /{" "}
                {PERSONA_MAX_LENGTH.toLocaleString()}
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
          <div className="flex min-h-[340px] flex-1 flex-col items-center justify-center px-6 py-10 text-center">
            <span className="mb-3.5 flex size-11 items-center justify-center rounded-xl border border-dashed border-border bg-muted/30 text-muted-foreground">
              <HugeiconsIcon icon={UserIcon} className="size-5" />
            </span>
            <p className="text-sm font-medium">还没有自定义人格</p>
            <p className="mt-1.5 max-w-sm text-xs leading-5 text-muted-foreground">
              不写时，聊天使用内置内核提示词回复。写一段话或导入 CCv2/V3 角色卡，决定它怎么说话、怎么理解你。
            </p>
            <div className="mt-5 flex gap-2">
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
                framed ? "px-6 py-5" : "px-7 py-6",
              )}
            >
              <PersonaReadingBody text={persona} />
            </div>
            <footer className="flex flex-none items-center justify-between gap-3 border-t border-border bg-muted/20 px-5 py-2.5 text-xs text-muted-foreground">
              <span>保存后从下一条消息开始生效</span>
              <span className="tabular-nums">
                支持识别「【小节】」与列表排版
              </span>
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

/** 人格阅读排版：只识别【小节】与行首列表，其余按空行分段；不做 Markdown 渲染 */
function PersonaReadingBody({ text }: { text: string }) {
  const blocks = React.useMemo(() => parsePersonaBlocks(text), [text])
  const firstHeading = blocks.findIndex((b) => b.kind === "heading")

  return (
    <div className="max-w-[66ch] text-sm leading-[1.9] text-foreground/85">
      {blocks.map((block, i) => {
        if (block.kind === "heading") {
          return (
            <h4
              key={i}
              className={cn(
                "mb-2 flex items-center gap-2.5 text-[11.5px] font-semibold tracking-[0.1em] text-foreground",
                i === firstHeading && i === 0 ? "mt-0" : "mt-6",
              )}
            >
              <span className="h-px w-4 bg-foreground/25" />
              {block.text}
            </h4>
          )
        }
        if (block.kind === "bullet") {
          return (
            <div key={i} className="flex gap-2.5 py-0.5">
              <span
                aria-hidden="true"
                className="mt-0.5 text-muted-foreground select-none"
              >
                ·
              </span>
              <p className="min-w-0 whitespace-pre-wrap">{block.text}</p>
            </div>
          )
        }
        return (
          <p key={i} className="mt-2.5 whitespace-pre-wrap first:mt-0">
            {block.text}
          </p>
        )
      })}
    </div>
  )
}
