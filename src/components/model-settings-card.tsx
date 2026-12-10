import * as React from "react"

import {
  Alert02Icon,
  ArrowDown01Icon,
  CheckmarkCircle01Icon,
  Delete02Icon,
  Edit02Icon,
  PlusSignIcon,
  TestTubeIcon,
} from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { toast } from "sonner"

import { IconAction } from "@/components/icon-action"
import { ModelIdInput } from "@/components/model-id-input"
import { RequiredLabel } from "@/components/required-label"
import { SettingsSection } from "@/components/settings-layout"
import { VendorIcon } from "@/components/vendor-icon"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible"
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
import {
  VENDOR_IDS,
  VENDOR_PRESETS,
  anthropicDefaultMaxTokens,
  catalogFor,
  findModelSpec,
  type ModelEntryView,
  type ModelSettingsView,
  type SaveModelInput,
  type VendorId,
} from "@/lib/types"

/** 厂商下拉的展示项；`items` 让触发框显示 label 而不是原始 value */
const VENDOR_OPTIONS = VENDOR_IDS.map((id) => ({
  value: id,
  label: VENDOR_PRESETS[id].label,
}))

/**
 * 设置页「聊天模型」卡：模型列表 + 后台模型（摘要 / 情绪）。
 *
 * Key 只有两条铁律：输入框只单向提交；任何读取都只拿到 `hasKey`。
 */
export function ModelSettingsCard() {
  const [view, setView] = React.useState<ModelSettingsView | null>(null)
  const [loadError, setLoadError] = React.useState<string | null>(null)
  const [editor, setEditor] = React.useState<ModelEntryView | "new" | null>(null)
  const [deleting, setDeleting] = React.useState<ModelEntryView | null>(null)
  const [reloadKey, setReloadKey] = React.useState(0)

  React.useEffect(() => {
    let cancelled = false
    void backend()
      .getModelSettings()
      .then((v) => {
        if (!cancelled) setView(v)
      })
      .catch((err) => {
        if (!cancelled) {
          setLoadError(err instanceof Error ? err.message : String(err))
        }
      })
    return () => {
      cancelled = true
    }
  }, [reloadKey])

  // 聊天窗口也能切模型：设置页被重新聚焦时重读，避免两窗口显示不同的「使用中」
  React.useEffect(() => {
    const onFocus = () => setReloadKey((k) => k + 1)
    window.addEventListener("focus", onFocus)
    return () => window.removeEventListener("focus", onFocus)
  }, [])

  const useModel = (model: ModelEntryView) => {
    void backend()
      .useModel(model.id)
      .then((next) => {
        setView(next)
        toast.success(`已切换到「${model.label}」`)
      })
      .catch(toastError("切换模型"))
  }

  const testModel = (model: ModelEntryView) => {
    void backend()
      .testModel({
        id: model.id,
        vendor: model.vendor,
        baseURL: model.baseURL,
        model: model.model,
      })
      .then((result) => {
        if (result.ok) {
          toast.success(
            `「${model.label}」连接成功（${result.latencyMs}ms${
              result.models.length > 0 ? ` · ${result.models.length} 个模型` : ""
            }）`,
          )
        } else {
          toast.error(`「${model.label}」连接失败：${result.message}`)
        }
      })
      .catch(toastError("测试连接"))
  }

  const deleteModel = (model: ModelEntryView) => {
    void backend()
      .deleteModel(model.id)
      .then((next) => {
        const cleared: string[] = []
        if (view?.chatModelId === model.id) cleared.push("当前聊天模型")
        if (view?.summaryModelId === model.id) cleared.push("摘要模型")
        if (view?.emotionModelId === model.id) cleared.push("情绪模型")
        if (view?.eventModelId === model.id) cleared.push("事件语音模型")
        setView(next)
        setDeleting(null)
        toast.success(
          cleared.length > 0
            ? `已删除「${model.label}」，并清空${cleared.join("、")}`
            : `已删除「${model.label}」`,
        )
      })
      .catch(toastError("删除模型"))
  }

  const setSummaryModel = (id: string | null) => {
    void backend()
      .setSummaryModel(id)
      .then((next) => {
        setView(next)
        toast.success("摘要模型已保存")
      })
      .catch(toastError("保存摘要模型"))
  }

  const setEmotionModel = (id: string | null) => {
    void backend()
      .setEmotionModel(id)
      .then((next) => {
        setView(next)
        toast.success("情绪模型已保存")
      })
      .catch(toastError("保存情绪模型"))
  }

  const setEventModel = (id: string | null) => {
    void backend()
      .setEventModel(id)
      .then((next) => {
        setView(next)
        toast.success("事件语音模型已保存")
      })
      .catch(toastError("保存事件语音模型"))
  }

  return (
    <>
      {loadError !== null ? (
        <div className="flex items-start gap-2 rounded-xl border border-destructive/40 px-3 py-2.5 text-xs leading-relaxed text-destructive">
          <HugeiconsIcon
            icon={Alert02Icon}
            className="mt-0.5 size-3.5 shrink-0"
          />
          <span className="min-w-0 flex-1 break-words">
            模型配置读取失败：{loadError}
          </span>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setLoadError(null)
              setView(null)
              setReloadKey((k) => k + 1)
            }}
          >
            重试
          </Button>
        </div>
      ) : view === null ? (
        <p className="text-sm text-muted-foreground">正在读取模型配置…</p>
      ) : (
        <>
          <ModelListSection
            view={view}
            onAdd={() => setEditor("new")}
            onEdit={setEditor}
            onUse={useModel}
            onTest={testModel}
            onDelete={setDeleting}
          />
          <SettingsSection
            title="后台模型"
            description="摘要、情绪分类与事件语音用；默认跟随聊天模型。"
          >
            <AuxModelRow
              title="摘要模型"
              ariaLabel="摘要模型"
              value={view.summaryModelId}
              view={view}
              onChanged={setSummaryModel}
            />
            <AuxModelRow
              title="情绪模型"
              ariaLabel="情绪模型"
              value={view.emotionModelId}
              view={view}
              onChanged={setEmotionModel}
            />
            <AuxModelRow
              title="事件语音模型"
              ariaLabel="事件语音模型"
              value={view.eventModelId}
              view={view}
              onChanged={setEventModel}
            />
          </SettingsSection>
        </>
      )}

      {editor !== null && (
        <ModelEditorDialog
          key={editor === "new" ? "new" : editor.id}
          model={editor === "new" ? null : editor}
          onClose={() => setEditor(null)}
          onSaved={(next) => {
            setView(next)
            setEditor(null)
          }}
        />
      )}

      <Dialog
        open={deleting !== null}
        onOpenChange={(open) => !open && setDeleting(null)}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>删除「{deleting?.label}」？</DialogTitle>
            <DialogDescription>
              会同时删除已保存的 API Key。引用它的聊天/摘要选择会被清空，角色与聊天记录不受影响。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleting(null)}>
              取消
            </Button>
            <Button
              variant="destructive"
              onClick={() => deleting && deleteModel(deleting)}
            >
              删除
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

function ModelListSection({
  view,
  onAdd,
  onEdit,
  onUse,
  onTest,
  onDelete,
}: {
  view: ModelSettingsView
  onAdd: () => void
  onEdit: (model: ModelEntryView) => void
  onUse: (model: ModelEntryView) => void
  onTest: (model: ModelEntryView) => void
  onDelete: (model: ModelEntryView) => void
}) {
  return (
    <SettingsSection
      title="聊天模型"
      description="添加后点「使用」切换为当前聊天模型；"
      action={
        <Button variant="outline" size="sm" onClick={onAdd}>
          <HugeiconsIcon icon={PlusSignIcon} className="size-4" />
          添加模型
        </Button>
      }
    >
      {view.models.length === 0 ? (
        <div className="px-4 py-8 text-center text-sm text-muted-foreground">
          还没有模型。添加一个即可开始聊天。
        </div>
      ) : (
        view.models.map((model) => {
          const isCurrent = view.chatModelId === model.id
          return (
            <div
              key={model.id}
              className={`flex items-center gap-3 border-b border-border px-4 py-3 last:border-b-0 ${
                isCurrent ? "bg-muted/40" : ""
              }`}
            >
              <VendorIcon vendor={model.vendor} className="shrink-0" />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="truncate text-sm font-medium">
                    {model.label}
                  </span>
                  {isCurrent && <Badge variant="secondary">使用中</Badge>}
                  {!model.hasKey && <Badge variant="outline">无密钥</Badge>}
                </div>
                <p className="mt-1 truncate text-xs text-muted-foreground">
                  {model.baseURL}
                </p>
              </div>

              <div className="flex shrink-0 items-center gap-1">
                {!isCurrent && (
                  <IconAction
                    icon={CheckmarkCircle01Icon}
                    label="使用（切换为当前聊天模型）"
                    className="text-emerald-500 hover:bg-emerald-500/10 hover:text-emerald-600"
                    onClick={() => onUse(model)}
                  />
                )}
                <IconAction
                  icon={TestTubeIcon}
                  label="测试连接"
                  onClick={() => onTest(model)}
                />
                <IconAction
                  icon={Edit02Icon}
                  label="编辑"
                  onClick={() => onEdit(model)}
                />
                <IconAction
                  icon={Delete02Icon}
                  label="删除"
                  onClick={() => onDelete(model)}
                />
              </div>
            </div>
          )
        })
      )}
    </SettingsSection>
  )
}

/** 摘要 / 情绪 / 事件语音三个辅助模型共用一行下拉：空 = 跟随聊天模型 */
function AuxModelRow({
  title,
  ariaLabel,
  value,
  view,
  onChanged,
}: {
  title: string
  ariaLabel: string
  value: string | null
  view: ModelSettingsView
  onChanged: (id: string | null) => void
}) {
  const currentId = value ?? "follow"
  const effective = view.models.find(
    (m) => m.id === (value ?? view.chatModelId),
  )
  const options = [
    { value: "follow", label: "跟随聊天模型", vendor: null },
    ...view.models.map((model) => ({
      value: model.id,
      label: model.label,
      vendor: model.vendor,
    })),
  ]
  /** 触发框与选项列表共用：厂商图标 + 名称；「跟随」没有品牌图标 */
  const optionLabel = (value: string | null) => {
    const option = options.find((o) => o.value === value)
    if (option === undefined) return "未知模型"
    return (
      <>
        {option.vendor !== null && (
          <VendorIcon vendor={option.vendor} className="size-3.5" />
        )}
        {option.label}
      </>
    )
  }

  return (
    <div className="flex items-center justify-between gap-3 border-b border-border px-4 py-3 last:border-b-0">
      <div className="min-w-0">
        <div className="text-sm font-medium">{title}</div>
        <p className="mt-0.5 truncate text-xs text-muted-foreground">
          {effective ? `当前生效：${effective.label}` : "还没有可用的模型"}
        </p>
      </div>
      <Select
        items={options}
        value={currentId}
        onValueChange={(v) => onChanged(v === "follow" ? null : v)}
        disabled={view.models.length === 0}
      >
        <SelectTrigger className="w-56" aria-label={ariaLabel}>
          <SelectValue>{optionLabel}</SelectValue>
        </SelectTrigger>
        <SelectContent>
          {options.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.vendor !== null && (
                <VendorIcon vendor={option.vendor} className="size-3.5" />
              )}
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}

function ModelEditorDialog({
  model,
  onClose,
  onSaved,
}: {
  model: ModelEntryView | null
  onClose: () => void
  onSaved: (view: ModelSettingsView) => void
}) {
  const [vendor, setVendor] = React.useState<VendorId>(
    model?.vendor ?? "openai",
  )
  const [label, setLabel] = React.useState(model?.label ?? "")
  const [modelId, setModelId] = React.useState(model?.model ?? "")
  const [baseURL, setBaseURL] = React.useState(
    model?.baseURL ?? VENDOR_PRESETS[model?.vendor ?? "openai"].baseURL,
  )
  const [contextWindow, setContextWindow] = React.useState(
    model ? String(model.contextWindow) : "",
  )
  const [maxTokens, setMaxTokens] = React.useState(() =>
    model?.maxTokens !== undefined
      ? String(model.maxTokens)
      : defaultMaxTokensText(model?.vendor ?? "openai", model?.model ?? ""),
  )
  /** 用户手改过就固定住，之后换型号不再替换默认值 */
  const [maxTokensTouched, setMaxTokensTouched] = React.useState(
    model?.maxTokens !== undefined,
  )
  const [temperature, setTemperature] = React.useState(
    model?.temperature !== undefined ? String(model.temperature) : "",
  )
  const [advancedOpen, setAdvancedOpen] = React.useState(false)
  const [apiKey, setApiKey] = React.useState("")
  const [clearKey, setClearKey] = React.useState(false)
  const [saving, setSaving] = React.useState(false)

  const preset = VENDOR_PRESETS[vendor]
  const spec = modelId.trim() ? findModelSpec(modelId, vendor) : null
  const modelOptions = React.useMemo(
    () => catalogFor(vendor).map((m) => ({ value: m.id, label: m.label })),
    [vendor],
  )
  const hasKey = model?.hasKey ?? false
  const temperatureDisabled = spec !== null && !spec.supportsTemperature

  /** 换了型号才重新带入目录参数；同型号下手改过的值保持不动 */
  const lastSpecId = React.useRef<string | null>(spec?.id ?? null)
  const changeModel = (nextModel: string) => {
    setModelId(nextModel)
    const next = nextModel.trim() ? findModelSpec(nextModel, vendor) : null
    if (!next || next.id === lastSpecId.current) return
    lastSpecId.current = next.id
    setContextWindow(String(next.contextWindow))
    if (!maxTokensTouched) {
      // Anthropic 必填，默认填输出上限的一半；其它厂商留空 = 不传
      setMaxTokens(defaultMaxTokensText(vendor, nextModel))
    } else {
      // 手填过的值不覆盖，只有换到上限更小的模型才清掉越界值
      setMaxTokens((prev) => {
        const n = Number(prev)
        const cap = Math.min(next.maxOutput, next.contextWindow)
        return prev.trim() && (!Number.isFinite(n) || n <= 0 || n > cap) ? "" : prev
      })
    }
    if (!next.supportsTemperature) setTemperature("")
  }

  const changeVendor = (next: VendorId) => {
    setVendor(next)
    setBaseURL(VENDOR_PRESETS[next].baseURL)
    setModelId("")
    setContextWindow("")
    if (!maxTokensTouched) setMaxTokens(defaultMaxTokensText(next, ""))
    setTemperature("")
    lastSpecId.current = null
  }

  const payload = (): SaveModelInput => ({
    ...(model ? { id: model.id } : {}),
    vendor,
    ...(label.trim() ? { label: label.trim() } : {}),
    model: modelId.trim(),
    baseURL,
    apiKey: clearKey ? null : apiKey.trim() ? apiKey.trim() : undefined,
    ...(contextWindow.trim() ? { contextWindow: Number(contextWindow) } : {}),
    ...(maxTokens.trim() ? { maxTokens: Number(maxTokens) } : {}),
    ...(!temperatureDisabled && temperature.trim()
      ? { temperature: Number(temperature) }
      : {}),
  })

  const runTest = () => {
    void backend()
      .testModel({
        ...(model ? { id: model.id } : {}),
        vendor,
        baseURL,
        model: modelId.trim(),
        apiKey: clearKey ? null : apiKey.trim() ? apiKey.trim() : undefined,
      })
      .then((result) => {
        if (result.ok) {
          toast.success(
            `连接成功（${result.latencyMs}ms${
              result.models.length > 0 ? ` · ${result.models.length} 个模型` : ""
            }）`,
          )
        } else {
          toast.error(`连接失败：${result.message}`)
        }
      })
      .catch(toastError("测试连接"))
  }

  const save = () => {
    setSaving(true)
    void backend()
      .saveModel(payload())
      .then((next) => {
        toast.success(model ? "模型已更新" : "模型已添加")
        onSaved(next)
      })
      .catch(toastError("保存模型"))
      .finally(() => setSaving(false))
  }

  const canSave =
    modelId.trim().length > 0 &&
    !(preset.keyRequired && clearKey) &&
    (!preset.keyRequired || hasKey || apiKey.trim().length > 0)

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="flex max-h-[85vh] flex-col gap-4 sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{model ? "编辑模型" : "添加模型"}</DialogTitle>
        </DialogHeader>

        {/* 只有字段区滚动：整窗滚动会让上下内边距跟着滚走，字段贴边看起来像没 padding；
            滚动区自带 p-1，末行按钮的焦点环不会被滚动边界裁掉 */}
        <div className="-mx-1 flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-1">
          <div className="flex flex-col gap-2">
            <Label htmlFor="model-label">名称（可选）</Label>
            <Input
              id="model-label"
              value={label}
              placeholder={
                spec
                  ? `默认：${preset.label} · ${spec.label}`
                  : `默认：${preset.label} · 模型 ID`
              }
              onChange={(e) => setLabel(e.target.value)}
            />
          </div>

          <div className="flex flex-col gap-2">
            <Label htmlFor="model-vendor">厂商</Label>
            <Select
              items={VENDOR_OPTIONS}
              value={vendor}
              onValueChange={(v) => changeVendor(v as VendorId)}
            >
              <SelectTrigger id="model-vendor">
                <SelectValue>
                  {(value: VendorId | null) =>
                    value === null ? null : (
                      <>
                        <VendorIcon vendor={value} className="size-3.5" />
                        {VENDOR_PRESETS[value].label}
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
          </div>

          <div className="flex flex-col gap-2">
            <RequiredLabel htmlFor="model-id">模型</RequiredLabel>
            <ModelIdInput
              id="model-id"
              value={modelId}
              options={modelOptions}
              placeholder="选择或填写模型 ID"
              onChange={changeModel}
            />
            <p className="text-xs text-muted-foreground">
              {spec
                ? `${spec.label} · 上下文 ${spec.contextWindow.toLocaleString()} · 输出上限 ${spec.maxOutput.toLocaleString()}`
                : "目录外的型号需要手动填写上下文窗口。"}
            </p>
          </div>

          <div className="flex flex-col gap-2">
            <RequiredLabel htmlFor="model-base-url">接口地址</RequiredLabel>
            <Input
              id="model-base-url"
              value={baseURL}
              placeholder={preset.baseURL || "例如 https://example.com/v1"}
              onChange={(e) => setBaseURL(e.target.value)}
            />
          </div>

          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between">
              <Label htmlFor="model-key">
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
                    setClearKey((v) => !v)
                    if (!clearKey) setApiKey("")
                  }}
                >
                  {clearKey ? "取消清除" : "清除已保存的密钥"}
                </button>
              )}
            </div>
            <Input
              id="model-key"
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
              onChange={(e) => setApiKey(e.target.value)}
            />
          </div>

          <div className="flex flex-col gap-2">
            <Label htmlFor="model-context">
              <span>
                上下文窗口
                {spec === null && (
                  <span aria-hidden="true" className="ml-0.5 text-destructive">
                    *
                  </span>
                )}
              </span>
            </Label>
            <Input
              id="model-context"
              type="number"
              min={1024}
              value={contextWindow}
              placeholder={spec ? String(spec.contextWindow) : "未知模型必填"}
              onChange={(e) => setContextWindow(e.target.value)}
            />
          </div>

          <Collapsible open={advancedOpen} onOpenChange={setAdvancedOpen}>
            <CollapsibleTrigger className="group flex w-full items-center justify-between gap-2 border-t pt-4 text-sm font-medium">
              高级设置
              <HugeiconsIcon
                icon={ArrowDown01Icon}
                className="size-4 text-muted-foreground transition-transform group-aria-expanded:rotate-180"
              />
            </CollapsibleTrigger>
            <CollapsibleContent className="pt-3">
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="flex flex-col gap-2">
                  <Label htmlFor="model-max-tokens">最大回复 token</Label>
                  <Input
                    id="model-max-tokens"
                    type="number"
                    min={1}
                    value={maxTokens}
                    placeholder="4096"
                    onChange={(e) => {
                      setMaxTokensTouched(true)
                      setMaxTokens(e.target.value)
                    }}
                  />
                </div>
                <div className="flex flex-col gap-2">
                  <Label htmlFor="model-temperature">温度（可选）</Label>
                  <Input
                    id="model-temperature"
                    type="number"
                    min={0}
                    max={2}
                    step={0.1}
                    disabled={temperatureDisabled}
                    value={temperature}
                    placeholder={temperatureDisabled ? "该模型不支持" : "0.8"}
                    onChange={(e) => setTemperature(e.target.value)}
                  />
                </div>
              </div>
            </CollapsibleContent>
          </Collapsible>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              disabled={!modelId.trim()}
              onClick={runTest}
            >
              <HugeiconsIcon icon={TestTubeIcon} className="size-4" />
              测试连接
            </Button>
            <span className="text-xs text-muted-foreground">
              测试不会保存配置，也不会写入 Key。
            </span>
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            取消
          </Button>
          <Button disabled={saving || !canSave} onClick={save}>
            {saving ? "保存中…" : "保存"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** 表单里的默认输出上限：只有 Anthropic 需要具体值，其余厂商留空 = 不传 */
function defaultMaxTokensText(vendor: VendorId, model: string): string {
  return vendor === "anthropic" ? String(anthropicDefaultMaxTokens(model)) : ""
}
