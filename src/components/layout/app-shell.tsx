import * as React from "react"

import { Menu as MenuPrimitive } from "@base-ui/react/menu"

import {
  Activity01Icon,
  ChartHistogramIcon,
  Chat01Icon,
  ComputerIcon,
  MagicWand01Icon,
  Moon02Icon,
  PackageIcon,
  Settings01Icon,
  Sun01Icon,
  UserIcon,
  VolumeHighIcon,
} from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"

import { AgentLogo } from "@/components/agent-logo"
import { useTheme } from "@/components/theme-provider"
import { Button } from "@/components/ui/button"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Separator } from "@/components/ui/separator"
import logoUrl from "@/assets/logo.png"
import { backend, toastError } from "@/lib/backend"
import { navButtonClass } from "@/lib/nav-button"
import { AGENT_IDS, AGENT_META, type AgentId } from "@/lib/types"
import { useCurrentAgent, useTomoStore } from "@/lib/tomo-store"
import { cn } from "@/lib/utils"

export type PageKey =
  | "status"
  | "character-detail"
  | "characters"
  | "market"
  | "maker"
  | "stats"
  | "settings"

/** 主导航：日常功能页（角色详情页是角色管理页的钻取目标，不在侧边栏） */
const NAV_ITEMS: {
  key: PageKey
  label: string
  icon: typeof VolumeHighIcon
}[] = [
  { key: "characters", label: "角色管理", icon: UserIcon },
  { key: "market", label: "角色库", icon: PackageIcon },
]

/** 统计排在聊天下方：聊天是独立窗口入口，不占 PageKey，单独渲染在两段之间 */
const STATS_NAV_ITEM: {
  key: PageKey
  label: string
  icon: typeof VolumeHighIcon
} = { key: "stats", label: "统计", icon: ChartHistogramIcon }

/** 底部独立入口；运行状态、应用设置与主题收进设置弹出菜单 */
const BOTTOM_NAV_ITEMS: {
  key: PageKey
  label: string
  icon: typeof VolumeHighIcon
}[] = [{ key: "maker", label: "制作宠物", icon: MagicWand01Icon }]

/** 全局标题栏文案；角色详情页自带顶部行，设置是整窗视图不进外壳，其余页面内容自足，均不在此列 */
const PAGE_TITLES: Partial<Record<PageKey, string>> = {
  status: "运行状态",
}

/** 全局 Agent 切换器：决定 tomo 服务哪个 Agent（事件门控 + 各页面正在配置哪个 Agent） */
function AgentSwitcher() {
  const currentAgent = useCurrentAgent()
  const setCurrentAgent = useTomoStore((s) => s.setCurrentAgent)

  return (
    <div className="px-2 pb-3">
      <Select
        value={currentAgent}
        onValueChange={(v) =>
          void setCurrentAgent(v as AgentId).catch(toastError("切换 Agent"))
        }
      >
        <SelectTrigger className="w-full" aria-label="当前配置的 Agent">
          {/* Select.Value 默认渲染原始 value（"claude-code"），需显式映射为展示文案 */}
          <SelectValue>
            {(value) => (
              <>
                <AgentLogo agent={value as AgentId} />
                {AGENT_META[value as AgentId].label}
              </>
            )}
          </SelectValue>
        </SelectTrigger>
        {/* alignItemWithTrigger 会让弹层把「选中项」对齐到触发器上（视觉上向上/环绕展开）；关掉后固定从触发器下缘向下展开。
            19 家排成两列网格，否则单列会比侧边栏还长 */}
        <SelectContent
          alignItemWithTrigger={false}
          align="start"
          className="w-[19rem]"
          listClassName="grid grid-cols-2 gap-1 p-1.5"
        >
          {AGENT_IDS.map((id) => (
            <SelectItem key={id} value={id} className="py-1.5 pr-6 pl-2">
              <AgentLogo agent={id} />
              {AGENT_META[id].label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}

const SETTINGS_MENU_ITEM_CLASS =
  "flex cursor-default items-center gap-2 rounded-lg px-2.5 py-2 text-sm outline-none select-none data-highlighted:bg-accent data-highlighted:text-accent-foreground"

function ThemeMenuItem() {
  const { theme, setTheme } = useTheme()
  const next =
    theme === "dark" ? "light" : theme === "light" ? "system" : "dark"
  const label =
    theme === "dark" ? "暗色" : theme === "light" ? "亮色" : "跟随系统"
  const icon =
    theme === "dark" ? Moon02Icon : theme === "light" ? Sun01Icon : ComputerIcon
  return (
    <MenuPrimitive.Item
      closeOnClick={false}
      onClick={() => setTheme(next)}
      className={SETTINGS_MENU_ITEM_CLASS}
    >
      <HugeiconsIcon icon={icon} className="size-4" />
      <span>主题：{label}</span>
    </MenuPrimitive.Item>
  )
}

function SettingsMenu({
  page,
  onNavigate,
}: {
  page: PageKey
  onNavigate: (page: PageKey) => void
}) {
  const active = page === "status" || page === "settings"
  return (
    <MenuPrimitive.Root>
      <MenuPrimitive.Trigger
        render={
          <Button variant="ghost" className={navButtonClass(active)}>
            <HugeiconsIcon icon={Settings01Icon} className="size-4" />
            设置
          </Button>
        }
      />
      <MenuPrimitive.Portal>
        <MenuPrimitive.Positioner
          side="top"
          align="start"
          sideOffset={8}
          className="isolate z-50"
        >
          <MenuPrimitive.Popup
            aria-label="设置菜单"
            className="min-w-44 origin-(--transform-origin) rounded-xl bg-popover p-1 text-sm text-popover-foreground shadow-lg ring-1 ring-foreground/5 duration-100 outline-none dark:ring-foreground/10 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95"
          >
            <MenuPrimitive.Item
              aria-current={page === "status" ? "page" : undefined}
              onClick={() => onNavigate("status")}
              className={cn(
                SETTINGS_MENU_ITEM_CLASS,
                page === "status" &&
                  "bg-accent font-medium text-accent-foreground"
              )}
            >
              <HugeiconsIcon icon={Activity01Icon} className="size-4" />
              运行状态
            </MenuPrimitive.Item>
            <MenuPrimitive.Item
              aria-current={page === "settings" ? "page" : undefined}
              onClick={() => onNavigate("settings")}
              className={cn(
                SETTINGS_MENU_ITEM_CLASS,
                page === "settings" &&
                  "bg-accent font-medium text-accent-foreground"
              )}
            >
              <HugeiconsIcon icon={Settings01Icon} className="size-4" />
              应用设置
            </MenuPrimitive.Item>
            <ThemeMenuItem />
          </MenuPrimitive.Popup>
        </MenuPrimitive.Positioner>
      </MenuPrimitive.Portal>
    </MenuPrimitive.Root>
  )
}

export function AppShell({
  page,
  onNavigate,
  children,
}: {
  page: PageKey
  onNavigate: (page: PageKey) => void
  children: React.ReactNode
}) {
  // 聊天是独立窗口，不占 PageKey：只把窗口叫出来，不改激活角色
  const openChat = () =>
    void backend().openChatWindow().catch(toastError("打开聊天"))

  const renderNavButton = (item: {
    key: PageKey
    label: string
    icon: typeof VolumeHighIcon
  }) => (
    <Button
      key={item.key}
      variant="ghost"
      aria-current={page === item.key ? "page" : undefined}
      onClick={() => onNavigate(item.key)}
      className={navButtonClass(page === item.key)}
    >
      <HugeiconsIcon icon={item.icon} className="size-4" />
      {item.label}
    </Button>
  )

  return (
    <div className="flex h-full bg-background text-foreground">
      <aside className="flex w-48 shrink-0 flex-col border-r border-border">
        <div className="px-4 pt-5 pb-4">
          <div className="flex items-center gap-2">
            <img
              src={logoUrl}
              alt="tomo logo"
              className="size-9 rounded-lg object-cover"
            />
            <div className="text-lg font-semibold tracking-wide">Tomo</div>
          </div>
        </div>
        <AgentSwitcher />
        <nav className="flex flex-col gap-1 px-2">
          {NAV_ITEMS.map(renderNavButton)}
          <Button
            variant="ghost"
            onClick={openChat}
            className={navButtonClass(false)}
          >
            <HugeiconsIcon icon={Chat01Icon} className="size-4" />
            聊天
          </Button>
          {renderNavButton(STATS_NAV_ITEM)}
        </nav>
        <div className="mt-auto flex flex-col gap-1 px-2 pb-3">
          <Separator className="mb-2" />
          {BOTTOM_NAV_ITEMS.map(renderNavButton)}
          <SettingsMenu page={page} onNavigate={onNavigate} />
        </div>
      </aside>
      <main className="flex min-w-0 flex-1 flex-col">
        {/* 仅 PAGE_TITLES 中列出的页面渲染全局标题栏；角色详情页自带顶部行（返回 + 角色名 + 操作），两栏同为 h-14 */}
        {page !== "character-detail" && PAGE_TITLES[page] && (
          <header className="flex h-14 items-center border-b border-border px-6">
            <h1 className="text-base font-semibold">{PAGE_TITLES[page]}</h1>
          </header>
        )}
        <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
      </main>
    </div>
  )
}
