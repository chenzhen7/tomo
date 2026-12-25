/**
 * 角色贴纸标记的纯文本处理：`[sticker:ID]`。
 *
 * 单气泡模式流式期间用它算可见正文：只隐藏**末尾可能还在拼接**的标记
 * （含 `[sticker:` 的一截前缀），界面不闪现标记；已经完整的标记也照样剥掉。
 * 多气泡模式由 segment-splitter 统一处理，不经过这里。
 *
 * ID 允许中文，所以不能用只匹配 ASCII 的正则。
 */

const TAG_REGEX = /\[sticker:([^\]]*)\]/g
const PREFIX = "[sticker:"

/** 去掉所有完整标记后的正文（不 trim） */
export function stripStickerTags(text: string): string {
  return text.replace(TAG_REGEX, "")
}

/**
 * 流式可见文本：完整标记直接剥掉；末尾未完成的标记（或只是 `[sticker:` 的前缀）
 * 先压住不显示——它会随下一个分片补齐或被判定为普通文字后放出来。
 */
export function visibleStickerText(raw: string): string {
  const cut = hiddenTailStart(raw)
  return stripStickerTags(cut >= 0 ? raw.slice(0, cut) : raw)
}

/** 末尾需要压住的起点；-1 = 没有 */
function hiddenTailStart(raw: string): number {
  const index = raw.lastIndexOf("[")
  if (index < 0) return -1
  const tail = raw.slice(index)
  if (tail.includes("]")) return -1
  return tail.startsWith(PREFIX) || PREFIX.startsWith(tail) ? index : -1
}

/**
 * 增量贴纸标记过滤器：单气泡流式期间只扫描新到达的尾巴，
 * 避免每 token 从下标 0 重扫整段累积文本（O(L) 总量）。
 */
export class StickerTagFilter {
  private buffer = ""

  push(chunk: string): string {
    if (!chunk) return ""
    const raw = this.buffer + chunk
    this.buffer = ""
    let out = ""
    let cursor = 0

    while (cursor < raw.length) {
      const open = raw.indexOf("[", cursor)
      if (open < 0) {
        out += raw.slice(cursor)
        break
      }
      if (open > cursor) out += raw.slice(cursor, open)
      const close = raw.indexOf("]", open + 1)
      if (close < 0) {
        const tail = raw.slice(open)
        if (tail.startsWith(PREFIX) || PREFIX.startsWith(tail)) {
          this.buffer = tail
          break
        }
        out += raw[open]
        cursor = open + 1
        continue
      }
      if (raw.startsWith(PREFIX, open)) {
        cursor = close + 1
        continue
      }
      out += raw[open]
      cursor = open + 1
    }

    return out
  }
}
