/**
 * 人格提示词的展示切块（只用于阅读排版与摘要，不改动存储内容）。
 *
 * 人格是给模型的系统提示词，不保证任何格式；这里只认两种最不会误伤的约定：
 * `【小节】` 与行首 `-` / `·` / `•` 列表，其余按空行分段落原样保留。
 * 不做 Markdown 渲染——`#`、`**` 在人格里可能只是普通字符。
 */
export type PersonaBlock =
  | { kind: "heading"; text: string }
  | { kind: "paragraph"; text: string }
  | { kind: "bullet"; text: string }

const HEADING = /^【(.+)】$/
const BULLET = /^[-·•]\s*/

/** 取人格的第一句非标题摘要（超过 maxChars 截断）；无内容返回 null */
export function personaExcerpt(
  persona: string | null,
  maxChars = 72,
): string | null {
  const lines = (persona ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
  if (lines.length === 0) return null
  const chosen =
    lines.find((line) => !HEADING.test(line))?.replace(BULLET, "") ?? lines[0]
  const chars = Array.from(chosen)
  return chars.length > maxChars
    ? `${chars.slice(0, maxChars).join("")}…`
    : chosen
}

export function parsePersonaBlocks(text: string): PersonaBlock[] {
  const blocks: PersonaBlock[] = []
  // 连续普通行合成一段：硬换行常出现在从角色卡转写来的长段落里，逐行分段会碎成很多小段
  let paragraph: string[] = []

  const flush = () => {
    if (paragraph.length === 0) return
    blocks.push({ kind: "paragraph", text: paragraph.join("\n") })
    paragraph = []
  }

  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line) {
      flush()
      continue
    }

    const heading = HEADING.exec(line)
    if (heading) {
      flush()
      blocks.push({ kind: "heading", text: heading[1] })
      continue
    }

    if (BULLET.test(line)) {
      flush()
      blocks.push({ kind: "bullet", text: line.replace(BULLET, "") })
      continue
    }

    paragraph.push(line)
  }
  flush()

  return blocks
}
