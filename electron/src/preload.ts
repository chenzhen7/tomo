import { contextBridge, ipcRenderer } from "electron"

import type {
  CharactersView,
  NavigateTarget,
  RuntimeInfo,
  SettingsView,
  TomoApi,
  UpdateView,
} from "../../src/shared/types"
import type { StatsRange, StatsView } from "../../src/shared/stats"
import { IPC } from "./ipc-channels"

const api: TomoApi = {
  getBindingsView: (characterId) =>
    ipcRenderer.invoke(IPC.getBindingsView, characterId),
  getCharactersView: () => ipcRenderer.invoke(IPC.getCharactersView),
  getSettingsView: () => ipcRenderer.invoke(IPC.getSettingsView),
  getRuntimeView: () => ipcRenderer.invoke(IPC.getRuntimeView),
  getStatsView: (range: StatsRange) =>
    ipcRenderer.invoke(IPC.getStatsView, range) as Promise<StatsView>,
  addAudio: (characterId, event) =>
    ipcRenderer.invoke(IPC.addAudio, characterId, event),
  removeAudio: (bindingId) => ipcRenderer.invoke(IPC.removeAudio, bindingId),
  updateAudioLabel: (bindingId, label) =>
    ipcRenderer.invoke(IPC.updateAudioLabel, bindingId, label),
  preview: (bindingId) => ipcRenderer.invoke(IPC.preview, bindingId),
  setCharacterEventAi: (characterId, enabled) =>
    ipcRenderer.invoke(IPC.setCharacterEventAi, characterId, enabled),
  setGuard: (patch) => ipcRenderer.invoke(IPC.setGuard, patch),
  setCurrentAgent: (agent) => ipcRenderer.invoke(IPC.setCurrentAgent, agent),
  removeCurrentAgentHooks: () => ipcRenderer.invoke(IPC.removeCurrentAgentHooks),
  openConfigFolder: (agent) => ipcRenderer.invoke(IPC.openConfigFolder, agent),
  openCharacterFolder: (characterId) =>
    ipcRenderer.invoke(IPC.openCharacterFolder, characterId),
  createCharacter: (name) => ipcRenderer.invoke(IPC.createCharacter, name),
  renameCharacter: (characterId, name) =>
    ipcRenderer.invoke(IPC.renameCharacter, characterId, name),
  deleteCharacter: (characterId) =>
    ipcRenderer.invoke(IPC.deleteCharacter, characterId),
  copyCharacter: (characterId) =>
    ipcRenderer.invoke(IPC.copyCharacter, characterId),
  activateCharacter: (characterId) =>
    ipcRenderer.invoke(IPC.activateCharacter, characterId),
  openChat: (characterId) => ipcRenderer.invoke(IPC.openChat, characterId),
  openChatWindow: () => ipcRenderer.invoke(IPC.openChatWindow),
  openChatVoiceSettings: (characterId) =>
    ipcRenderer.invoke(IPC.openChatVoiceSettings, characterId),
  setCharacterPersona: (characterId, persona) =>
    ipcRenderer.invoke(IPC.setCharacterPersona, characterId, persona),
  importCharacterCard: (characterId) =>
    ipcRenderer.invoke(IPC.importCharacterCard, characterId),
  setCharacterBody: (characterId) =>
    ipcRenderer.invoke(IPC.setCharacterBody, characterId),
  listInstalledPets: () => ipcRenderer.invoke(IPC.listInstalledPets),
  setCharacterBodyFromPet: (characterId, source, slug) =>
    ipcRenderer.invoke(IPC.setCharacterBodyFromPet, characterId, source, slug),
  listMakerTools: () => ipcRenderer.invoke(IPC.listMakerTools),
  installMakerTools: (agent) => ipcRenderer.invoke(IPC.installMakerTools, agent),
  exportCharacter: (characterId) =>
    ipcRenderer.invoke(IPC.exportCharacter, characterId),
  importCharacters: () => ipcRenderer.invoke(IPC.importCharacters),
  importCharacterPackage: (data) =>
    ipcRenderer.invoke(IPC.importCharacterPackage, data),
  openUploadPage: () => ipcRenderer.invoke(IPC.openUploadPage),
  openPetdexGallery: () => ipcRenderer.invoke(IPC.openPetdexGallery),
  setPetVisible: (visible) => ipcRenderer.invoke(IPC.setPetVisible, visible),
  setPetScale: (scale) => ipcRenderer.invoke(IPC.setPetScale, scale),
  setPetToolbarPosition: (position) =>
    ipcRenderer.invoke(IPC.setPetToolbarPosition, position),
  setPetBubbleStyle: (style) =>
    ipcRenderer.invoke(IPC.setPetBubbleStyle, style),
  setPetBubbleFont: (font) => ipcRenderer.invoke(IPC.setPetBubbleFont, font),
  setPetBubbleFontSize: (fontSize) =>
    ipcRenderer.invoke(IPC.setPetBubbleFontSize, fontSize),
  setPetOutlineStyle: (style) =>
    ipcRenderer.invoke(IPC.setPetOutlineStyle, style),
  setAutostart: (enabled) => ipcRenderer.invoke(IPC.setAutostart, enabled),
  resetPetPosition: () => ipcRenderer.invoke(IPC.resetPetPosition),
  getModelSettings: () => ipcRenderer.invoke(IPC.getModelSettings),
  saveModel: (input) => ipcRenderer.invoke(IPC.saveModel, input),
  deleteModel: (id) => ipcRenderer.invoke(IPC.deleteModel, id),
  testModel: (input) => ipcRenderer.invoke(IPC.testModel, input),
  useModel: (id) => ipcRenderer.invoke(IPC.useModel, id),
  setSummaryModel: (id) => ipcRenderer.invoke(IPC.setSummaryModel, id),
  setEmotionModel: (id) => ipcRenderer.invoke(IPC.setEmotionModel, id),
  setEventModel: (id) => ipcRenderer.invoke(IPC.setEventModel, id),
  getTtsSettings: () => ipcRenderer.invoke(IPC.getTtsSettings),
  saveTtsEntry: (input) => ipcRenderer.invoke(IPC.saveTtsEntry, input),
  deleteTtsEntry: (id) => ipcRenderer.invoke(IPC.deleteTtsEntry, id),
  testTtsEntry: (input) => ipcRenderer.invoke(IPC.testTtsEntry, input),
  getAsrSettings: () => ipcRenderer.invoke(IPC.getAsrSettings),
  saveAsrVendor: (input) => ipcRenderer.invoke(IPC.saveAsrVendor, input),
  deleteAsrVendor: (vendor) =>
    ipcRenderer.invoke(IPC.deleteAsrVendor, vendor),
  testAsrVendor: (input) => ipcRenderer.invoke(IPC.testAsrVendor, input),
  setAsrDefaultVendor: (vendor) =>
    ipcRenderer.invoke(IPC.setAsrDefaultVendor, vendor),
  setWorkSnapshot: (enabled) =>
    ipcRenderer.invoke(IPC.setWorkSnapshot, enabled),
  setMultiBubble: (enabled) =>
    ipcRenderer.invoke(IPC.setMultiBubble, enabled),
  setNudgeEnabled: (enabled) =>
    ipcRenderer.invoke(IPC.setNudgeEnabled, enabled),
  setCharacterTheme: (enabled) =>
    ipcRenderer.invoke(IPC.setCharacterTheme, enabled),
  setSummaryTriggerPercent: (percent) =>
    ipcRenderer.invoke(IPC.setSummaryTriggerPercent, percent),
  setSummaryKeepMessages: (count) =>
    ipcRenderer.invoke(IPC.setSummaryKeepMessages, count),
  onSettingsChanged: (cb) => {
    const listener = (_e: unknown, view: SettingsView) => cb(view)
    ipcRenderer.on(IPC.settingsChanged, listener)
    return () => ipcRenderer.removeListener(IPC.settingsChanged, listener)
  },
  onCharactersChanged: (cb) => {
    const listener = (_e: unknown, view: CharactersView) => cb(view)
    ipcRenderer.on(IPC.charactersChanged, listener)
    return () => ipcRenderer.removeListener(IPC.charactersChanged, listener)
  },
  onRuntimeChanged: (cb) => {
    const listener = (_e: unknown, runtime: RuntimeInfo) => cb(runtime)
    ipcRenderer.on(IPC.runtimeChanged, listener)
    return () => ipcRenderer.removeListener(IPC.runtimeChanged, listener)
  },
  onPetError: (cb) => {
    const listener = (_e: unknown, message: string) => cb(message)
    ipcRenderer.on(IPC.petError, listener)
    return () => ipcRenderer.removeListener(IPC.petError, listener)
  },
  getUpdateView: () => ipcRenderer.invoke(IPC.getUpdateView),
  getChangelog: () => ipcRenderer.invoke(IPC.getChangelog),
  checkUpdate: () => ipcRenderer.invoke(IPC.checkUpdate),
  downloadUpdate: (source) => ipcRenderer.invoke(IPC.downloadUpdate, source),
  quitAndInstallUpdate: () => ipcRenderer.invoke(IPC.quitAndInstallUpdate),
  onUpdateStatus: (cb) => {
    const listener = (_e: unknown, view: UpdateView) => cb(view)
    ipcRenderer.on(IPC.updateStatus, listener)
    return () => ipcRenderer.removeListener(IPC.updateStatus, listener)
  },
  onNavigate: (cb) => {
    const listener = (_e: unknown, target: NavigateTarget) => cb(target)
    ipcRenderer.on(IPC.navigate, listener)
    return () => ipcRenderer.removeListener(IPC.navigate, listener)
  },
  // 角色详情页的聊天设置入口：与聊天窗口共用同一批通道，但要显式传角色 id
  characterSettings: {
    getAffinity: (characterId) =>
      ipcRenderer.invoke(IPC.chatGetAffinity, characterId),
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
    listCharacterStickers: async (characterId) =>
      (await ipcRenderer.invoke(IPC.chatListStickers, characterId)).character,
    getStickerFrequency: (characterId) =>
      ipcRenderer.invoke(IPC.chatGetStickerFrequency, characterId),
    setStickerFrequency: (characterId, frequency) =>
      ipcRenderer.invoke(IPC.chatSetStickerFrequency, characterId, frequency),
    importCharacterStickers: (characterId) =>
      ipcRenderer.invoke(IPC.chatImportCharacterStickers, characterId),
    deleteCharacterSticker: async (characterId, stickerId) =>
      (
        await ipcRenderer.invoke(
          IPC.chatDeleteCharacterSticker,
          characterId,
          stickerId,
        )
      ).character,
    renameCharacterSticker: async (characterId, stickerId, nextId) =>
      (
        await ipcRenderer.invoke(
          IPC.chatRenameCharacterSticker,
          characterId,
          stickerId,
          nextId,
        )
      ).character,
    getVoiceSetup: (characterId) =>
      ipcRenderer.invoke(IPC.chatGetVoiceSetup, characterId),
    setCharacterVoice: (characterId, voice) =>
      ipcRenderer.invoke(IPC.chatSetCharacterVoice, characterId, voice),
    setVoiceFrequency: (characterId, frequency) =>
      ipcRenderer.invoke(IPC.chatSetVoiceFrequency, characterId, frequency),
    listTtsVoices: (entryId, query, page) =>
      ipcRenderer.invoke(IPC.chatListTtsVoices, entryId, query, page),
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

contextBridge.exposeInMainWorld("tomo", api)
