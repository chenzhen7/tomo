import * as React from "react"

import {
  Alert02Icon,
  Notification03Icon,
  SparklesIcon,
  UserIcon,
  VolumeHighIcon,
} from "@hugeicons/core-free-icons"
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react"

import { SettingsRow } from "@/components/settings-layout"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { backend, toastError } from "@/lib/backend"
import { cn } from "@/lib/utils"
import {
  AGENT_META,
  EVENT_AI_MISSING_LABEL,
  VOICE_EVENTS,
  eventMeta,
  missingVoiceEvents,
  type AgentId,
  type AudioBinding,
  type BindingsView,
  type EventAiMissing,
  type EventAiSettingsView,
  type SettingsSectionKey,
} from "@/lib/types"

const MISSING_HINT: Record<EventAiMissing, string> = {
  tts: "音色所在的服务还没有保存 API Key。",
  voice: "还没有为这个角色选择音色。",
  model: "还没有可用的聊天模型，事件语音需要它来生成台词。",
}

const MISSING_ACTION: Record<EventAiMissing, string> = {
  tts: "去设置",
  voice: "去配置音色",
  model: "去配置模型",
}

/**
 * 「事件与音频」栏的播报方式与覆盖概览卡：**固定音频 / AI 模式** 二选一。
 *
 * AI 模式下固定音频退出运行路径（事件绑定列表随之收起，见 CharacterDetailPage）。
 * 缺配置时不允许切换——点 AI 模式只弹说明窗，避免出现「已开启但运行期不出声」的坏状态。
 */
export function EventVoiceMode({
  characterId,
  characterName,
  agent,
  bindings,
  eventAi,
  onChange,
  onOpenSettings,
  onOpenVoiceTab,
}: {
  characterId: number
  characterName: string
  agent: AgentId
  bindings: AudioBinding[]
  eventAi: EventAiSettingsView
  /** 模式切换后返回最新详情视图（整个页面共用一份数据） */
  onChange: (view: BindingsView) => void
  /** 缺 TTS Key / 模型时跳到设置页对应分区 */
  onOpenSettings: (section: SettingsSectionKey) => void
  /** 缺音色时直接切到当前详情页的语音栏 */
  onOpenVoiceTab?: () => void
}) {
  const { enabled, missing, voiceLabel, modelLabel } = eventAi
  const [busy, setBusy] = React.useState(false)
  const [dialogOpen, setDialogOpen] = React.useState(false)
  // 配置被事后删掉：开关仍开着，但运行期解析失败不会出声
  const broken = enabled && missing.length > 0
  const summary = [voiceLabel, modelLabel].filter(Boolean).join(" · ")
  const boundEvents =
    VOICE_EVENTS.length - missingVoiceEvents(bindings.map((b) => b.event)).length
  const missingFiles = bindings.filter((b) => b.missing).length

  // 配置可能在别的窗口被补齐：缺失项归零时收起弹窗（render 期同步，不用 effect）
  const missingKey = missing.join("|")
  const [prevMissingKey, setPrevMissingKey] = React.useState(missingKey)
  if (prevMissingKey !== missingKey) {
    setPrevMissingKey(missingKey)
    if (missing.length === 0) setDialogOpen(false)
  }

  const write = (next: boolean) => {
    setBusy(true)
    void backend()
      .setCharacterEventAi(characterId, next)
      .then(onChange)
      .catch(toastError(next ? "开启 AI 模式" : "切回固定音频"))
      .finally(() => setBusy(false))
  }

  const chooseFixed = () => {
    if (busy || !enabled) return
    write(false)
  }

  const chooseAi = () => {
    if (busy) return
    // 缺配置不切换：把「缺什么 + AI 模式怎么工作」一次说清
    if (missing.length > 0) {
      setDialogOpen(true)
      return
    }
    if (!enabled) write(true)
  }

  const jumpTo = (item: EventAiMissing) => {
    setDialogOpen(false)
    if (item === "voice") {
      if (onOpenVoiceTab) {
        onOpenVoiceTab()
        return
      }
      void backend()
        .openChatVoiceSettings(characterId)
        .catch(toastError("打开语音设置"))
      return
    }
    onOpenSettings(item === "tts" ? "tts" : "chat")
  }

  return (
    <section className="rounded-2xl border border-border bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold">播报方式</h2>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {enabled
              ? "事件触发时由语言模型按角色人格现写通知台词，并用聊天音色播报"
              : "事件触发时从对应事件绑定的本地音频中随机播放一条"}
          </p>
        </div>
        <div
          role="group"
          aria-label="播报方式"
          className="inline-flex shrink-0 items-center rounded-full border border-border bg-muted p-0.5"
        >
          <SegmentButton active={!enabled} disabled={busy} onClick={chooseFixed}>
            固定音频
          </SegmentButton>
          <SegmentButton active={enabled} disabled={busy} onClick={chooseAi}>
            AI 模式
          </SegmentButton>
        </div>
      </div>

      {enabled ? (
        <div className="mt-3.5 border-t border-border/70 pt-3">
          {broken ? (
            <div className="flex items-center gap-2 rounded-xl border border-destructive/30 bg-destructive/5 px-3 py-2">
              <HugeiconsIcon
                icon={Alert02Icon}
                className="size-3.5 shrink-0 text-destructive"
              />
              <span className="min-w-0 flex-1 text-xs text-muted-foreground">
                配置不完整，AI 模式当前不会出声。
              </span>
              <Button
                size="xs"
                variant="outline"
                onClick={() => setDialogOpen(true)}
              >
                去补全
              </Button>
            </div>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
              <span className="flex items-center gap-1.5">
                <span className="size-1.5 rounded-full bg-[var(--stat-green)]" />
                AI 事件播报已就绪
              </span>
              {summary && (
                <span className="truncate font-medium text-foreground/85">
                  {summary}
                </span>
              )}
            </div>
          )}
        </div>
      ) : (
        <div className="mt-3.5 border-t border-border/70 pt-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2">
              <span className="font-medium tabular-nums">
                已覆盖 {boundEvents} / {VOICE_EVENTS.length} 个事件
              </span>
              <span className="text-muted-foreground tabular-nums">
                共 {bindings.length} 条音频
              </span>
              {missingFiles > 0 && (
                <span className="rounded-full bg-destructive/10 px-2 py-0.5 text-[11px] font-medium text-destructive tabular-nums">
                  {missingFiles} 条源文件缺失
                </span>
              )}
            </div>
            <span className="text-[11px] text-muted-foreground">
              当前按 {AGENT_META[agent].label} 显示事件可达性
            </span>
          </div>
          <div
            className="mt-2.5 flex gap-1.5"
            aria-label={`事件音频覆盖度 ${boundEvents} / ${VOICE_EVENTS.length}`}
          >
            {VOICE_EVENTS.map((event) => {
              const items = bindings.filter((b) => b.event === event)
              const hasMissing = items.some((b) => b.missing)
              const bound = items.length > 0
              const meta = eventMeta(event)
              return (
                <span
                  key={event}
                  title={`${meta.label}：${bound ? `${items.length} 条音频` : "未配置"}${hasMissing ? "（含缺失文件）" : ""}`}
                  className={cn(
                    "h-1.5 flex-1 rounded-full transition-colors",
                    hasMissing
                      ? "bg-destructive"
                      : bound
                        ? "bg-[var(--stat-green)]"
                        : "bg-muted",
                  )}
                />
              )
            })}
          </div>
        </div>
      )}

      <MissingConfigDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        characterName={characterName}
        missing={missing}
        voiceLabel={voiceLabel}
        onJump={jumpTo}
      />
    </section>
  )
}

function SegmentButton({
  active,
  disabled,
  onClick,
  children,
}: {
  active: boolean
  disabled: boolean
  onClick: () => void
  children: React.ReactNode
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "h-7 rounded-full px-3 text-xs transition-colors outline-none focus-visible:ring-3 focus-visible:ring-ring/30 disabled:opacity-50",
        active
          ? "bg-background font-medium text-foreground shadow-sm"
          : "text-muted-foreground hover:text-foreground",
      )}
    >
      {children}
    </button>
  )
}

const CONCEPT_STEPS: {
  icon: IconSvgElement
  title: string
  detail: string
}[] = [
  { icon: Notification03Icon, title: "事件到达", detail: "回复完成" },
  { icon: UserIcon, title: "读取人格", detail: "角色设定" },
  { icon: SparklesIcon, title: "AI 生成通知内容", detail: "结合上下文" },
  { icon: VolumeHighIcon, title: "角色声音读出", detail: "聊天音色" },
]

/**
 * AI 模式的概念动效：事件 → 人格 → 台词 → 声音，循环高亮。
 * 开启后常驻在「事件与音频」页；缺配置弹窗里也用它解释这套链路。
 */
export function AiModeConcept({
  characterName,
  voiceLabel,
}: {
  characterName: string
  voiceLabel: string | null
}) {
  const reduced = usePrefersReducedMotion()
  const [active, setActive] = React.useState(0)
  const [pageHidden, setPageHidden] = React.useState(
    () => typeof document !== "undefined" && document.hidden,
  )
  const step = reduced ? CONCEPT_STEPS.length - 1 : active

  React.useEffect(() => {
    const onVisibilityChange = () => setPageHidden(document.hidden)
    document.addEventListener("visibilitychange", onVisibilityChange)
    return () =>
      document.removeEventListener("visibilitychange", onVisibilityChange)
  }, [])

  React.useEffect(() => {
    if (reduced || pageHidden) return
    const timer = window.setInterval(
      () => setActive((current) => (current + 1) % CONCEPT_STEPS.length),
      1600,
    )
    return () => window.clearInterval(timer)
  }, [reduced, pageHidden])

  // 四个等宽步骤的图标中心在 12.5% / 37.5% / 62.5% / 87.5%，连线只画中间 75%
  const progress = (step / (CONCEPT_STEPS.length - 1)) * 75

  return (
    <div className="relative overflow-hidden rounded-2xl border border-border bg-muted/40 p-4">
      <span
        aria-hidden
        className="pointer-events-none absolute -top-16 left-1/3 size-40 rounded-full bg-foreground/5 blur-2xl"
      />
      <div className="relative">
        <div className="relative flex items-start">
          <span className="absolute top-[18px] right-[12.5%] left-[12.5%] h-px bg-border" />
          <span
            className="absolute top-[18px] left-[12.5%] h-px transition-[width] duration-500 ease-out"
            style={{
              width: `${progress}%`,
              background: "linear-gradient(90deg, var(--border), var(--foreground))",
            }}
          />
          {!reduced && (
            <span
              aria-hidden
              className="absolute top-[15px] z-20 size-1.5 -translate-x-1/2 rounded-full bg-foreground shadow-[0_0_8px_1px_var(--muted-foreground)] transition-[left] duration-500 ease-out"
              style={{ left: `${12.5 + progress}%` }}
            />
          )}
          {CONCEPT_STEPS.map((item, index) => {
            const detail =
              index === 1
                ? characterName
                : index === 3
                  ? (voiceLabel ?? "角色音色")
                  : item.detail
            return (
              <div
                key={item.title}
                className={cn(
                  "relative z-10 flex flex-1 flex-col items-center gap-1.5 text-center transition-opacity duration-300",
                  index === step ? "opacity-100" : "opacity-45",
                )}
              >
                <span
                  className={cn(
                    "flex size-9 items-center justify-center rounded-full border transition-all duration-300",
                    index === step
                      ? "scale-110 border-foreground/25 bg-background text-foreground shadow-sm ring-4 ring-foreground/5"
                      : "border-border bg-muted text-muted-foreground",
                  )}
                >
                  <HugeiconsIcon icon={item.icon} className="size-4" />
                </span>
                <span className="text-xs font-medium">{item.title}</span>
                <span className="max-w-full truncate text-[10px] text-muted-foreground">
                  {detail}
                </span>
              </div>
            )
          })}
        </div>

        <div className="mt-4 flex items-center gap-3 rounded-xl border border-border bg-background/80 px-3 py-2.5">
          <span className="min-w-0 flex-1 text-sm">
            「这一轮辛苦啦，主人。要不要先歇一会儿？」
          </span>
          <Waveform active={step === 3} />
        </div>
      </div>
    </div>
  )
}

function Waveform({ active }: { active: boolean }) {
  const bars = [10, 18, 26, 16, 8]
  return (
    <span aria-hidden className="flex h-8 shrink-0 items-center gap-0.5">
      {bars.map((height, index) => (
        <span
          key={height}
          className={cn(
            "w-[3px] origin-center animate-[ai-voice_0.9s_ease-in-out_infinite] rounded-full bg-foreground/50 motion-reduce:animate-none",
            active ? "opacity-90" : "opacity-30",
          )}
          style={{ height, animationDelay: `${index * 90}ms` }}
        />
      ))}
    </span>
  )
}

function MissingConfigDialog({
  open,
  onOpenChange,
  characterName,
  missing,
  voiceLabel,
  onJump,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  characterName: string
  missing: EventAiSettingsView["missing"]
  voiceLabel: string | null
  onJump: (item: EventAiMissing) => void
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[calc(100%-2rem)] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>AI 模式还不能开启</DialogTitle>
          <DialogDescription>
            补齐下面的配置后，事件到达时 LLM 会按角色人格生成通知内容，再用角色的聊天音色读出。
          </DialogDescription>
        </DialogHeader>

        <AiModeConcept characterName={characterName} voiceLabel={voiceLabel} />

        <div className="flex flex-col gap-2">
          <span className="text-xs font-medium text-muted-foreground">
            还差这些
          </span>
          <div className="overflow-hidden rounded-xl border border-border">
            {missing.map((item) => (
              <SettingsRow
                key={item}
                title={EVENT_AI_MISSING_LABEL[item]}
                description={MISSING_HINT[item]}
              >
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => onJump(item)}
                >
                  {MISSING_ACTION[item]}
                </Button>
              </SettingsRow>
            ))}
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            知道了
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function usePrefersReducedMotion() {
  const [reduced, setReduced] = React.useState(
    () => window.matchMedia("(prefers-reduced-motion: reduce)").matches,
  )
  React.useEffect(() => {
    const query = window.matchMedia("(prefers-reduced-motion: reduce)")
    const onChange = () => setReduced(query.matches)
    query.addEventListener("change", onChange)
    return () => query.removeEventListener("change", onChange)
  }, [])
  return reduced
}
