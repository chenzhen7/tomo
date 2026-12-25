import { create } from "zustand"
import { toast } from "sonner"

import { backend } from "@/lib/backend"
import type { AgentId, SettingsView } from "@/lib/types"

/**
 * 全局 UI 状态：只剩「当前 Agent」与全局「设置视图」缓存（避免启动双拉与切页重复请求）。
 * 业务数据仍由各页面自治拉取（见 src/shared/types.ts 的视图说明）。
 *
 * 真相在主进程（DB 的 settings.currentAgent）——它同时是事件门控的指针，
 * 所以这里只做**镜像**：启动 hydrate 一次，切换与推送时以主进程返回值为准。
 * 不再写 localStorage（两处真相会漂移：库里的指针才是决定收到哪些事件的那个）。
 */
export interface TomoStore {
  /** null = 尚未 hydrate；页面一律经 useCurrentAgent() 读取，不直接读这个字段 */
  currentAgent: AgentId | null
  /** 首次 hydrate 顺带缓存的设置视图；由 App 单点订阅 onSettingsChanged 同步 */
  settings: SettingsView | null
  /** 首次拉取设置完成前为 false：App 据此不渲染页面，避免拿错 Agent 去拉数据 */
  hydrated: boolean
  hydrate: () => Promise<void>
  setSettings: (settings: SettingsView) => void
  setCurrentAgent: (agent: AgentId) => Promise<void>
}

export const useTomoStore = create<TomoStore>((set) => ({
  currentAgent: null,
  settings: null,
  hydrated: false,
  hydrate: () =>
    backend()
      .getSettingsView()
      .then((v) => set({ currentAgent: v.currentAgent, settings: v, hydrated: true })),
  setSettings: (settings) =>
    set({ settings, currentAgent: settings.currentAgent }),
  setCurrentAgent: (agent) =>
    backend()
      .setCurrentAgent(agent)
      .then((result) => {
        set({ currentAgent: result.settings.currentAgent, settings: result.settings })
        // 切换本身已生效；hook 写入失败只警告，不回滚指针
        if (result.hookWarning) toast.warning(result.hookWarning)
      }),
}))

/**
 * 当前 Agent（非空）：只在 App 完成 hydrate 后调用——App 用 hydrated 门控渲染，
 * 因此这里拿到 null 即渲染时机出错，直接抛而不是静默回退到某个默认 Agent。
 */
export function useCurrentAgent(): AgentId {
  const agent = useTomoStore((s) => s.currentAgent)
  if (agent === null) {
    throw new Error("[tomo] currentAgent 尚未 hydrate：页面应在 App 的 hydrated 门控之后渲染")
  }
  return agent
}
