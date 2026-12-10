/**
 * 拨号前置检查缺配置时的提醒：每项一行，点了直接去对应的设置。
 * 设置完回到聊天点「重新检查」，补全后立即开始拨号（用户最初的目的）。
 */

import {
  CpuIcon,
  Mic02Icon,
  VolumeHighIcon,
} from "@hugeicons/core-free-icons"
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react"

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { cn } from "@/lib/utils"
import type { CallMissing } from "@/shared/call"

const MISSING_INFO: Record<
  CallMissing,
  { label: string; reason: string; action: string; icon: IconSvgElement }
> = {
  model: {
    label: "语言模型",
    reason: "还没有可用的聊天模型",
    action: "去设置",
    icon: CpuIcon,
  },
  voice: {
    label: "角色语音",
    reason: "还没选音色，或语音模型缺少 Key",
    action: "选择音色",
    icon: VolumeHighIcon,
  },
  asr: {
    label: "语音识别",
    reason: "还没有默认识别服务",
    action: "去设置",
    icon: Mic02Icon,
  },
}

export function CallSetupDialog({
  open,
  missing,
  characterName,
  onDismiss,
  onJump,
}: {
  open: boolean
  missing: CallMissing[]
  characterName: string
  onDismiss: () => void
  onJump: (item: CallMissing) => void
}) {
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onDismiss()
      }}
    >
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>还差 {missing.length} 项就能通话</DialogTitle>
          <DialogDescription>
            给{characterName}打电话前，先完成下面的设置。点任意一项打开对应页面，设好后重新拨号。
          </DialogDescription>
        </DialogHeader>

        <ul className="flex flex-col">
          {missing.map((item, index) => {
            const info = MISSING_INFO[item]
            return (
              <li
                key={item}
                className={cn(
                  "flex items-center gap-3 py-3.5",
                  index > 0 && "border-t border-border",
                )}
              >
                <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-secondary text-secondary-foreground">
                  <HugeiconsIcon icon={info.icon} className="size-4" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium">{info.label}</span>
                  <span className="mt-0.5 block text-xs text-muted-foreground">
                    {info.reason}
                  </span>
                </span>
                <button
                  type="button"
                  className="shrink-0 cursor-pointer text-xs font-medium text-primary underline decoration-primary/40 underline-offset-4 transition-colors hover:decoration-primary"
                  onClick={() => onJump(item)}
                >
                  {info.action}
                </button>
              </li>
            )
          })}
        </ul>
      </DialogContent>
    </Dialog>
  )
}
