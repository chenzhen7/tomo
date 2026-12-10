import * as React from "react"

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  PersonaEditor,
  type PersonaEditorApi,
} from "@/components/persona-editor"
import { chatBackend } from "@/lib/chat-backend"
import { errorText } from "@/lib/errors"

const chatPersonaApi: PersonaEditorApi = {
  setPersona: (characterId, persona) =>
    chatBackend().setCharacterPersona(characterId, persona),
  importCard: (characterId) => chatBackend().importCharacterCard(characterId),
}

/**
 * 人格的第二个编辑入口（第一个在角色详情页）：两边写同一份人格数据。
 * 打开时现拉一次并重挂编辑器，保证草稿从最新落库值起步；
 * 不做跨窗口推送——详情页切到人格栏时会自己重拉。
 */
export function PersonaDialog({
  open,
  onOpenChange,
  characterId,
  characterName,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  characterId: number | null
  characterName: string
}) {
  const [persona, setPersona] = React.useState<string | null>(null)
  /** 当前 persona 属于哪个角色；null = 还没拉到 */
  const [personaFor, setPersonaFor] = React.useState<number | null>(null)
  /** 每次拉取成功递增，重挂编辑器让草稿对齐落库值 */
  const [version, setVersion] = React.useState(0)
  const [loadError, setLoadError] = React.useState<string | null>(null)

  React.useEffect(() => {
    if (!open || characterId === null) return
    let cancelled = false
    // 放到宏任务里：effect 体内同步 setState 会触发级联渲染告警
    const timer = setTimeout(() => {
      void chatBackend()
        .getCharacterPersona(characterId)
        .then((value) => {
          if (cancelled) return
          setPersona(value)
          setPersonaFor(characterId)
          setLoadError(null)
          setVersion((current) => current + 1)
        })
        .catch((err: unknown) => {
          if (cancelled) return
          console.error("[chat] 加载人格失败:", err)
          setLoadError(errorText(err))
        })
    }, 0)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [open, characterId])

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* 固定高度而非 max-h：编辑态卡片要填满可用高度让文本框收缩，
          高度不确定时 flex 会按内容撑开、文本框反而压到卡脚上 */}
      <DialogContent className="flex h-[min(640px,85vh)] flex-col gap-5 sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>人格 · {characterName}</DialogTitle>
          <DialogDescription>
            这段文本会作为角色的系统提示词，聊天时按它的人格与口吻回复；也可以导入
            CCv3 角色卡。保存后从下一条消息开始生效。
          </DialogDescription>
        </DialogHeader>
        {characterId === null ? null : loadError !== null ? (
          <div className="py-12 text-center text-sm text-destructive">
            人格加载失败：{loadError}
          </div>
        ) : personaFor !== characterId ? (
          <div className="py-12 text-center text-sm text-muted-foreground">
            正在加载人格…
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col">
            <PersonaEditor
              key={version}
              characterId={characterId}
              characterName={characterName}
              persona={persona}
              api={chatPersonaApi}
              onChange={setPersona}
            />
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
