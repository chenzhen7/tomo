import * as React from "react"

import { Accordion as AccordionPrimitive } from "@base-ui/react/accordion"
import { ArrowDown01Icon, ArrowUp01Icon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"

import { AudioListSection } from "@/components/audio-list-section"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { backend, toastError } from "@/lib/backend"
import { useDurations } from "@/lib/duration"
import { cn } from "@/lib/utils"
import {
  AGENT_META,
  VOICE_EVENTS,
  eventMeta,
  isReachable,
  type AbstractEvent,
  type AgentId,
  type AudioBinding,
} from "@/lib/types"

/**
 * 事件绑定列表：某角色可绑语音的 8 个抽象事件，扁平列出（不分层）。
 * 事件目录全局固定、「事件集」概念已取消——能播什么 = 有哪些绑定；
 * hook 集与角色无关，所以这里改绑定不重写任何 Agent 配置。
 * 目标 Agent 够不到的抽象事件标灰（绑定保留，换 Agent 后自动恢复）。
 *
 * 绑定数据由页面持有（它同时要算导出前置检查），本组件只负责渲染与写操作回传。
 */
export function EventBindingList({
  characterId,
  agent,
  bindings,
  onBindingsChange,
}: {
  characterId: number
  agent: AgentId
  bindings: AudioBinding[]
  onBindingsChange: (bindings: AudioBinding[]) => void
}) {
  const [expanded, setExpanded] = React.useState<string[]>([])
  // 仅探测当前展开分组的音频时长，避免默认全折叠时串行解码全部绑定
  const visibleBindings = React.useMemo(() => {
    if (expanded.length === 0) return []
    const set = new Set(expanded)
    return bindings.filter((b) => set.has(b.event))
  }, [bindings, expanded])
  const durations = useDurations(visibleBindings)
  const bindingsOf = (event: AbstractEvent) =>
    bindings.filter((b) => b.event === event)

  const write = (task: Promise<AudioBinding[]>, action: string) =>
    void task.then(onBindingsChange).catch(toastError(action))

  const allExpanded = expanded.length === VOICE_EVENTS.length

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-2 px-1">
        <span className="text-xs font-medium text-muted-foreground">
          事件绑定（{VOICE_EVENTS.length} 项）
        </span>
        <Button
          variant="ghost"
          size="xs"
          className="text-muted-foreground hover:text-foreground"
          onClick={() =>
            setExpanded(allExpanded ? [] : [...VOICE_EVENTS])
          }
        >
          {allExpanded ? "全部收起" : "全部展开"}
        </Button>
      </div>

      <AccordionPrimitive.Root
        multiple
        value={expanded}
        onValueChange={(next) => setExpanded(next.map(String))}
        className="flex w-full flex-col gap-2.5"
      >
        {VOICE_EVENTS.map((event) => {
          const items = bindingsOf(event)
          const missingCount = items.filter((b) => b.missing).length
          return (
            <EventCard
              key={event}
              event={event}
              audioCount={items.length}
              missingCount={missingCount}
              reachable={isReachable(agent, event)}
              agentLabel={AGENT_META[agent].label}
            >
              <AudioListSection
                bindings={items}
                durations={durations}
                addDisabled={!isReachable(agent, event)}
                onAdd={() =>
                  write(backend().addAudio(characterId, event), "添加音频")
                }
                onRemove={(id) => write(backend().removeAudio(id), "删除音频")}
                onUpdateLabel={(id, label) =>
                  write(backend().updateAudioLabel(id, label), "修改台词")
                }
                onPreview={(id) =>
                  void backend().preview(id).catch(toastError("试听"))
                }
              />
            </EventCard>
          )
        })}
      </AccordionPrimitive.Root>
    </div>
  )
}

function EventCard({
  event,
  audioCount,
  missingCount,
  reachable,
  agentLabel,
  children,
}: {
  event: AbstractEvent
  audioCount: number
  missingCount: number
  /** 当前 Agent 能否触达该事件；够不到 → 整卡标灰（绑定保留，换 Agent 后恢复） */
  reachable: boolean
  agentLabel: string
  children: React.ReactNode
}) {
  const meta = eventMeta(event)

  return (
    <AccordionPrimitive.Item
      value={event}
      className={cn(
        "overflow-hidden rounded-2xl border bg-card transition-colors",
        missingCount > 0 ? "border-destructive/40" : "border-border",
      )}
    >
      <AccordionPrimitive.Header className="flex items-center gap-2">
        <AccordionPrimitive.Trigger className="group flex min-w-0 flex-1 cursor-pointer items-center gap-3 px-4 py-3.5 text-left transition-colors outline-none select-text hover:bg-muted/40">
          <span
            aria-hidden="true"
            className={cn(
              "size-2 shrink-0 rounded-full",
              missingCount > 0
                ? "bg-destructive"
                : !reachable
                  ? "bg-muted-foreground/25"
                  : audioCount > 0
                    ? "bg-[var(--stat-green)]"
                    : "bg-muted-foreground/30",
            )}
          />
          <div className={cn("min-w-0 flex-1", !reachable && "opacity-55")}>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-medium">{meta.label}</span>
              <Badge variant="outline" className="h-4.5 font-mono text-[10px]">
                {event}
              </Badge>
            </div>
            <p className="mt-0.5 truncate text-xs text-muted-foreground">
              {meta.description}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {missingCount > 0 && (
              <span className="rounded-full bg-destructive/10 px-2 py-0.5 text-[11px] font-medium text-destructive tabular-nums">
                {missingCount} 缺失
              </span>
            )}
            {reachable ? (
              <span
                className={cn(
                  "rounded-full px-2 py-0.5 text-[11px] tabular-nums",
                  audioCount > 0
                    ? "bg-muted text-foreground"
                    : "text-muted-foreground",
                )}
              >
                {audioCount > 0 ? `${audioCount} 条` : "未配置"}
              </span>
            ) : (
              <span className="text-[11px] text-muted-foreground">
                {agentLabel} 无法触发
              </span>
            )}
            <HugeiconsIcon
              icon={ArrowDown01Icon}
              className="size-4 shrink-0 text-muted-foreground group-aria-expanded:hidden"
            />
            <HugeiconsIcon
              icon={ArrowUp01Icon}
              className="hidden size-4 shrink-0 text-muted-foreground group-aria-expanded:inline"
            />
          </div>
        </AccordionPrimitive.Trigger>
      </AccordionPrimitive.Header>
      <AccordionPrimitive.Panel className="overflow-hidden px-4 data-open:animate-accordion-down data-closed:animate-accordion-up">
        <div className="h-(--accordion-panel-height) border-t border-border pt-3 pb-4 data-ending-style:h-0 data-starting-style:h-0">
          {children}
        </div>
      </AccordionPrimitive.Panel>
    </AccordionPrimitive.Item>
  )
}
