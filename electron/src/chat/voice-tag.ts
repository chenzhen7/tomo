/**
 * 语音标记的解析：模型写在回复正文里的方括号英文描述（如 [sad]、[sighs]），
 * 以及 drama-3 的成对标签（<whisper>…</whisper>，只在 paired 模式处理）。
 *
 * 标记只给 TTS；展示正文、历史与摘要必须剥离。为避免误伤：
 * - 代码块 / 行内代码 / URL / Markdown 链接 / [sticker:...] 内不解析；
 * - 纯数字 [1]、空括号、超过 80 字符或带换行的括号不认定为标记；
 * - 至少含一个 ASCII 字母（Prompt 要求英文描述），避免把 [注] 这类正文删掉；
 * - drama-3 的成对标签按通用形状剥离，不枚举具体名字（厂商以后新增标签不用改代码）；
 *   代价是正文里形如 `<div>` 的尖括号也会被当成标签。
 *
 * 流式可见文本还要压住结尾未闭合的标记，等下一个分片补齐；
 * 最终仍不闭合的按普通文字显示。
 */

export const VOICE_TAG_MAX_LENGTH = 80

export interface VoiceTagOptions {
  /** 同时剥离 drama-3 的尖括号标签；只有 drama-3 轮次开启 */
  paired?: boolean
}

/** 方括号里的内容是否算语音标记（不含两侧括号） */
export function isVoiceTagContent(content: string): boolean {
  if (content.length === 0 || content.length > VOICE_TAG_MAX_LENGTH)
    return false
  if (content.includes("[") || content.includes("]")) return false
  if (/[\r\n]/.test(content)) return false
  if (!/[A-Za-z]/.test(content)) return false
  return true
}

/** 剥离正文里的语音标记。未闭合的 `[...]` / `<...` 按普通文字保留。 */
export function stripVoiceTags(
  raw: string,
  options: VoiceTagOptions = {},
): string {
  return scan(raw, false, options.paired === true)
}

/** 流式可见正文：完整标记剥掉；结尾未闭合、且看起来仍在拼写的标记先压住。 */
export function visibleVoiceText(
  raw: string,
  options: VoiceTagOptions = {},
): string {
  return scan(raw, true, options.paired === true)
}

function scan(raw: string, holdPartial: boolean, paired: boolean): string {
  let out = ""
  let i = 0
  let fenceChar: string | null = null
  let inlineTicks = 0

  const take = (end: number) => {
    out += raw.slice(i, end)
    i = end
  }

  while (i < raw.length) {
    const char = raw[i]

    // ---------------------------------------------------- 代码块内部
    if (fenceChar !== null) {
      if ((i === 0 || raw[i - 1] === "\n") && char === fenceChar) {
        const run = runLength(raw, i, fenceChar)
        if (run >= 3) {
          take(i + run)
          while (i < raw.length && raw[i] !== "\n") i += 1
          fenceChar = null
          continue
        }
      }
      take(i + 1)
      continue
    }

    // ---------------------------------------------------- 行内代码内部
    if (inlineTicks > 0) {
      if (char === "`") {
        const run = runLength(raw, i, "`")
        take(i + run)
        if (run === inlineTicks) inlineTicks = 0
        continue
      }
      take(i + 1)
      continue
    }

    // ---------------------------------------------------- 代码块起始
    if ((i === 0 || raw[i - 1] === "\n") && (char === "`" || char === "~")) {
      const run = runLength(raw, i, char)
      if (run >= 3) {
        take(i + run)
        fenceChar = char
        continue
      }
    }

    // ---------------------------------------------------- URL
    if (startsUrl(raw, i)) {
      let end = i
      while (end < raw.length && !/\s/.test(raw[end])) end += 1
      take(end)
      continue
    }

    // ---------------------------------------------------- 行内代码起始
    if (char === "`") {
      const run = runLength(raw, i, "`")
      take(i + run)
      inlineTicks = run
      continue
    }

    // ---------------------------------------------------- 成对标签（drama-3）
    if (paired && char === "<") {
      const end = pairedTagEnd(raw, i)
      if (end >= 0) {
        i = end
        continue
      }
      if (holdPartial && isPartialPairedTag(raw.slice(i))) return out
    }

    // ---------------------------------------------------- 方括号结构
    if (char === "[") {
      const close = raw.indexOf("]", i + 1)
      if (close >= 0) {
        const content = raw.slice(i + 1, close)
        // 贴纸标记与 Markdown 链接原样保留（链接里的 URL 也不能被扫描）
        if (content.startsWith("sticker:")) {
          take(close + 1)
          continue
        }
        if (raw[close + 1] === "(") {
          const end = raw.indexOf(")", close + 2)
          if (end < 0) {
            take(close + 1)
            continue
          }
          take(end + 1)
          continue
        }
        if (isVoiceTagContent(content)) {
          // 标记不进入可见正文
          i = close + 1
          continue
        }
        take(i + 1)
        continue
      }

      // 未闭合：可能是仍在流式拼接的标记
      if (holdPartial && looksLikePartialTag(raw.slice(i))) {
        return out
      }
      take(raw.length)
      continue
    }

    take(i + 1)
  }

  return out
}

function startsUrl(raw: string, i: number): boolean {
  if (raw.startsWith("http://", i) || raw.startsWith("https://", i)) return true
  if (!raw.startsWith("www.", i)) return false
  return i === 0 || !/[A-Za-z0-9]/.test(raw[i - 1])
}

/** 结尾未闭合的 `[...` 是否像英文标记（不能把普通正文里的 `[` 与 [1] 引用压住） */
function looksLikePartialTag(tail: string): boolean {
  return /^\[[A-Za-z0-9 ,.'!?_-]*$/.test(tail) && /[A-Za-z]/.test(tail.slice(1))
}

/**
 * drama-3 标签的通用形状：`<name>`、`</name>`、`<|name|>`。
 * 不枚举具体名字——厂商以后新增标签（语言、音素、说话人等）不用改代码。
 */
const PAIRED_TAG = /^<\/?[A-Za-z|][A-Za-z0-9_|:.-]*>/

/** 结尾未闭合的 `<...` 是否还在拼写标签（压住，避免流式闪现半截标签） */
const PARTIAL_PAIRED_TAG = /^<\/?(?:[A-Za-z|][A-Za-z0-9_|:.-]*)?$/

/** 当前位置若是一个完整的尖括号标签，返回它之后的下标 */
function pairedTagEnd(raw: string, start: number): number {
  const match = PAIRED_TAG.exec(raw.slice(start))
  return match ? start + match[0].length : -1
}

function isPartialPairedTag(tail: string): boolean {
  return PARTIAL_PAIRED_TAG.test(tail)
}

function runLength(text: string, start: number, char: string): number {
  let end = start
  while (end < text.length && text[end] === char) end += 1
  return end - start
}

/**
 * 增量语音标记过滤器：维护代码块/行内代码状态，仅扫描新到达分片与未闭合尾巴，
 * 避免单气泡流式期间每 token 从下标 0 重扫整段文本。
 */
export class VoiceTagFilter {
  private readonly paired: boolean
  private buffer = ""
  private fenceChar: string | null = null
  private inlineTicks = 0
  private inUrl = false
  private atLineStart = true

  constructor(options: VoiceTagOptions = {}) {
    this.paired = options.paired === true
  }

  push(chunk: string): string {
    if (!chunk) return ""
    const raw = this.buffer + chunk
    this.buffer = ""
    let out = ""
    let i = 0
    let emittedStart = 0

    const flushUpTo = (end: number) => {
      if (end > emittedStart) {
        out += raw.slice(emittedStart, end)
        this.atLineStart = raw[end - 1] === "\n"
      }
      i = end
      emittedStart = end
    }

    const skipTo = (end: number) => {
      if (i > emittedStart) out += raw.slice(emittedStart, i)
      if (end > i) this.atLineStart = raw[end - 1] === "\n"
      i = end
      emittedStart = end
    }

    const holdTail = () => {
      if (i > emittedStart) out += raw.slice(emittedStart, i)
      this.buffer = raw.slice(i)
    }

    while (i < raw.length) {
      const char = raw[i]
      const lineStart = i === 0 ? this.atLineStart : raw[i - 1] === "\n"

      if (this.inUrl) {
        if (/\s/.test(char)) {
          this.inUrl = false
          flushUpTo(i + 1)
          continue
        }
        i += 1
        continue
      }

      if (this.fenceChar !== null) {
        if (lineStart && char === this.fenceChar) {
          const run = runLength(raw, i, this.fenceChar)
          if (run >= 3) {
            flushUpTo(i + run)
            while (i < raw.length && raw[i] !== "\n") i += 1
            emittedStart = i
            this.fenceChar = null
            continue
          }
          if (i + run === raw.length) {
            holdTail()
            return out
          }
        }
        i += 1
        continue
      }

      if (this.inlineTicks > 0) {
        if (char === "`") {
          const run = runLength(raw, i, "`")
          if (i + run === raw.length) {
            holdTail()
            return out
          }
          flushUpTo(i + run)
          if (run === this.inlineTicks) this.inlineTicks = 0
          continue
        }
        i += 1
        continue
      }

      if (lineStart && (char === "`" || char === "~")) {
        const run = runLength(raw, i, char)
        if (run >= 3) {
          flushUpTo(i + run)
          this.fenceChar = char
          continue
        }
        if (i + run === raw.length) {
          holdTail()
          return out
        }
      }

      if (startsUrl(raw, i)) {
        this.inUrl = true
        let end = i
        while (end < raw.length && !/\s/.test(raw[end])) end += 1
        if (end < raw.length) this.inUrl = false
        flushUpTo(end)
        continue
      }
      if (isPartialUrlPrefix(raw, i)) {
        holdTail()
        return out
      }

      if (char === "`") {
        const run = runLength(raw, i, "`")
        if (i + run === raw.length) {
          holdTail()
          return out
        }
        flushUpTo(i + run)
        this.inlineTicks = run
        continue
      }

      if (this.paired && char === "<") {
        const end = pairedTagEnd(raw, i)
        if (end >= 0) {
          skipTo(end)
          continue
        }
        if (isPartialPairedTag(raw.slice(i))) {
          holdTail()
          return out
        }
      }

      if (char === "[") {
        const close = raw.indexOf("]", i + 1)
        if (close >= 0) {
          const content = raw.slice(i + 1, close)
          if (content.startsWith("sticker:")) {
            flushUpTo(close + 1)
            continue
          }
          if (raw[close + 1] === "(") {
            const end = raw.indexOf(")", close + 2)
            if (end < 0) {
              // 链接 URL 可能跨分片：暂时压住避免把链接内的 [x] 误判成标记
              holdTail()
              return out
            }
            flushUpTo(end + 1)
            continue
          }
          if (close + 1 === raw.length) {
            // 紧随 `]` 的下一个分片可能是 `(`（Markdown 链接）
            if (isVoiceTagContent(content)) {
              holdTail()
              return out
            }
            flushUpTo(i + 1)
            continue
          }
          if (isVoiceTagContent(content)) {
            skipTo(close + 1)
            continue
          }
          i += 1
          continue
        }
        const tail = raw.slice(i)
        if (tail === "[" || looksLikePartialTag(tail)) {
          holdTail()
          return out
        }
        i += 1
        continue
      }

      i += 1
    }

    flushUpTo(raw.length)
    return out
  }
}

function isPartialUrlPrefix(raw: string, i: number): boolean {
  const tail = raw.slice(i)
  if (tail.length >= 8) return false
  if ("http://".startsWith(tail) || "https://".startsWith(tail)) return true
  if ("www.".startsWith(tail)) {
    return i === 0 || !/[A-Za-z0-9]/.test(raw[i - 1])
  }
  return false
}
