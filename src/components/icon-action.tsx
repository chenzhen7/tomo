import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react"

import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { cn } from "@/lib/utils"

/** 列表行尾的图标操作：悬停出提示；角色列表与模型列表共用同一套样式 */
export function IconAction({
  icon,
  label,
  onClick,
  className,
}: {
  icon: IconSvgElement
  label: string
  onClick: () => void
  className?: string
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            onClick={onClick}
            aria-label={label}
            className={cn(
              "rounded-lg p-2 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground",
              className,
            )}
          />
        }
      >
        <HugeiconsIcon icon={icon} className="size-4" />
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}
