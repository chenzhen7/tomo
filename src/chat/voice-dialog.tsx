import * as React from "react"

import {
  ListViewIcon,
  Settings01Icon,
  VolumeHighIcon,
} from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { toast } from "sonner"

import { VendorIcon } from "@/components/vendor-icon"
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
import { Label } from "@/components/ui/label"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Slider } from "@/components/ui/slider"
import { chatBackend } from "@/lib/chat-backend"
import { errorText } from "@/lib/errors"
import { sliderValue } from "@/lib/utils"
import {
  DEFAULT_VOICE_FREQUENCY_PERCENT,
  TTS_VENDOR_PRESETS,
  type CharacterVoice,
  type TtsVoice,
  type VoiceFrequencyPercent,
  type VoiceSettingsView,
} from "@/lib/types"
import type { TtsVoicePage } from "@/shared/tts"

import { VoicePickerDialog } from "./voice-picker-dialog"

/** 「管理模型…」是一个动作项，不落库；用不会与条目 id 冲突的哨兵值 */
const MANAGE_TTS_MODELS = "__manage_tts__"

/** 语音设置的数据来源：聊天窗口与管理窗口的角色详情页各注入一份 */
export interface VoiceSettingsApi {
  getSetup: (characterId: number) => Promise<VoiceSettingsView>
  setVoice: (
    characterId: number,
    voice: CharacterVoice | null,
  ) => Promise<VoiceSettingsView>
  setFrequency: (
    characterId: number,
    frequency: VoiceFrequencyPercent,
  ) => Promise<VoiceSettingsView>
  listVoices: (
    entryId: string,
    query?: string,
    page?: number,
  ) => Promise<TtsVoicePage>
  openSettings: (section: "chat" | "tts" | "voice") => void | Promise<void>
}

const chatVoiceApi: VoiceSettingsApi = {
  getSetup: (characterId) => chatBackend().getVoiceSetup(characterId),
  setVoice: (characterId, voice) =>
    chatBackend().setCharacterVoice(characterId, voice),
  setFrequency: (characterId, frequency) =>
    chatBackend().setVoiceFrequency(characterId, frequency),
  listVoices: (entryId, query, page) =>
    chatBackend().listTtsVoices(entryId, query, page),
  openSettings: (section) => chatBackend().openSettings(section),
}

/**
 * 聊天顶栏「角色 → 语音」：每角色音色 + 发语音概率。
 * TTS 模型条目在管理窗口设置页配置；这里只选条目与音色，不碰 Key。
 */
export function VoiceDialog({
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
      <DialogContent className="flex max-h-[85vh] flex-col gap-5 sm:max-w-lg">
        <VoiceSettingsBody
          variant="dialog"
          open={open}
          characterId={characterId}
          characterName={characterName}
          onClose={() => onOpenChange(false)}
        />
      </DialogContent>
    </Dialog>
  )
}

/** 面板本体；聊天窗口与管理窗口的角色详情页共用 */
export function VoiceSettingsBody({
  variant,
  open = true,
  characterId,
  characterName,
  api = chatVoiceApi,
  onClose,
}: {
  variant: "dialog" | "page"
  /** 弹窗关闭后不再拉取；页面内是常驻内容，默认 true */
  open?: boolean
  characterId: number | null
  characterName: string
  api?: VoiceSettingsApi
  /** 弹窗保存成功后关闭；页面内不传 */
  onClose?: () => void
}) {
  const [setup, setSetup] = React.useState<VoiceSettingsView | null>(null)
  const [loadError, setLoadError] = React.useState<string | null>(null)
  const [entryId, setEntryId] = React.useState("")
  const [voiceId, setVoiceId] = React.useState("")
  const [voiceLabel, setVoiceLabel] = React.useState<string | undefined>()
  const [pickerOpen, setPickerOpen] = React.useState(false)
  const [saving, setSaving] = React.useState(false)
  const [frequency, setFrequency] = React.useState(
    DEFAULT_VOICE_FREQUENCY_PERCENT,
  )

  // 打开 / 换角色 / 切 tab 时现拉，草稿从落库值起步
  React.useEffect(() => {
    if (!open || characterId === null) return
    let cancelled = false
    void api
      .getSetup(characterId)
      .then((next) => {
        if (cancelled) return
        setSetup(next)
        setLoadError(null)
        const selected = next.selected
        const nextEntry =
          selected?.entryId ?? next.entries[0]?.id ?? ""
        setEntryId(nextEntry)
        setVoiceId(selected?.voiceId ?? "")
        setVoiceLabel(selected?.voiceLabel)
        setFrequency(next.frequency)
        setPickerOpen(false)
      })
      .catch((err: unknown) => {
        if (cancelled) return
        console.error("[chat] 加载语音设置失败:", err)
        setLoadError(errorText(err))
      })
    return () => {
      cancelled = true
    }
  }, [open, characterId, api])

  const saveFrequency = (percent: number) => {
    if (characterId === null) return
    const previous = frequency
    setFrequency(percent)
    void api
      .setFrequency(characterId, percent)
      .then((next) => {
        setSetup(next)
        setFrequency(next.frequency)
      })
      .catch((err: unknown) => {
        console.error("[chat] 保存语音频率失败:", err)
        toast.error(`保存语音频率失败：${errorText(err)}`)
        setFrequency(previous)
      })
  }

  const changeVoiceId = (value: string) => {
    setVoiceId(value)
    setVoiceLabel(undefined)
  }

  const pickVoice = (voice: TtsVoice) => {
    setVoiceId(voice.voiceId)
    setVoiceLabel(voice.label)
    setPickerOpen(false)
  }

  const save = () => {
    if (characterId === null || !entryId || !voiceId.trim()) return
    setSaving(true)
    void api
      .setVoice(characterId, {
        entryId,
        voiceId: voiceId.trim(),
        ...(voiceLabel ? { voiceLabel } : {}),
      })
      .then((next) => {
        setSetup(next)
        toast.success("音色已保存")
        onClose?.()
      })
      .catch((err: unknown) => {
        console.error("[chat] 保存音色失败:", err)
        toast.error(`保存音色失败：${errorText(err)}`)
      })
      .finally(() => setSaving(false))
  }

  const clear = () => {
    if (characterId === null) return
    setSaving(true)
    void api
      .setVoice(characterId, null)
      .then((next) => {
        setSetup(next)
        setVoiceId("")
        setVoiceLabel(undefined)
        toast.success("已清除该角色的音色")
      })
      .catch((err: unknown) => {
        console.error("[chat] 清除音色失败:", err)
        toast.error(`清除音色失败：${errorText(err)}`)
      })
      .finally(() => setSaving(false))
  }

  const selectedEntry = setup?.entries.find((entry) => entry.id === entryId)
  const configured = setup?.selected !== null && setup?.selected !== undefined
  const entryLabel = selectedEntry
    ? `${TTS_VENDOR_PRESETS[selectedEntry.vendor].label} · ${selectedEntry.model}`
    : ""

  const isPage = variant === "page"
  const canSave =
    !saving &&
    characterId !== null &&
    setup !== null &&
    setup.entries.length > 0 &&
    Boolean(entryId) &&
    Boolean(voiceId.trim())

  const modelAndVoiceFields = setup && (
    setup.entries.length === 0 ? (
      <div className="rounded-xl border border-border bg-muted/30 px-4 py-5 text-sm">
        <p className="font-medium">还没有语音模型</p>
        <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
          先在设置页「文字转语音」添加 Fish Audio / ElevenLabs
          之一，再回来为本角色选择音色。
        </p>
        <Button
          variant="outline"
          size="sm"
          className="mt-3"
          onClick={() => {
            void api.openSettings("tts")
          }}
        >
          <HugeiconsIcon
            icon={VolumeHighIcon}
            className="size-4"
            data-icon="inline-start"
          />
          去设置页添加语音模型
        </Button>
      </div>
    ) : (
      <>
        <div className="flex flex-col gap-1.5">
          <Label>语音模型</Label>
          <Select
            items={setup.entries.map((entry) => ({
              value: entry.id,
              label: entry.label,
            }))}
            value={entryId}
            onValueChange={(value) => {
              if (!value) return
              if (value === MANAGE_TTS_MODELS) {
                void api.openSettings("tts")
                return
              }
              setEntryId(value)
              setVoiceId("")
              setVoiceLabel(undefined)
              setPickerOpen(false)
            }}
          >
            <SelectTrigger aria-label="语音模型">
              <SelectValue>
                {(value: string | null) => {
                  const selected = setup.entries.find(
                    (entry) => entry.id === value,
                  )
                  if (!selected) return null
                  return (
                    <>
                      <VendorIcon
                        vendor={selected.vendor}
                        className="size-3.5"
                      />
                      {selected.label}
                    </>
                  )
                }}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              {setup.entries.map((entry) => (
                <SelectItem key={entry.id} value={entry.id}>
                  <VendorIcon vendor={entry.vendor} className="size-3.5" />
                  {entry.label}
                </SelectItem>
              ))}
              <SelectItem value={MANAGE_TTS_MODELS}>
                <HugeiconsIcon icon={Settings01Icon} className="size-3.5" />
                管理模型…
              </SelectItem>
            </SelectContent>
          </Select>
          {selectedEntry && (
            <p className="text-xs text-muted-foreground">
              {TTS_VENDOR_PRESETS[selectedEntry.vendor].label} ·{" "}
              {selectedEntry.model}
            </p>
          )}
        </div>

        <div className="flex flex-col gap-1.5">
          <Label htmlFor="chat-voice-id">音色 ID</Label>
          <div className="flex items-center gap-2">
            <Input
              id="chat-voice-id"
              value={voiceId}
              onChange={(e) => changeVoiceId(e.target.value)}
              placeholder="输入服务商的 voiceId"
              autoComplete="off"
            />
            <Button
              type="button"
              variant="outline"
              className="shrink-0"
              disabled={!entryId}
              onClick={() => setPickerOpen(true)}
            >
              <HugeiconsIcon
                icon={ListViewIcon}
                className="size-4"
                data-icon="inline-start"
              />
              从列表选择
            </Button>
          </div>
          {voiceLabel ? (
            <p className="text-xs text-muted-foreground">
              已选：{voiceLabel}
            </p>
          ) : (
            <p className="text-xs text-muted-foreground">
              也可以直接从服务商控制台复制 voiceId 粘贴进来。
            </p>
          )}
        </div>
      </>
    )
  )

  return (
    <>
      {variant === "dialog" && (
        <DialogHeader>
          <DialogTitle>语音设置 · {characterName}</DialogTitle>
          <DialogDescription>
            {characterName}在聊天里偶尔会发语音。
          </DialogDescription>
        </DialogHeader>
      )}

      {/* 滚动区自带 p-1：末尾控件的焦点环不会被滚动边界裁掉 */}
      {loadError !== null ? (
        <div className="py-10 text-center text-sm text-destructive">
          语音设置加载失败：{loadError}
        </div>
      ) : setup === null ? (
        <div className="py-10 text-center text-sm text-muted-foreground">
          正在加载…
        </div>
      ) : isPage ? (
        <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto pb-2">
          <section className="rounded-2xl border border-border bg-card p-5">
            <div className="flex items-baseline justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold">主动发语音频率</h2>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  控制角色在聊天中主动发送语音消息的概率
                </p>
              </div>
              <span className="text-xl font-semibold tracking-tight tabular-nums">
                {frequency}%
              </span>
            </div>
            <div className="mt-4">
              <Slider
                min={0}
                max={100}
                step={1}
                value={[frequency]}
                onValueChange={(value) => setFrequency(sliderValue(value))}
                onValueCommitted={(value) => saveFrequency(sliderValue(value))}
                aria-label="发语音频率"
              />
            </div>
            {frequency === 0 && (
              <p className="mt-3 rounded-xl bg-muted/50 px-3 py-2 text-xs text-muted-foreground">
                当前频率是 0%，保存音色后聊天也不会主动发语音（AI 事件模式不受影响）。
              </p>
            )}
          </section>

          <section className="overflow-hidden rounded-2xl border border-border bg-card">
            <div className="border-b border-border bg-muted/20 px-5 py-3.5">
              <h2 className="text-sm font-semibold">角色音色</h2>
              <p className="mt-0.5 text-xs text-muted-foreground">
                选择该角色使用的文字转语音模型与具体音色
              </p>
            </div>
            <div className="flex flex-col gap-4 p-5">{modelAndVoiceFields}</div>
            {setup.entries.length > 0 && (
              <div className="flex items-center justify-end gap-2 border-t border-border bg-muted/20 px-5 py-3">
                {configured && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={clear}
                    disabled={saving || characterId === null}
                  >
                    清除本角色音色
                  </Button>
                )}
                <Button size="sm" onClick={save} disabled={!canSave}>
                  {saving ? "保存中…" : "保存音色"}
                </Button>
              </div>
            )}
          </section>
        </div>
      ) : (
        <div className="-mx-1 flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto p-1">
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <Label>频率</Label>
              <span className="text-sm text-muted-foreground tabular-nums">
                {frequency}%
              </span>
            </div>
            <Slider
              min={0}
              max={100}
              step={1}
              value={[frequency]}
              onValueChange={(value) => setFrequency(sliderValue(value))}
              onValueCommitted={(value) => saveFrequency(sliderValue(value))}
              aria-label="发语音频率"
            />
            <p className="text-xs text-muted-foreground">
              控制角色在聊天中主动发送语音消息的概率
            </p>
          </div>

          {modelAndVoiceFields}

          {setup.entries.length > 0 && frequency === 0 && (
            <p className="rounded-lg bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
              当前频率是 0%，保存音色也不会发语音。
            </p>
          )}
        </div>
      )}

      <VoicePickerDialog
        open={pickerOpen}
        onOpenChange={setPickerOpen}
        entryId={entryId}
        entryLabel={entryLabel}
        currentVoiceId={voiceId}
        listVoices={api.listVoices}
        onPick={pickVoice}
      />

      {variant === "dialog" && (
        <DialogFooter>
          {configured && (
            <Button
              variant="outline"
              onClick={clear}
              disabled={saving || characterId === null}
            >
              清除本角色音色
            </Button>
          )}
          <Button
            variant="outline"
            onClick={() => onClose?.()}
            disabled={saving}
          >
            取消
          </Button>
          <Button onClick={save} disabled={!canSave}>
            {saving ? "保存中…" : "保存"}
          </Button>
        </DialogFooter>
      )}
    </>
  )
}
