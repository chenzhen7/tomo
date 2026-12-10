/**
 * 快速聊天窗口 preload：只暴露输入、草稿与关闭，不暴露会话/模型/设置接口。
 * 通道名集中在 ipc-channels.ts。
 */

import { contextBridge, ipcRenderer } from "electron"

import type {
  QuickChatOpenState,
  QuickChatState,
  TomoQuickChatApi,
} from "../../src/shared/quick-chat"
import { IPC } from "./ipc-channels"

const api: TomoQuickChatApi = {
  onOpen: (cb) => {
    const listener = (_e: unknown, state: QuickChatOpenState) => cb(state)
    ipcRenderer.on(IPC.quickChatOpenState, listener)
    return () => ipcRenderer.removeListener(IPC.quickChatOpenState, listener)
  },
  onState: (cb) => {
    const listener = (_e: unknown, state: QuickChatState) => cb(state)
    ipcRenderer.on(IPC.quickChatState, listener)
    return () => ipcRenderer.removeListener(IPC.quickChatState, listener)
  },
  send: (text) => ipcRenderer.send(IPC.quickChatSend, text),
  setDraft: (text) => ipcRenderer.send(IPC.quickChatSetDraft, text),
  close: () => ipcRenderer.send(IPC.quickChatClose),
  resize: (height) => ipcRenderer.send(IPC.quickChatResize, height),
}

contextBridge.exposeInMainWorld("tomoQuickChat", api)
