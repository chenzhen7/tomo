import * as React from "react"

import {
  CheckmarkCircle01Icon,
  Delete02Icon,
  Edit02Icon,
  PlusSignIcon,
  TestTubeIcon,
} from "@hugeicons/core-free-icons"
import Doubao from "@lobehub/icons/es/Doubao/components/Color"
import Qwen from "@lobehub/icons/es/Qwen/components/Color"
import { HugeiconsIcon } from "@hugeicons/react"
import { toast } from "sonner"

import { IconAction } from "@/components/icon-action"
import { ModelIdInput } from "@/components/model-id-input"
import {
  SettingsField,
  SettingsSection,
} from "@/components/settings-layout"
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
  ASR_VENDOR_IDS,
  ASR_VENDOR_PRESETS,
  isAsrVendorId,
  type AsrSettingsView,
  type AsrTestResult,
  type AsrVendorId,
  type AsrVendorView,
  type SaveAsrVendorInput,
} from "@/lib/types"

const ASR_ICONS: Record<AsrVendorId, typeof Qwen> = {
  volcengine: Doubao,
  dashscope: Qwen,
}

/**
 * 设置页「语音识别」分区：与「TTS模型」同样的条目式管理——已配置的厂商才列出，
 * 添加 / 编辑 / 测试 / 删除；其中一家标记为通话默认。Key 仍只单向提交。
 */
export function AsrModelCard() {
  const [view, setView] = React.useState<AsrSettingsView | null>(null)
  const [loadError, setLoadError] = React.useState<string | null>(null)
  const [editor, setEditor] = React.useState<{
    vendor: AsrVendorId
    creating: boolean
  } | null>(null)
  const [deleting, setDeleting] = React.useState<AsrVendorView | null>(null)
  const [busy, setBusy] = React.useState(false)

  const load = React.useCallback(() => {
    void backend()
      .getAsrSettings()
      .then((next) => {
        setView(next)
        setLoadError(null)
      })
      .catch((err: unknown) => {
        console.error("[asr] 加载语音识别配置失败:", err)
        setLoadError(errorText(err))
      })
  }, [])

  React.useEffect(() => {
    load()
    const onFocus = () => load()
    window.addEventListener("focus", onFocus)
    return () => window.removeEventListener("focus", onFocus)
  }, [load])

  const setDefault = (vendor: AsrVendorId) => {
    void backend()
      .setAsrDefaultVendor(vendor)
      .then((next) => {
        setView(next)
        toast.success("已设为通话默认识别")
      })
      .catch(toastError("设置默认识别"))
  }

  const test = (item: AsrVendorView) => {
    void backend()
      .testAsrVendor({
        vendor: item.vendor,
        model: item.model,
        endpoint: item.endpoint,
      })
      .then(showTestResult)
      .catch(toastError("测试语音识别"))
  }

  const remove = () => {
    if (!deleting) return
    setBusy(true)
    void backend()
      .deleteAsrVendor(deleting.vendor)
      .then((next) => {
        setView(next)
        setDeleting(null)
        toast.success("语音识别服务已删除")
      })
      .catch(toastError("删除语音识别服务"))
      .finally(() => setBusy(false))
  }

  const configured = view?.vendors.map((item) => item.vendor) ?? []
  const available = ASR_VENDOR_IDS.filter((vendor) => !configured.includes(vendor))

  return (
    <>
      <SettingsSection
        title="语音识别"
        description="这里管理通话识别用的服务商，所有角色共用；标为通话默认的一家会在打电话时使用。"
        action={
          <Button
            variant="outline"
            size="sm"
            disabled={view === null || available.length === 0}
            title={
              view !== null && available.length === 0
                ? "两家厂商都已配置"
                : undefined
            }
            onClick={() =>
              setEditor({ vendor: available[0], creating: true })
            }
          >
            <HugeiconsIcon icon={PlusSignIcon} className="size-4" />
            添加语音识别
          </Button>
        }
      >
        {loadError !== null ? (
          <div className="px-4 py-8 text-center text-sm text-destructive">
            语音识别配置加载失败：{loadError}
          </div>
        ) : view === null ? (
          <div className="px-4 py-8 text-center text-sm text-muted-foreground">
            正在加载…
          </div>
        ) : view.vendors.length === 0 ? (
          <div className="px-4 py-8 text-center text-sm text-muted-foreground">
            还没有语音识别服务。
          </div>
        ) : (
          view.vendors.map((item) => (
            <AsrVendorRow
              key={item.vendor}
              view={item}
              isDefault={view.defaultVendor === item.vendor}
              onTest={() => test(item)}
              onEdit={() => setEditor({ vendor: item.vendor, creating: false })}
              onSetDefault={() => setDefault(item.vendor)}
              onDelete={() => setDeleting(item)}
            />
          ))
        )}
      </SettingsSection>

      {editor !== null && (
        <AsrVendorDialog
          key={`${editor.creating ? "new" : "edit"}-${editor.vendor}`}
          vendor={editor.vendor}
          creating={editor.creating}
          available={ASR_VENDOR_IDS.filter(
            (id) => id === editor.vendor || !configured.includes(id),
          )}
          initial={
            view?.vendors.find((item) => item.vendor === editor.vendor) ?? null
          }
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
            <DialogTitle>删除语音识别服务？</DialogTitle>
            <DialogDescription>
              {deleting
                ? `「${deleting.label}」删除后不可恢复；通话会退回到「需要先设置语音识别」。`
                : ""}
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

function showTestResult(result: AsrTestResult) {
  if (result.ok) {
    toast.success(`连接成功（${result.latencyMs}ms）`)
  } else {
    toast.error(`连接失败：${result.message}`)
  }
}

function AsrIcon({
  vendor,
  size = 18,
  className,
}: {
  vendor: AsrVendorId
  size?: number
  className?: string
}) {
  const Icon = ASR_ICONS[vendor]
  return <Icon size={size} className={className} />
}

function AsrVendorRow({
  view,
  isDefault,
  onTest,
  onEdit,
  onSetDefault,
  onDelete,
}: {
  view: AsrVendorView
  isDefault: boolean
  onTest: () => void
  onEdit: () => void
  onSetDefault: () => void
  onDelete: () => void
}) {
  return (
    <div className="flex items-center gap-3 border-b border-border px-4 py-3 last:border-b-0">
      <AsrIcon vendor={view.vendor} className="shrink-0" />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="truncate text-sm font-medium">{view.label}</span>
          {isDefault && <Badge>通话默认</Badge>}
          {!view.hasKey && <Badge variant="outline">无密钥</Badge>}
        </div>
        <p className="mt-1 truncate text-xs text-muted-foreground">
          {view.endpoint}
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {!isDefault && view.hasKey && (
          <IconAction
            icon={CheckmarkCircle01Icon}
            label="使用（切换为通话默认识别）"
            className="text-emerald-500 hover:bg-emerald-500/10 hover:text-emerald-600"
            onClick={onSetDefault}
          />
        )}
        <IconAction icon={TestTubeIcon} label="测试连接" onClick={onTest} />
        <IconAction icon={Edit02Icon} label="编辑" onClick={onEdit} />
        <IconAction icon={Delete02Icon} label="删除" onClick={onDelete} />
      </div>
    </div>
  )
}

/** 新建/编辑一家厂商；Key 三态与 TTS 条目一致，保存前必须已有可用 Key */
function AsrVendorDialog({
  vendor,
  creating,
  available,
  initial,
  onClose,
  onSaved,
}: {
  vendor: AsrVendorId
  creating: boolean
  /** 可选厂商：当前这一条 + 尚未配置的（编辑时不允许切到已配置的另一家） */
  available: AsrVendorId[]
  initial: AsrVendorView | null
  onClose: () => void
  onSaved: (view: AsrSettingsView) => void
}) {
  const [currentVendor, setCurrentVendor] = React.useState<AsrVendorId>(vendor)
  const [label, setLabel] = React.useState(initial?.label ?? "")
  const [labelTouched, setLabelTouched] = React.useState(false)
  const [model, setModel] = React.useState(
    initial?.model ?? ASR_VENDOR_PRESETS[vendor].defaultModel,
  )
  const [endpoint, setEndpoint] = React.useState(
    initial?.endpoint ?? ASR_VENDOR_PRESETS[vendor].endpoint,
  )
  const [apiKey, setApiKey] = React.useState("")
  const [clearKey, setClearKey] = React.useState(false)
  const [saving, setSaving] = React.useState(false)
  const [testing, setTesting] = React.useState(false)

  const preset = ASR_VENDOR_PRESETS[currentVendor]
  // 切到另一家后旧 Key 不再适用；切回原厂商时仍用已保存的 Key
  const hasKey = creating
    ? false
    : currentVendor === vendor
      ? (initial?.hasKey ?? false)
      : false
  const modelOptions = preset.models.map((item) => ({
    value: item.id,
    label: item.label,
  }))
  const vendorOptions = available.map((id) => ({
    value: id,
    label: ASR_VENDOR_PRESETS[id].label,
  }))

  const changeVendor = (next: AsrVendorId) => {
    // 没改过的展示名跟着厂商走，避免切到阿里还留着「火山引擎…」
    if (!labelTouched) setLabel("")
    setCurrentVendor(next)
    setModel(ASR_VENDOR_PRESETS[next].defaultModel)
    setEndpoint(ASR_VENDOR_PRESETS[next].endpoint)
    setApiKey("")
    setClearKey(false)
  }

  const payload = (): SaveAsrVendorInput => ({
    vendor: currentVendor,
    ...(creating ? {} : { previousVendor: vendor }),
    ...(label.trim() ? { label: label.trim() } : {}),
    model: model.trim(),
    endpoint: endpoint.trim(),
    ...(clearKey
      ? { apiKey: null }
      : apiKey.trim()
        ? { apiKey: apiKey.trim() }
        : {}),
  })

  // 清除旧 Key 时必须以新 Key 补上；否则保存必然失败（与 TTS 条目同一规则）
  const willHaveKey = clearKey
    ? apiKey.trim().length > 0
    : hasKey || apiKey.trim().length > 0
  const canSubmit =
    model.trim().length > 0 &&
    endpoint.trim().length > 0 &&
    willHaveKey

  const save = () => {
    if (!canSubmit) return
    setSaving(true)
    void backend()
      .saveAsrVendor(payload())
      .then((next) => {
        toast.success(creating ? "语音识别服务已添加" : "语音识别配置已保存")
        onSaved(next)
      })
      .catch(toastError("保存语音识别配置"))
      .finally(() => setSaving(false))
  }

  // 测试不落库；Key 未填时主进程回退到已保存的 Key
  const test = () => {
    setTesting(true)
    void backend()
      .testAsrVendor(payload())
      .then(showTestResult)
      .catch(toastError("测试语音识别"))
      .finally(() => setTesting(false))
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="flex max-h-[85vh] flex-col gap-4 sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {creating ? "添加语音识别" : "编辑语音识别"}
          </DialogTitle>
        </DialogHeader>

        <div className="-mx-1 flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-1">
          <SettingsField label="名称（可选）" htmlFor="asr-label">
            <Input
              id="asr-label"
              value={label}
              onChange={(e) => {
                setLabel(e.target.value)
                setLabelTouched(true)
              }}
              placeholder={`默认：${preset.label}`}
            />
          </SettingsField>

          <SettingsField label="厂商" htmlFor="asr-vendor">
            <Select
              items={vendorOptions}
              value={currentVendor}
              onValueChange={(value) => {
                if (isAsrVendorId(value)) changeVendor(value)
              }}
            >
              <SelectTrigger id="asr-vendor" aria-label="语音识别厂商">
                <SelectValue>
                  {(value: AsrVendorId | null) =>
                    value === null ? null : (
                      <>
                        <AsrIcon vendor={value} size={14} />
                        {ASR_VENDOR_PRESETS[value].label}
                      </>
                    )
                  }
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                {vendorOptions.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    <AsrIcon vendor={option.value} size={14} />
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </SettingsField>

          <SettingsField label="WebSocket 端点" htmlFor="asr-endpoint" required>
            <Input
              id="asr-endpoint"
              value={endpoint}
              spellCheck={false}
              onChange={(e) => setEndpoint(e.target.value)}
              placeholder={preset.endpoint}
            />
          </SettingsField>

          <SettingsField label="模型 ID" htmlFor="asr-model" required>
            <ModelIdInput
              id="asr-model"
              value={model}
              options={modelOptions}
              placeholder={preset.defaultModel}
              onChange={setModel}
            />
          </SettingsField>

          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between">
              <Label htmlFor="asr-key">
                <span>
                  API Key
                  <span aria-hidden="true" className="ml-0.5 text-destructive">
                    *
                  </span>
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
              id="asr-key"
              type="password"
              autoComplete="off"
              value={apiKey}
              disabled={clearKey}
              placeholder={
                clearKey
                  ? "保存后将删除已保存的密钥"
                  : hasKey
                    ? "已保存，留空保持不变"
                    : "必填"
              }
              onChange={(e) => {
                setApiKey(e.target.value)
                if (e.target.value) setClearKey(false)
              }}
            />
            <p className="text-xs text-muted-foreground">{preset.keyHint}</p>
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
