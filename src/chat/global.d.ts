import type { TomoChatApi } from "../shared/chat"

/** 聊天窗口 preload（electron/src/chat-preload.ts）注入的桥 */
declare global {
  interface Window {
    tomoChat: TomoChatApi
  }
}

export {}
