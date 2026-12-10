import { Menu } from "@base-ui/react/menu"
import {
  AiBrain01Icon,
  Layers01Icon,
  MoreHorizontalIcon,
  ScrollIcon,
  StickerIcon,
  Tick02Icon,
  UserIcon,
  VolumeHighIcon,
} from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"

const ITEM =
  "flex cursor-default items-center gap-2 rounded-xl px-2.5 py-2 outline-none select-none data-highlighted:bg-accent data-highlighted:text-accent-foreground [&_svg]:shrink-0"

const GROUP_LABEL =
  "px-2.5 pt-2 pb-1 text-[11px] font-medium tracking-wide text-muted-foreground select-none"

/**
 * 顶栏「更多」菜单：按作用域分组收纳低频入口。
 * 之前的同款文字按钮混在一起，用户无法从按钮本身判断操作影响的是
 * 这段对话还是整个角色。
 */
export function ChatMenu({
  hasSession,
  hasCharacter,
  inspectorOpen,
  onInspectorChange,
  onOpenSummary,
  onOpenMemory,
  onOpenStickers,
  onOpenPersona,
  onOpenVoice,
}: {
  hasSession: boolean
  hasCharacter: boolean
  inspectorOpen: boolean
  onInspectorChange: (open: boolean) => void
  onOpenSummary: () => void
  onOpenMemory: () => void
  onOpenStickers: () => void
  onOpenPersona: () => void
  onOpenVoice: () => void
}) {
  return (
    <Menu.Root>
      <Menu.Trigger
        aria-label="更多操作"
        title="更多操作"
        className="inline-flex size-8 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground data-popup-open:bg-muted data-popup-open:text-foreground"
      >
        <HugeiconsIcon icon={MoreHorizontalIcon} className="size-4" />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner
          side="bottom"
          align="end"
          sideOffset={8}
          className="isolate z-50"
        >
          <Menu.Popup className="min-w-52 origin-(--transform-origin) rounded-2xl bg-popover/95 p-1.5 text-sm text-popover-foreground shadow-lg ring-1 ring-foreground/5 backdrop-blur-xl outline-none duration-100 dark:ring-foreground/10 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95">
            {hasSession && (
              <Menu.Group>
                <Menu.GroupLabel className={GROUP_LABEL}>本会话</Menu.GroupLabel>
                <Menu.Item className={ITEM} onClick={onOpenSummary}>
                  <HugeiconsIcon icon={ScrollIcon} className="size-4" />
                  摘要
                </Menu.Item>
                <Menu.CheckboxItem
                  className={ITEM}
                  checked={inspectorOpen}
                  onCheckedChange={onInspectorChange}
                >
                  <HugeiconsIcon icon={Layers01Icon} className="size-4" />
                  生成检查器
                  <Menu.CheckboxItemIndicator className="ml-auto">
                    <HugeiconsIcon icon={Tick02Icon} className="size-3.5" />
                  </Menu.CheckboxItemIndicator>
                </Menu.CheckboxItem>
              </Menu.Group>
            )}
            {hasSession && hasCharacter && (
              <Menu.Separator className="-mx-1 my-1 h-px bg-border" />
            )}
            {hasCharacter && (
              <Menu.Group>
                <Menu.GroupLabel className={GROUP_LABEL}>角色</Menu.GroupLabel>
                <Menu.Item className={ITEM} onClick={onOpenMemory}>
                  <HugeiconsIcon icon={AiBrain01Icon} className="size-4" />
                  记忆
                </Menu.Item>
                <Menu.Item className={ITEM} onClick={onOpenStickers}>
                  <HugeiconsIcon icon={StickerIcon} className="size-4" />
                  表情包
                </Menu.Item>
                <Menu.Item className={ITEM} onClick={onOpenPersona}>
                  <HugeiconsIcon icon={UserIcon} className="size-4" />
                  人格
                </Menu.Item>
                <Menu.Item className={ITEM} onClick={onOpenVoice}>
                  <HugeiconsIcon icon={VolumeHighIcon} className="size-4" />
                  语音
                </Menu.Item>
              </Menu.Group>
            )}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  )
}
