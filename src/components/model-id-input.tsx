import * as React from "react"

import { Autocomplete } from "@base-ui/react/autocomplete"
import { ArrowDown01Icon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"

import { inputClassName } from "@/components/ui/input"
import { cn } from "@/lib/utils"

/** 目录候选：`value` 是写进配置的模型 ID，`label` 只负责更好读 */
export interface ModelIdOption {
  value: string
  label?: string
}

interface ModelIdInputProps {
  id: string
  value: string
  options: readonly ModelIdOption[]
  placeholder?: string
  onChange: (value: string) => void
}

/**
 * 模型 ID 输入：既能自由填写目录外的型号，也能从目录候选项里挑。
 * 原生 `<datalist>` 的弹层由浏览器绘制，跟主题和圆角完全脱节，所以这里自绘。
 */
export function ModelIdInput({
  id,
  value,
  options,
  placeholder,
  onChange,
}: ModelIdInputProps) {
  // null = 不过滤（刚打开列表时）。输入框里本来就有一个完整模型 ID，若拿它当过滤词，
  // 包含关系只会匹配到它自己，等于看不到其他候选；所以只有用户真的输入时才过滤。
  const [query, setQuery] = React.useState<string | null>(null)

  const items = React.useMemo(() => {
    const q = query?.trim().toLowerCase() ?? ""
    if (q === "") return options
    return options.filter(
      (option) =>
        option.value.toLowerCase().includes(q) ||
        (option.label?.toLowerCase().includes(q) ?? false),
    )
  }, [options, query])

  return (
    <Autocomplete.Root
      items={options}
      filteredItems={items}
      value={value}
      onValueChange={(next) => {
        setQuery(next)
        onChange(next)
      }}
      onOpenChange={(open, details) => {
        // 因输入而打开的（input-change）保留刚输入的过滤词；点输入框/箭头、
        // 按方向键打开时先给完整目录。
        if (open && details.reason !== "input-change") setQuery(null)
      }}
      openOnInputClick
      itemToStringValue={(option) => option.value}
    >
      <div className="relative">
        <Autocomplete.Input
          id={id}
          placeholder={placeholder}
          autoComplete="off"
          spellCheck={false}
          className={cn(inputClassName, "pr-9")}
        />
        <Autocomplete.Trigger
          aria-label="展开型号列表"
          className="absolute inset-y-0 right-0 flex w-9 items-center justify-center rounded-r-3xl text-muted-foreground transition-colors hover:text-foreground"
        >
          <HugeiconsIcon
            icon={ArrowDown01Icon}
            strokeWidth={2}
            className="size-4"
          />
        </Autocomplete.Trigger>
      </div>

      <Autocomplete.Portal>
        <Autocomplete.Positioner
          sideOffset={4}
          align="start"
          className="isolate z-50"
        >
          <Autocomplete.Popup className="w-(--anchor-width) max-w-(--available-width) min-w-(--anchor-width) origin-(--transform-origin) overflow-hidden rounded-3xl bg-popover/80 text-popover-foreground shadow-lg ring-1 ring-foreground/5 backdrop-blur-2xl backdrop-saturate-150 duration-100 data-[side=bottom]:slide-in-from-top-2 data-[side=top]:slide-in-from-bottom-2 dark:ring-foreground/10 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95">
            <Autocomplete.Empty>
              <div className="px-3 py-2.5 text-xs text-muted-foreground">
                目录里没有匹配的型号，可直接使用输入值
              </div>
            </Autocomplete.Empty>
            <Autocomplete.List className="max-h-[min(16rem,var(--available-height))] overflow-y-auto overscroll-contain py-1.5 outline-none data-empty:p-0">
              {(option: ModelIdOption) => (
                <Autocomplete.Item
                  key={option.value}
                  value={option}
                  className="flex cursor-default items-center gap-2.5 rounded-2xl px-3 py-2 text-sm outline-hidden select-none data-highlighted:bg-foreground/10"
                >
                  <span className="min-w-0 flex-1 truncate">
                    {option.label ?? option.value}
                  </span>
                  {option.label !== undefined && (
                    <span className="shrink-0 font-mono text-xs text-muted-foreground">
                      {option.value}
                    </span>
                  )}
                </Autocomplete.Item>
              )}
            </Autocomplete.List>
          </Autocomplete.Popup>
        </Autocomplete.Positioner>
      </Autocomplete.Portal>
    </Autocomplete.Root>
  )
}
