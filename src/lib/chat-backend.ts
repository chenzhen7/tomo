import type { TomoChatApi } from "@/shared/chat"

/** 聊天窗口的后端访问点（preload 注入的 window.tomoChat） */
export function chatBackend(): TomoChatApi {
  return (window as unknown as { tomoChat: TomoChatApi }).tomoChat
}
