/**
 * 角色详情页的聊天设置适配层：把管理窗口 preload 的 `characterSettings`
 * 收成三个面板各自需要的形状。与聊天窗口共用主进程服务，不做本地缓存——
 * 切 tab 重新挂载即重新拉取。
 */

import type { AffinityPanelApi } from "@/components/affinity-panel"
import type { MemoryPanelApi } from "@/chat/memory-panel"
import type { StickerManagerApi } from "@/chat/sticker-manager"
import type { VoiceSettingsApi } from "@/chat/voice-dialog"

import { backend } from "./backend"
import type { SettingsSectionKey } from "./types"

export const characterAffinityApi: AffinityPanelApi = {
  view: (characterId) => backend().characterSettings.getAffinity(characterId),
}

export const characterMemoryApi: MemoryPanelApi = {
  view: (characterId) =>
    backend().characterSettings.listMemories(characterId),
  create: (characterId, input) =>
    backend().characterSettings.createMemory(characterId, input),
  update: (characterId, id, input) =>
    backend().characterSettings.updateMemory(characterId, id, input),
  setStatus: (characterId, id, status) =>
    backend().characterSettings.setMemoryStatus(characterId, id, status),
  remove: (characterId, id) =>
    backend().characterSettings.deleteMemory(characterId, id),
  clear: (characterId) =>
    backend().characterSettings.clearMemories(characterId),
  setPaused: (characterId, paused) =>
    backend().characterSettings.setMemoryToolsPaused(characterId, paused),
}

export const characterStickerApi: StickerManagerApi = {
  list: (characterId) =>
    backend().characterSettings.listCharacterStickers(characterId),
  import: (characterId) =>
    backend().characterSettings.importCharacterStickers(characterId),
  delete: (characterId, stickerId) =>
    backend().characterSettings.deleteCharacterSticker(characterId, stickerId),
  rename: (characterId, stickerId, nextId) =>
    backend().characterSettings.renameCharacterSticker(
      characterId,
      stickerId,
      nextId,
    ),
  getFrequency: (characterId) =>
    backend().characterSettings.getStickerFrequency(characterId),
  setFrequency: (characterId, frequency) =>
    backend().characterSettings.setStickerFrequency(characterId, frequency),
}

/** 「管理模型…」跳设置页：入口由详情页注入 */
export function characterVoiceApi(
  openSettings: (section: SettingsSectionKey) => void,
): VoiceSettingsApi {
  return {
    getSetup: (characterId) =>
      backend().characterSettings.getVoiceSetup(characterId),
    setVoice: (characterId, voice) =>
      backend().characterSettings.setCharacterVoice(characterId, voice),
    setFrequency: (characterId, frequency) =>
      backend().characterSettings.setVoiceFrequency(characterId, frequency),
    listVoices: (entryId, query, page) =>
      backend().characterSettings.listTtsVoices(entryId, query, page),
    openSettings: (section) => {
      openSettings(section)
    },
  }
}
