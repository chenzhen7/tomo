import { create } from "zustand"

import type { UpdateStatus, UpdateView } from "@/lib/types"

/** 弹窗开关的派生键：状态 + 版本（available:0.2.0 / downloaded:0.2.0 …） */
export function statusKey(status: UpdateStatus): string {
  return "version" in status ? `${status.state}:${status.version}` : status.state
}

/**
 * 弹窗是否打开（纯函数，供 UpdateDialog 使用）：
 * available / downloading / downloaded 三个状态弹出；「以后再说/稍后/关闭」记 dismissedKey，
 * 状态再变化（键不同）自动失效重新弹出——下载途中关掉弹窗，下载完成时仍会唤出。
 */
export function dialogOpenFor(view: UpdateView, dismissedKey: string | null): boolean {
  if (dismissedKey === statusKey(view.status)) return false
  const s = view.status.state
  return s === "available" || s === "downloading" || s === "downloaded"
}

/**
 * 更新状态的全局共享：主进程推送 + 设置页手动检查都汇入这里，
 * UpdateDialog（App 根挂载）与设置页「软件更新」卡片共同消费。
 *
 * 弹窗开合为派生值（见 UpdateDialog）：open = 状态在关注集 && dismissedKey ≠ 当前键；
 * 「以后再说/稍后」记 dismissedKey，状态变化（新版本/下载完成）自动失效重新弹出。
 */
interface UpdateStore {
  view: UpdateView | null
  dismissedKey: string | null
  setView: (view: UpdateView) => void
  dismiss: (key: string) => void
  /** 手动检查命中已 dismissed 的 available 时重置，让弹窗重新唤出 */
  resetDismiss: () => void
}

export const useUpdateStore = create<UpdateStore>((set) => ({
  view: null,
  dismissedKey: null,
  setView: (view) => set({ view }),
  dismiss: (key) => set({ dismissedKey: key }),
  resetDismiss: () => set({ dismissedKey: null }),
}))
