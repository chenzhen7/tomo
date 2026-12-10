import { SettingsRow, SettingsSection } from "@/components/settings-layout"
import { Checkbox } from "@/components/ui/checkbox"
import { backend, toastError } from "@/lib/backend"
import type { SettingsView } from "@/lib/types"

/**
 * 设置页「多气泡回复」卡：AI 把一段回复按句子拆成多条气泡。
 * 关闭只影响新生成；历史消息按已存的段显示，不会被改写。
 */
export function MultiBubbleCard({
  settings,
  onSettings,
}: {
  settings: SettingsView | null
  onSettings: (view: SettingsView) => void
}) {
  const setMultiBubble = (enabled: boolean) =>
    void backend()
      .setMultiBubble(enabled)
      .then(onSettings)
      .catch(toastError("保存多气泡设置"))

  return (
    <SettingsSection
      title="多气泡回复"
      description=""
    >
      <SettingsRow
        title="启用多气泡"
        description="像聊天软件一样，模仿正常人类习惯发消息的方式，把一段回复拆成多条短气泡"
      >
        <Checkbox
          checked={settings?.multiBubble ?? true}
          disabled={settings === null}
          aria-label="启用多气泡"
          onCheckedChange={(checked) => setMultiBubble(checked === true)}
        />
      </SettingsRow>
    </SettingsSection>
  )
}
