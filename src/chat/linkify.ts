/**
 * 纯文本气泡里的裸 URL 识别（渲染层专用）。
 *
 * 只认 http(s)：消息是纯文本，不解析任何 Markdown 语法；URL 截到空白/尖括号/引号为止，
 * 末尾紧贴的中英文标点不算链接的一部分。流式期间 URL 可能还是半截，下一帧会自然修正。
 */

export type LinkPart =
  | { kind: "text"; text: string }
  | { kind: "link"; text: string; href: string }

const URL_PATTERN = /https?:\/\/[^\s<>"']+/gi

/** URL 后面紧跟的句子标点；右括号要成对判断，不能一律删 */
const TRAILING_PUNCTUATION = new Set([
  ..."。，、；：！？,.!?;:…'\"”’）】」』》〉］",
])

export function splitLinks(text: string): LinkPart[] {
  if (!text) return []
  // 快速路径：不含 http(s):// 的气泡直接跳过正则与 URL 校验
  if (!/https?:\/\//i.test(text)) return [{ kind: "text", text }]

  const parts: LinkPart[] = []
  let cursor = 0

  const pushText = (value: string) => {
    if (!value) return
    const last = parts.at(-1)
    if (last?.kind === "text") last.text += value
    else parts.push({ kind: "text", text: value })
  }

  for (const match of text.matchAll(URL_PATTERN)) {
    const start = match.index ?? 0
    const raw = match[0]
    const url = trimTrailing(raw)
    if (!isHttpUrl(url)) continue

    pushText(text.slice(cursor, start))
    parts.push({ kind: "link", text: url, href: url })
    // 被剔掉的末尾标点原样还给正文，不能吞掉
    pushText(raw.slice(url.length))
    cursor = start + raw.length
  }

  pushText(text.slice(cursor))
  return parts
}

function trimTrailing(url: string): string {
  let end = url.length
  while (end > 0) {
    const char = url[end - 1]
    if (TRAILING_PUNCTUATION.has(char)) {
      end -= 1
      continue
    }
    // Wikipedia 一类 URL 自带成对括号；多出来的右括号才是句子标点
    if (
      char === ")" &&
      countChar(url.slice(0, end), "(") < countChar(url.slice(0, end), ")")
    ) {
      end -= 1
      continue
    }
    if (
      char === "]" &&
      countChar(url.slice(0, end), "[") < countChar(url.slice(0, end), "]")
    ) {
      end -= 1
      continue
    }
    break
  }
  return url.slice(0, end)
}

function countChar(text: string, char: string): number {
  let count = 0
  for (const current of text) {
    if (current === char) count += 1
  }
  return count
}

/** 只是校验候选串：不合法就当普通文本，不是吞运行时异常 */
function isHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url)
    return (
      (parsed.protocol === "http:" || parsed.protocol === "https:") &&
      parsed.hostname.length > 0
    )
  } catch {
    return false
  }
}
