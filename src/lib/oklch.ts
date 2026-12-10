/**
 * OKLab / OKLCH 的最小换算，只服务「从角色形象推导聊天主题色」
 * （见 `src/chat/character-theme.ts`）。矩阵常量取自 Björn Ottosson 的公开推导，
 * 不引第三方色彩库——这里只需要 sRGB ⇄ OKLCH 与 sRGB 色域边界三样东西。
 */

export interface Oklch {
  /** 0–1 */
  l: number
  /** 无上限；sRGB 里能到的彩度随色相/明度变化，用 `maxChroma` 查 */
  c: number
  /** 角度 0–360 */
  h: number
}

const GAMUT_EPSILON = 1e-4

function srgbToLinear(channel: number): number {
  return channel <= 0.04045
    ? channel / 12.92
    : ((channel + 0.055) / 1.055) ** 2.4
}

/** sRGB 分量取 0–1 */
export function srgbToOklch(r: number, g: number, b: number): Oklch {
  const lr = srgbToLinear(r)
  const lg = srgbToLinear(g)
  const lb = srgbToLinear(b)

  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb)
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb)
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb)

  const lightness = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s
  const bb = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
  const hue = (Math.atan2(bb, a) * 180) / Math.PI

  return {
    l: lightness,
    c: Math.hypot(a, bb),
    h: hue < 0 ? hue + 360 : hue,
  }
}

/** 返回 sRGB 分量（0–1，未裁剪，可能越界） */
export function oklchToSrgb(
  l: number,
  c: number,
  h: number
): [number, number, number] {
  const rad = (h * Math.PI) / 180
  const a = c * Math.cos(rad)
  const b = c * Math.sin(rad)

  // 逆变换只有立方、没有开方：开方属于 sRGB → OKLab 那一侧
  const l_ = l + 0.3963377774 * a + 0.2158037573 * b
  const m_ = l - 0.1055613458 * a - 0.0638541728 * b
  const s_ = l - 0.0894841775 * a - 1.291485548 * b
  const lc = l_ ** 3
  const mc = m_ ** 3
  const sc = s_ ** 3

  return [
    linearToSrgb(4.0767416621 * lc - 3.3077115913 * mc + 0.2309699292 * sc),
    linearToSrgb(-1.2684380046 * lc + 2.6097574011 * mc - 0.3413193965 * sc),
    linearToSrgb(-0.0041960863 * lc - 0.7034186147 * mc + 1.707614701 * sc),
  ]
}

/** 线性光 → sRGB 传递函数；越界值不夹，交给调用方判色域 */
function linearToSrgb(channel: number): number {
  return channel <= 0.0031308
    ? channel * 12.92
    : 1.055 * channel ** (1 / 2.4) - 0.055
}

function inGamut(channels: [number, number, number]): boolean {
  return channels.every(
    (channel) => channel >= -GAMUT_EPSILON && channel <= 1 + GAMUT_EPSILON
  )
}

/**
 * 给定明度与色相，sRGB 能表示的最大彩度。
 * 主题色的彩度不能被色相拖出 gamut——同一个彩度在粉色里正常，在黄色里会被浏览器压回去，
 * 表现成「不同角色的主题色浓淡不一致」。
 */
export function maxChroma(l: number, h: number): number {
  let low = 0
  let high = 0.5
  for (let i = 0; i < 24; i += 1) {
    const mid = (low + high) / 2
    if (inGamut(oklchToSrgb(l, mid, h))) low = mid
    else high = mid
  }
  return low
}
