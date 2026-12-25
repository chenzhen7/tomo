import * as React from "react"

import { tomoResUrl } from "@/shared/tomo-res-url"
import type { AudioBinding } from "@/lib/types"

export function probeDuration(url: string): Promise<number> {
  return new Promise((resolve) => {
    const audio = new Audio()
    audio.preload = "metadata"

    const settle = (raw: number) => {
      cleanup()
      resolve(Number.isFinite(raw) && raw > 0 ? Math.round(raw * 10) / 10 : 0)
    }
    const cleanup = () => {
      clearTimeout(timer)
      audio.onloadedmetadata = null
      audio.ondurationchange = null
      audio.onseeked = null
      audio.onerror = null
      audio.removeAttribute("src")
      audio.load()
    }
    // 兜底：部分格式始终算不出时长，不能挂死队列
    const timer = window.setTimeout(() => {
      if (!Number.isFinite(audio.duration)) {
        console.warn("[duration] 5s 内仍算不出时长:", url)
      }
      settle(audio.duration)
    }, 5000)

    audio.onloadedmetadata = () => {
      if (Number.isFinite(audio.duration) && audio.duration > 0) {
        settle(audio.duration)
        return
      }
      // 元数据不含时长（VBR MP3 无 Xing 头、OGG/Opus 等）：跳到极远端迫使解码器算出总时长
      audio.currentTime = Number.MAX_SAFE_INTEGER
    }
    // 解码器把时长算出来后（seek 或渐进解析）随时可取
    audio.ondurationchange = () => {
      if (Number.isFinite(audio.duration) && audio.duration > 0) settle(audio.duration)
    }
    audio.onseeked = () => {
      if (Number.isFinite(audio.duration) && audio.duration > 0) settle(audio.duration)
    }
    audio.onerror = () => {
      console.warn("[duration] 音频加载失败:", url, audio.error)
      settle(0)
    }
    audio.src = url
  })
}

/** 探测结果与在途请求都按 URL 收敛：同一文件被多条绑定引用时只解码一次 */
const durationCache = new Map<string, number>()
const inflight = new Map<string, Promise<number>>()

function probeOnce(url: string): Promise<number> {
  const cached = durationCache.get(url)
  if (cached !== undefined) return Promise.resolve(cached)
  const running = inflight.get(url)
  if (running) return running
  const task = probeDuration(url).then((sec) => {
    inflight.delete(url)
    // 0 = 拿不到（坏文件 / 超时），不进缓存：下次重新挂载时再试
    if (sec > 0) durationCache.set(url, sec)
    return sec
  })
  inflight.set(url, task)
  return task
}

/**
 * bindings 的 durationSec 恒为 null（主进程无法解码音频），
 * 用 tomo-res://char/<角色id>/<文件名> 在渲染进程探测并本地缓存。
 *
 * effect 的依赖是**整个 bindings 数组**，而父级每次重拉视图都会换一个新数组
 * （音频栏的 window focus 刷新），StrictMode 下还会双挂载。所以队列不能依赖
 * "这一轮 effect 没被取消"来保存结果：
 * - 已完成的探测写进模块级 `durationCache`，被取消的队列丢掉也不影响；
 * - 在途请求按 URL 合并，新队列直接等同一个 promise，不会重复解码；
 * - 旧实现用 `probedRef` 去重且命中后不再尝试——取消瞬间的那批 id 被标记"已探测"，
 *   结果却被丢弃，于是整行永远停在 `--:--`。
 */
export function useDurations(bindings: AudioBinding[]): Record<number, number> {
  const [durations, setDurations] = React.useState<Record<number, number>>({})

  React.useEffect(() => {
    const pending = bindings.filter((b) => b.durationSec == null)
    if (pending.length === 0) return

    let cancelled = false
    const CONCURRENCY = 4
    const results: Record<number, number> = {}
    let nextIndex = 0

    const worker = async () => {
      while (!cancelled && nextIndex < pending.length) {
        const b = pending[nextIndex++]
        const sec = await probeOnce(
          tomoResUrl(b.characterId, encodeURIComponent(b.path)),
        )
        if (!cancelled && sec > 0) {
          results[b.id] = sec
        }
      }
    }

    const workers = Array.from(
      { length: Math.min(CONCURRENCY, pending.length) },
      () => worker(),
    )
    void Promise.all(workers).then(() => {
      if (cancelled || Object.keys(results).length === 0) return
      setDurations((prev) => {
        let changed = false
        for (const [id, sec] of Object.entries(results)) {
          if (prev[Number(id)] !== sec) {
            changed = true
            break
          }
        }
        return changed ? { ...prev, ...results } : prev
      })
    })

    return () => {
      cancelled = true
    }
  }, [bindings])

  return durations
}

/** 取音频时长：优先探测缓存，其次 binding 自带值 */
export function bindingDuration(b: AudioBinding, durations: Record<number, number>) {
  return b.durationSec ?? durations[b.id] ?? 0
}

/** 格式化秒数为 m:ss；非有限值或非正值一律 "--:--"（防 Infinity:NaN 之类的坏值上屏） */
export function formatDuration(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return "--:--"
  const m = Math.floor(sec / 60)
  const s = Math.round(sec % 60)
  return `${m}:${s.toString().padStart(2, "0")}`
}
