import { contextBridge, ipcRenderer } from "electron"

import { IPC } from "./ipc-channels"

interface PlayRequest {
  /** 完整 tomo-res:// URL */
  url: string
  volume: number
  playId: number
}

/** 播放窗口的桥：收播放/停止指令，回报结束/错误/就绪 */
contextBridge.exposeInMainWorld("tomoPlayer", {
  onPlay: (cb: (req: PlayRequest) => void) =>
    ipcRenderer.on(IPC.play, (_e, req: PlayRequest) => cb(req)),
  onStop: (cb: () => void) => ipcRenderer.on(IPC.stop, () => cb()),
  sendEnded: (playId: number) => ipcRenderer.send(IPC.ended, playId),
  sendError: (playId: number, message: string) =>
    ipcRenderer.send(IPC.playerError, playId, message),
  sendReady: () => ipcRenderer.send(IPC.playerReady),
})
