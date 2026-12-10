/**
 * 一轮生成的语音记账：哪些段已入队 / 仍占位、本轮发了几条、失败提示是否已发。
 *
 * 只做决策，不碰合成队列与落盘——真正 enqueue、挂载消息仍由 ChatGenerationService 完成，
 * 这样占位/上限/去重规则可以脱离聊天主流程单独测试。
 */

import {
  VOICE_MAX_PER_ROUND,
  voiceTextEligibility,
} from "../../../../src/shared/tts"
import type { MessageSegment } from "../../../../src/shared/chat"
import type { VoiceRound } from "./types"

type TextSegment = Extract<MessageSegment, { kind: "text" }>

export class RunVoiceState {
  private readonly round: VoiceRound | null
  /** 多气泡每轮最多六条，单气泡一条（失败不补位） */
  private readonly cap: number
  private readonly enqueued = new Set<string>()
  private readonly pendingIds = new Set<string>()
  private count = 0
  private errorNotified = false

  constructor(round: VoiceRound | null, multiBubble: boolean) {
    this.round = round
    this.cap = multiBubble ? VOICE_MAX_PER_ROUND : 1
  }

  /** 本轮冻结的语音配置；null = 纯文字 */
  get config(): VoiceRound | null {
    return this.round
  }

  /** 已入队、音频未就绪的段 id：渲染层据此先占位成语音气泡 */
  get pending(): ReadonlySet<string> {
    return this.pendingIds
  }

  /**
   * 选出本次新入队的合格文本段。段数到上限后最后一段还会被后续文本合并，
   * 那一段留到 final 再入队。
   */
  claim(
    segments: MessageSegment[],
    final: boolean,
    lastTextExpandable: boolean,
  ): TextSegment[] {
    if (!this.round) return []
    const candidates =
      final || !lastTextExpandable ? segments : segments.slice(0, -1)
    const claimed: TextSegment[] = []
    for (const segment of candidates) {
      if (this.count >= this.cap) break
      if (segment.kind !== "text") continue
      if (this.enqueued.has(segment.id)) continue
      if (!voiceTextEligibility(segment.text).ok) continue
      this.enqueued.add(segment.id)
      this.pendingIds.add(segment.id)
      this.count += 1
      claimed.push(segment)
    }
    return claimed
  }

  /** 合成完成/放弃：撤掉占位；返回它此前是否处于占位 */
  settle(segmentId: string): boolean {
    return this.pendingIds.delete(segmentId)
  }

  /** 每轮只提示一次合成失败 */
  claimErrorNotice(): boolean {
    if (this.errorNotified) return false
    this.errorNotified = true
    return true
  }
}
