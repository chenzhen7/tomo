/**
 * 通话被打断/挂断时，按「实际听到的播放进度」裁剪那条回复。
 *
 * 规则以段为单位：完整播完的段保留；正在播的段按时长比例截断文字；
 * 之后的段一律丢弃——聊天记录必须等于用户真实听到的内容。
 */

import type { MessageData, MessageSegment } from "../../../../src/shared/chat"
import type { CallPlaybackProgress } from "../../../../src/shared/call"

export interface PlayedContent {
  content: string
  segments: MessageSegment[]
}

export function truncateToPlayed(
  data: MessageData,
  progress: CallPlaybackProgress,
): PlayedContent {
  const segments: MessageSegment[] =
    data.segments && data.segments.length > 0
      ? data.segments
      : [{ id: "content", kind: "text", text: data.content }]
  const played = new Set(progress.playedSegments)
  const current = progress.current
  const kept: MessageSegment[] = []

  for (const segment of segments) {
    if (played.has(segment.id)) {
      kept.push(segment)
      continue
    }
    if (
      current?.segmentId === segment.id &&
      segment.kind === "text" &&
      current.durationMs > 0
    ) {
      const ratio = Math.min(1, Math.max(0, current.playedMs / current.durationMs))
      const text = segment.text.slice(0, Math.floor(segment.text.length * ratio))
      if (text.trim()) kept.push({ ...segment, text })
    }
    break
  }

  const content = kept
    .filter((segment): segment is Extract<MessageSegment, { kind: "text" }> =>
      segment.kind === "text",
    )
    .map((segment) => segment.text)
    .join("")
  return { content, segments: kept }
}
