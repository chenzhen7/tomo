import type { TomoQuickChatApi } from "@/shared/quick-chat"

declare global {
  interface Window {
    tomoQuickChat?: TomoQuickChatApi
  }
}

export {}
