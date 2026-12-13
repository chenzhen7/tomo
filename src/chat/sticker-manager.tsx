import * as React from "react"

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { toastError } from "@/lib/backend"
import { chatBackend } from "@/lib/chat-backend"
import {
  DEFAULT_STICKER_FREQUENCY,
  type StickerFrequency,
} from "@/shared/chat"

import { StickerPanel, type StickerPanelApi } from "./sticker-panel"

const FREQUENCY_OPTIONS: Array<{ value: StickerFrequency; label: string }> = [
  { value: "off", label: "关闭" },
  { value: "occasional", label: "偶尔（推荐）" },
  { value: "frequent", label: "经常" },
  { value: "always", label: "总是" },
]

/** 表情包管理的数据来源：列表 / 导入 / 删除 / 改名 + 发贴纸频率 */
export interface StickerManagerApi extends StickerPanelApi {
  getFrequency: (characterId: number) => Promise<StickerFrequency>
  setFrequency: (
    characterId: number,
    frequency: StickerFrequency,
  ) => Promise<StickerFrequency>
}

/** 聊天窗口只拿到自己的 preload；列表接口按当前查看的角色取贴纸库 */
const chatStickerManagerApi: StickerManagerApi = {
  list: async (characterId) =>
    (await chatBackend().listStickers(characterId)).character,
  import: (characterId) => chatBackend().importCharacterStickers(characterId),
  delete: async (characterId, stickerId) =>
    (await chatBackend().deleteCharacterSticker(characterId, stickerId))
      .character,
  rename: async (characterId, stickerId, nextId) =>
    (await chatBackend().renameCharacterSticker(characterId, stickerId, nextId))
      .character,
  getFrequency: (characterId) =>
    chatBackend().getStickerFrequency(characterId),
  setFrequency: (characterId, frequency) =>
    chatBackend().setStickerFrequency(characterId, frequency),
}

/**
 * 聊天顶部栏的「表情包」管理入口：查看 / 导入 / 改名 / 删除当前角色的贴纸，
 * 以及这个角色的发贴纸频率。
 * 贴纸只存在本机，不进角色包。
 */
export function StickerManager({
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
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[85vh] flex-col gap-5 sm:max-w-4xl">
        <StickerManagerBody
          variant="dialog"
          open={open}
          characterId={characterId}
          characterName={characterName}
        />
      </DialogContent>
    </Dialog>
  )
}

/** 面板本体；聊天窗口与管理窗口的角色详情页共用 */
export function StickerManagerBody({
  variant,
  open = true,
  characterId,
  characterName,
  api = chatStickerManagerApi,
}: {
  variant: "dialog" | "page"
  /** 弹窗关闭后不再拉取；页面内是常驻内容，默认 true */
  open?: boolean
  characterId: number | null
  characterName: string
  api?: StickerManagerApi
}) {
  const [frequency, setFrequency] = React.useState<StickerFrequency | null>(
    null,
  )

  // 每次打开 / 换角色 / 切 tab 重新读：频率是每角色独立的
  React.useEffect(() => {
    if (!open || characterId === null) return
    let cancelled = false
    void api
      .getFrequency(characterId)
      .then((value) => {
        if (!cancelled) setFrequency(value)
      })
      .catch(toastError("加载表情包频率"))
    return () => {
      cancelled = true
    }
  }, [open, characterId, api])

  const saveFrequency = (next: StickerFrequency) => {
    if (characterId === null) return
    void api
      .setFrequency(characterId, next)
      .then(setFrequency)
      .catch(toastError("保存表情包频率"))
  }

  const isPage = variant === "page"

  return (
    <>
      {variant === "dialog" && (
        <DialogHeader>
          <DialogTitle>表情包 · {characterName}</DialogTitle>
          <DialogDescription>
            {characterName}在聊天里会发这些贴纸。支持 PNG / WebP / GIF，单张不超过
            5MB；表情包的名字很重要，模型会根据名字进行选图。
          </DialogDescription>
        </DialogHeader>
      )}

      {characterId !== null && (
        <div
          className={
            isPage
              ? "flex shrink-0 items-center justify-between gap-6 rounded-2xl border border-border bg-card px-4 py-3.5"
              : "flex shrink-0 items-center justify-between gap-6 rounded-xl border border-border bg-card px-4 py-3"
          }
        >
          <div className="min-w-0">
            <div className="text-sm font-medium">发贴纸频率</div>
            <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
              {isPage
                ? "控制聊天中主动发贴纸的频率；支持 PNG / WebP / GIF（≤ 5MB），模型按名字选图。"
                : "这个角色在聊天里主动发贴纸的频率；关闭后就不会再主动发了。"}
            </p>
          </div>
          <Select
            items={FREQUENCY_OPTIONS}
            value={frequency ?? DEFAULT_STICKER_FREQUENCY}
            onValueChange={(value) => {
              if (value) saveFrequency(value as StickerFrequency)
            }}
            disabled={frequency === null}
          >
            <SelectTrigger size="sm" aria-label="发贴纸频率" className="w-36">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {FREQUENCY_OPTIONS.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}

      {characterId !== null &&
        (isPage ? (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl border border-border bg-card p-4">
            <StickerPanel characterId={characterId} api={api} />
          </div>
        ) : (
          <StickerPanel characterId={characterId} api={api} />
        ))}
    </>
  )
}
