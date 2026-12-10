import { toast } from "sonner"

import { errorText } from "@/lib/errors"
import type { TomoApi } from "@/lib/types"

/**
 * 后端访问点：Electron 渲染进程经 preload 注入的 window.tomo。
 * 页面代码不感知底层实现。
 */
export function backend(): TomoApi {
  return (window as unknown as { tomo: TomoApi }).tomo
}

/** 操作失败的统一提示（error-handling 规范：用户触发的操作失败必须 toast） */
export function toastError(action: string) {
  return (err: unknown) => {
    console.error(`[${action}] failed:`, err)
    toast.error(`${action}失败：${errorText(err)}`)
  }
}
