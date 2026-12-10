import type { EmotionLabel, EmotionView } from "@/shared/chat"

/** 一条情绪变化：挂在触发它的那条回复下方（内存态，不落库） */
export interface EmotionChange {
  afterMessageId: number | null
  from: EmotionLabel | null
  to: EmotionLabel
}

/** 标签没变时没有可展示的变化；首次分类 from 为 null */
export function emotionChangeOf(
  previous: EmotionView | null,
  next: EmotionView,
  afterMessageId: number | null,
): EmotionChange | null {
  if (previous?.label === next.label) return null
  return {
    afterMessageId,
    from: previous?.label ?? null,
    to: next.label,
  }
}
