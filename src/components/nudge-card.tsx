import { SettingsRow, SettingsSection } from "@/components/settings-layout"
import { Checkbox } from "@/components/ui/checkbox"
import { backend, toastError } from "@/lib/backend"
import type { SettingsView } from "@/lib/types"

/**
 * 设置页「搭话」卡：一段时间没联系后，角色主动发一条消息。
 * 关闭只影响后续调度，进行中的生成让它完成。
 */
export function NudgeCard({
  settings,
  onSettings,
}: {
  settings: SettingsView | null
  onSettings: (view: SettingsView) => void
}) {
  const setNudge = (enabled: boolean) =>
    void backend()
      .setNudgeEnabled(enabled)
      .then(onSettings)
      .catch(toastError("保存搭话设置"))

  return (
    <SettingsSection
      title="搭话"
    >
      <SettingsRow
        title="允许角色主动搭话"
        description="一段时间没联系后，角色会主动发来一条消息。"
      >
        <Checkbox
          checked={settings?.nudgeEnabled ?? true}
          disabled={settings === null}
          aria-label="允许角色主动搭话"
          onCheckedChange={(checked) => setNudge(checked === true)}
        />
      </SettingsRow>
    </SettingsSection>
  )
}
