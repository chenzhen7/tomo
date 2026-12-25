import * as React from "react"

import type { LoadedSheet, SheetKind } from "@/lib/pet-sheet"
import { usePetSheet } from "@/lib/use-pet-sheet"
import { cn } from "@/lib/utils"
import {
  PET_STATE_FRAME_MS,
  PET_STATE_ROWS,
  frameAtMs,
  type PetState,
} from "@/shared/pet"

/**
 * 预览条是 idle 那一行，所以它永远播 idle 的节拍（呼吸里夹不规则眨眼）。
 * 行号走 `indexOf` 而不是写 0：行序的事实源只有 `PET_STATE_ROWS` 一处。
 */
const IDLE_ROW = PET_STATE_ROWS.indexOf("idle")

// 模块级共享 rAF 调度器：一屏多个 PetPreview 共用一条循环，无活跃订阅时立即停帧
type PreviewTick = (now: number) => void
const tickSubscribers = new Set<PreviewTick>()
let sharedRaf = 0

function runSharedTick(now: number) {
  sharedRaf = 0
  for (const cb of tickSubscribers) cb(now)
  if (tickSubscribers.size > 0) {
    sharedRaf = requestAnimationFrame(runSharedTick)
  }
}

function subscribePreviewTick(cb: PreviewTick): () => void {
  tickSubscribers.add(cb)
  if (sharedRaf === 0) sharedRaf = requestAnimationFrame(runSharedTick)
  return () => {
    tickSubscribers.delete(cb)
    if (tickSubscribers.size === 0 && sharedRaf !== 0) {
      cancelAnimationFrame(sharedRaf)
      sharedRaf = 0
    }
  }
}

// 模块级共享 window resize 监听：避免几十张卡片各挂一个 listener
const resizeSubscribers = new Set<() => void>()
function handleSharedResize() {
  for (const cb of resizeSubscribers) cb()
}
function subscribeWindowResize(cb: () => void): () => void {
  if (resizeSubscribers.size === 0) {
    window.addEventListener("resize", handleSharedResize)
  }
  resizeSubscribers.add(cb)
  return () => {
    resizeSubscribers.delete(cb)
    if (resizeSubscribers.size === 0) {
      window.removeEventListener("resize", handleSharedResize)
    }
  }
}

/**
 * 宠物预览：从 spritesheet 现画帧，**不落任何静态图**（2.0 起角色的可视资产只有身体段）。
 *
 * - `state`：播哪一行（PetDex 9 状态之一）。角色卡片用默认的 idle；宠物栏用用户点选的那行
 * - `animate`：按该状态的**逐帧节拍**循环播放；false 只画首帧（28px 的圆头像播动画只会糊成一团）
 * - 动画只在**视口内**跑（IntersectionObserver）：一屏几十张卡片没必要全部 rAF
 * - 没有身体（`sheetUrl` 为 null）或图集坏掉时画「角色名首字」，**不静默退回旧图**——
 *   两种都是可见状态。需要失败**原因**的调用方自己用 `usePetSheet`（缓存同一份，不重复加载）
 */
export function PetPreview({
  sheetUrl,
  name,
  state = "idle",
  animate = false,
  kind = "sheet",
  decodeWidth,
  className,
}: {
  /** 图集 URL（主进程解析，换身体后带内容指纹）；**null = 该角色没有身体** */
  sheetUrl: string | null
  /** 角色名，仅用于无宠物 / 坏图时的占位字与无障碍标签 */
  name: string
  /** 播放哪一行状态；默认 idle。`kind="preview"` 时无效（预览条只有 idle 一行） */
  state?: PetState
  animate?: boolean
  /**
   * 图集形状。`preview` = 服务端裁下的**第一行（idle 行）预览条**（市场列表的 `coverUrl`）：
   * 8 格一行、只画了 idle 的前 6 帧，所以固定播第 0 行、按 idle 的节拍循环——
   * 与真机宠物做的是同一件事，只是格子少。
   */
  kind?: SheetKind
  /**
   * 解码宽度上限（px）：按组件实际显示尺寸截断，别为了几十上百像素的预览解整张图集。
   * 只适用于本地 `tomo-res://`（见 `LoadPetSheetOptions.decodeWidth`）。
   */
  decodeWidth?: number
  className?: string
}) {
  const { sheet, error } = usePetSheet(sheetUrl, kind, {
    decodeWidth,
  })
  const canvasRef = React.useRef<HTMLCanvasElement>(null)
  const hostRef = React.useRef<HTMLDivElement>(null)
  const row = PET_STATE_ROWS.indexOf(state)
  const rolling = kind === "preview"
  /** 尺寸/DPR 变化时画布会被重建，动画循环靠它知道要补画一帧 */
  const forceDrawRef = React.useRef(true)

  // 视图内标记：只有出现在视口里才跑动画
  const [inView, setInView] = React.useState(false)
  React.useEffect(() => {
    if (!animate) return
    const host = hostRef.current
    if (!host) return
    const observer = new IntersectionObserver((entries) => {
      setInView(entries.some((e) => e.isIntersecting))
    })
    observer.observe(host)
    return () => observer.disconnect()
  }, [animate])

  // 首帧（非动画态、或动画但不在视口内）在拿到图集后画一次。
  // 预览条画的是它唯一那行的首帧——即 idle 的第一帧
  React.useEffect(() => {
    if (!sheet || (animate && inView)) return
    drawFrame(canvasRef.current, sheet, 0, rolling ? IDLE_ROW : row)
  }, [sheet, animate, inView, row, rolling])

  // 备份存储跟随 CSS 尺寸 × DPR：容器尺寸变化后必须重画（动画态下一帧会被 rAF 覆盖，
  // 静态态靠这一下；跨显示器拖动时窗口 resize 事件同样要重画）
  React.useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || !sheet) return
    const redraw = () => {
      // 动画态不在这里直接画第 0 帧：标记后由动画循环按当前帧补画，避免尺寸变化时闪一帧
      forceDrawRef.current = true
      if (!animate || !inView) {
        drawFrame(canvas, sheet, 0, rolling ? IDLE_ROW : row)
      }
    }
    const observer = new ResizeObserver(redraw)
    observer.observe(canvas)
    const unsubscribeResize = subscribeWindowResize(redraw)
    return () => {
      observer.disconnect()
      unsubscribeResize()
    }
  }, [sheet, row, rolling, animate, inView])

  // 动画：整图按该状态的**逐帧节拍**循环（PetDex 规范表；末帧更长、idle 夹不规则眨眼）；
  // 预览条固定在第 0 行，同样按 idle 的节拍循环。页面不可见时浏览器自动停 rAF（省电）
  React.useEffect(() => {
    if (!sheet || !animate || !inView) return
    const canvas = canvasRef.current
    if (!canvas) return
    const frameMs = rolling ? PET_STATE_FRAME_MS.idle : PET_STATE_FRAME_MS[state]
    const startedAt = performance.now()
    let lastFrame = -1
    return subscribePreviewTick((now) => {
      const frame = frameAtMs(now - startedAt, frameMs)
      // 帧表是 110–320 ms 一换，按显示器刷新率重画会把同一帧画几十遍
      if (forceDrawRef.current || frame !== lastFrame) {
        if (drawFrame(canvas, sheet, frame, rolling ? IDLE_ROW : row)) {
          forceDrawRef.current = false
          lastFrame = frame
        }
      }
    })
  }, [sheet, animate, inView, row, state, rolling])

  if (sheetUrl === null || error) {
    const missing = sheetUrl === null
    return (
      <div
        ref={hostRef}
        aria-label={`${name} 的宠物预览（${missing ? "还没有宠物" : "图集无法渲染"}）`}
        title={missing ? "还没有宠物" : "宠物图集无法渲染（尺寸不合规或文件损坏）"}
        className={cn(
          "flex select-none items-center justify-center rounded-full bg-muted font-medium text-muted-foreground",
          className,
        )}
      >
        {name.slice(0, 1)}
      </div>
    )
  }

  return (
    <div ref={hostRef} className={cn("shrink-0 overflow-hidden", className)}>
      <canvas
        ref={canvasRef}
        aria-label={`${name} 的宠物`}
        className="size-full object-contain"
        style={{ display: sheet ? "block" : "none" }}
      />
    </div>
  )
}

/**
 * 把图集里某一行某一帧画进画布。
 *
 * 备份存储 = CSS 显示尺寸 × DPR，图集的 N× 由 `drawImage` 在 canvas 内部降采样
 * （Chromium 对 drawImage 的缩小走 mipmap）。**不能**把备份存储留在图集单帧尺寸上：
 * 合成器对整张 canvas 的 CSS 缩小只有一次 2×2 双线性 blit，卡片上 3× 图集要缩十几倍，
 * 细线会被漏采成毛刺。
 */
function drawFrame(
  canvas: HTMLCanvasElement | null,
  sheet: LoadedSheet,
  frame: number,
  row: number,
): boolean {
  if (!canvas) return false
  const { image, geo } = sheet
  // 用布局尺寸而不是 getBoundingClientRect：对话框入场缩放动画会改 rect，但不会改布局，
  // 逐帧重建备份存储毫无意义。隐藏态（display:none）两者都是 0，跳过。
  if (canvas.clientWidth < 1 || canvas.clientHeight < 1) return false
  const dpr = window.devicePixelRatio || 1
  const width = Math.max(1, Math.round(canvas.clientWidth * dpr))
  const height = Math.max(1, Math.round(canvas.clientHeight * dpr))
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width
    canvas.height = height
  }
  const ctx = canvas.getContext("2d")
  if (!ctx) return false
  ctx.clearRect(0, 0, width, height)
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = "high"
  // 容器比例不一定是 12:13（方形头像、整行封面都有），按 contain 居中画，替代 CSS 的 object-contain
  const scale = Math.min(width / geo.frameW, height / geo.frameH)
  const drawW = geo.frameW * scale
  const drawH = geo.frameH * scale
  ctx.drawImage(
    image,
    frame * geo.frameW,
    row * geo.frameH,
    geo.frameW,
    geo.frameH,
    (width - drawW) / 2,
    (height - drawH) / 2,
    drawW,
    drawH,
  )
  return true
}
