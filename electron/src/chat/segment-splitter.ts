/**
 * 多气泡切分：把模型输出流切成「完整文本段 + 贴纸段」。
 *
 * 只按句末标点与换行切，不按长度硬切；代码块 / 行内代码 / URL / Markdown 链接内的
 * 标点不切，语音标记 [英文描述] 整体跳过也不切。多气泡下气泡本身就是一句话，段末的
 * 「。」去掉；省略号与波浪线是句内语气停顿，不参与切分，也不单独成段（段首的「……」
 * 跟本行正文一起）。
 * 文本段拼接恒等于 content（只写单测/开发断言，不做运行时校验）。
 * 多气泡关闭时只在结束时产出一条文本段，贴纸段归到最后。
 *
 * 增量协议：push 只吐出「已定稿」的段，未说完的尾巴留在内部，下一个分片继续扫描；
 * 已消费的正文不会再被扫描第二次。
 */

import {
  isValidStickerId,
  type MessageSegment,
} from "../../../src/shared/chat"
import { isVoiceTagContent, stripVoiceTags } from "./voice-tag"

/** 每条回复最多几条文本气泡（贴纸段不计入；超出部分并入最后一条） */
export const MAX_TEXT_SEGMENTS = 5

const STICKER_PREFIX = "[sticker:"

/** 句末标点：这些字符的连续串作为一个切分边界。省略号/波浪线只表示停顿，不切 */
const SENTENCE_END = new Set(["。", "！", "？", "!", "?"])

/** 句末标点后的收尾符号跟着前一段走 */
const CLOSERS = new Set(["”", "’", "」", "』", "）", ")", "】"])

export interface SegmentSplitterOptions {
  /** false = 不按句切分，结束时合并成一条文本段、贴纸归末尾 */
  multiBubble: boolean
  /** true = 识别 [英文描述] 语音标记：展示正文剥离，原文留给 TTS */
  voiceTags?: boolean
  /** true = 同时识别 drama-3 的尖括号标签（<whisper>…</whisper> 等） */
  pairedTags?: boolean
  /**
   * 贴纸门控：ID 合法、属于当前角色且频率掷骰通过才返回 true。
   * `hasText` = 标记之前已经有正文；纯贴纸回复据此跳过频率门控。
   */
  acceptSticker: (id: string, hasText: boolean) => boolean
  /** 标记被丢弃（非法 / 未知 / 频率拒绝 / 已有一张），供调用方记日志 */
  onStickerDropped?: (id: string) => void
  newId?: () => string
}

export interface SplitterUpdate {
  /** 本次新增或更新的段；调用方按 id upsert */
  changed: MessageSegment[]
  /** 当前全部段 */
  segments: MessageSegment[]
  /** 文本段拼接（content；不含贴纸标记） */
  content: string
}

type ScanEvent =
  | { kind: "text"; text: string }
  | { kind: "sticker"; id: string }
  | { kind: "cut" }

export class SegmentSplitter {
  private readonly options: SegmentSplitterOptions
  /** 已定稿的段；ChatGenerationService 直接落库、ChatViewFactory 组装视图（只读语义，不要再 push） */
  readonly segments: MessageSegment[] = []
  private readonly reported = new Map<string, MessageSegment>()
  /** 段的 TTS 原文（含语音标记）；展示正文在 segment.text，落库只存后者 */
  private readonly ttsTextById = new Map<string, string>()
  private raw = ""
  private textCount = 0
  private stickerCount = 0
  private seq = 0
  private finished = false

  constructor(options: SegmentSplitterOptions) {
    this.options = options
  }

  get content(): string {
    return this.segments
      .filter(
        (segment): segment is Extract<MessageSegment, { kind: "text" }> =>
          segment.kind === "text",
      )
      .map((segment) => segment.text)
      .join("")
  }

  /** 某段交给 TTS 的原文（含标记）；没有该段返回 undefined */
  ttsTextOf(segmentId: string): string | undefined {
    return this.ttsTextById.get(segmentId)
  }

  /** 最后一段是否还可能被后续文本合并（只有段数到上限后才会回填最后一条） */
  get lastTextExpandable(): boolean {
    return (
      this.textCount >= MAX_TEXT_SEGMENTS &&
      this.segments.at(-1)?.kind === "text"
    )
  }

  push(chunk: string): SplitterUpdate {
    if (this.finished) throw new Error("多气泡切分器已结束")
    this.raw += chunk
    // 单气泡模式不消费任何正文：结束时一次性扫描，保证文本合并成一条
    if (this.options.multiBubble) this.scan(false)
    return this.update()
  }

  finish(): SplitterUpdate {
    if (this.finished) throw new Error("多气泡切分器已结束")
    this.scan(true)
    this.finished = true
    return this.update()
  }

  private update(): SplitterUpdate {
    const changed = [...this.reported.values()]
    this.reported.clear()
    return { changed, segments: [...this.segments], content: this.content }
  }

  /**
   * 扫描 raw：
   * - 遇到句末标点/换行 → 产出一个切分边界；
   * - 遇到完整 `[sticker:ID]` → 按门控结果产出贴纸段或直接删掉标记；
   * - 半截标记/链接/URL 先压住，等下一个分片补全。
   * 扫描结束后只保留「已消费边界之后」的尾巴，已消费部分不会再被扫描。
   */
  private scan(final: boolean): void {
    let buf = this.raw
    let i = 0
    let textStart = 0
    let consumed = 0
    let fenceChar: string | null = null
    let inlineTicks = 0
    const events: ScanEvent[] = []
    const hasTextBefore = (index: number): boolean =>
      this.hasText() ||
      buf.slice(textStart, index).trim().length > 0 ||
      events.some(
        (event) => event.kind === "text" && event.text.trim().length > 0,
      )

    const pushText = (end: number) => {
      if (end > textStart) {
        events.push({ kind: "text", text: buf.slice(textStart, end) })
      }
    }

    /** 返回 true = 这个边界真的产出了一段文本；纯空白 / 纯标点的边界留给下一段 */
    const cut = (end: number): boolean => {
      const text = buf.slice(textStart, end)
      if (![...text].some((char) => !isNonContent(char))) return false
      pushText(end)
      events.push({ kind: "cut" })
      return true
    }

    while (i < buf.length) {
      const char = buf[i]

      // ---------------------------------------------------- 代码块内部
      if (fenceChar !== null) {
        if ((i === 0 || buf[i - 1] === "\n") && char === fenceChar) {
          const run = runLength(buf, i, fenceChar)
          if (run >= 3) {
            i += run
            while (i < buf.length && buf[i] !== "\n") i += 1
            fenceChar = null
            continue
          }
        }
        i += 1
        continue
      }

      // ---------------------------------------------------- 行内代码内部
      if (inlineTicks > 0) {
        if (char === "`") {
          const run = runLength(buf, i, "`")
          i += run
          if (run === inlineTicks) inlineTicks = 0
        } else {
          i += 1
        }
        continue
      }

      // ---------------------------------------------------- 代码块起始
      if (
        (i === 0 || buf[i - 1] === "\n") &&
        (char === "`" || char === "~")
      ) {
        const run = runLength(buf, i, char)
        if (run >= 3) {
          fenceChar = char
          i += run
          continue
        }
      }

      // ---------------------------------------------------- 贴纸标记
      if (char === "[" && buf.startsWith(STICKER_PREFIX, i)) {
        const close = buf.indexOf("]", i + STICKER_PREFIX.length)
        if (close < 0) {
          if (final) {
            pushText(i)
            buf = buf.slice(0, i)
            textStart = buf.length
          }
          break
        }
        const id = buf.slice(i + STICKER_PREFIX.length, close).trim()
        const accepted =
          isValidStickerId(id) && this.acceptSticker(id, hasTextBefore(i))
        if (accepted) {
          pushText(i)
          events.push({ kind: "sticker", id })
          buf = buf.slice(0, i) + buf.slice(close + 1)
          textStart = i
          consumed = i
          continue
        }
        // 丢弃标记：删掉它，前后正文重新相邻；不清空已累积的正文
        this.options.onStickerDropped?.(id)
        buf = buf.slice(0, i) + buf.slice(close + 1)
        continue
      }

      // ---------------------------------------------------- 半截贴纸标记
      if (char === "[" && STICKER_PREFIX.startsWith(buf.slice(i))) {
        if (!final) break
        pushText(i)
        buf = buf.slice(0, i)
        textStart = buf.length
        break
      }

      // ---------------------------------------------------- 行内代码起始
      if (char === "`") {
        const run = runLength(buf, i, "`")
        inlineTicks = run
        i += run
        continue
      }

      // ---------------------------------------------------- URL
      if (
        char === "h" &&
        (buf.startsWith("http://", i) || buf.startsWith("https://", i))
      ) {
        let end = i
        while (end < buf.length && !isWhitespace(buf[end])) end += 1
        if (end >= buf.length && !final) break
        i = end
        continue
      }

      // ---------------------------------------------------- Markdown 链接 / 语音标记
      if (char === "[") {
        const close = buf.indexOf("]", i + 1)
        if (close < 0) {
          if (!final) break
          i += 1
          continue
        }
        if (close === buf.length - 1 && !final) break
        if (buf[close + 1] === "(") {
          const end = buf.indexOf(")", close + 2)
          if (end < 0) {
            if (!final) break
            i += 1
            continue
          }
          i = end + 1
          continue
        }
        // 整个标记跳过去，避免里面的标点触发切分；标记保留在原文里供 TTS 使用
        if (
          this.options.voiceTags &&
          isVoiceTagContent(buf.slice(i + 1, close))
        ) {
          i = close + 1
          continue
        }
        i += 1
        continue
      }

      // ---------------------------------------------------- 切分边界
      if (this.options.multiBubble) {
        if (char === "\n") {
          let end = i
          while (
            end < buf.length &&
            (buf[end] === "\n" || buf[end] === "\r")
          ) {
            end += 1
          }
          if (
            end >= buf.length &&
            buf[end - 1] === "\r" &&
            !final
          ) {
            break
          }
          if (cut(end)) {
            textStart = end
            consumed = end
          }
          i = end
          continue
        }
        if (SENTENCE_END.has(char)) {
          let end = i
          while (end < buf.length && SENTENCE_END.has(buf[end])) end += 1
          while (end < buf.length && CLOSERS.has(buf[end])) end += 1
          if (end >= buf.length && !final) break
          if (cut(end)) {
            textStart = end
            consumed = end
          }
          i = end
          continue
        }
      }

      i += 1
    }

    if (final) {
      pushText(buf.length)
      this.raw = ""
    } else {
      this.raw = buf.slice(consumed)
    }
    this.materialize(events, final)
  }

  private materialize(events: ScanEvent[], final: boolean): void {
    if (!this.options.multiBubble) {
      let text = ""
      let stickerId: string | null = null
      for (const event of events) {
        if (event.kind === "text") text += event.text
        else if (event.kind === "sticker" && stickerId === null) {
          stickerId = event.id
        }
      }
      const clean = this.options.voiceTags
        ? stripVoiceTags(text, { paired: this.options.pairedTags === true })
        : text
      if (clean.trim()) this.addTextSegment(clean.trimStart(), text.trimStart())
      if (stickerId !== null) this.addStickerSegment(stickerId)
      return
    }

    let text = ""
    for (const event of events) {
      if (event.kind === "text") {
        text += event.text
        continue
      }
      if (event.kind === "cut") {
        this.flushText(text)
        text = ""
        continue
      }
      this.flushText(text)
      text = ""
      this.addStickerSegment(event.id)
    }
    if (final) this.flushText(text)
  }

  private flushText(rawText: string): void {
    const clean = this.options.voiceTags
      ? stripVoiceTags(rawText, { paired: this.options.pairedTags === true })
      : rawText
    // 一句气泡说完就结束，句号是书面语残留；问号感叹号等带语气，保留。
    // 开头的空白（模型常在开头带 \n\n）不进入气泡，也不送进 TTS；尾部换行按既有契约留在前一段。
    const visible = stripTrailingPeriod(clean).trimStart()
    if (!visible.trim()) return
    // TTS 原文与展示正文保持同一句末处理，只额外保留语气标记
    const rawVisible = stripTrailingPeriod(rawText).trimStart()
    if (this.textCount < MAX_TEXT_SEGMENTS) {
      this.addTextSegment(visible, rawVisible)
      return
    }
    const last = this.segments.at(-1)
    if (last?.kind === "text") {
      last.text += visible
      this.ttsTextById.set(
        last.id,
        (this.ttsTextById.get(last.id) ?? "") + rawVisible,
      )
      this.reported.set(last.id, { ...last })
      return
    }
    // 最后一段是贴纸时不能回填到贴纸前面，否则顺序会错；宁可多一条
    this.addTextSegment(visible, rawVisible)
  }

  private addTextSegment(text: string, rawText: string): void {
    const segment: MessageSegment = {
      id: this.nextId(),
      kind: "text",
      text,
    }
    this.segments.push(segment)
    this.ttsTextById.set(segment.id, rawText)
    this.textCount += 1
    this.reported.set(segment.id, segment)
  }

  private addStickerSegment(id: string): void {
    const segment: MessageSegment = {
      id: this.nextId(),
      kind: "sticker",
      sticker: { id },
    }
    this.segments.push(segment)
    this.stickerCount += 1
    this.reported.set(segment.id, segment)
  }

  private acceptSticker(id: string, hasText: boolean): boolean {
    if (this.stickerCount >= 1) return false
    return this.options.acceptSticker(id, hasText)
  }

  private hasText(): boolean {
    return this.segments.some(
      (segment) => segment.kind === "text" && segment.text.trim().length > 0,
    )
  }

  private nextId(): string {
    if (this.options.newId) return this.options.newId()
    this.seq += 1
    return `seg-${this.seq}`
  }
}

/** 「你好。」→「你好」；句号在收尾引号里时只删句号、留下引号 */
function stripTrailingPeriod(text: string): string {
  return text.replace(/。+([”’」』）)】]*)(\s*)$/, "$1$2")
}

function runLength(text: string, start: number, char: string): number {
  let end = start
  while (end < text.length && text[end] === char) end += 1
  return end - start
}

/** 不构成正文的字符：空白、句末标点、收尾符号、省略号与波浪线 */
function isNonContent(char: string): boolean {
  return (
    /\s/.test(char) ||
    SENTENCE_END.has(char) ||
    CLOSERS.has(char) ||
    char === "…" ||
    char === "~" ||
    char === "～"
  )
}

function isWhitespace(char: string): boolean {
  return /\s/.test(char)
}
