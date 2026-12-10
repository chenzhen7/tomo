/**
 * EventProcessor 与 EventNoticeService 之间的窄接口。
 *
 * 拆成独立文件是为了让门控层不依赖生成实现（Provider/TTS/磁盘），单测可以只塞一个存根。
 */

import type { EventAiFailureStage } from "../../../../src/shared/event-ai"
import type { HookEnvelope } from "../../../../src/shared/types"

export type EventNoticeResult =
  /** 已落盘、可播放；`url` 是完整 tomo-res://event-audio/... */
  | { ok: true; url: string; text: string }
  /** 任一环节失败：不发声、不写表；`message` 进运行日志 */
  | { ok: false; stage: EventAiFailureStage; message: string }

export interface EventAiRunner {
  /** 生成中（含模型调用、合成、落盘）视为占用，沿用冷却/队列规则 */
  isBusy(): boolean
  generate(env: HookEnvelope): Promise<EventNoticeResult>
}
