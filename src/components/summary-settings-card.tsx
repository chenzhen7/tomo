import * as React from "react"

import { SettingsRow, SettingsSection } from "@/components/settings-layout"
import { Slider } from "@/components/ui/slider"
import { backend, toastError } from "@/lib/backend"
import { sliderValue } from "@/lib/utils"
import type { SettingsView } from "@/lib/types"
import {
  DEFAULT_SUMMARY_KEEP_MESSAGES,
  DEFAULT_SUMMARY_TRIGGER_PERCENT,
  SUMMARY_KEEP_MESSAGES_MAX,
  SUMMARY_KEEP_MESSAGES_MIN,
  SUMMARY_TRIGGER_PERCENT_MAX,
  SUMMARY_TRIGGER_PERCENT_MIN,
} from "@/shared/chat"

/**
 * 设置页「会话摘要」卡：上下文估算占用达到阈值时后台摘要，
 * 最近 N 条消息永远保留原文。
 */
export function SummarySettingsCard({
  settings,
  onSettings,
}: {
  settings: SettingsView | null
  onSettings: (view: SettingsView) => void
}) {
  const [draftTrigger, setDraftTrigger] = React.useState<number | null>(null)
  const [draftKeep, setDraftKeep] = React.useState<number | null>(null)

  const setTrigger = (percent: number) =>
    void backend()
      .setSummaryTriggerPercent(percent)
      .then(onSettings)
      .catch(toastError("保存摘要触发阈值"))
      .finally(() => setDraftTrigger(null))

  const setKeep = (count: number) =>
    void backend()
      .setSummaryKeepMessages(count)
      .then(onSettings)
      .catch(toastError("保存摘要保留条数"))
      .finally(() => setDraftKeep(null))

  const trigger =
    draftTrigger ?? settings?.summaryTriggerPercent ?? DEFAULT_SUMMARY_TRIGGER_PERCENT
  const keep =
    draftKeep ?? settings?.summaryKeepMessages ?? DEFAULT_SUMMARY_KEEP_MESSAGES

  return (
    <SettingsSection
      title="会话摘要"
      description="上下文估算占用达到阈值时，在后台把「上次摘要之后、最近几条之外」的消息折叠进摘要。"
    >
      <SettingsRow
        title="触发阈值"
        description={`估算占用达到 ${trigger}% 时触发；只用于判断何时摘要，不限制实际发送。`}
      >
        <div className="flex w-full max-w-sm items-center gap-3">
          <Slider
            aria-label="摘要触发阈值"
            min={SUMMARY_TRIGGER_PERCENT_MIN}
            max={SUMMARY_TRIGGER_PERCENT_MAX}
            step={1}
            value={[trigger]}
            disabled={settings === null}
            onValueChange={(v) => setDraftTrigger(sliderValue(v))}
            onValueCommitted={(v) => setTrigger(sliderValue(v))}
          />
          <span className="w-10 shrink-0 text-right text-sm tabular-nums">
            {trigger}%
          </span>
        </div>
      </SettingsRow>

      <SettingsRow
        title="保留最近消息"
        description={`最近 ${keep} 条消息始终保留原文，不进入摘要。`}
      >
        <div className="flex w-full max-w-sm items-center gap-3">
          <Slider
            aria-label="摘要保留消息条数"
            min={SUMMARY_KEEP_MESSAGES_MIN}
            max={SUMMARY_KEEP_MESSAGES_MAX}
            step={1}
            value={[keep]}
            disabled={settings === null}
            onValueChange={(v) => setDraftKeep(sliderValue(v))}
            onValueCommitted={(v) => setKeep(sliderValue(v))}
          />
          <span className="w-10 shrink-0 text-right text-sm tabular-nums">
            {keep} 条
          </span>
        </div>
      </SettingsRow>
    </SettingsSection>
  )
}
