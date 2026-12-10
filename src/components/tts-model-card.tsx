import * as React from "react"

import {
  Delete02Icon,
  Edit02Icon,
  PlusSignIcon,
  TestTubeIcon,
} from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { toast } from "sonner"

import { IconAction } from "@/components/icon-action"
import { ModelIdInput } from "@/components/model-id-input"
import { SettingsField, SettingsSection } from "@/components/settings-layout"
import { VendorIcon } from "@/components/vendor-icon"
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
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { backend, toastError } from "@/lib/backend"
import { errorText } from "@/lib/errors"
import {
  TTS_VENDOR_IDS,
  TTS_VENDOR_PRESETS,
  isTtsVendorId,
  type SaveTtsEntryInput,
  type TtsEntryView,
  type TtsSettingsView,
  type TtsTestResult,
  type TtsVendorId,
} from "@/lib/types"

const VENDOR_OPTIONS = TTS_VENDOR_IDS.map((id) => ({
  value: id,
  label: TTS_VENDOR_PRESETS[id].label,
}))

/**
 * 设置页「TTS模型」分区：全局共用的语音模型列表。
 * Key 与聊天模型同一套规则：输入框只单向提交，保存后只显示「已保存密钥」。
 */
export function TtsModelCard() {
  const [view, setView] = React.useState<TtsSettingsView | null>(null)
  const [loadError, setLoadError] = React.useState<string | null>(null)
  const [editor, setEditor] = React.useState<TtsEntryView | "new" | null>(null)
  const [deleting, setDeleting] = React.useState<TtsEntryView | null>(null)
  const [busy, setBusy] = React.useState(false)

  const load = React.useCallback(() => {
    void backend()
      .getTtsSettings()
      .then((next) => {
        setView(next)
        setLoadError(null)
      })
      .catch((err: unknown) => {
        console.error("[tts] 加载语音模型失败:", err)
        setLoadError(errorText(err))
      })
  }, [])

  React.useEffect(() => {
    load()
    const onFocus = () => load()
    window.addEventListener("focus", onFocus)
    return () => window.removeEventListener("focus", onFocus)
  }, [load])

  const test = (entry: TtsEntryView) => {
    void backend()
      .testTtsEntry({
        id: entry.id,
        vendor: entry.vendor,
        model: entry.model,
        baseURL: entry.baseURL,
      })
      .then((result) => showTestResult(result))
      .catch(toastError("测试语音模型"))
  }

  const remove = () => {
    if (!deleting) return
    setBusy(true)
    void backend()
      .deleteTtsEntry(deleting.id)
      .then((next) => {
        setView(next)
        setDeleting(null)
        toast.success("语音模型已删除")
      })
      .catch(toastError("删除语音模型"))
      .finally(() => setBusy(false))
  }

  return (
    <>
      <SettingsSection
        title="文字转语音"
        description="这里配置合成用的服务商型，所有角色共用。"
        action={
          <Button variant="outline" size="sm" onClick={() => setEditor("new")}>
            <HugeiconsIcon icon={PlusSignIcon} className="size-4" />
            添加语音模型
          </Button>
        }
      >
        {loadError !== null ? (
          <div className="px-4 py-8 text-center text-sm text-destructive">
            语音模型加载失败：{loadError}
          </div>
        ) : view === null ? (
          <div className="px-4 py-8 text-center text-sm text-muted-foreground">
            正在加载…
          </div>
        ) : view.entries.length === 0 ? (
          <div className="px-4 py-8 text-center text-sm text-muted-foreground">
            还没有语音模型。添加 Fish Audio / ElevenLabs 之一即可。
          </div>
        ) : (
          view.entries.map((entry) => (
            <div
              key={entry.id}
              className="flex items-center gap-3 border-b border-border px-4 py-3 last:border-b-0"
            >
              <VendorIcon vendor={entry.vendor} className="shrink-0" />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="truncate text-sm font-medium">{entry.label}</span>
                  {!entry.hasKey && <Badge variant="outline">无密钥</Badge>}
                </div>
                <p className="mt-1 truncate text-xs text-muted-foreground">
                  {entry.baseURL} · {entry.model}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <IconAction
                  icon={TestTubeIcon}
                  label="测试连接"
                  onClick={() => test(entry)}
                />
                <IconAction
                  icon={Edit02Icon}
                  label="编辑"
                  onClick={() => setEditor(entry)}
                />
                <IconAction
                  icon={Delete02Icon}
                  label="删除"
                  onClick={() => setDeleting(entry)}
                />
              </div>
            </div>
          ))
        )}
      </SettingsSection>

      {editor !== null && (
        <TtsEntryDialog
          key={editor === "new" ? "new" : editor.id}
          entry={editor === "new" ? null : editor}
          onClose={() => setEditor(null)}
          onSaved={(next) => {
            setView(next)
            setEditor(null)
          }}
        />
      )}

      <Dialog
        open={deleting !== null}
        onOpenChange={(open) => {
          if (!open) setDeleting(null)
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>删除语音模型？</DialogTitle>
            <DialogDescription>
              「{deleting?.label}」删除后不可恢复；引用它的角色音色会被清空，
              这些角色会停止发送语音。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setDeleting(null)}
              disabled={busy}
            >
              取消
            </Button>
            <Button variant="destructive" onClick={remove} disabled={busy}>
              删除
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

function showTestResult(result: TtsTestResult) {
  if (result.ok) {
    toast.success(
      `连接成功（${result.latencyMs}ms）${result.warning ? `：${result.warning}` : ""}`,
    )
  } else {
    toast.error(`连接失败：${result.message}`)
  }
}

/** 新建/编辑语音模型；Key 三态与聊天模型一致 */
function TtsEntryDialog({
  entry,
  onClose,
  onSaved,
}: {
  entry: TtsEntryView | null
  onClose: () => void
  onSaved: (view: TtsSettingsView) => void
}) {
  const creating = entry === null
  const initialVendor = entry?.vendor ?? "fish"
  const [vendor, setVendor] = React.useState<TtsVendorId>(initialVendor)
  const [model, setModel] = React.useState(
    entry?.model ?? TTS_VENDOR_PRESETS[initialVendor].defaultModel,
  )
  const [baseURL, setBaseURL] = React.useState(
    entry?.baseURL ?? TTS_VENDOR_PRESETS[initialVendor].baseURL,
  )
  const [label, setLabel] = React.useState(entry?.label ?? "")
  const [apiKey, setApiKey] = React.useState("")
  const [clearKey, setClearKey] = React.useState(false)
  const [saving, setSaving] = React.useState(false)
  const [testing, setTesting] = React.useState(false)

  const hasKey = entry?.hasKey ?? false
  const preset = TTS_VENDOR_PRESETS[vendor]
  const modelOptions = React.useMemo(
    () => preset.models.map((id) => ({ value: id })),
    [preset],
  )

  const changeVendor = (next: TtsVendorId) => {
    setVendor(next)
    setModel(TTS_VENDOR_PRESETS[next].defaultModel)
    setBaseURL(TTS_VENDOR_PRESETS[next].baseURL)
  }

  const payload = (): SaveTtsEntryInput => ({
    ...(creating ? {} : { id: entry.id }),
    vendor,
    ...(label.trim() ? { label: label.trim() } : {}),
    model: model.trim(),
    baseURL: baseURL.trim(),
    ...(clearKey
      ? { apiKey: null }
      : apiKey.trim()
        ? { apiKey: apiKey.trim() }
        : {}),
  })

  // 清除旧 Key 时必须以新 Key 补上；否则 keyRequired 的条目保存必然失败
  const willHaveKey = clearKey
    ? apiKey.trim().length > 0
    : hasKey || apiKey.trim().length > 0
  const canSubmit =
    model.trim().length > 0 &&
    baseURL.trim().length > 0 &&
    (!preset.keyRequired || willHaveKey)

  const save = () => {
    if (!canSubmit) return
    setSaving(true)
    void backend()
      .saveTtsEntry(payload())
      .then((next) => {
        toast.success(creating ? "语音模型已添加" : "语音模型已保存")
        onSaved(next)
      })
      .catch(toastError("保存语音模型"))
      .finally(() => setSaving(false))
  }

  // payload 在 Key 未填时省略 apiKey，主进程据此回退到已保存的 Key
  const test = () => {
    setTesting(true)
    void backend()
      .testTtsEntry(payload())
      .then(showTestResult)
      .catch(toastError("测试语音模型"))
      .finally(() => setTesting(false))
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="flex max-h-[85vh] flex-col gap-4 sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{creating ? "添加语音模型" : "编辑语音模型"}</DialogTitle>
        </DialogHeader>

        {/* 滚动区自带 p-1：末行「测试连接」的焦点环不会被滚动边界裁掉 */}
        <div className="-mx-1 flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-1">
          <SettingsField label="名称（可选）" htmlFor="tts-label">
            <Input
              id="tts-label"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder={`默认：${preset.label} · ${model.trim() || "模型 ID"}`}
            />
          </SettingsField>

          <SettingsField label="厂商" htmlFor="tts-vendor">
            <Select
              items={VENDOR_OPTIONS}
              value={vendor}
              onValueChange={(value) => {
                if (isTtsVendorId(value)) changeVendor(value)
              }}
            >
              <SelectTrigger id="tts-vendor" aria-label="语音厂商">
                <SelectValue>
                  {(value: TtsVendorId | null) =>
                    value === null ? null : (
                      <>
                        <VendorIcon vendor={value} className="size-3.5" />
                        {TTS_VENDOR_PRESETS[value].label}
                      </>
                    )
                  }
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                {VENDOR_OPTIONS.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    <VendorIcon vendor={option.value} className="size-3.5" />
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </SettingsField>

          <SettingsField label="接口地址" htmlFor="tts-base-url" required>
            <Input
              id="tts-base-url"
              value={baseURL}
              onChange={(e) => setBaseURL(e.target.value)}
              placeholder={preset.baseURL || "例如 https://example.com"}
            />
          </SettingsField>

          <SettingsField label="模型 ID" htmlFor="tts-model-id" required>
            <ModelIdInput
              id="tts-model-id"
              value={model}
              options={modelOptions}
              placeholder={preset.defaultModel}
              onChange={setModel}
            />
          </SettingsField>

          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between">
              <Label htmlFor="tts-key">
                <span>
                  API Key
                  {preset.keyRequired && (
                    <span aria-hidden="true" className="ml-0.5 text-destructive">
                      *
                    </span>
                  )}
                </span>
              </Label>
              {hasKey && (
                <button
                  type="button"
                  className="text-xs text-muted-foreground underline-offset-2 hover:underline"
                  onClick={() => {
                    setClearKey((value) => !value)
                    if (!clearKey) setApiKey("")
                  }}
                >
                  {clearKey ? "取消清除" : "清除已保存的密钥"}
                </button>
              )}
            </div>
            <Input
              id="tts-key"
              type="password"
              autoComplete="off"
              value={apiKey}
              disabled={clearKey}
              placeholder={
                clearKey
                  ? "保存后将删除已保存的密钥"
                  : hasKey
                    ? "已保存，留空保持不变"
                    : preset.keyRequired
                      ? "必填"
                      : "可留空"
              }
              onChange={(e) => {
                setApiKey(e.target.value)
                if (e.target.value) setClearKey(false)
              }}
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              disabled={testing || model.trim().length === 0}
              onClick={test}
            >
              <HugeiconsIcon icon={TestTubeIcon} className="size-4" />
              {testing ? "测试中…" : "测试连接"}
            </Button>
            <span className="text-xs text-muted-foreground">
              测试不会保存配置，也不会写入 Key。
            </span>
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={saving}>
            取消
          </Button>
          <Button onClick={save} disabled={saving || !canSubmit}>
            {saving ? "保存中…" : "保存"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
