import { CN, JP, US } from "country-flag-icons/react/3x2"
import { Download04Icon, Loading03Icon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"

import { Button } from "@/components/ui/button"
import { langLabel } from "@/lib/market-display"

/** 常见语言的国旗组件（country-flag-icons，3:2 SVG）；未收敛的自由 lang 无旗仅文字 */
const LANG_FLAGS: Record<string, typeof CN> = { zh: CN, ja: JP, en: US }

/**
 * 语言国旗小图标：ring 描边防白底旗（如日）融进背景。
 * 尺寸走 inline style（SelectItem 等容器有 `[&_svg]:size-4` 覆盖规则，inline style 优先级最高，保证 3:2 不被压方）
 */
export function LangFlag({ lang }: { lang: string }) {
  const Flag = LANG_FLAGS[lang]
  if (!Flag) return null
  return (
    <Flag
      title={langLabel(lang)}
      className="rounded-[2px] ring-1 ring-black/10"
      style={{ width: "1.125rem", height: "0.75rem" }}
    />
  )
}

/**
 * 下载按钮：列表与详情共用。导入目标恒为侧边栏当前 Agent（用户实际在用的那个）。
 * 包不携带来源 Agent——抽象事件名跨 Agent 通用，任何包都能导入任何 Agent
 */
export function DownloadButton({
  downloading,
  busy,
  size,
  label,
  onDownload,
}: {
  downloading: boolean
  busy: boolean
  size?: "sm"
  label: string
  onDownload: () => void
}) {
  return (
    <Button size={size} disabled={busy} onClick={onDownload}>
      {downloading ? (
        <HugeiconsIcon icon={Loading03Icon} className="size-4 animate-spin" />
      ) : (
        <HugeiconsIcon icon={Download04Icon} className="size-4" />
      )}
      {label}
    </Button>
  )
}
