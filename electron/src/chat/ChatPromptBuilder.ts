/**
 * ChatService 的 Prompt 取数层：把书签之后的历史、摘要、记忆、贴纸目录取出来，
 * 交给 PromptAssembler 组装。本文件只管「取什么」，槽位/缓存断点/出站形状全在组装器。
 */

import {
  type CharacterRepository,
  type CharacterRow,
} from "../database/repository/CharacterRepository"
import {
  messagePromptTextOf,
  type MessageRepository,
  type MessageRow,
} from "../database/repository/MessageRepository"
import type { SettingsRepository } from "../database/repository/SettingsRepository"
import type { ChatModelConfig } from "../../../src/shared/providers"
import { buildChatTimeContext } from "../../../src/shared/nudge"
import type { MemoryService } from "./MemoryService"
import {
  calibrationKey,
  type TokenEstimator,
} from "./TokenEstimator"
import {
  PromptAssembler,
  type AssembledPrompt,
  type PromptAssemblyInput,
  type PromptHistoryMessage,
} from "./PromptAssembler"
import type {
  ChatAffinitySource,
  ChatStickerSource,
} from "./chat-sources"
import type { VoiceStyleInput } from "./voice-style"

export interface ChatPromptBuilderDeps {
  messages: MessageRepository
  characters: CharacterRepository
  settings: SettingsRepository
  stickers: ChatStickerSource
  memories: MemoryService
  affinity: ChatAffinitySource
  estimator: TokenEstimator
  /** 本轮要注入的工作快照（槽位 5）；null = 新鲜度超出窗口 / 无内容 */
  workContext: () => string | null
  now?: () => Date
}

export class ChatPromptBuilder {
  private readonly messages: MessageRepository
  private readonly characters: CharacterRepository
  private readonly settings: SettingsRepository
  private readonly stickers: ChatStickerSource
  private readonly memories: MemoryService
  private readonly affinity: ChatAffinitySource
  private readonly estimator: TokenEstimator
  private readonly workContext: () => string | null
  private readonly now: () => Date
  private readonly assembler: PromptAssembler

  constructor(deps: ChatPromptBuilderDeps) {
    this.messages = deps.messages
    this.characters = deps.characters
    this.settings = deps.settings
    this.stickers = deps.stickers
    this.memories = deps.memories
    this.affinity = deps.affinity
    this.estimator = deps.estimator
    this.workContext = deps.workContext
    this.now = deps.now ?? (() => new Date())
    this.assembler = new PromptAssembler(deps.estimator)
  }

  /** 取书签之后的消息与书签摘要交给组装器；不再做预算裁剪 */
  build(
    sessionId: number,
    character: CharacterRow,
    model: ChatModelConfig,
    options: {
      excludeMessageId?: number
      voiceStyle?: VoiceStyleInput
      /** 通话轮次：不注入贴纸目录，并追加口语短句指令 */
      callMode?: boolean
    } = {},
  ): AssembledPrompt {
    const { rows, anchor } = this.rowsOf(sessionId)
    const historyRows = rows.filter(
      (row) => row.id !== options.excludeMessageId,
    )
    // 「上次和用户说话」= 本轮之前最近一条 user；重答时本轮 user 仍在历史里
    const current = historyRows.at(-1)
    return this.assembler.build({
      ...this.commonInput(character, model, anchor),
      ...(options.callMode ? { stickerIds: [], callMode: true } : {}),
      ...(options.voiceStyle ? { voiceStyle: options.voiceStyle } : {}),
      timeContext:
        buildChatTimeContext({
          now: this.now(),
          lastUserAt: current
            ? this.messages.lastUser(sessionId, current.id)?.createdAt
            : null,
        }) ?? undefined,
      history: historyRows.map(toHistory),
    })
  }

  /**
   * 聊天页的「上下文占用」：估算下一轮请求的输入 token。
   * 与 build 共用同一套槽位取数与组装，改 Prompt 组成时不会出现第二个算法；
   * 不含用户还没发出的内容。
   */
  estimateUsage(
    sessionId: number,
    character: CharacterRow,
    model: ChatModelConfig,
  ): number {
    const { rows, anchor } = this.rowsOf(sessionId)
    return this.assembler.estimateNextInput({
      ...this.commonInput(character, model, anchor),
      history: rows.map(toHistory),
      timeContext:
        buildChatTimeContext({
          now: this.now(),
          lastUserAt: this.messages.lastUser(sessionId)?.createdAt ?? null,
        }) ?? undefined,
    })
  }

  /**
   * 主动搭话：历史原样保留（以 assistant 结尾），尾部换成一条系统指令，
   * 由组装器把它作为最后一条 user 发出。
   */
  buildProactive(
    sessionId: number,
    character: CharacterRow,
    model: ChatModelConfig,
    instruction: string,
    voiceStyle?: VoiceStyleInput,
  ): AssembledPrompt {
    const { rows, anchor } = this.rowsOf(sessionId)
    return this.assembler.build({
      ...this.commonInput(character, model, anchor),
      history: rows.map(toHistory),
      ...(voiceStyle ? { voiceStyle } : {}),
      proactiveInstruction: instruction,
    })
  }

  /** 书签之后的消息（书签自身包含在内）与书签本身 */
  private rowsOf(sessionId: number): {
    rows: MessageRow[]
    anchor: MessageRow | null
  } {
    const allRows = this.messages.list(sessionId)
    const anchor = allRows.find((row) => row.data.summary !== undefined) ?? null
    const start = anchor ? allRows.findIndex((row) => row.id === anchor.id) : 0
    return { rows: allRows.slice(start), anchor }
  }

  /** 两种组装共用的槽位数据；摘要从书签消息上取 */
  private commonInput(
    character: CharacterRow,
    model: ChatModelConfig,
    anchor: MessageRow | null,
  ): Omit<PromptAssemblyInput, "history" | "proactiveInstruction"> {
    const memoryToolsEnabled = !this.memories.toolsPaused()
    const toolOverheadTokens = memoryToolsEnabled
      ? this.estimator.estimateText(
          JSON.stringify(this.memories.toolDefinitions()),
          calibrationKey(model.providerId, model.model),
        )
      : 0
    return {
      persona: this.characters.getPersona(character.id),
      model,
      summary: anchor?.data.summary ?? null,
      relationshipStage: this.affinity.stage(character.id),
      workContext: this.workContext(),
      // 该角色频率为「关」时不注入目录：模型没有可选 ID，也就不会写标记
      stickerIds:
        this.settings.getCharacterStickerFrequency(character.id) === "off"
          ? []
          : this.stickers.characterIds(character.id),
      memoryToolsEnabled,
      memoryIndex: memoryToolsEnabled
        ? this.memories.renderIndex(character.id)
        : null,
      toolOverheadTokens,
    }
  }
}

function toHistory(row: MessageRow): PromptHistoryMessage {
  return {
    id: row.id,
    role: row.role,
    content: messagePromptTextOf(row),
  }
}
