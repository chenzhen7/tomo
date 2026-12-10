import { ipcMain } from "electron"

import { IPC } from "../ipc-channels"
import type { QuickChatController } from "./QuickChatController"

/** 快速聊天窗口的 IPC：只接受字符串/有限数字，不暴露会话或设置写接口 */
export function registerQuickChatIpc(controller: QuickChatController) {
  ipcMain.on(IPC.quickChatSend, (_e, text) => {
    if (typeof text !== "string") throw new Error("非法的快速聊天消息")
    controller.send(text)
  })
  ipcMain.on(IPC.quickChatSetDraft, (_e, text) => {
    if (typeof text !== "string") throw new Error("非法的快速聊天草稿")
    controller.setDraft(text)
  })
  ipcMain.on(IPC.quickChatClose, () => controller.close())
  ipcMain.on(IPC.quickChatResize, (_e, height) => {
    if (typeof height !== "number" || !Number.isFinite(height)) {
      throw new Error("非法的快速聊天窗口高度")
    }
    controller.resize(height)
  })
}
