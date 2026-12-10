import { cn } from "@/lib/utils"

/**
 * 侧栏导航按钮统一样式：shadcn ghost 变体 + 当前项高亮。
 * 菜单触发器打开弹层时 ghost 会给 aria-expanded 上色，当前项要压回去。
 */
export function navButtonClass(active: boolean): string {
  return cn(
    "w-full justify-start gap-2 px-3",
    active
      ? "bg-accent font-medium text-accent-foreground hover:bg-accent aria-expanded:bg-accent aria-expanded:text-accent-foreground"
      : "text-muted-foreground hover:bg-muted hover:text-foreground"
  )
}
