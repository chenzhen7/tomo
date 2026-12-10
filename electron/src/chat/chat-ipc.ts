/**
 * 聊天窗口的 IPC handler。与主窗口共用主进程服务，但通道和 preload 独立——
 * 聊天页拿不到 settings 写接口、API Key、导出/导入能力。
 */

import fs from "node:fs"
import path from "node:path"

import { dialog, ipcMain } from "electron"

import {
  isCharacterVoice,
  isVoiceFrequencyPercent,
} from "../../../src/shared/tts"
import {
  isStickerFrequency,
  STICKER_EXTENSIONS,
} from "../../../src/shared/chat"
import { isMemoryStatus } from "../../../src/shared/memory"
import { isThinkingLevel } from "../../../src/shared/providers"
import type { AffinityService } from "../affinity/AffinityService"
import { pickCharacterCard } from "./character-card"
import type { ChatService } from "./ChatService"
import type { MemoryService } from "./MemoryService"
import type { CharacterRepository } from "../database/repository/CharacterRepository"
import type { CharacterService } from "../service/CharacterService"
import type { StickerService } from "../service/StickerService"
import type { SettingsRepository } from "../database/repository/SettingsRepository"
import type { TtsSettingsService } from "./tts/TtsSettingsService"
import type { CallService } from "./call/CallService"
import { CALL_AUDIO_CHUNK_MAX_BYTES, isCallPlaybackProgress } from "../../../src/shared/call"
import { IPC } from "../ipc-channels"

export interface ChatIpcDeps {
  chat: ChatService
  /** 角色存在性校验：只查一行，不为每次记忆/贴纸调用重建整份 bootstrap */
  characters: CharacterRepository
  characterService: CharacterService
  stickers: StickerService
  memories: MemoryService
  affinity: AffinityService
  settings: SettingsRepository
  /** 语音模型 / 每角色音色与发语音概率 */
  ttsSettings: TtsSettingsService
  /** 通话编排：ASR、聊天轮次与逐段 TTS */
  call: CallService
  /** 打开管理窗口并跳到设置页；默认聊天模型，语音弹窗跳「TTS模型」分区 */
  openSettings: (section?: "chat" | "tts" | "voice" | "asr") => void
  /** 取走并清空管理页留下的「定位角色」请求 */
  takeFocusCharacter: () => number | null
  /** 切换当前聊天模型（设置页与聊天窗口共用同一个指针） */
  useModel: (modelId: string) => void
}

const requireId = (value: unknown, label: string): number => {
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) {
    throw new Error(`非法的${label}`)
  }
  return value
}

const requireText = (value: unknown, label: string): string => {
  if (typeof value !== "string") throw new Error(`非法的${label}`)
  return value
}

/** 多选图片导入的公共部分：选文件 → 记住上次位置 → 交给 StickerService */
async function pickStickerFiles(
  settings: SettingsRepository,
  title: string,
): Promise<string[] | null> {
  const last = settings.getLastDir("sticker")
  const picked = await dialog.showOpenDialog({
    title,
    ...(last && fs.existsSync(last) ? { defaultPath: last } : {}),
    properties: ["openFile", "multiSelections"],
    filters: [{ name: "表情包图片", extensions: [...STICKER_EXTENSIONS] }],
  })
  if (picked.canceled || picked.filePaths.length === 0) return null
  settings.setLastDir("sticker", path.dirname(picked.filePaths[0]))
  return picked.filePaths
}

export function registerChatIpc(deps: ChatIpcDeps) {
  const { chat, characters, stickers, memories, settings, call } = deps

  const requireMemoryInput = (value: unknown) => {
    if (typeof value !== "object" || value === null) {
      throw new Error("非法的记忆内容")
    }
    const input = value as { description?: unknown; content?: unknown }
    return {
      description: requireText(input.description, "记忆描述"),
      content: requireText(input.content, "记忆正文"),
    }
  }

  const stickerLibraryOf = (characterId: number | null) => ({
    characterId,
    character: characterId === null ? [] : stickers.listCharacter(characterId),
  })

  const requireCharacter = (characterId: number) => {
    if (!characters.get(characterId)) {
      throw new Error(`角色不存在：${characterId}`)
    }
    return characterId
  }

  /** 渲染层传来的角色 id：先校验形状，再确认角色存在 */
  const characterOf = (value: unknown) =>
    requireCharacter(requireId(value, "角色 id"))

  ipcMain.handle(IPC.getChatBootstrap, () => chat.bootstrap())

  ipcMain.handle(IPC.chatTakeFocusCharacter, () => deps.takeFocusCharacter())

  ipcMain.handle(IPC.chatListSessions, (_e, characterId) =>
    chat.listSessions(requireId(characterId, "角色 id")),
  )

  ipcMain.handle(IPC.chatSearchSessions, (_e, query) =>
    chat.searchSessions(requireText(query, "搜索词")),
  )

  ipcMain.handle(IPC.chatCreateSession, (_e, characterId) =>
    chat.createSession(requireId(characterId, "角色 id")),
  )

  ipcMain.handle(IPC.chatRenameSession, (_e, sessionId, title) =>
    chat.renameSession(
      requireId(sessionId, "会话 id"),
      requireText(title, "会话标题"),
    ),
  )

  ipcMain.handle(IPC.chatDeleteSession, (_e, sessionId) =>
    chat.deleteSession(requireId(sessionId, "会话 id")),
  )

  ipcMain.handle(IPC.chatOpenSession, (_e, sessionId) =>
    chat.openSession(requireId(sessionId, "会话 id")),
  )

  ipcMain.handle(IPC.chatMarkSessionRead, (_e, sessionId) => {
    chat.markRead(requireId(sessionId, "会话 id"))
  })

  ipcMain.handle(IPC.chatGetPrompt, (_e, messageId) =>
    chat.promptOf(requireId(messageId, "消息 id")),
  )

  ipcMain.handle(IPC.chatGetContextUsage, (_e, sessionId) =>
    chat.contextUsage(requireId(sessionId, "会话 id")),
  )

  ipcMain.handle(IPC.chatSend, (_e, sessionId, text) =>
    chat.send(requireId(sessionId, "会话 id"), requireText(text, "消息")),
  )

  ipcMain.handle(IPC.chatListStickers, (_e, characterId) =>
    stickerLibraryOf(characterOf(characterId)),
  )

  ipcMain.handle(IPC.chatGetStickerFrequency, (_e, characterId) =>
    settings.getCharacterStickerFrequency(characterOf(characterId)),
  )

  ipcMain.handle(
    IPC.chatSetStickerFrequency,
    (_e, characterId, frequency) => {
      const id = characterOf(characterId)
      if (!isStickerFrequency(frequency)) {
        throw new Error("非法的贴纸频率档位")
      }
      settings.setCharacterStickerFrequency(id, frequency)
      return settings.getCharacterStickerFrequency(id)
    },
  )

  ipcMain.handle(IPC.chatImportCharacterStickers, async (_e, characterId) => {
    const id = characterOf(characterId)
    const files = await pickStickerFiles(settings, "导入角色表情包")
    if (files === null) return null
    return stickers.importCharacterFiles(id, files)
  })

  ipcMain.handle(
    IPC.chatDeleteCharacterSticker,
    (_e, characterId, stickerId) => {
      const id = characterOf(characterId)
      stickers.deleteCharacter(id, requireText(stickerId, "贴纸 id"))
      return stickerLibraryOf(id)
    },
  )

  ipcMain.handle(
    IPC.chatRenameCharacterSticker,
    (_e, characterId, stickerId, nextId) => {
      const id = characterOf(characterId)
      stickers.renameCharacter(
        id,
        requireText(stickerId, "贴纸 id"),
        requireText(nextId, "新贴纸 id"),
      )
      return stickerLibraryOf(id)
    },
  )

  ipcMain.handle(IPC.chatRegenerate, (_e, messageId) =>
    chat.regenerate(requireId(messageId, "消息 id")),
  )

  ipcMain.handle(IPC.chatCancel, (_e, requestId) => {
    chat.cancel(requireText(requestId, "请求 id"))
  })

  ipcMain.handle(IPC.chatEditMessage, (_e, messageId, content) =>
    chat.editMessage(
      requireId(messageId, "消息 id"),
      requireText(content, "消息内容"),
    ),
  )

  ipcMain.handle(IPC.chatDeleteMessage, (_e, messageId) =>
    chat.deleteMessage(requireId(messageId, "消息 id")),
  )

  ipcMain.handle(IPC.chatGetSummary, (_e, sessionId) =>
    chat.getSummary(requireId(sessionId, "会话 id")),
  )

  ipcMain.handle(IPC.chatAbsorbSummary, (_e, sessionId) =>
    chat.absorbSummary(requireId(sessionId, "会话 id")),
  )

  ipcMain.handle(IPC.chatRebuildSummary, (_e, sessionId) =>
    chat.rebuildSummary(requireId(sessionId, "会话 id")),
  )

  ipcMain.handle(IPC.chatEditSummary, (_e, sessionId, text) =>
    chat.editSummary(
      requireId(sessionId, "会话 id"),
      requireText(text, "摘要正文"),
    ),
  )

  ipcMain.handle(IPC.chatOpenSettings, (_e, section) => {
    if (
      section !== undefined &&
      section !== "chat" &&
      section !== "tts" &&
      section !== "voice" &&
      section !== "asr"
    ) {
      throw new Error("非法的设置分区")
    }
    deps.openSettings(section)
  })

  // ---------------------------------------------------------------- 语音

  ipcMain.handle(IPC.chatGetVoiceSetup, (_e, characterId) =>
    deps.ttsSettings.voiceSetup(
      characterOf(characterId),
    ),
  )

  ipcMain.handle(IPC.chatSetCharacterVoice, (_e, characterId, voice) => {
    const id = characterOf(characterId)
    if (voice !== null && !isCharacterVoice(voice)) {
      throw new Error("非法的音色配置")
    }
    return deps.ttsSettings.setCharacterVoice(id, voice)
  })

  ipcMain.handle(IPC.chatSetVoiceFrequency, (_e, characterId, frequency) => {
    const id = characterOf(characterId)
    if (!isVoiceFrequencyPercent(frequency)) {
      throw new Error("非法的语音频率")
    }
    return deps.ttsSettings.setFrequency(id, frequency)
  })

  ipcMain.handle(IPC.chatListTtsVoices, (_e, entryId, query, page) => {
    const id = requireText(entryId, "语音模型 id")
    if (query !== undefined && typeof query !== "string") {
      throw new Error("非法的音色搜索词")
    }
    if (
      page !== undefined &&
      (!Number.isInteger(page) || (page as number) < 1)
    ) {
      throw new Error("非法的音色页码")
    }
    return deps.ttsSettings.listVoices(id, query, page)
  })

  // ---------------------------------------------------------------- 亲密度

  ipcMain.handle(IPC.chatGetAffinity, (_e, characterId) =>
    deps.affinity.panel(characterOf(characterId)),
  )

  // ---------------------------------------------------------------- 人格（第二个编辑入口）

  ipcMain.handle(IPC.chatGetCharacterPersona, (_e, characterId) =>
    deps.characterService.persona(
      characterOf(characterId),
    ),
  )

  ipcMain.handle(IPC.chatSetCharacterPersona, (_e, characterId, persona) => {
    const id = characterOf(characterId)
    if (persona !== null && typeof persona !== "string") {
      throw new Error("人格必须是文本或 null")
    }
    deps.characterService.setPersona(id, persona)
    return deps.characterService.persona(id)
  })

  ipcMain.handle(IPC.chatImportCharacterCard, async (_e, characterId) => {
    const id = characterOf(characterId)
    // 聊天窗口没有父窗口可挂，独立对话框即可（与表情包导入一致）
    const persona = await pickCharacterCard(settings, null)
    if (persona === null) return null
    deps.characterService.setPersona(id, persona)
    return deps.characterService.persona(id)
  })

  ipcMain.handle(IPC.chatUseModel, (_e, modelId) => {
    deps.useModel(requireText(modelId, "模型 id"))
    return chat.bootstrap()
  })

  ipcMain.handle(IPC.chatSetThinking, (_e, enabled, level) => {
    if (typeof enabled !== "boolean") throw new Error("非法的思考开关")
    if (level !== null && !isThinkingLevel(level)) {
      throw new Error("非法的思考档位")
    }
    return chat.setThinking(enabled, level)
  })

  // ---------------------------------------------------------------- 长期记忆

  ipcMain.handle(IPC.chatListMemories, (_e, characterId) =>
    memories.view(characterOf(characterId)),
  )

  ipcMain.handle(IPC.chatCreateMemory, (_e, input, characterId) =>
    memories.createManual(
      characterOf(characterId),
      requireMemoryInput(input),
    ),
  )

  ipcMain.handle(IPC.chatUpdateMemory, (_e, id, input, characterId) =>
    memories.updateManual(
      characterOf(characterId),
      requireId(id, "记忆 id"),
      requireMemoryInput(input),
    ),
  )

  ipcMain.handle(IPC.chatSetMemoryStatus, (_e, id, status, characterId) => {
    if (!isMemoryStatus(status)) throw new Error("非法的记忆状态")
    return memories.setStatus(
      characterOf(characterId),
      requireId(id, "记忆 id"),
      status,
    )
  })

  ipcMain.handle(IPC.chatDeleteMemory, (_e, id, characterId) =>
    memories.deleteManual(
      characterOf(characterId),
      requireId(id, "记忆 id"),
    ),
  )

  ipcMain.handle(IPC.chatClearMemories, (_e, characterId) =>
    memories.clear(characterOf(characterId)),
  )

  ipcMain.handle(IPC.chatSetMemoryPaused, (_e, paused, characterId) => {
    if (typeof paused !== "boolean") throw new Error("非法的记忆开关")
    memories.setToolsPaused(paused)
    return memories.view(characterOf(characterId))
  })

  ipcMain.handle(IPC.chatUndoMemory, (_e, token) =>
    memories.undo(requireText(token, "撤销 token")),
  )

  // ---- 角色通话 ----
  ipcMain.handle(IPC.chatCallPreflight, (_e, characterId) =>
    call.preflight(requireId(characterId, "角色")),
  )

  ipcMain.handle(IPC.chatCallStart, (_e, characterId, sessionId) =>
    call.start(requireId(characterId, "角色"), requireId(sessionId, "会话")),
  )

  ipcMain.on(IPC.chatCallSpeechStart, () => call.speechStart())

  ipcMain.on(IPC.chatCallSpeechEnd, () => call.speechEnd())

  ipcMain.on(IPC.chatCallAudio, (_e, chunk) => {
    const bytes = toUint8(chunk)
    if (!bytes || bytes.byteLength === 0) return
    if (bytes.byteLength > CALL_AUDIO_CHUNK_MAX_BYTES) {
      console.warn(`[call] 丢弃过大的音频块：${bytes.byteLength} 字节`)
      return
    }
    call.pushAudio(bytes)
  })

  ipcMain.on(IPC.chatCallInterrupt, (_e, progress) => {
    if (!isCallPlaybackProgress(progress)) return
    call.interrupt(progress)
  })

  ipcMain.on(IPC.chatCallHangup, (_e, progress) => {
    if (!isCallPlaybackProgress(progress)) return
    call.hangup(progress)
  })
}

/** ipcRenderer.send 的结构化克隆可能给 ArrayBuffer 或 TypedArray，统一成字节视图 */
function toUint8(value: unknown): Uint8Array | null {
  if (value instanceof ArrayBuffer) return new Uint8Array(value)
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
  }
  return null
}
