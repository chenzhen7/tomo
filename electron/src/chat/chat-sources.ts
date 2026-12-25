/**
 * 聊天服务向外的窄接口：模型、Provider、贴纸、语音、情绪。
 *
 * 由 main.ts 的装配层实现，聊天侧各模块只依赖自己用到的那几件事。
 */

import type {
  ChatModelConfig,
  ProviderConfig,
} from "../../../src/shared/providers"
import type { EmotionView } from "../../../src/shared/chat"
import type { AffinityStage, AffinityView } from "../../../src/shared/affinity"
import type { ChatStreamEvent } from "./provider/types"
import type { ProviderStreamRequest } from "./provider/ProviderRegistry"
import type { VoiceJob, VoiceRound } from "./tts/types"

export interface ChatModelSource {
  resolveChatModel(): ChatModelConfig
}

export interface ChatProviderSource {
  config(providerId: string): ProviderConfig
  stream(
    providerId: string,
    request: ProviderStreamRequest,
  ): AsyncIterable<ChatStreamEvent>
}

/** 贴纸库的窄接口：只暴露聊天需要的那几件事（目录、解析、URL） */
export interface ChatStickerFile {
  file: string
}

export interface ChatStickerSource {
  /** 角色贴纸 ID（Prompt 目录） */
  characterIds(characterId: number): string[]
  /** 批量获取角色贴纸映射（视图构建一次查询，避免 N+1） */
  characterStickerMap?(characterId: number): Map<string, ChatStickerFile>
  /** 按 ID 查文件；没有该 ID 返回 null */
  characterSticker(characterId: number, id: string): ChatStickerFile | null
  characterFileExists(characterId: number, file: string): boolean
  characterUrl(characterId: number, file: string): string
}

/** 语音通道的窄接口：TtsService 负责骰子/队列/落盘，聊天侧只决定何时入队与如何挂回消息 */
export interface ChatVoiceSource {
  prepareRound(characterId: number, random: () => number): VoiceRound | null
  enqueue(job: VoiceJob): void
  removeMessage(characterId: number, sessionId: number, messageId: number): void
  removeSession(characterId: number, sessionId: number): void
  removeCharacter(characterId: number): void
  shutdown(): void
}

/** 亲密度通道的窄接口：只读阶段用于 Prompt，生成完成后计一次分 */
export interface ChatAffinitySource {
  stage(characterId: number): AffinityStage
  view(characterId: number): AffinityView
  observeGeneration(characterId: number, stickerSent: boolean): void
}

/** 情绪通道的窄接口：聊天侧只负责「读当前标签 / 生成完成后触发 / 删会话时清理」 */
export interface ChatEmotionSource {
  get(sessionId: number): EmotionView | null
  observe(sessionId: number, userText: string, replyText: string): void
  forget(sessionId: number): void
  shutdown(): void
}
