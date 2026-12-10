import * as React from "react"

import { Accordion as AccordionPrimitive } from "@base-ui/react/accordion"
import { ArrowDown01Icon, ArrowUp01Icon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"

import { AudioListSection } from "@/components/audio-list-section"
import { Badge } from "@/components/ui/badge"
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
  const durations = useDurations(bindings)
  const bindingsOf = (event: AbstractEvent) =>
    bindings.filter((b) => b.event === event)

  const write = (task: Promise<AudioBinding[]>, action: string) =>
    void task.then(onBindingsChange).catch(toastError(action))

  return (
    <AccordionPrimitive.Root multiple className="flex w-full flex-col gap-3">
      {VOICE_EVENTS.map((event) => (
        <EventCard
          key={event}
          event={event}
          audioCount={bindingsOf(event).length}
          reachable={isReachable(agent, event)}
          agentLabel={AGENT_META[agent].label}
        >
          <AudioListSection
            bindings={bindingsOf(event)}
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
      ))}
    </AccordionPrimitive.Root>
  )
}

function EventCard({
  event,
  audioCount,
  reachable,
  agentLabel,
  children,
}: {
  event: AbstractEvent
  audioCount: number
  /** 当前 Agent 能否触达该事件；够不到 → 整卡标灰（绑定保留，换 Agent 后恢复） */
  reachable: boolean
  agentLabel: string
  children: React.ReactNode
}) {
  const meta = eventMeta(event)

  return (
    <AccordionPrimitive.Item
      value={event}
      className="overflow-hidden rounded-2xl border border-border bg-card"
    >
      <AccordionPrimitive.Header className="flex items-center gap-2">
        <AccordionPrimitive.Trigger className="group flex min-w-0 flex-1 cursor-pointer items-center gap-3 p-4 text-left transition-colors outline-none select-text hover:bg-muted/50">
          <div className={cn("min-w-0 flex-1", !reachable && "opacity-50")}>
            <div className="flex items-center gap-2">
              <span className="text-sm font-medium">{meta.label}</span>
              <Badge variant="outline" className="font-mono">
                {event}
              </Badge>
              {reachable ? (
                <span className="text-xs text-muted-foreground">
                  {audioCount} 条音频
                </span>
              ) : (
                <span className="text-xs text-muted-foreground">
                  {agentLabel} 无法触发
                </span>
              )}
            </div>
            <p className="mt-0.5 truncate text-xs text-muted-foreground">
              {meta.description}
            </p>
          </div>
          <HugeiconsIcon
            icon={ArrowDown01Icon}
            className="size-4 shrink-0 text-muted-foreground group-aria-expanded:hidden"
          />
          <HugeiconsIcon
            icon={ArrowUp01Icon}
            className="hidden size-4 shrink-0 text-muted-foreground group-aria-expanded:inline"
          />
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
