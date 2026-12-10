import { clsx, type ClassValue } from "clsx"
import { twMerge } from "tailwind-merge"

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

/** 单值 Slider 的回调值可能是数组，统一取标量（多值滑块调用方自行处理） */
export function sliderValue(v: number | readonly number[]): number {
  return typeof v === "number" ? v : v[0]
}

/** 通话时长文本：mm:ss；分钟不截断到 60，与通话界面的计时保持一致 */
export function formatCallDuration(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000))
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`
}

/** 缩写路径用于列表展示：保留盘符/首段与末段 */
export function shortenPath(p: string): string {
  const parts = p.split(/[\\/]/)
  if (parts.length <= 2) return p
  return `${parts[0]}\\…\\${parts[parts.length - 1]}`
}
