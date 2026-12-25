import * as React from "react"

import { Popover as PopoverPrimitive } from "@base-ui/react/popover"
import {
  ArrowUp02Icon,
  Settings01Icon,
  SmilePlusIcon,
  StopIcon,
} from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"

import { VendorIcon } from "@/components/vendor-icon"
import { Button } from "@/components/ui/button"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Textarea } from "@/components/ui/textarea"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { cn } from "@/lib/utils"
import type { ThinkingLevel, ThinkingState } from "@/shared/providers"
import type { ChatContextUsage, ChatModelOption } from "@/shared/chat"
import type { ThinkingSpec } from "@/shared/models"

import { EmojiPicker } from "./emoji-picker"

/** 「管理模型…」是一个动作项，不落库；用不会与条目 id 冲突的哨兵值 */
const MANAGE_MODELS = "__manage__"

export interface ComposerHandle {
  getValue: () => string
  setValue: (next: string) => void
}

const ComposerImpl = React.forwardRef<
  ComposerHandle,
  {
    sessionId: number
    loadDraft: (sessionId: number) => string
    onDraftChange: (value: string) => void
    onSend: (text: string) => void
    onStop: () => void
    streaming: boolean
    disabled: boolean
    hasModel: boolean
    models: ChatModelOption[]
    currentModelId: string | null
    thinking: ThinkingState | null
    thinkingCapability: ThinkingSpec | null
    /** 下一轮请求的上下文占用；null = 未配置模型 / 尚未取到 */
    contextUsage: ChatContextUsage | null
    onUseModel: (modelId: string) => void
    onOpenSettings: () => void
    onThinkingChange: (enabled: boolean, level: ThinkingLevel | null) => void
  }
>(function Composer(
  {
    sessionId,
    loadDraft,
    onDraftChange,
    onSend,
    onStop,
    streaming,
    disabled,
    hasModel,
    models,
    currentModelId,
    thinking,
    thinkingCapability,
    contextUsage,
    onUseModel,
    onOpenSettings,
    onThinkingChange,
  },
  ref,
) {
  // 输入草稿下沉到 Composer：打字只重渲染输入框，不牵动整棵聊天页面。
  // 父级以 sessionId 为 key，切会话时自然重挂载并读取该会话草稿。
  const [value, setValue] = React.useState(() => loadDraft(sessionId))
  const valueRef = React.useRef(value)
  const [emojiOpen, setEmojiOpen] = React.useState(false)

  const updateValue = React.useCallback(
    (next: string) => {
      valueRef.current = next
      setValue(next)
      onDraftChange(next)
    },
    [onDraftChange],
  )

  React.useImperativeHandle(
    ref,
    () => ({
      getValue: () => valueRef.current,
      setValue: (next: string) => {
        valueRef.current = next
        setValue(next)
      },
    }),
    [],
  )

  const canSend = hasModel && !streaming && !disabled && value.trim().length > 0
  const submit = () => {
    const trimmed = value.trim()
    if (!trimmed) return
    updateValue("")
    onSend(trimmed)
  }
  /** `items` 供 SelectValue 把当前模型显示成 label，而不是 id */
  const modelOptions = React.useMemo(
    () =>
      models.map((model) => ({
        value: model.id,
        label: model.label,
      })),
    [models],
  )
  /** 触发框与选项列表共用：厂商图标 + 名称 */
  const modelLabel = React.useCallback(
    (modelId: string | null) => {
      const model = models.find((m) => m.id === modelId)
      if (model === undefined) return "选择模型"
      return (
        <>
          <VendorIcon vendor={model.vendor} className="size-3.5" />
          {model.label}
        </>
      )
    },
    [models],
  )

  if (!hasModel) {
    return (
      <div className="bg-background px-6 py-4">
        <div className="mx-auto flex max-w-3xl items-center justify-between gap-4 rounded-3xl bg-secondary px-4 py-3">
          <div className="text-sm">
            <div className="font-medium">还没有添加模型</div>
            <div className="text-muted-foreground">
              添加一个模型即可开始对话。
            </div>
          </div>
          <Button variant="outline" onClick={onOpenSettings}>
            <HugeiconsIcon icon={Settings01Icon} data-icon="inline-start" />
            添加模型
          </Button>
        </div>
      </div>
    )
  }

  return (
    <div className="chat-composer-wrap bg-background px-6 py-4">
      <div className="chat-composer mx-auto flex max-w-3xl flex-col rounded-4xl bg-input/40 p-2 pl-4">
        <Textarea
          value={value}
          onChange={(e) => updateValue(e.target.value)}
          onKeyDown={(e) => {
            // 输入法组词中的 Enter 是选词，不能当发送
            if (e.nativeEvent.isComposing) return
            if (e.key !== "Enter") return
            // Enter 发送；带修饰键的 Enter 交给 textarea 换行
            if (e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return
            e.preventDefault()
            if (canSend) submit()
          }}
          placeholder="和角色说点什么…（Enter 发送，Shift/Ctrl + Enter 换行）"
          className="max-h-48 min-h-10 w-full border-0 bg-transparent px-0 py-2 shadow-none focus-visible:ring-0"
          rows={1}
          disabled={disabled}
        />

        <div className="flex items-center gap-2 pb-0.5">
          <PopoverPrimitive.Root open={emojiOpen} onOpenChange={setEmojiOpen}>
            <PopoverPrimitive.Trigger
              render={
                <button
                  type="button"
                  aria-label="表情"
                  title="表情"
                  className="rounded-full p-1.5 text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground data-popup-open:bg-foreground/10 data-popup-open:text-foreground"
                />
              }
            >
              <HugeiconsIcon icon={SmilePlusIcon} className="size-4" />
            </PopoverPrimitive.Trigger>
            <PopoverPrimitive.Portal>
              <PopoverPrimitive.Positioner
                side="top"
                align="start"
                sideOffset={8}
                className="isolate z-50"
              >
                <PopoverPrimitive.Popup className="rounded-3xl bg-popover/95 p-2 text-popover-foreground shadow-lg ring-1 ring-foreground/5 backdrop-blur-xl outline-none dark:ring-foreground/10">
                  <EmojiPicker onPick={(emoji) => updateValue(value + emoji)} />
                </PopoverPrimitive.Popup>
              </PopoverPrimitive.Positioner>
            </PopoverPrimitive.Portal>
          </PopoverPrimitive.Root>
          <Select
            items={modelOptions}
            value={currentModelId ?? ""}
            onValueChange={(v) => {
              if (v === null) return
              if (v === MANAGE_MODELS) onOpenSettings()
              else onUseModel(v)
            }}
          >
            <SelectTrigger
              size="sm"
              aria-label="当前模型"
              className="h-7 w-auto gap-1 rounded-full border-0 bg-transparent px-1.5 text-xs text-muted-foreground shadow-none transition-colors hover:bg-foreground/5 hover:text-foreground focus-visible:ring-0 data-popup-open:bg-foreground/10 data-popup-open:text-foreground"
            >
              <SelectValue>{modelLabel}</SelectValue>
            </SelectTrigger>
            <SelectContent align="start">
              {models.map((model) => (
                <SelectItem key={model.id} value={model.id}>
                  <VendorIcon vendor={model.vendor} className="size-3.5" />
                  {model.label}
                </SelectItem>
              ))}
              <SelectItem value={MANAGE_MODELS}>
                <HugeiconsIcon icon={Settings01Icon} className="size-3.5" />
                管理模型…
              </SelectItem>
            </SelectContent>
          </Select>
          <ThinkingControl
            capability={thinkingCapability}
            state={thinking}
            onChange={onThinkingChange}
          />
          <div className="ml-auto flex shrink-0 items-center gap-2">
            {contextUsage && <ContextUsageBadge usage={contextUsage} />}
            {streaming ? (
              <Button
                variant="destructive"
                size="icon-sm"
                onClick={onStop}
                title="停止生成"
              >
                <HugeiconsIcon icon={StopIcon} />
                <span className="sr-only">停止生成</span>
              </Button>
            ) : (
              <Button
                size="icon-sm"
                onClick={submit}
                disabled={!canSend}
                title="发送（Enter）"
              >
                <HugeiconsIcon icon={ArrowUp02Icon} />
                <span className="sr-only">发送</span>
              </Button>
            )}
          </div>
        </div>
      </div>
    </div>
  )
})

export const Composer = React.memo(ComposerImpl)

/**
 * 上下文占用：环形进度 + 百分比，悬停给出 token 明细。
 * 占用超过窗口 90% 才变红——自动摘要通常在那之前就压下去了，红色只提示真正逼近上限。
 */
function ContextUsageBadge({ usage }: { usage: ChatContextUsage }) {
  const ratio =
    usage.contextWindow > 0
      ? Math.min(1, usage.usedTokens / usage.contextWindow)
      : 0
  const percent = Math.round(ratio * 100)
  const nearFull = ratio >= 0.9
  const radius = 5
  const circumference = 2 * Math.PI * radius
  const detail = `上下文占用（下一轮估算）${formatTokens(usage.usedTokens)} / ${formatTokens(usage.contextWindow)} tokens`

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            aria-label={detail}
            className={cn(
              "inline-flex shrink-0 items-center gap-1.5 text-xs",
              nearFull ? "text-destructive" : "text-muted-foreground",
            )}
          >
            <svg viewBox="0 0 14 14" className="size-3.5 -rotate-90" aria-hidden>
              <circle
                cx="7"
                cy="7"
                r={radius}
                fill="none"
                strokeWidth="2"
                className="stroke-foreground/15"
              />
              <circle
                cx="7"
                cy="7"
                r={radius}
                fill="none"
                strokeWidth="2"
                strokeLinecap="round"
                className={nearFull ? "stroke-destructive" : "stroke-current"}
                strokeDasharray={circumference}
                strokeDashoffset={circumference * (1 - ratio)}
              />
            </svg>
            上下文 {percent}%
          </span>
        }
      />
      <TooltipContent>{detail}</TooltipContent>
    </Tooltip>
  )
}

function formatTokens(tokens: number): string {
  return Math.round(tokens).toLocaleString("zh-CN")
}

/**
 * 思考控件：
 * - 多档 → 刻度轨（可关模型最左是「关」，常思考模型没有「关」）
 * - 只有开关 → 小开关
 * - 固定思考 → 静态文字
 * - 无思考 → 不渲染
 */
function ThinkingControl({
  capability,
  state,
  onChange,
}: {
  capability: ThinkingSpec | null
  state: ThinkingState | null
  onChange: (enabled: boolean, level: ThinkingLevel | null) => void
}) {
  if (!capability || capability.mode === "none") return null

  if (capability.levels.length === 0) {
    if (capability.mode === "always") {
      return (
        <span className="text-xs text-muted-foreground" title="该模型固定思考">
          固定思考
        </span>
      )
    }
    const enabled = state?.enabled ?? false
    return (
      <button
        type="button"
        role="switch"
        aria-checked={enabled}
        aria-label="思考"
        title={enabled ? "关闭思考" : "开启思考"}
        onClick={() => onChange(!enabled, null)}
        className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground"
      >
        <span
          className={
            enabled
              ? "relative h-4 w-7 rounded-full bg-primary transition-colors"
              : "relative h-4 w-7 rounded-full bg-muted-foreground/30 transition-colors"
          }
        >
          <span
            className={
              enabled
                ? "absolute top-0.5 left-3.5 size-3 rounded-full bg-primary-foreground transition-all"
                : "absolute top-0.5 left-0.5 size-3 rounded-full bg-background transition-all"
            }
          />
        </span>
        思考
      </button>
    )
  }

  const levels = capability.levels
  const stops: Array<ThinkingLevel | null> =
    capability.mode === "switchable" ? [null, ...levels] : [...levels]
  const level = state?.level ?? capability.defaultLevel ?? levels[0]
  const selected = (() => {
    if (capability.mode === "switchable" && !state?.enabled) return 0
    const index = Math.max(0, levels.indexOf(level))
    return capability.mode === "switchable" ? index + 1 : index
  })()

  return (
    <ThinkingSlider
      key={`${capability.mode}:${levels.join(",")}:${selected}`}
      stops={stops}
      initial={selected}
      onCommit={(index) => {
        const next = stops[index]
        if (next === null) onChange(false, null)
        else onChange(true, next)
      }}
    />
  )
}

function ThinkingSlider({
  stops,
  initial,
  onCommit,
}: {
  stops: Array<ThinkingLevel | null>
  initial: number
  onCommit: (index: number) => void
}) {
  const [index, setIndex] = React.useState(initial)
  const committed = React.useRef(initial)

  const commit = (next: number) => {
    if (next === committed.current) return
    committed.current = next
    onCommit(next)
  }

  const stop = stops[index]
  /** 直接显示厂商参数里的原始档位名（off 之外不再翻译） */
  const label = stop === null ? "关" : stop
  const last = stops.length - 1
  const ratio = last === 0 ? 0 : index / last
  /** 轨道两端各缩进 5px，给 7px 滑块留出半个身位 */
  const at = (fraction: number) => `calc(5px + (100% - 10px) * ${fraction})`

  // 轨道上画出挡位点：挡位数一眼可见，关闭态用空心圈区分。
  // 交互仍交给原生 range（叠加透明输入层），保留拖动 / 键盘语义。
  return (
    <div className="flex items-center gap-2 text-xs text-muted-foreground">
      <span>思考</span>
      <span className="group relative h-4 w-[92px]">
        <input
          type="range"
          min={0}
          max={last}
          step={1}
          value={index}
          aria-label="思考强度"
          aria-valuetext={label}
          title={`思考：${label}`}
          onChange={(e) => setIndex(Number(e.target.value))}
          onPointerUp={(e) => commit(Number(e.currentTarget.value))}
          onKeyUp={(e) => commit(Number(e.currentTarget.value))}
          onBlur={(e) => commit(Number(e.currentTarget.value))}
          className="peer absolute inset-0 z-10 h-full w-full cursor-pointer opacity-0"
        />
        <span className="pointer-events-none absolute top-1/2 right-[5px] left-[5px] h-0.5 -translate-y-1/2 rounded-full bg-foreground/15" />
        <span
          className="pointer-events-none absolute top-1/2 left-[5px] h-0.5 -translate-y-1/2 rounded-full bg-foreground/70"
          style={{ width: `calc((100% - 10px) * ${ratio})` }}
        />
        {stops.map((_, i) => (
          <span
            key={i}
            className="pointer-events-none absolute top-1/2 size-[3px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-foreground/25"
            style={{ left: at(last === 0 ? 0 : i / last) }}
          />
        ))}
        <span
          className={cn(
            "pointer-events-none absolute top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full transition-shadow",
            "group-hover:ring-4 group-hover:ring-foreground/10 peer-focus-visible:ring-4 peer-focus-visible:ring-foreground/30",
            stop === null
              ? "size-[7px] border-[1.5px] border-foreground/45 bg-transparent"
              : "size-[7px] bg-primary"
          )}
          style={{ left: at(ratio) }}
        />
      </span>
      <span className="w-12 shrink-0 text-left text-foreground/80">
        {label}
      </span>
    </div>
  )
}
