/**
 * 会话/消息的视图投影：把 DB 行、贴纸引用与语音文件转成渲染层契约。
 *
 * 全部是只读转换，不碰生成状态；流式期间的内存覆盖由调用方把覆盖后的内容
 * 传进来（ChatService 负责从运行中的 run 取）。
 */

import {
  type MessageData,
  type MessageReasoning,
  type MessageRole,
  type MessageSegment,
  type MessageSegmentView,
  type MessageStatus,
  type MessageStickerView,
  type MessageView,
  type MessageVoice,
  type MessageVoiceView,
  type SessionView,
  type StickerRef,
  segmentsOf,
} from "../../../src/shared/chat"
import {
  messageContent,
  type MessageRow,
} from "../database/repository/MessageRepository"
import type { ChatStickerSource } from "./chat-sources"
import type { ChatAudioStore } from "./tts/ChatAudioStore"

/** 流式消息的内存覆盖：落库是节流的，读取时不能倒退到上一次落库的位置 */
export interface StreamingMessageOverride {
  messageId: number
  content: string
  /** 多气泡模式以切分器已定稿的段为准；单气泡模式没有段 */
  segments: MessageSegment[]
  reasoning?: MessageReasoning
  voicePending: ReadonlySet<string>
}

export class ChatViewFactory {
  private readonly stickers: ChatStickerSource
  private readonly audio: ChatAudioStore

  constructor(deps: { stickers: ChatStickerSource; audio: ChatAudioStore }) {
    this.stickers = deps.stickers
    this.audio = deps.audio
  }

  session(
    row: {
      id: number
      characterId: number
      title: string
      createdAt: string
      updatedAt: string
      unread: boolean
    },
    preview: string,
  ): SessionView {
    return {
      id: row.id,
      characterId: row.characterId,
      title: row.title,
      preview,
      unread: row.unread,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    }
  }

  message(
    row: MessageRow,
    characterId: number,
    voicePending?: ReadonlySet<string>,
  ): MessageView {
    return toMessageView(
      row,
      (ref) => this.sticker(characterId, ref),
      (ref) => this.voice(ref),
      voicePending,
    )
  }

  /** 批量投影消息视图：贴纸单次拉取建 Map + 语音按消息目录缓存 readdir */
  messages(
    rows: MessageRow[],
    characterId: number,
    override?: StreamingMessageOverride,
  ): MessageView[] {
    const stickerMap = this.stickers.characterStickerMap
      ? this.stickers.characterStickerMap(characterId)
      : null
    const stickerViewCache = new Map<string, MessageStickerView>()
    const resolveSticker = (ref: StickerRef): MessageStickerView => {
      const cached = stickerViewCache.get(ref.id)
      if (cached) return cached
      const file = stickerMap
        ? (stickerMap.get(ref.id) ?? null)
        : this.stickers.characterSticker(characterId, ref.id)
      const view: MessageStickerView =
        !file || !this.stickers.characterFileExists(characterId, file.file)
          ? { ...ref, url: null }
          : { ...ref, url: this.stickers.characterUrl(characterId, file.file) }
      stickerViewCache.set(ref.id, view)
      return view
    }
    const audioExists = this.audio.createExistsChecker()
    const resolveVoice = (ref: MessageVoice): MessageVoiceView | null => {
      if (!audioExists(ref.file)) return null
      return {
        url: this.audio.url(ref.file),
        ...(ref.durationMs !== undefined ? { durationMs: ref.durationMs } : {}),
      }
    }
    return rows.map((row) => {
      if (!override || row.id !== override.messageId) {
        return toMessageView(row, resolveSticker, resolveVoice)
      }
      return toMessageView(
        {
          ...row,
          status: "streaming" as MessageStatus,
          data: {
            ...row.data,
            content: override.content,
            ...(override.segments.length > 0
              ? { segments: override.segments }
              : {}),
            ...(override.reasoning ? { reasoning: override.reasoning } : {}),
          },
        },
        resolveSticker,
        resolveVoice,
        override.voicePending,
      )
    })
  }

  previewOf(row: MessageRow | undefined): string {
    return previewText(row)
  }

  /** 列表预览：取最后一条有正文的消息（刚插入的流式占位不算） */
  preview(rows: MessageRow[]): string {
    for (let i = rows.length - 1; i >= 0; i -= 1) {
      const text = previewText(rows[i])
      if (text) return text
    }
    return ""
  }

  segment(
    characterId: number,
    segment: MessageSegment,
    pendingIds: ReadonlySet<string>,
  ): MessageSegmentView {
    if (segment.kind === "sticker") {
      return {
        id: segment.id,
        kind: "sticker",
        sticker: this.sticker(characterId, segment.sticker),
      }
    }
    const { voice, ...text } = segment
    if (!voice) {
      return pendingIds.has(segment.id) ? { ...text, voicePending: true } : text
    }
    const view = this.voice(voice)
    return view ? { ...text, voice: view } : text
  }

  segments(
    characterId: number,
    segments: MessageSegment[],
    pendingIds: ReadonlySet<string>,
  ): MessageSegmentView[] {
    return segments.map((segment) =>
      this.segment(characterId, segment, pendingIds),
    )
  }

  /** 贴纸引用 → 视图：行或文件已被删掉时 URL 为 null（旧消息仍保留 ID） */
  sticker(characterId: number, ref: StickerRef): MessageStickerView {
    const file = this.stickers.characterSticker(characterId, ref.id)
    if (!file) return { ...ref, url: null }
    if (!this.stickers.characterFileExists(characterId, file.file)) {
      return { ...ref, url: null }
    }
    return {
      ...ref,
      url: this.stickers.characterUrl(characterId, file.file),
    }
  }

  /** 语音文件丢了就省略 voice：文字仍在，渲染层自然回退文字气泡 */
  voice(ref: MessageVoice): MessageVoiceView | null {
    if (!this.audio.exists(ref.file)) return null
    return {
      url: this.audio.url(ref.file),
      ...(ref.durationMs !== undefined ? { durationMs: ref.durationMs } : {}),
    }
  }
}

export function titleFrom(text: string): string {
  const clean = text.replace(/\s+/g, " ").trim()
  const chars = Array.from(clean)
  return chars.length > TITLE_MAX_CHARS
    ? `${chars.slice(0, TITLE_MAX_CHARS).join("")}…`
    : clean
}

const TITLE_MAX_CHARS = 20
const PREVIEW_MAX_CHARS = 100

/** 列表预览：折叠换行与连续空白，超长按字符截断（CSS 再兜一层省略号） */
function previewText(row: MessageRow | undefined): string {
  if (!row) return ""
  const content = messageContent(row)
  // 纯贴纸消息没有正文：给列表一个能看懂的占位，而不是让预览停在上一条
  const text = content.trim()
    ? content
    : hasSticker(row)
      ? "[表情包]"
      : ""
  const collapsed = text.replace(/\s+/g, " ").trim()
  const chars = Array.from(collapsed)
  return chars.length > PREVIEW_MAX_CHARS
    ? `${chars.slice(0, PREVIEW_MAX_CHARS).join("")}…`
    : collapsed
}

function hasSticker(row: MessageRow): boolean {
  return segmentsOf(row.data).some((segment) => segment.kind === "sticker")
}

function toMessageView(
  row: {
    id: number
    sessionId: number
    seq: number
    role: MessageRole
    status: MessageStatus
    data: MessageData
    createdAt: string | null
  },
  resolveSticker: (ref: StickerRef) => MessageStickerView,
  resolveVoice: (ref: MessageVoice) => MessageVoiceView | null,
  /** 已入队合成、音频未就绪的段 id（只在流式期间由内存 run 提供） */
  voicePending?: ReadonlySet<string>,
): MessageView {
  return {
    id: row.id,
    sessionId: row.sessionId,
    seq: row.seq,
    role: row.role,
    status: row.status,
    content: row.data.content,
    ...(row.data.reasoning ? { reasoning: row.data.reasoning } : {}),
    segments: segmentsOf(row.data).map((segment) => {
      if (segment.kind === "sticker") {
        return {
          id: segment.id,
          kind: "sticker" as const,
          sticker: resolveSticker(segment.sticker),
        }
      }
      if (!segment.voice) {
        return voicePending?.has(segment.id)
          ? {
              id: segment.id,
              kind: segment.kind,
              text: segment.text,
              voicePending: true as const,
            }
          : { id: segment.id, kind: segment.kind, text: segment.text }
      }
      const { voice, ...text } = segment
      const view = resolveVoice(voice)
      return view ? { ...text, voice: view } : text
    }),
    createdAt: row.createdAt ?? "",
    ...(row.data.generation ? { generation: row.data.generation } : {}),
    ...(row.data.summary ? { summaryAnchor: true } : {}),
    ...(row.data.channel ? { channel: row.data.channel } : {}),
    ...(row.data.call ? { call: row.data.call } : {}),
  }
}
