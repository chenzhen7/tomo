import * as React from "react"

import { usePetAvatar } from "@/lib/use-pet-sheet"
import type { PetBodyDescriptor } from "@/shared/pet"

/**
 * 小尺寸角色头像（侧边栏 28–32px、聊天顶栏 40px）：
 * - PetDex：图集 idle 首帧的 96px 缩略图（共用 `loadPetAvatar` 缓存）
 * - WebM：直接展示静态 `coverUrl`（`<img>`，零 `<video>` 开销）
 */
export function PetAvatar({
  url,
  petBody,
  name,
  enabled = true,
}: {
  /** `tomo-res://` 图集 URL；null = 没有身体，显示首字占位 */
  url: string | null
  /** 统一身体描述符（WebM 时直接消费 coverUrl） */
  petBody?: PetBodyDescriptor | null
  name: string
  /** 允许开始加载（侧边栏的视口门控）；只影响是否发请求，文案仍按真实 url 判定 */
  enabled?: boolean
}) {
  const coverUrl = petBody?.kind === "webm" ? petBody.coverUrl : null
  const { bitmap, error } = usePetAvatar(coverUrl ? null : enabled ? url : null)

  if (coverUrl) {
    return (
      <img
        src={enabled ? coverUrl : undefined}
        alt={`${name} 的宠物`}
        className="block size-full object-contain"
      />
    )
  }

  if (bitmap) return <Thumbnail bitmap={bitmap} name={name} />
  const missing = url === null
  return (
    <div
      aria-label={`${name} 的宠物预览（${
        missing ? "还没有宠物" : error ? "图集无法渲染" : "加载中"
      }）`}
      title={
        missing
          ? "还没有宠物"
          : error
            ? "宠物图集无法渲染（尺寸不合规或文件损坏）"
            : undefined
      }
      className="flex size-full select-none items-center justify-center bg-muted font-medium text-muted-foreground"
    >
      {name.slice(0, 1)}
    </div>
  )
}

/** 缩略图是单帧位图，只做 contain 缩放；尺寸 / DPR 变化时重画 */
function Thumbnail({ bitmap, name }: { bitmap: ImageBitmap; name: string }) {
  const ref = React.useRef<HTMLCanvasElement>(null)
  React.useEffect(() => {
    const canvas = ref.current
    if (!canvas) return
    const draw = () => {
      const dpr = window.devicePixelRatio || 1
      const width = Math.max(1, Math.round(canvas.clientWidth * dpr))
      const height = Math.max(1, Math.round(canvas.clientHeight * dpr))
      if (canvas.width !== width) canvas.width = width
      if (canvas.height !== height) canvas.height = height
      const ctx = canvas.getContext("2d")
      if (!ctx) return
      ctx.clearRect(0, 0, width, height)
      const scale = Math.min(width / bitmap.width, height / bitmap.height)
      const w = bitmap.width * scale
      const h = bitmap.height * scale
      ctx.imageSmoothingEnabled = true
      ctx.drawImage(bitmap, (width - w) / 2, (height - h) / 2, w, h)
    }
    draw()
    const observer = new ResizeObserver(draw)
    observer.observe(canvas)
    return () => observer.disconnect()
  }, [bitmap])
  return (
    <canvas
      ref={ref}
      aria-label={`${name} 的宠物`}
      className="block size-full"
    />
  )
}
