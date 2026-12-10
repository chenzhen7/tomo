const MS_PER_CHARACTER = 250
const MIN_DURATION_MS = 2000
const MAX_DURATION_MS = 15000
const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" })

export function bubbleDurationMs(text: string): number {
  // 按可见字符计数，避免组合 emoji 被当作多个字；空白不增加阅读时间。
  let characters = 0
  for (const { segment } of segmenter.segment(text)) {
    if (!/^\s+$/u.test(segment)) characters++
  }
  return Math.min(
    MAX_DURATION_MS,
    Math.max(MIN_DURATION_MS, characters * MS_PER_CHARACTER),
  )
}
