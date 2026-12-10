/**
 * 宠物本体描边：颜色由设置决定（白 / 黑 / 无），宽度固定 1 CSS px。
 *
 * 描边不进图集：PetDex 包格式是资产契约，存量角色包与市场封面都改不了；
 * 渲染层按当前帧的 alpha 剪影现画，图集、上传包、市场封面都不受影响。
 */
import type { PetOutlineStyle } from "@/shared/pet"

/** 描边颜色；`none` 返回 null = 不画描边，精灵也不内缩 */
export function petOutlineColor(style: PetOutlineStyle): string | null {
  if (style === "none") return null
  return style === "white" ? "#ffffff" : "#000000"
}

/** 描边宽度（CSS px）。按 CSS px 定义、再换算成设备像素，DPR/缩放变化时视觉粗细才一致 */
export const PET_OUTLINE_WIDTH_CSS = 1

/**
 * 设备像素下的描边宽度。**也是主画布四周要给描边留出的内缩量**——
 * 描边画在精灵轮廓外侧，不留白就会在帧边缘被画布裁掉。
 */
export function outlineWidth(dpr: number): number {
  return Math.max(1, Math.round(PET_OUTLINE_WIDTH_CSS * dpr))
}

/**
 * 剪影的 8 方向偏移（设备像素）。取圆周上的点而不取 (±r, ±r) 方角：
 * 方角并集在对角线方向比轴向宽 √2 倍，描边拐角会显得塌。
 */
export function outlineOffsets(radius: number): ReadonlyArray<readonly [number, number]> {
  return Array.from({ length: 8 }, (_, i) => {
    const angle = (i * Math.PI) / 4
    return [
      Math.round(radius * Math.cos(angle)),
      Math.round(radius * Math.sin(angle)),
    ] as const
  })
}
