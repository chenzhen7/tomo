/**
 * 漫画对白气泡的形状层：按文字实际尺寸画手绘描边轮廓（SVG）。
 *
 * 形状是**语气**的第二信息通道（第一通道是文字与颜色）：
 *   normal → 圆泡 + 话尾    error → 爆炸框    ask → 圆泡 + 「?!」    pending → 思考云
 * 只画轮廓，不碰文字；文字由 pet.html 叠在形状之上。几何函数保持纯函数，便于单测。
 */
import { PET_ALPHA_MIN } from "@/pet/outline"
import type { PetBubbleTone } from "@/shared/pet"

const SVG_NS = "http://www.w3.org/2000/svg"
const INK = "#17171c"

/** 错位硬阴影的颜色 = 语气色（白底气泡在任何桌面背景下都能读） */
const SHADOW: Record<PetBubbleTone, string> = {
  normal: "#ffa6cd",
  error: "#ff5563",
  ask: "#ffd34f",
  pending: "#b6bdff",
}

/** 圆泡轮廓；话尾在底边中偏右，朝宠物头顶 */
export function blobPath(w: number, h: number): string {
  const r = Math.min(13, h / 2)
  const t = Math.round(w * 0.5) - 6
  return `M${r},0 Q${w / 2},-1.6 ${w - r},0 Q${w},0 ${w},${r} Q${w + 1.4},${h / 2} ${w},${h - r} Q${w},${h} ${w - r},${h} L${t + 12},${h} Q${t + 10},${h + 7} ${t + 16},${h + 12} Q${t + 2},${h + 10} ${t - 1},${h} L${r},${h} Q0,${h} 0,${h - r} Q-1.4,${h / 2} 0,${r} Q0,0 ${r},0 Z`
}

/** 爆炸框顶点：外圈尖刺、内圈凹口交替；横向拉伸让长句也能被包住 */
export function burstPoints(w: number, h: number): { x: number; y: number }[] {
  const spikes = 24
  const jitter = [1, 0.68, 1.2, 0.82, 1.05, 0.74]
  const points: { x: number; y: number }[] = []
  for (let i = 0; i < spikes * 2; i++) {
    const angle = (i / (spikes * 2)) * Math.PI * 2
    const out = i % 2 === 0
    const dist = out ? 7 * jitter[(i / 2) % jitter.length] : -0.5
    // 平方根变换把尖刺均匀铺到矩形四边，而不是全挤在四个角
    const spread = (v: number) => Math.sign(v) * Math.abs(v) ** 0.5
    points.push({
      x: w / 2 + (w / 2 + dist - 1) * spread(Math.cos(angle)),
      y: h / 2 + (h / 2 + dist - 1) * spread(Math.sin(angle)),
    })
  }
  return points
}

/** 思考云：沿四边排一圈圆点，再加两粒向下飘的尾巴 */
export function cloudCircles(w: number, h: number): { x: number; y: number }[] {
  const r = 8
  const step = 12
  const circles: { x: number; y: number }[] = []
  for (let x = r; x <= w - r; x += step) {
    circles.push({ x, y: r }, { x, y: h - r })
  }
  for (let y = r; y <= h - r; y += step) {
    circles.push({ x: r, y }, { x: w - r, y })
  }
  circles.push({ x: w - r, y: r }, { x: w - r, y: h - r })
  return circles
}

/** 云的尾巴：相对气泡左下方向飘出的两粒小圆 */
export function cloudTrail(
  w: number,
  h: number
): { x: number; y: number; r: number }[] {
  return [
    { x: w / 2 - 5, y: h + 6, r: 3.6 },
    { x: w / 2 + 2, y: h + 13, r: 2.2 },
  ]
}

export function drawBubbleShape(
  svg: SVGSVGElement,
  width: number,
  height: number,
  tone: PetBubbleTone
): void {
  svg.replaceChildren()
  svg.setAttribute("width", String(width))
  svg.setAttribute("height", String(height))

  if (tone === "error") {
    const points = burstPoints(width, height)
      .map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`)
      .join(" ")
    svg.append(
      polygon(points, { fill: SHADOW.error, transform: "translate(2,2.5)" }),
      polygon(points, { fill: "#fff", stroke: INK })
    )
    return
  }

  if (tone === "pending") {
    const circles = cloudCircles(width, height)
    const trail = cloudTrail(width, height)
    const group = (attrs: Record<string, string>) => {
      const g = element("g", attrs)
      for (const c of [...circles, ...trail])
        g.append(
          element("circle", {
            cx: `${c.x}`,
            cy: `${c.y}`,
            r: `${"r" in c ? c.r : 8}`,
          })
        )
      return g
    }
    // 顺序：错位阴影 → 描边云 → 盖掉内部弧线 → 补白矩形（只留外轮廓）
    svg.append(
      group({ fill: SHADOW.pending, transform: "translate(2,2.5)" }),
      group({ fill: "#fff", stroke: INK, "stroke-width": "2" }),
      group({ fill: "#fff" }),
      element("rect", {
        x: "6",
        y: "6",
        width: `${width - 12}`,
        height: `${height - 12}`,
        fill: "#fff",
      })
    )
    return
  }

  const path = blobPath(width, height)
  svg.append(
    element("path", {
      d: path,
      fill: SHADOW[tone],
      transform: "translate(2,2.5)",
    }),
    element("path", {
      d: path,
      fill: "#fff",
      stroke: INK,
      "stroke-width": "2",
      "stroke-linejoin": "round",
    })
  )
}

function element(tag: string, attrs: Record<string, string>): SVGElement {
  const node = document.createElementNS(SVG_NS, tag)
  for (const [key, value] of Object.entries(attrs))
    node.setAttribute(key, value)
  return node
}

/**
 * 扫描画布 RGBA 像素，找到角色头顶所在的 Y 行（跳过孤立低透明噪点）。
 * 未找到有效像素时返回 null。
 */
export function detectHeadTopRow(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  minAlpha = PET_ALPHA_MIN,
  minRowPixels = 3,
): number | null {
  if (width <= 0 || height <= 0) return null
  for (let y = 0; y < height; y++) {
    let count = 0
    const rowOffset = y * width * 4
    for (let x = 0; x < width; x++) {
      if ((data[rowOffset + x * 4 + 3] ?? 0) > minAlpha) {
        count++
        if (count >= minRowPixels) return y
      }
    }
  }
  return null
}

/**
 * 把归一化头顶高度比例（距画布底边占舞台高的比例）换算成气泡锚点高度（CSS px）。
 * 下限钳制在基准框高度的 35%，防止异常稀疏帧把气泡压到角色脸上。
 */
export function bubbleAnchorHeight(
  headHeightRatio: number | null,
  bodyHeight: number,
  stageHeight: number,
): number {
  if (headHeightRatio === null || !Number.isFinite(headHeightRatio)) {
    return bodyHeight
  }
  const minHeight = Math.round(bodyHeight * 0.35)
  const raw = Math.round(headHeightRatio * stageHeight)
  return Math.max(minHeight, Math.min(stageHeight, raw))
}

function polygon(points: string, attrs: Record<string, string>): SVGElement {
  const node = element("polygon", {
    points,
    "stroke-linejoin": "round",
    ...attrs,
  })
  if (!attrs.stroke) node.setAttribute("stroke-width", "0")
  else node.setAttribute("stroke-width", "2")
  return node
}
