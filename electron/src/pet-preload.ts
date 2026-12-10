/**
 * 宠物窗口 preload 桥：收主进程下发的图集来源与状态，回报交互与加载失败。
 * 通道名集中在 ipc-channels.ts，改通道只动一处。
 */
import { contextBridge, ipcRenderer } from "electron"

import type {
  PetBubbleAppearance,
  PetBubbleCommand,
  PetOutlineStyle,
  PetState,
  PetToolbarAction,
  PetToolbarSettings,
} from "../../src/shared/pet"
import { IPC } from "./ipc-channels"

contextBridge.exposeInMainWorld("tomoPet", {
  onSetScale: (cb: (scale: number) => void) =>
    ipcRenderer.on(IPC.petSetScale, (_e, scale: number) => cb(scale)),
  onSetSource: (cb: (url: string) => void) =>
    ipcRenderer.on(IPC.petSetSource, (_e, url: string) => cb(url)),
  bodyError: (message: string) => ipcRenderer.send(IPC.petBodyError, message),
  actionError: (message: string) => ipcRenderer.send(IPC.petActionError, message),
  onSetState: (cb: (state: PetState) => void) =>
    ipcRenderer.on(IPC.petSetState, (_e, state: PetState) => cb(state)),
  onSetBubble: (cb: (command: PetBubbleCommand) => void) =>
    ipcRenderer.on(IPC.petSetBubble, (_e, command: PetBubbleCommand) =>
      cb(command),
    ),
  onToolbarSettings: (cb: (settings: PetToolbarSettings) => void) =>
    ipcRenderer.on(IPC.petToolbarSettings, (_e, settings: PetToolbarSettings) =>
      cb(settings)
    ),
  onBubbleSettings: (cb: (settings: PetBubbleAppearance) => void) =>
    ipcRenderer.on(IPC.petBubbleSettings, (_e, settings: PetBubbleAppearance) =>
      cb(settings)
    ),
  onOutlineStyle: (cb: (style: PetOutlineStyle) => void) =>
    ipcRenderer.on(IPC.petOutlineStyle, (_e, style: PetOutlineStyle) =>
      cb(style)
    ),
  toolbarAction: (action: PetToolbarAction): Promise<PetToolbarSettings> =>
    ipcRenderer.invoke(IPC.petToolbarAction, action),
  setInteractive: (interactive: boolean) =>
    ipcRenderer.send(IPC.petSetInteractive, interactive),
  dragStart: (x: number, y: number) =>
    ipcRenderer.send(IPC.petDragStart, { x, y }),
  dragMove: (x: number, y: number) =>
    ipcRenderer.send(IPC.petDragMove, { x, y }),
  dragEnd: () => ipcRenderer.send(IPC.petDragEnd),
  click: () => ipcRenderer.send(IPC.petClick),
  doubleClick: () => ipcRenderer.send(IPC.petDoubleClick),
})
