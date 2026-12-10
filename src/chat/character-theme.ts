import { maxChroma, srgbToOklch } from "@/lib/oklch"

/**
 * 角色主题色：只取「色相 + 一个基准彩度」两项，明度全部交给 CSS 按亮/暗两套固定。
 * 明度跟着形象走会直接决定文字对比度，不能由一张图说了算。
 */
export interface CharacterTheme {
  hue: number
  chroma: number
}

/** 没有身体、或图集里取不到彩色（纯黑白角色）时用樱花粉 */
export const DEFAULT_CHARACTER_THEME: CharacterTheme = {
  hue: 350,
  chroma: 0.14,
}

/** 采样画布边长：128 已经能覆盖头发/衣服的面积，再大只是白跑像素 */
const SAMPLE_SIZE = 128

const HUE_BUCKETS = 24
const BUCKET_DEGREES = 360 / HUE_BUCKETS

/** 半透明像素（抗锯齿边缘）颜色不可信，直接跳过 */
const MIN_ALPHA = 128
/** 低于这个彩度是描边、阴影、皮肤高光，不代表角色的「形象色」 */
const MIN_CHROMA = 0.02
/** 纯白高光与纯黑描边不参与投票 */
const MIN_LIGHTNESS = 0.15
const MAX_LIGHTNESS = 0.93

/**
 * 从 RGBA 像素里投票选出角色形象色。
 *
 * 权重取 `彩度²`：头发/服饰的彩度通常是皮肤的两三倍，平方后差距足够大，
 * 面积占多数的肤色不会把主题色拉成一片橙。相邻色相桶向获胜桶借一半票，
 * 避免一簇颜色正好骑在桶边界上时被劈成两半。
 *
 * 没有任何像样的彩色时返回 null（调用方退回默认色）。
 */
export function dominantCharacterColor(
  rgba: Uint8ClampedArray
): CharacterTheme | null {
  const weights = new Array<number>(HUE_BUCKETS).fill(0)
  const sinSum = new Array<number>(HUE_BUCKETS).fill(0)
  const cosSum = new Array<number>(HUE_BUCKETS).fill(0)
  const chromaSum = new Array<number>(HUE_BUCKETS).fill(0)

  for (let i = 0; i < rgba.length; i += 4) {
    if (rgba[i + 3] < MIN_ALPHA) continue
    const { l, c, h } = srgbToOklch(
      rgba[i] / 255,
      rgba[i + 1] / 255,
      rgba[i + 2] / 255
    )
    if (c < MIN_CHROMA || l < MIN_LIGHTNESS || l > MAX_LIGHTNESS) continue

    const weight = c * c
    const bucket = Math.floor(h / BUCKET_DEGREES) % HUE_BUCKETS
    const rad = (h * Math.PI) / 180
    weights[bucket] += weight
    sinSum[bucket] += Math.sin(rad) * weight
    cosSum[bucket] += Math.cos(rad) * weight
    chromaSum[bucket] += c * weight
  }

  let best = -1
  let bestScore = 0
  for (let i = 0; i < HUE_BUCKETS; i += 1) {
    const prev = (i + HUE_BUCKETS - 1) % HUE_BUCKETS
    const next = (i + 1) % HUE_BUCKETS
    const score = weights[i] + (weights[prev] + weights[next]) * 0.5
    if (score > bestScore) {
      bestScore = score
      best = i
    }
  }
  if (best === -1) return null

  // 均值把获胜桶左右各一桶都算进来：骑在边界上的颜色两半都要
  let weight = 0
  let sin = 0
  let cos = 0
  let chroma = 0
  for (const offset of [-1, 0, 1]) {
    const bucket = (best + offset + HUE_BUCKETS) % HUE_BUCKETS
    weight += weights[bucket]
    sin += sinSum[bucket]
    cos += cosSum[bucket]
    chroma += chromaSum[bucket]
  }
  const hue = ((Math.atan2(sin, cos) * 180) / Math.PI + 360) % 360
  return { hue, chroma: chroma / weight }
}

/**
 * 把图集缩到 128×128 再读像素：整张图集可能上千万像素，逐点换算完全没必要。
 * 画布被污染（跨域图没带 CORS）时 `getImageData` 会抛错——这里不兜底，交给调用方记日志。
 */
export function sampleCharacterTheme(
  image: HTMLImageElement | ImageBitmap
): CharacterTheme | null {
  const canvas = document.createElement("canvas")
  canvas.width = SAMPLE_SIZE
  canvas.height = SAMPLE_SIZE
  const ctx = canvas.getContext("2d", { willReadFrequently: true })
  if (!ctx) return null
  ctx.drawImage(image, 0, 0, SAMPLE_SIZE, SAMPLE_SIZE)
  return dominantCharacterColor(
    ctx.getImageData(0, 0, SAMPLE_SIZE, SAMPLE_SIZE).data
  )
}

/** 主题色映射成 CSS 自定义属性；写进哪一层由 hook 决定 */
export interface CharacterThemeVars {
  "--chat-h": string
  "--chat-c": string
}

/**
 * 彩度上下限：下限保底「有颜色」，上限让整套配色停在淡彩区间；
 * 再按色相在 sRGB 里能到的最浓值收一次——黄色到不了蓝紫色的彩度，
 * 不收的话同一个数值在黄色里会被浏览器压回去，换角色像换了饱和度。
 */
export function characterThemeVars(theme: CharacterTheme): CharacterThemeVars {
  const wanted = Math.min(Math.max(theme.chroma, 0.09), 0.16)
  const ceiling = Math.min(
    maxChroma(0.72, theme.hue),
    maxChroma(0.74, theme.hue)
  )
  const chroma = Math.max(0.04, Math.min(wanted, ceiling * 0.95))
  return {
    "--chat-h": theme.hue.toFixed(1),
    "--chat-c": chroma.toFixed(4),
  }
}
