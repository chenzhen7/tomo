/**
 * 人格提示词的展示切块（只用于市场详情阅读，不改动存储内容）。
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
