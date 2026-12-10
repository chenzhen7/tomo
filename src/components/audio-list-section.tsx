import * as React from "react"

import { Add01Icon, Delete02Icon, PlayIcon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"

import { Button } from "@/components/ui/button"
import { Separator } from "@/components/ui/separator"
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { bindingDuration, formatDuration } from "@/lib/duration"
import type { AudioBinding } from "@/lib/types"

/**
 * 音频列表区块：角色详情页「事件与音频」栏的受控组件。
 * bindings 由父页面过滤好传入；增删改/试听结果由父页面用返回切片更新本地状态。
 */
export function AudioListSection({
  bindings,
  durations,
  addDisabled = false,
  onAdd,
  onRemove,
  onUpdateLabel,
  onPreview,
}: {
  bindings: AudioBinding[]
  durations: Record<number, number>
  /** 当前 Agent 够不到该事件：禁止新增绑定（已有绑定仍可试听/改台词/删除） */
  addDisabled?: boolean
  /** 主进程弹原生文件对话框选择音频，返回新增绑定 */
  onAdd: () => void
  onRemove: (bindingId: number) => void
  onUpdateLabel: (bindingId: number, label: string) => void
  onPreview: (bindingId: number) => void
}) {
  return (
    <div className="flex flex-col gap-2">
      {bindings.length === 0 ? (
        <p className="py-2 text-sm text-muted-foreground">
          还没有音频。添加后，该事件触发时会随机播放其中一条。
        </p>
      ) : (
        <ul className="flex flex-col">
          {bindings.map((b, i) => (
            <li key={b.id}>
              {i > 0 && <Separator />}
              <AudioRow
                binding={b}
                durationSec={bindingDuration(b, durations)}
                onPreview={() => onPreview(b.id)}
                onRemove={() => onRemove(b.id)}
                onUpdateLabel={(label) => onUpdateLabel(b.id, label)}
              />
            </li>
          ))}
        </ul>
      )}
      <div>
        <Button variant="outline" size="sm" onClick={onAdd} disabled={addDisabled}>
          <HugeiconsIcon icon={Add01Icon} />
          添加音频
        </Button>
      </div>
    </div>
  )
}

function AudioRow({
  binding,
  durationSec,
  onPreview,
  onRemove,
  onUpdateLabel,
}: {
  binding: AudioBinding
  durationSec: number
  onPreview: () => void
  onRemove: () => void
  onUpdateLabel: (label: string) => void
}) {
  // 行内编辑台词：点击名称进入编辑；editing === null 表示非编辑态
  const [editing, setEditing] = React.useState<string | null>(null)

  /** 提交编辑；空台词或未变化直接退出（与角色重命名同一约定），不调后端 */
  const commit = () => {
    const label = editing?.trim()
    setEditing(null)
    if (!label || label === binding.label) return
    onUpdateLabel(label)
  }

  return (
    <div className="flex items-center gap-2 py-1.5">
      {editing === null ? (
        // 局部 Provider 延迟 1.5s 弹出：名称区是编辑入口，tooltip（path）只是次要信息，避免悬停即挡视线
        <TooltipProvider delay={1500}>
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  title="点击编辑台词"
                  onClick={() => setEditing(binding.label)}
                  className="min-w-0 flex-1 cursor-default truncate rounded-md px-1 text-left text-sm transition-colors hover:bg-muted"
                />
              }
            >
              {binding.missing && (
                <span className="mr-1 inline-flex h-1.5 w-1.5 rounded-full bg-destructive align-middle" />
              )}
              <span
                className={binding.missing ? "text-destructive" : undefined}
              >
                {binding.label}
              </span>
            </TooltipTrigger>
            <TooltipContent>
              <span>{binding.path}</span>
              {binding.missing && (
                <span className="block text-destructive">文件缺失</span>
              )}
            </TooltipContent>
          </Tooltip>
        </TooltipProvider>
      ) : (
        <input
          // 仅编辑期挂载，挂载即聚焦并全选
          ref={(el) => el?.select()}
          value={editing}
          maxLength={100}
          onChange={(e) => setEditing(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") commit()
            if (e.key === "Escape") setEditing(null)
          }}
          className="min-w-0 flex-1 rounded-md border border-border bg-background px-1 text-sm outline-none focus:border-foreground/40"
        />
      )}
      <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
        {formatDuration(durationSec)}
      </span>
      <Button variant="ghost" size="icon-xs" onClick={onPreview}>
        <HugeiconsIcon icon={PlayIcon} />
        <span className="sr-only">试听</span>
      </Button>
      <Button variant="ghost" size="icon-xs" onClick={onRemove}>
        <HugeiconsIcon icon={Delete02Icon} />
        <span className="sr-only">删除</span>
      </Button>
    </div>
  )
}
