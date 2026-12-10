/**
 * 市场试听播放器：module 级单实例 HTMLAudioElement，全局互斥（新播放顶掉旧的）。
 * 停止时机仅三种：新播放顶掉 / 播完自然停 / 离开市场页（MarketPage unmount 调 stop）——
 * 筛选离屏、进/出详情页都不停（试听与列表数据解耦）。
 * 与隐藏播放窗口（角色语音 Runtime 管道）无关：远程存储直链本就不在 tomo-res:// 白名单内。
 */
import { create } from "zustand"
import { toast } from "sonner"

interface MarketPreviewState {
  /** 正在试听（含缓冲中）的 URL；null = 空闲 */
  url: string | null
  /** play() 未落地 = 缓冲中 */
  buffering: boolean
  /** 播放指定 URL；与当前 URL 相同 = toggle 停止。volume 取全局设置（0~1） */
  play: (url: string, volume: number) => void
  stop: () => void
}

/** 当前音频元素（模块私有，不暴露给 React） */
let audio: HTMLAudioElement | null = null

export const useMarketPreview = create<MarketPreviewState>((set, get) => {
  /** 仅当 a 仍是当前实例时清理（防止旧实例的 ended/reject 误清新播放的状态） */
  const release = (a: HTMLAudioElement) => {
    if (audio !== a) return
    audio = null
    set({ url: null, buffering: false })
  }
  return {
    url: null,
    buffering: false,
    play: (url, volume) => {
      if (get().url === url) {
        get().stop()
        return
      }
      audio?.pause()
      const a = new Audio(url)
      a.volume = Math.min(1, Math.max(0, volume))
      a.addEventListener("ended", () => release(a))
      audio = a
      set({ url, buffering: true })
      a.play()
        .then(() => {
          if (audio === a) set({ buffering: false })
        })
        .catch((err: unknown) => {
          release(a)
          toast.error(`试听失败：${err instanceof Error ? err.message : String(err)}`)
        })
    },
    stop: () => {
      audio?.pause()
      audio = null
      set({ url: null, buffering: false })
    },
  }
})
