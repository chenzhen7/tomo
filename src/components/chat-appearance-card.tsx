import { SettingsRow, SettingsSection } from "@/components/settings-layout"
import { Checkbox } from "@/components/ui/checkbox"
import { backend, toastError } from "@/lib/backend"
import type { SettingsView } from "@/lib/types"

/**
 * 聊天设置「外观」：主色调是否从角色形象里取。
 * 关闭 = 整个聊天页回到改动前的黑白配色（头像、空状态插画、背景纹理一并收起）。
 */
export function ChatAppearanceCard({
  settings,
  onSettings,
}: {
  settings: SettingsView | null
  onSettings: (view: SettingsView) => void
}) {
  const setCharacterTheme = (enabled: boolean) =>
    void backend()
      .setCharacterTheme(enabled)
      .then(onSettings)
      .catch(toastError("保存外观设置"))

  return (
    <SettingsSection title="外观">
      <SettingsRow
        title="跟随角色主题色"
        description="聊天页的主色调从当前角色的宠物形象里取色；关闭后回到原本的黑白配色。"
      >
        <Checkbox
          checked={settings?.characterTheme ?? true}
          disabled={settings === null}
          aria-label="跟随角色主题色"
          onCheckedChange={(checked) => setCharacterTheme(checked === true)}
        />
      </SettingsRow>
    </SettingsSection>
  )
}
