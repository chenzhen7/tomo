import * as React from "react"

import {
  Chat01Icon,
  Loading03Icon,
  StopCircleIcon,
  VolumeHighIcon,
} from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"

import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@/components/ui/context-menu"
import { probeDuration } from "@/lib/duration"
import { cn } from "@/lib/utils"
import {
  VOICE_MAX_SECONDS,
  estimateVoiceSeconds,
  formatVoiceDuration,
  voiceBubbleWidth,
} from "@/shared/tts"

import { PlainText } from "./plain-text"

/** 同一 URL 的时长只探测一次；失败也缓存 0，避免反复打协议 */
const durationCache = new Map<string, Promise<number>>()
/** 音频 URL 每条消息唯一，长期使用要封顶，否则缓存只增不减 */
const MAX_CACHED_DURATIONS = 500

function probeOnce(url: string): Promise<number> {
  const cached = durationCache.get(url)
  if (cached) return cached
  const pending = probeDuration(url)
  durationCache.set(url, pending)
  if (durationCache.size > MAX_CACHED_DURATIONS) {
    const oldest = durationCache.keys().next().value
    if (oldest !== undefined) durationCache.delete(oldest)
  }
  return pending
}

/** 合成中的语音占位：先占住气泡位置，避免文字闪一下再原地变成语音 */
export function VoicePendingBubble({
  text,
  isUser,
}: {
  text: string
  isUser: boolean
}) {
  return (
    <div
      role="status"
      aria-label="正在合成语音"
      title="正在合成语音"
      style={{ width: voiceBubbleWidth(estimateVoiceSeconds(text)) }}
      className={cn(
        "flex items-center justify-between rounded-[20px] px-3.5 py-2 text-sm",
        isUser
          ? "chat-bubble-user bg-primary text-primary-foreground"
          : "chat-bubble-ai bg-foreground/[0.04] text-foreground ring-1 ring-foreground/[0.05]",
      )}
    >
      <HugeiconsIcon
        icon={Loading03Icon}
        className="size-4 animate-spin opacity-60"
      />
      <span className="ml-2 text-xs opacity-40">…</span>
    </div>
  )
}

/**
 * 微信式语音气泡：默认只显示喇叭 + 时长；未播红点；点「转文字」展开原文。
 * 时长以渲染端 probe 为准；元数据未到时按字数估算宽度。
 */
export function VoiceBubble({
  text,
  url,
  isUser,
  played,
  expanded,
  playing,
  showTranscriptButton,
  onTogglePlay,
  onExpand,
  onExpandOnly,
  onStop,
}: {
  text: string
  url: string
  isUser: boolean
  played: boolean
  expanded: boolean
  playing: boolean
  /** 一条消息里只有第一条语音气泡常驻「转文字」按钮，其余走右键菜单 */
  showTranscriptButton: boolean
  onTogglePlay: () => void
  /** 展开当前及其下所有语音 */
  onExpand: () => void
  /** 只展开这一条（右键菜单） */
  onExpandOnly: () => void
  onStop: () => void
}) {
  const [seconds, setSeconds] = React.useState(() => estimateVoiceSeconds(text))
  const playingRef = React.useRef(playing)

  React.useEffect(() => {
    playingRef.current = playing
  }, [playing])

  // 消息被删/重新生成导致气泡卸载时，别让声音继续放
  React.useEffect(() => {
    return () => {
      if (playingRef.current) onStop()
    }
  }, [onStop])

  React.useEffect(() => {
    let cancelled = false
    void probeOnce(url).then((probed) => {
      if (cancelled || probed <= 0) return
      setSeconds(probed)
    })
    return () => {
      cancelled = true
    }
  }, [url])

  // 主进程按 75 字预筛；这里再用实际时长兜一层 15 秒上限
  if (seconds > VOICE_MAX_SECONDS) {
    return (
      <div
        className={cn(
          "relative max-w-full rounded-[20px] px-3.5 py-2 text-sm",
          isUser
            ? "chat-bubble-user bg-primary text-primary-foreground"
            : "chat-bubble-ai bg-foreground/[0.055] text-foreground ring-1 ring-foreground/[0.07]",
        )}
      >
        <PlainText text={text} />
      </div>
    )
  }

  return (
    <div className="flex flex-col items-start gap-1">
      <div className="flex items-center gap-1.5">
        <ContextMenu>
          <ContextMenuTrigger className="contents">
            <button
              type="button"
              aria-label={
                playing
                  ? "停止播放语音"
                  : `播放语音，${formatVoiceDuration(seconds)}`
              }
              title={playing ? "停止" : "播放"}
              onClick={onTogglePlay}
              style={{ width: voiceBubbleWidth(seconds) }}
              className={cn(
                "relative flex cursor-pointer items-center justify-between rounded-[20px] px-3.5 py-2 text-sm transition-colors",
                isUser
                  ? "chat-bubble-user bg-primary text-primary-foreground"
                  : "chat-bubble-ai bg-foreground/[0.055] text-foreground ring-1 ring-foreground/[0.07] hover:bg-foreground/[0.08]",
              )}
            >
              <HugeiconsIcon
                icon={playing ? StopCircleIcon : VolumeHighIcon}
                className={cn("size-4", playing && "animate-pulse")}
              />
              <span className="ml-2 text-xs tabular-nums opacity-70">
                {formatVoiceDuration(seconds)}
              </span>
              {!played && (
                <span
                  aria-label="未播放"
                  className="absolute -top-1 -right-1 size-2 rounded-full bg-red-500 ring-2 ring-background"
                />
              )}
            </button>
          </ContextMenuTrigger>
          <ContextMenuContent>
            <ContextMenuItem disabled={expanded} onClick={onExpandOnly}>
              <HugeiconsIcon icon={Chat01Icon} />
              转文字
            </ContextMenuItem>
          </ContextMenuContent>
        </ContextMenu>

        {showTranscriptButton && !expanded && (
          <button
            type="button"
            title="转文字"
            aria-label="转文字"
            aria-expanded={false}
            onClick={onExpand}
            className="rounded-full p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <HugeiconsIcon icon={Chat01Icon} className="size-4" />
          </button>
        )}
      </div>

      {expanded && (
        <div
          className={cn(
            "max-w-full rounded-[16px] px-3 py-2 text-sm",
            isUser
              ? "chat-bubble-user bg-primary text-primary-foreground"
              : "chat-bubble-ai bg-foreground/[0.035] text-foreground ring-1 ring-foreground/[0.05]",
          )}
        >
          <PlainText text={text} />
        </div>
      )}
    </div>
  )
}
