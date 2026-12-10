import { SettingsRow, SettingsSection } from "@/components/settings-layout"
import { Checkbox } from "@/components/ui/checkbox"
import { backend, toastError } from "@/lib/backend"
import type { SettingsView } from "@/lib/types"

/**
 * 设置页「工作感知」卡：聊天 Prompt 里要不要带上当前工作快照。
 *
 * 关闭（默认）= 整段不注入（槽位 5 消失）；工作快照仍会在内存里更新，打开即刻恢复。
 */
export function WorkContextCard({
  settings,
  onSettings,
}: {
  settings: SettingsView | null
  onSettings: (view: SettingsView) => void
}) {
  const setWorkSnapshot = (enabled: boolean) =>
    void backend()
      .setWorkSnapshot(enabled)
      .then(onSettings)
      .catch(toastError("保存工作感知设置"))

  return (
    <SettingsSection
      title="工作感知"
    >
      <SettingsRow
        title="注入当前工作快照"
        description="默认关闭。开启后聊天 Prompt 会带上近期工作背景（项目、文件、工具类别、失败次数、会话时长）"
      >
        <Checkbox
          checked={settings?.workSnapshot ?? false}
          disabled={settings === null}
          aria-label="注入当前工作快照"
          onCheckedChange={(checked) => setWorkSnapshot(checked === true)}
        />
      </SettingsRow>
    </SettingsSection>
  )
}
