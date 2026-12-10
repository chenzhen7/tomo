/**
 * 聊天窗口 preload：只暴露会话/消息/流式事件，不暴露设置写接口、API Key、导出。
 * 通道名集中在 ipc-channels.ts。
 */

import { contextBridge, ipcRenderer } from "electron"

import type {
  ChatStreamPush,
  ChatVoiceTarget,
  TomoChatApi,
} from "../../src/shared/chat"
import type { CallEvent } from "../../src/shared/call"
import { IPC } from "./ipc-channels"

const api: TomoChatApi = {
  getBootstrap: () => ipcRenderer.invoke(IPC.getChatBootstrap),
  listSessions: (characterId) =>
    ipcRenderer.invoke(IPC.chatListSessions, characterId),
  searchSessions: (query) =>
    ipcRenderer.invoke(IPC.chatSearchSessions, query),
  createSession: (characterId) =>
    ipcRenderer.invoke(IPC.chatCreateSession, characterId),
  renameSession: (sessionId, title) =>
    ipcRenderer.invoke(IPC.chatRenameSession, sessionId, title),
  deleteSession: (sessionId) =>
    ipcRenderer.invoke(IPC.chatDeleteSession, sessionId),
  openSession: (sessionId) => ipcRenderer.invoke(IPC.chatOpenSession, sessionId),
  markSessionRead: (sessionId) =>
    ipcRenderer.invoke(IPC.chatMarkSessionRead, sessionId),
  getPrompt: (messageId) => ipcRenderer.invoke(IPC.chatGetPrompt, messageId),
  getContextUsage: (sessionId) =>
    ipcRenderer.invoke(IPC.chatGetContextUsage, sessionId),
  sendMessage: (sessionId, text) =>
    ipcRenderer.invoke(IPC.chatSend, sessionId, text),
  getAffinity: (characterId) =>
    ipcRenderer.invoke(IPC.chatGetAffinity, characterId),
  listStickers: (characterId) =>
    ipcRenderer.invoke(IPC.chatListStickers, characterId),
  getStickerFrequency: (characterId) =>
    ipcRenderer.invoke(IPC.chatGetStickerFrequency, characterId),
  setStickerFrequency: (characterId, frequency) =>
    ipcRenderer.invoke(IPC.chatSetStickerFrequency, characterId, frequency),
  importCharacterStickers: (characterId) =>
    ipcRenderer.invoke(IPC.chatImportCharacterStickers, characterId),
  deleteCharacterSticker: (characterId, stickerId) =>
    ipcRenderer.invoke(
      IPC.chatDeleteCharacterSticker,
      characterId,
      stickerId,
    ),
  renameCharacterSticker: (characterId, stickerId, nextId) =>
    ipcRenderer.invoke(
      IPC.chatRenameCharacterSticker,
      characterId,
      stickerId,
      nextId,
    ),
  regenerate: (messageId) => ipcRenderer.invoke(IPC.chatRegenerate, messageId),
  cancel: (requestId) => ipcRenderer.invoke(IPC.chatCancel, requestId),
  editMessage: (messageId, content) =>
    ipcRenderer.invoke(IPC.chatEditMessage, messageId, content),
  deleteMessage: (messageId) =>
    ipcRenderer.invoke(IPC.chatDeleteMessage, messageId),
  getSummary: (sessionId) =>
    ipcRenderer.invoke(IPC.chatGetSummary, sessionId),
  absorbSummary: (sessionId) =>
    ipcRenderer.invoke(IPC.chatAbsorbSummary, sessionId),
  rebuildSummary: (sessionId) =>
    ipcRenderer.invoke(IPC.chatRebuildSummary, sessionId),
  editSummary: (sessionId, text) =>
    ipcRenderer.invoke(IPC.chatEditSummary, sessionId, text),
  openSettings: (section) => ipcRenderer.invoke(IPC.chatOpenSettings, section),
  getVoiceSetup: (characterId) =>
    ipcRenderer.invoke(IPC.chatGetVoiceSetup, characterId),
  setCharacterVoice: (characterId, voice) =>
    ipcRenderer.invoke(IPC.chatSetCharacterVoice, characterId, voice),
  setVoiceFrequency: (characterId, frequency) =>
    ipcRenderer.invoke(IPC.chatSetVoiceFrequency, characterId, frequency),
  listTtsVoices: (entryId, query, page) =>
    ipcRenderer.invoke(IPC.chatListTtsVoices, entryId, query, page),
  getCharacterPersona: (characterId) =>
    ipcRenderer.invoke(IPC.chatGetCharacterPersona, characterId),
  setCharacterPersona: (characterId, persona) =>
    ipcRenderer.invoke(IPC.chatSetCharacterPersona, characterId, persona),
  importCharacterCard: (characterId) =>
    ipcRenderer.invoke(IPC.chatImportCharacterCard, characterId),
  useChatModel: (modelId) => ipcRenderer.invoke(IPC.chatUseModel, modelId),
  setThinking: (enabled, level) =>
    ipcRenderer.invoke(IPC.chatSetThinking, enabled, level),
  listMemories: (characterId) =>
    ipcRenderer.invoke(IPC.chatListMemories, characterId),
  createMemory: (characterId, input) =>
    ipcRenderer.invoke(IPC.chatCreateMemory, input, characterId),
  updateMemory: (characterId, id, input) =>
    ipcRenderer.invoke(IPC.chatUpdateMemory, id, input, characterId),
  setMemoryStatus: (characterId, id, status) =>
    ipcRenderer.invoke(IPC.chatSetMemoryStatus, id, status, characterId),
  deleteMemory: (characterId, id) =>
    ipcRenderer.invoke(IPC.chatDeleteMemory, id, characterId),
  clearMemories: (characterId) =>
    ipcRenderer.invoke(IPC.chatClearMemories, characterId),
  setMemoryToolsPaused: (characterId, paused) =>
    ipcRenderer.invoke(IPC.chatSetMemoryPaused, paused, characterId),
  undoMemory: (token) => ipcRenderer.invoke(IPC.chatUndoMemory, token),
  callPreflight: (characterId) =>
    ipcRenderer.invoke(IPC.chatCallPreflight, characterId),
  callStart: (characterId, sessionId) =>
    ipcRenderer.invoke(IPC.chatCallStart, characterId, sessionId),
  callSpeechStart: () => {
    ipcRenderer.send(IPC.chatCallSpeechStart)
  },
  callSpeechEnd: () => {
    ipcRenderer.send(IPC.chatCallSpeechEnd)
  },
  callAudio: (chunk) => {
    ipcRenderer.send(IPC.chatCallAudio, chunk)
  },
  callInterrupt: (progress) => {
    ipcRenderer.send(IPC.chatCallInterrupt, progress)
  },
  callHangup: (progress) => {
    ipcRenderer.send(IPC.chatCallHangup, progress)
  },
  onCallEvent: (cb) => {
    const listener = (_e: unknown, event: CallEvent) => cb(event)
    ipcRenderer.on(IPC.chatCallEvent, listener)
    return () => ipcRenderer.removeListener(IPC.chatCallEvent, listener)
  },
  onStreamEvent: (cb) => {    const listener = (_e: unknown, event: ChatStreamPush) => cb(event)
    ipcRenderer.on(IPC.chatDelta, listener)
    ipcRenderer.on(IPC.chatSegment, listener)
    ipcRenderer.on(IPC.chatReasoning, listener)
    ipcRenderer.on(IPC.chatReasoningDone, listener)
    ipcRenderer.on(IPC.chatDone, listener)
    ipcRenderer.on(IPC.chatError, listener)
    ipcRenderer.on(IPC.chatSummaryUpdated, listener)
    ipcRenderer.on(IPC.chatSummaryError, listener)
    ipcRenderer.on(IPC.chatEmotion, listener)
    ipcRenderer.on(IPC.chatAffinity, listener)
    ipcRenderer.on(IPC.chatMemoryChanged, listener)
    ipcRenderer.on(IPC.chatVoice, listener)
    ipcRenderer.on(IPC.chatVoiceError, listener)
    ipcRenderer.on(IPC.chatMessageStart, listener)
    ipcRenderer.on(IPC.chatMessageRemoved, listener)
    return () => {
      ipcRenderer.removeListener(IPC.chatDelta, listener)
      ipcRenderer.removeListener(IPC.chatSegment, listener)
      ipcRenderer.removeListener(IPC.chatReasoning, listener)
      ipcRenderer.removeListener(IPC.chatReasoningDone, listener)
      ipcRenderer.removeListener(IPC.chatDone, listener)
      ipcRenderer.removeListener(IPC.chatError, listener)
      ipcRenderer.removeListener(IPC.chatSummaryUpdated, listener)
      ipcRenderer.removeListener(IPC.chatSummaryError, listener)
      ipcRenderer.removeListener(IPC.chatEmotion, listener)
      ipcRenderer.removeListener(IPC.chatAffinity, listener)
      ipcRenderer.removeListener(IPC.chatMemoryChanged, listener)
      ipcRenderer.removeListener(IPC.chatVoice, listener)
      ipcRenderer.removeListener(IPC.chatVoiceError, listener)
      ipcRenderer.removeListener(IPC.chatMessageStart, listener)
      ipcRenderer.removeListener(IPC.chatMessageRemoved, listener)
    }
  },
  onBootstrapChanged: (cb) => {
    const listener = () => cb()
    ipcRenderer.on(IPC.chatBootstrapChanged, listener)
    return () => ipcRenderer.removeListener(IPC.chatBootstrapChanged, listener)
  },
  takeFocusCharacter: () =>
    ipcRenderer.invoke(IPC.chatTakeFocusCharacter),
  onOpenVoiceSettings: (cb) => {
    const listener = (_e: unknown, target: ChatVoiceTarget) => cb(target)
    ipcRenderer.on(IPC.chatOpenVoiceSettings, listener)
    return () =>
      ipcRenderer.removeListener(IPC.chatOpenVoiceSettings, listener)
  },
  windowControls: {
    minimize: () => ipcRenderer.send(IPC.windowMinimize),
    toggleMaximize: () => ipcRenderer.invoke(IPC.windowToggleMaximize),
    close: () => ipcRenderer.send(IPC.windowClose),
    isMaximized: () => ipcRenderer.invoke(IPC.windowIsMaximized),
    onMaximizedChange: (cb) => {
      const listener = (_e: unknown, maximized: boolean) => cb(maximized)
      ipcRenderer.on(IPC.windowMaximizedChanged, listener)
      return () =>
        ipcRenderer.removeListener(IPC.windowMaximizedChanged, listener)
    },
  },
}

contextBridge.exposeInMainWorld("tomoChat", api)
