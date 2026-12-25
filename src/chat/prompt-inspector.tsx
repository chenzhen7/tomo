import * as React from "react"
import { Cancel01Icon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"

import type { MessageView, PromptSlotSnapshot } from "@/shared/chat"

const GREEN = "oklch(0.78 0.15 155)"

const GROUPS: Array<{
  placement: PromptSlotSnapshot["placement"]
  label: string
  hint: string
  color: string
}> = [
  {
    placement: "system",
    label: "系统前缀",
    hint: "稳定，命中 Provider 缓存",
    color: "oklch(0.75 0.12 250)",
  },
  {
    placement: "summary",
    label: "摘要",
    hint: "书签之前的历史压缩",
    color: "oklch(0.7 0.13 300)",
  },
  {
    placement: "history",
    label: "历史",
    hint: "书签之后的消息",
    color: GREEN,
  },
  {
    placement: "tail",
    label: "尾部",
    hint: "最后一条 user，每轮都变",
    color: "oklch(0.8 0.09 72)",
  },
]

/** 槽位 key 是主进程的稳定标识，面板只显示中文名；未知 key 原样显示 */
const SLOT_LABELS: Record<string, string> = {
  kernel: "内核提示词",
  main_prompt: "人格",
  speaking_style: "说话方式",
  context_note: "上下文说明",
  sticker_catalog: "表情包目录",
  memory_tools: "记忆工具",
  memory_index: "记忆索引",
  work_context: "工作快照",
  time_context: "时间上下文",
  session_summary: "会话摘要",
  history: "历史消息",
  history_pad: "历史补位",
  user_input: "用户输入",
  proactive_instruction: "主动搭话",
}

const FINISH_REASON_LABELS: Record<string, string> = {
  stop: "正常结束",
  end_turn: "正常结束",
  length: "达到输出长度上限",
  max_tokens: "达到输出长度上限",
  tool_use: "工具调用",
  content_filter: "内容被过滤",
}

function slotName(slot: PromptSlotSnapshot): string {
  const label = SLOT_LABELS[slot.key] ?? slot.key
  if (slot.key !== "history") return label
  return `${label} · ${slot.role === "assistant" ? "角色" : "用户"}`
}

/**
 * Prompt 检查器：直接展示主进程给的槽位快照（按消息 id 单独取），不在渲染进程重算。
 * 布局是「装配流水线」：纵向时间线表达组装顺序，顶部预算条显示三组占比。
 * 空会话没有生成快照，右侧给空状态。
 */
function PromptInspectorImpl({
  message,
  prompt,
  onClose,
}: {
  message: MessageView | null
  /** 槽位快照：null = 正在读取（快照不在消息视图里，按条向主进程取） */
  prompt: PromptSlotSnapshot[] | null
  onClose: () => void
}) {
  const generation = message?.generation

  return (
    <aside className="flex w-80 shrink-0 flex-col border-l border-border bg-background">
      <header className="flex items-center justify-between border-b border-border px-4 py-3">
        <div>
          <div className="text-sm font-medium">Prompt 检查器</div>
          <div className="font-mono text-xs text-muted-foreground">
            {generation ? generation.model : "这一轮没有生成快照"}
          </div>
        </div>
        <button
          type="button"
          aria-label="关闭检查器"
          className="rounded-lg p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
          onClick={onClose}
        >
          <HugeiconsIcon icon={Cancel01Icon} className="size-4" />
        </button>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
        {!generation ? (
          <p className="text-xs leading-relaxed text-muted-foreground">
            这条消息没有生成快照。发送一条消息后再看这里。
          </p>
        ) : (
          <>
            {generation.summaryPending && (
              <div className="mb-3 rounded-lg bg-muted px-2 py-1.5 text-[11px] text-muted-foreground">
                摘要生成中，本轮使用旧摘要
              </div>
            )}
            {generation.error && (
              <div className="mb-3 rounded-lg bg-destructive/10 px-2 py-1.5 text-[11px] text-destructive">
                {generation.error}
              </div>
            )}

            {prompt === null ? (
              <p className="text-xs leading-relaxed text-muted-foreground">
                正在读取 Prompt 快照…
              </p>
            ) : prompt.length === 0 ? (
              <p className="text-xs leading-relaxed text-muted-foreground">
                这条消息没有 Prompt 快照。
              </p>
            ) : (
              <>
                <BudgetBar prompt={prompt} />

                <div className="relative pl-[22px]">
                  <div
                    aria-hidden
                    className="absolute top-2 bottom-2 left-[7px] w-px bg-border"
                  />
                  {GROUPS.map((group) => {
                    const slots = prompt.filter(
                      (slot) => slot.placement === group.placement,
                    )
                    if (slots.length === 0) return null
                    return (
                      <section key={group.placement} className="relative mb-5">
                        <div
                          aria-hidden
                          className="absolute top-[5px] -left-[19px] size-[7px] rounded-full border-2 border-muted-foreground bg-background"
                        />
                        <div className="mb-2 flex items-baseline gap-2">
                          <span
                            className="text-xs font-medium"
                            style={{ color: group.color }}
                          >
                            {group.label}
                          </span>
                          <span className="text-[10px] text-muted-foreground">
                            {group.hint}
                          </span>
                        </div>
                        {slots.map((slot, index) => (
                          <SlotNode
                            key={`${slot.placement}-${slot.slot}-${slot.key}-${index}`}
                            slot={slot}
                          />
                        ))}
                      </section>
                    )
                  })}
                </div>
              </>
            )}

            <UsageSection generation={generation} />
          </>
        )}
      </div>
    </aside>
  )
}

export const PromptInspector = React.memo(PromptInspectorImpl)

function BudgetBar({ prompt }: { prompt: PromptSlotSnapshot[] }) {
  const total = prompt.reduce((sum, slot) => sum + slot.tokens, 0)
  return (
    <div className="mb-5">
      <div className="mb-1.5 flex items-baseline justify-between text-[11px] text-muted-foreground">
        <span>本轮 Prompt</span>
        <strong className="font-medium text-foreground tabular-nums">
          {total.toLocaleString()} tokens
        </strong>
      </div>
      <div className="flex h-1.5 gap-0.5 overflow-hidden rounded-full">
        {GROUPS.map((group) => {
          const tokens = prompt
            .filter((slot) => slot.placement === group.placement)
            .reduce((sum, slot) => sum + slot.tokens, 0)
          if (tokens === 0 || total === 0) return null
          return (
            <div
              key={group.placement}
              className="rounded-sm"
              style={{
                width: `${(tokens / total) * 100}%`,
                background: group.color,
              }}
            />
          )
        })}
      </div>
      <div className="mt-2 flex gap-3 text-[10px] text-muted-foreground">
        {GROUPS.map((group) => (
          <span key={group.placement} className="flex items-center gap-1">
            <i
              aria-hidden
              className="inline-block size-1.5 rounded-sm"
              style={{ background: group.color }}
            />
            {group.label}
          </span>
        ))}
      </div>
    </div>
  )
}

function SlotNode({ slot }: { slot: PromptSlotSnapshot }) {
  return (
    <details className="group relative mb-1 rounded-lg px-2 py-1.5 hover:bg-muted/50 open:bg-muted/50">
      <div
        aria-hidden
        className="absolute top-[15px] -left-[15px] h-px w-[10px] bg-border"
      />
      <summary className="flex cursor-pointer list-none items-center gap-1.5 text-xs [&::-webkit-details-marker]:hidden">
        <span className="min-w-0 truncate" title={slot.key}>
          {slotName(slot)}
        </span>
        <span className="shrink-0 font-mono text-[10px] text-muted-foreground">
          #{slot.slot}
        </span>
        {slot.cacheBreakpoint && (
          <span className="shrink-0 text-[9px]" style={{ color: GREEN }}>
            缓存断点
          </span>
        )}
        <span className="ml-auto shrink-0 text-[11px] text-muted-foreground tabular-nums">
          {slot.tokens}t
        </span>
      </summary>
      <pre className="mt-2 ml-0.5 max-h-56 overflow-auto border-l-2 border-border pl-2 text-[11px] leading-relaxed break-words whitespace-pre-wrap text-muted-foreground">
        {slot.content}
      </pre>
    </details>
  )
}

function UsageSection({
  generation,
}: {
  generation: NonNullable<MessageView["generation"]>
}) {
  const items: Array<[string, number | undefined]> = [
    ["输入", generation.inputTokens],
    ["输出", generation.outputTokens],
    ["缓存读", generation.cacheReadTokens],
    ["缓存写", generation.cacheWriteTokens],
  ]
  const reason = generation.finishReason
    ? (FINISH_REASON_LABELS[generation.finishReason] ?? generation.finishReason)
    : null

  return (
    <section className="mt-4 border-t border-border pt-3 text-[11px] leading-loose text-muted-foreground">
      <div className="flex flex-wrap gap-x-4 gap-y-1">
        {items.map(([label, value]) => (
          <span key={label}>
            {label}{" "}
            <b className="font-medium text-foreground tabular-nums">
              {value !== undefined ? value.toLocaleString() : "—"}
            </b>
          </span>
        ))}
      </div>
      {reason && <div>结束原因：{reason}</div>}
    </section>
  )
}
