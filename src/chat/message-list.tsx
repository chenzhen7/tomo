import * as React from "react"
import { toast } from "sonner"

import {
  Call02Icon,
  ChevronRightIcon,
  Copy01Icon,
  Delete02Icon,
  Loading03Icon,
  PencilEdit01Icon,
  RefreshIcon,
  SourceCodeIcon,
  SparklesIcon,
} from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogTitle,
} from "@/components/ui/dialog"
import { Textarea } from "@/components/ui/textarea"
import { cn, formatCallDuration } from "@/lib/utils"
import {
  EMOTION_TEXT,
  type MessageReasoning,
  type MessageSegmentView,
  type MessageStickerView,
  type MessageView,
} from "@/shared/chat"

import {
  transcriptKeysFrom,
  voiceClipsFrom,
  voiceKey,
  type VoiceClip,
} from "@/shared/tts"

import { PlainText } from "./plain-text"
import { formatMessageTime, shouldShowMessageTime } from "./session-time"
import { useVoicePlayer } from "./use-voice-player"
import { VoiceBubble, VoicePendingBubble } from "./voice-bubble"
import { useVoiceState } from "./voice-state"
import type { EmotionChange } from "./emotion-change"

/** 单条气泡超过这个长度折叠 */
const LONG_MESSAGE_CHARS = 1600

/** 胶囊句：去掉空白后不超过这个长度的段渲染成胶囊 */
const SHORT_BUBBLE_CHARS = 14

function MessageListImpl({
  sessionId,
  messages,
  characterName,
  lastAssistantId,
  busy,
  revealingIds,
  onEdit,
  onDelete,
  onRegenerate,
  onInspect,
  notice,
  emotionChanges,
}: {
  sessionId: number
  messages: MessageView[]
  characterName: string
  lastAssistantId: number | null
  busy: boolean
  /** 还在逐条揭示（显示 typing 指示器）的消息 */
  revealingIds: ReadonlySet<number>
  onEdit: (messageId: number, content: string) => Promise<void>
  onDelete: (message: MessageView) => void
  onRegenerate: (messageId: number) => void
  onInspect: (message: MessageView) => void
  /** 插在指定消息之后的系统气泡；afterId 为 null 或已删除时放到末尾 */
  notice?: { afterId: number | null; content: React.ReactNode }
  /** 本次会话观察到的情绪变化，按触发它的回复 id 挂载 */
  emotionChanges?: readonly EmotionChange[]
}) {
  const scrollRef = React.useRef<HTMLDivElement>(null)
  const stickToBottom = React.useRef(true)
  const scrollRafRef = React.useRef<number | null>(null)
  const [previewSticker, setPreviewSticker] =
    React.useState<MessageStickerView | null>(null)
  const voiceState = useVoiceState(sessionId)
  const voicePlayer = useVoicePlayer()
  const expandVoiceState = voiceState.expand
  // 「转文字」要收集整段会话的语音键，但**不能因此让 messages 进入回调依赖**：
  // 否则流式 token 每来一次都会换掉回调，memo 掉的气泡又全部重渲染
  const messagesRef = React.useRef(messages)
  React.useEffect(() => {
    messagesRef.current = messages
  }, [messages])

  const expandVoice = React.useCallback(
    (messageId: number, segmentId: string) => {
      expandVoiceState(
        transcriptKeysFrom(messagesRef.current, messageId, segmentId),
      )
    },
    [expandVoiceState],
  )

  const expandVoiceOnly = React.useCallback(
    (messageId: number, segmentId: string) => {
      expandVoiceState([voiceKey(messageId, segmentId)])
    },
    [expandVoiceState],
  )

  // 新内容到达时贴底，合并到 rAF 避免流式期间反复强排
  React.useEffect(() => {
    if (!stickToBottom.current) return
    if (scrollRafRef.current !== null) return
    scrollRafRef.current = window.requestAnimationFrame(() => {
      scrollRafRef.current = null
      const el = scrollRef.current
      if (!el || !stickToBottom.current) return
      el.scrollTop = el.scrollHeight
    })
  }, [messages, notice, emotionChanges])

  React.useEffect(
    () => () => {
      if (scrollRafRef.current !== null) {
        window.cancelAnimationFrame(scrollRafRef.current)
        scrollRafRef.current = null
      }
    },
    [],
  )

  const emotionChangesByMessage = React.useMemo(() => {
    if (!emotionChanges || emotionChanges.length === 0) return null
    const map = new Map<number, EmotionChange[]>()
    for (const change of emotionChanges) {
      if (change.afterMessageId === null) continue
      const list = map.get(change.afterMessageId)
      if (list) list.push(change)
      else map.set(change.afterMessageId, [change])
    }
    return map
  }, [emotionChanges])

  const now = new Date()
  let noticeIndex = -1
  if (notice && messages.length > 0) {
    const found =
      notice.afterId === null
        ? -1
        : messages.findIndex((message) => message.id === notice.afterId)
    noticeIndex = found === -1 ? messages.length - 1 : found
  }

  return (
    <div
      ref={scrollRef}
      className="min-h-0 flex-1 overflow-y-auto px-6 py-6"
      onScroll={(e) => {
        const el = e.currentTarget
        stickToBottom.current =
          el.scrollHeight - el.scrollTop - el.clientHeight < 80
      }}
    >
      <div className="mx-auto flex max-w-3xl flex-col gap-6">
        {messages.length === 0 && (
          <div className="py-20 text-center text-sm text-muted-foreground">
            这一段对话还是空的。说点什么开始吧。
          </div>
        )}

        {messages.map((message, index) => {
          // 微信式时间条：首条 / 跨天 / 距上一条超过 5 分钟才画，避免每条都挂时间
          const timeLabel = shouldShowMessageTime(
            message.createdAt,
            index > 0 ? messages[index - 1].createdAt : null,
          )
            ? formatMessageTime(message.createdAt, now)
            : ""
          return (
            <React.Fragment key={message.id}>
              {message.summaryAnchor && (
                <div className="-my-2 flex items-center gap-3 text-[11px] text-muted-foreground">
                  <span className="h-px flex-1 bg-border" />
                  <span>以上内容已摘要</span>
                  <span className="h-px flex-1 bg-border" />
                </div>
              )}
              <div className="flex flex-col gap-2">
                {timeLabel && (
                  <time
                    dateTime={message.createdAt}
                    className="self-center text-[11px] text-muted-foreground tabular-nums"
                  >
                    {timeLabel}
                  </time>
                )}
                <MessageItem
                  message={message}
                  characterName={characterName}
                  isLastAssistant={message.id === lastAssistantId}
                  busy={busy}
                  revealing={revealingIds.has(message.id)}
                  onEdit={onEdit}
                  onDelete={onDelete}
                  onRegenerate={onRegenerate}
                  onInspect={onInspect}
                  isVoicePlayed={voiceState.isPlayed}
                  isVoiceExpanded={voiceState.isExpanded}
                  markVoicePlayed={voiceState.markPlayed}
                  playingVoiceKey={
                    voicePlayer.playingKey?.startsWith(`${message.id}:`)
                      ? voicePlayer.playingKey
                      : null
                  }
                  onToggleVoice={voicePlayer.toggle}
                  onStopVoice={voicePlayer.stop}
                  onExpandVoice={expandVoice}
                  onExpandVoiceOnly={expandVoiceOnly}
                  onPreviewSticker={setPreviewSticker}
                />
                {emotionChangesByMessage
                  ?.get(message.id)
                  ?.map((change, changeIndex) => (
                    <div
                      key={`${message.id}-emotion-${changeIndex}`}
                      className="flex items-center justify-center gap-1.5 text-[11px] text-muted-foreground"
                    >
                      <span
                        aria-hidden
                        className="size-1.5 shrink-0 rounded-full bg-primary/60"
                      />
                      <span>
                        {change.from
                          ? `心情：${EMOTION_TEXT[change.from]} → ${EMOTION_TEXT[change.to]}`
                          : `心情：${EMOTION_TEXT[change.to]}`}
                      </span>
                    </div>
                  ))}
                {message.call && (
                  <div className="flex items-center justify-center gap-1.5 text-[11px] text-muted-foreground">
                    <HugeiconsIcon icon={Call02Icon} className="size-3" />
                    <span>
                      通话时长 {formatCallDuration(message.call.durationMs)}
                    </span>
                  </div>
                )}
              </div>
              {index === noticeIndex && notice && (
                <div className="-my-2.5 flex justify-center">
                  {notice.content}
                </div>
              )}
            </React.Fragment>
          )
        })}
      </div>

      {/* 整张消息列表共用一个贴纸放大弹窗，避免每条消息各自挂载 Dialog */}
      <Dialog
        open={previewSticker !== null}
        onOpenChange={(open) => {
          if (!open) setPreviewSticker(null)
        }}
      >
        <DialogContent
          showCloseButton
          className="flex max-w-[min(90vw,40rem)] items-center justify-center bg-transparent p-0 shadow-none ring-0"
        >
          <DialogTitle className="sr-only">
            {previewSticker?.id}
          </DialogTitle>
          {previewSticker?.url && (
            <img
              src={previewSticker.url}
              alt={previewSticker.id}
              className="max-h-[80vh] max-w-full rounded-3xl object-contain"
            />
          )}
        </DialogContent>
      </Dialog>
    </div>
  )
}

/** 输入框、流式以外的状态变化不应重算整棵列表；props 稳定时直接复用 */
export const MessageList = React.memo(MessageListImpl)

function MessageItemImpl({
  message,
  characterName,
  isLastAssistant,
  busy,
  revealing,
  onEdit,
  onDelete,
  onRegenerate,
  onInspect,
  isVoicePlayed,
  isVoiceExpanded,
  markVoicePlayed,
  playingVoiceKey,
  onToggleVoice,
  onStopVoice,
  onExpandVoice,
  onExpandVoiceOnly,
  onPreviewSticker,
}: {
  message: MessageView
  characterName: string
  isLastAssistant: boolean
  busy: boolean
  revealing: boolean
  onEdit: (messageId: number, content: string) => Promise<void>
  onDelete: (message: MessageView) => void
  onRegenerate: (messageId: number) => void
  onInspect: (message: MessageView) => void
  isVoicePlayed: (key: string) => boolean
  isVoiceExpanded: (key: string) => boolean
  markVoicePlayed: (key: string) => void
  playingVoiceKey: string | null
  onToggleVoice: (
    key: string,
    queue: readonly VoiceClip[],
    isPlayed: (key: string) => boolean,
    onClipStarted: (key: string) => void,
  ) => void
  onStopVoice: () => void
  onExpandVoice: (messageId: number, segmentId: string) => void
  onExpandVoiceOnly: (messageId: number, segmentId: string) => void
  onPreviewSticker: (sticker: MessageStickerView) => void
}) {
  const [editing, setEditing] = React.useState(false)
  const [draft, setDraft] = React.useState("")
  const [saving, setSaving] = React.useState(false)
  const [expanded, setExpanded] = React.useState(false)

  const isUser = message.role === "user"
  const isAssistant = message.role === "assistant"
  const isStreaming = message.status === "streaming"
  const isFailed = message.status === "failed"
  const isCancelled = message.status === "cancelled"

  // 单气泡模式流式期间还没有 segments：用 content 兜底成一条文本段
  const segments: MessageSegmentView[] =
    message.segments.length > 0
      ? message.segments
      : message.content.length > 0
        ? [{ id: `${message.id}:content`, kind: "text", text: message.content }]
        : []
  const lastTextId = [...segments]
    .reverse()
    .find((segment) => segment.kind === "text")?.id
  // 连播队列只包含这一轮回复的语音；段顺序即播放顺序
  const voiceQueue = voiceClipsFrom(message.id, segments)
  // 一条消息里只有第一条语音气泡常驻「转文字」按钮
  const firstVoiceId = segments.find(
    (segment) => segment.kind === "text" && segment.voice,
  )?.id

  const copy = () => {
    // 多气泡生成中 content 还没拼好：用已显示的段兜底
    const text =
      message.content ||
      segments
        .map((segment) => (segment.kind === "text" ? segment.text : ""))
        .join("")
    void navigator.clipboard
      .writeText(text)
      .then(() => toast.success("消息已复制"))
      .catch((err: unknown) => {
        console.error("[chat] 复制消息失败:", err)
        toast.error("复制失败")
      })
  }

  const save = async () => {
    if (!draft.trim()) {
      toast.error("消息内容不能为空")
      return
    }
    setSaving(true)
    try {
      await onEdit(message.id, draft)
      setEditing(false)
    } catch {
      // 父级已经 toast 过原因；保留编辑框让用户修改
    } finally {
      setSaving(false)
    }
  }

  const inputTokens = message.generation?.inputTokens
  const outputTokens = message.generation?.outputTokens

  return (
    <div
      className={cn(
        "group flex flex-col",
        isUser ? "items-end" : "items-start",
      )}
    >
      <div className="mb-1 flex items-center gap-2 px-1 text-xs text-muted-foreground">
        <span>{isUser ? "你" : characterName}</span>
        {message.channel === "call" && (
          <span
            className="inline-flex items-center gap-0.5 rounded-full bg-muted px-1.5 py-0.5 text-[10px] leading-none"
            title="来自语音通话"
          >
            <HugeiconsIcon icon={Call02Icon} className="size-2.5" />
            通话
          </span>
        )}
        {isStreaming && (
          <span className="inline-flex items-center gap-1">
            <HugeiconsIcon
              icon={Loading03Icon}
              className="size-3 animate-spin"
            />
            正在输入
          </span>
        )}
        {isCancelled && (
          <span className="rounded-full bg-muted px-1.5 py-0.5 text-[10px]">
            已停止
          </span>
        )}
        {isFailed && (
          <span className="rounded-full bg-destructive/10 px-1.5 py-0.5 text-[10px] text-destructive">
            生成失败
          </span>
        )}
      </div>

      {editing ? (
        <div className="flex w-full flex-col gap-2">
          <Textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            className="min-h-32"
            autoFocus
          />
          <div className="flex justify-end gap-2">
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setEditing(false)}
              disabled={saving}
            >
              取消
            </Button>
            <Button size="sm" onClick={() => void save()} disabled={saving}>
              保存
            </Button>
          </div>
        </div>
      ) : (
        <div
          className={cn(
            "flex max-w-[85%] flex-col gap-[10px]",
            isUser ? "items-end" : "items-start",
          )}
        >
          {isAssistant && message.reasoning && (
            <div className="w-full pt-1">
              <ThinkingBlock
                reasoning={message.reasoning}
                streaming={isStreaming}
              />
            </div>
          )}

          {segments.map((segment) => {
            if (segment.kind === "sticker") {
              return (
                <StickerBubble
                  key={segment.id}
                  sticker={segment.sticker}
                  onOpen={() => onPreviewSticker(segment.sticker)}
                />
              )
            }
            if (segment.voicePending) {
              return (
                <VoicePendingBubble
                  key={segment.id}
                  text={segment.text}
                  isUser={isUser}
                />
              )
            }
            if (segment.voice) {
              const key = voiceKey(message.id, segment.id)
              const url = segment.voice.url
              return (
                <VoiceBubble
                  key={segment.id}
                  text={segment.text}
                  url={url}
                  durationMs={segment.voice.durationMs}
                  isUser={isUser}
                  played={isVoicePlayed(key)}
                  expanded={isVoiceExpanded(key)}
                  playing={playingVoiceKey === key}
                  showTranscriptButton={segment.id === firstVoiceId}
                  onTogglePlay={() =>
                    onToggleVoice(
                      key,
                      voiceQueue,
                      isVoicePlayed,
                      markVoicePlayed,
                    )
                  }
                  onExpand={() => onExpandVoice(message.id, segment.id)}
                  onExpandOnly={() =>
                    onExpandVoiceOnly(message.id, segment.id)
                  }
                  onStop={onStopVoice}
                />
              )
            }
            return (
              <TextBubble
                key={segment.id}
                text={segment.text}
                isUser={isUser}
                streaming={
                  isStreaming && !revealing && segment.id === lastTextId
                }
                expanded={expanded}
                onToggleExpand={() => setExpanded((value) => !value)}
              />
            )
          })}

          {segments.length === 0 && !isFailed && (
            <div
              className={cn(
                "relative max-w-full rounded-[20px] px-3.5 py-2 text-sm",
                isUser
                  ? "chat-bubble-user bg-primary text-primary-foreground"
                  : "chat-bubble-ai bg-foreground/[0.055] text-foreground ring-1 ring-foreground/[0.07]",
              )}
            >
              <span className="text-muted-foreground">
                {isStreaming ? "…" : "（空）"}
              </span>
            </div>
          )}

          {revealing && <TypingIndicator />}

          {isFailed && (
            <div className="mt-2 w-full rounded-2xl bg-destructive/10 px-3 py-2 text-xs text-destructive">
              {message.generation?.error ?? "生成失败，请重试。"}
            </div>
          )}
        </div>
      )}

      <div
        className={cn(
          "mt-1 flex min-h-6 items-center gap-1 px-1",
          isUser ? "justify-end" : "justify-start",
        )}
      >
        <div className="flex items-center gap-0.5 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">
          <IconAction label="复制" onClick={copy}>
            <HugeiconsIcon icon={Copy01Icon} className="size-3.5" />
          </IconAction>
          {isUser && (
            <IconAction
              label="编辑"
              disabled={busy || isStreaming || !message.content.trim()}
              onClick={() => {
                setDraft(message.content)
                setEditing(true)
              }}
            >
              <HugeiconsIcon icon={PencilEdit01Icon} className="size-3.5" />
            </IconAction>
          )}
          <IconAction
            label="删除"
            disabled={busy || isStreaming}
            onClick={() => onDelete(message)}
          >
            <HugeiconsIcon icon={Delete02Icon} className="size-3.5" />
          </IconAction>
          {isAssistant && message.generation && (
            <IconAction label="查看 Prompt" onClick={() => onInspect(message)}>
              <HugeiconsIcon icon={SourceCodeIcon} className="size-3.5" />
            </IconAction>
          )}
          {isAssistant && isLastAssistant && (
            <IconAction
              label="重答"
              disabled={busy || isStreaming}
              onClick={() => onRegenerate(message.id)}
            >
              <HugeiconsIcon icon={RefreshIcon} className="size-3.5" />
            </IconAction>
          )}
          {isAssistant &&
            (inputTokens !== undefined || outputTokens !== undefined) && (
              <span className="ml-1.5 flex items-center gap-1.5 border-l border-border pl-2 tabular-nums text-[10px] text-muted-foreground">
                {inputTokens !== undefined && <span>↑{inputTokens}</span>}
                {outputTokens !== undefined && <span>↓{outputTokens}</span>}
              </span>
            )}
        </div>
      </div>
    </div>
  )
}

/**
 * 单条消息只在自身变化时重渲染。打字、流式 token、揭示状态都不该让整段历史跟着算一遍；
 * 回调由父级用 useCallback 稳定，`revealing` 等布尔值按消息取，别的气泡的 props 不变。
 */
const MessageItem = React.memo(MessageItemImpl)

/** 一条文本气泡；多气泡模式下每条段各渲染一个 */
function TextBubble({
  text,
  isUser,
  streaming,
  expanded,
  onToggleExpand,
}: {
  text: string
  isUser: boolean
  streaming: boolean
  expanded: boolean
  onToggleExpand: () => void
}) {
  const long = text.length > LONG_MESSAGE_CHARS
  const collapsed = long && !expanded
  const short =
    !long &&
    !text.includes("\n") &&
    text.replace(/\s/g, "").length <= SHORT_BUBBLE_CHARS
  return (
    <div
      className={cn(
        "relative max-w-full text-sm",
        short ? "rounded-full px-3.5 py-1.5" : "rounded-[20px] px-3.5 py-2",
        isUser
          ? "chat-bubble-user bg-primary text-primary-foreground"
          : "chat-bubble-ai bg-foreground/[0.055] text-foreground ring-1 ring-foreground/[0.07]",
      )}
    >
      <div
        className={cn(collapsed && "max-h-80 overflow-hidden")}
        style={
          collapsed
            ? {
                maskImage:
                  "linear-gradient(to bottom, #000 calc(100% - 4rem), transparent)",
              }
            : undefined
        }
      >
        {text.trim() ? (
          <PlainText text={text} />
        ) : (
          <span className="text-muted-foreground">（空）</span>
        )}
      </div>
      {long && (
        <button
          type="button"
          className="mt-1 text-xs text-muted-foreground underline underline-offset-2"
          onClick={onToggleExpand}
        >
          {expanded ? "收起" : "展开全部"}
        </button>
      )}
      {streaming && text.length > 0 && (
        <span
          className={cn(
            "ml-0.5 inline-block h-4 w-1.5 animate-pulse align-middle",
            isUser ? "bg-primary-foreground/50" : "bg-foreground/40",
          )}
        />
      )}
    </div>
  )
}

/** 下一条气泡还在「打字」：最后一条气泡下方的三点指示器 */
function TypingIndicator() {
  return (
    <div
      aria-label="正在输入"
      className="chat-bubble-ai flex items-center gap-1 rounded-full bg-foreground/[0.055] px-3.5 py-3 ring-1 ring-foreground/[0.07]"
    >
      {[0, 1, 2].map((index) => (
        <span
          key={index}
          className="size-1.5 animate-bounce rounded-full bg-muted-foreground/60"
          style={{ animationDelay: `${index * 120}ms` }}
        />
      ))}
    </div>
  )
}

/** 贴纸气泡：视觉独立于文字，但属于同一条消息；点击放大是纯 UI */
function StickerBubble({
  sticker,
  onOpen,
}: {
  sticker: MessageStickerView
  onOpen: () => void
}) {
  if (!sticker.url) {
    return (
      <div className="rounded-2xl bg-muted px-3 py-2 text-xs text-muted-foreground">
        表情包「{sticker.id}」的文件已丢失
      </div>
    )
  }
  return (
    <button
      type="button"
      title={sticker.id}
      onClick={onOpen}
      className="rounded-2xl transition-transform hover:scale-[1.02]"
    >
      <img
        src={sticker.url}
        alt={sticker.id}
        draggable={false}
        className="max-h-28 max-w-28 object-contain"
      />
    </button>
  )
}

function ThinkingBlock({
  reasoning,
  streaming,
}: {
  reasoning: MessageReasoning
  streaming: boolean
}) {
  const seconds =
    reasoning.durationMs !== undefined
      ? Math.max(1, Math.round(reasoning.durationMs / 1000))
      : null
  const base = seconds !== null ? `思考了 ${seconds} 秒` : "思考"
  const label = streaming
    ? "思考中…"
    : reasoning.hidden
      ? `${base}（该模型不返回思考内容）`
      : base

  const sparkle = (
    <HugeiconsIcon
      icon={SparklesIcon}
      className={cn("size-3 shrink-0 opacity-70", streaming && "animate-pulse")}
    />
  )
  const labelText = (
    <span className={cn(streaming && "thinking-shimmer")}>{label}</span>
  )

  if (!reasoning.text.trim()) {
    return (
      <div className="flex items-center gap-1.5 px-1 text-xs text-muted-foreground">
        {sparkle}
        {labelText}
      </div>
    )
  }

  return (
    <details className="group w-full">
      <summary className="inline-flex cursor-pointer list-none items-center gap-1.5 rounded-lg px-1 py-0.5 text-xs text-muted-foreground transition-colors select-none hover:bg-foreground/5 hover:text-foreground [&::-webkit-details-marker]:hidden">
        {sparkle}
        {labelText}
        <HugeiconsIcon
          icon={ChevronRightIcon}
          className="size-3 shrink-0 opacity-50 transition-transform duration-200 group-open:rotate-90 group-hover:opacity-100"
        />
      </summary>
      <div className="mt-1 ml-1.5 max-h-80 overflow-y-auto overscroll-contain border-l border-foreground/15 pl-3 text-[12.5px] leading-[1.75] break-words whitespace-pre-wrap text-muted-foreground/90">
        {reasoning.text}
      </div>
    </details>
  )
}

function IconAction({
  label,
  disabled,
  onClick,
  children,
}: {
  label: string
  disabled?: boolean
  onClick: () => void
  children: React.ReactNode
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      className="rounded-lg p-1 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40"
      onClick={onClick}
    >
      {children}
    </button>
  )
}
