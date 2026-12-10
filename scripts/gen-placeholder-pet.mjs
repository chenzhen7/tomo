/**
 * 生成开发用的占位宠物图集（**离线资产，不进安装包、不被代码引用**）。
 * 用途：本地调试时用详情页「更换宠物」把它配给某个角色，好让桌面上有东西可看。
 * 输出：assets/pets/default/spritesheet.png（1536×1872，8×9 网格，192×208/帧）+ pet.json
 * 纯 Node 实现（zlib 压 PNG），无第三方依赖。
 * 用法：node scripts/gen-placeholder-pet.mjs
 */
import fs from "node:fs"
import path from "node:path"
import zlib from "node:zlib"

const COLS = 8
const ROWS = 9
const FRAME_W = 192
const FRAME_H = 208
const W = COLS * FRAME_W
const H = ROWS * FRAME_H

// 9 状态行（行序 = PetDex 标准），每行一个主色便于肉眼核对状态切换
const ROW_COLORS = [
  [96, 165, 250], // idle 蓝
  [74, 222, 128], // running-right 绿
  [74, 222, 128], // running-left 绿
  [250, 204, 21], // waving 黄
  [251, 146, 60], // jumping 橙
  [248, 113, 113], // failed 红
  [192, 132, 252], // waiting 紫
  [45, 212, 191], // running 青
  [148, 163, 184], // review 灰
]

const px = new Uint8Array(W * H * 4) // 全透明底

function put(x, y, [r, g, b, a = 255]) {
  if (x < 0 || y < 0 || x >= W || y >= H) return
  const i = (y * W + x) * 4
  px[i] = r
  px[i + 1] = g
  px[i + 2] = b
  px[i + 3] = a
}

function fillRect(x0, y0, w, h, color) {
  for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) put(x, y, color)
}

for (let row = 0; row < ROWS; row++) {
  const body = ROW_COLORS[row]
  for (let col = 0; col < COLS; col++) {
    const ox = col * FRAME_W
    const oy = row * FRAME_H
    // 身体：圆角感的胖椭圆近似（矩形 + 四角挖空），随帧轻微呼吸缩放
    const breathe = Math.round(Math.sin((col / COLS) * Math.PI * 2) * 4)
    const bw = 120 + breathe * 2
    const bh = 140 + breathe * 3
    const bx = ox + Math.round((FRAME_W - bw) / 2)
    const by = oy + FRAME_H - bh - 12
    fillRect(bx, by, bw, bh, [...body, 255])
    // 眼睛：两个白点，眨眼帧（col=7）闭眼
    const eyeY = by + 40
    if (col === COLS - 1) {
      fillRect(ox + 60, eyeY + 6, 20, 4, [30, 30, 30, 255])
      fillRect(ox + 112, eyeY + 6, 20, 4, [30, 30, 30, 255])
    } else {
      fillRect(ox + 62, eyeY, 16, 20, [255, 255, 255, 255])
      fillRect(ox + 114, eyeY, 16, 20, [255, 255, 255, 255])
    }
    // 动画可见性标记：底部一条随帧前进的白点
    const markerX = ox + 20 + Math.round((col / (COLS - 1)) * (FRAME_W - 48))
    fillRect(markerX, oy + FRAME_H - 8, 8, 8, [255, 255, 255, 255])
  }
}

// --- 最小 PNG 编码器（8bit RGBA，filter 0） ---
function crc32(buf) {
  let table = crc32.table
  if (!table) {
    table = crc32.table = new Int32Array(256)
    for (let n = 0; n < 256; n++) {
      let c = n
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
      table[n] = c
    }
  }
  let c = ~0
  for (const b of buf) c = table[(c ^ b) & 0xff] ^ (c >>> 8)
  return ~c >>> 0
}

function chunk(type, data) {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length)
  const body = Buffer.concat([Buffer.from(type, "ascii"), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body))
  return Buffer.concat([len, body, crc])
}

const ihdr = Buffer.alloc(13)
ihdr.writeUInt32BE(W, 0)
ihdr.writeUInt32BE(H, 4)
ihdr[8] = 8 // bit depth
ihdr[9] = 6 // color type RGBA
const raw = Buffer.alloc(H * (1 + W * 4))
for (let y = 0; y < H; y++) {
  const rowStart = y * (1 + W * 4)
  raw[rowStart] = 0
  Buffer.from(px.buffer, y * W * 4, W * 4).copy(raw, rowStart + 1)
}
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk("IHDR", ihdr),
  chunk("IDAT", zlib.deflateSync(raw, { level: 9 })),
  chunk("IEND", Buffer.alloc(0)),
])

const outDir = path.resolve(import.meta.dirname, "../assets/pets/default")
fs.mkdirSync(outDir, { recursive: true })
fs.writeFileSync(path.join(outDir, "spritesheet.png"), png)
fs.writeFileSync(
  path.join(outDir, "pet.json"),
  JSON.stringify(
    {
      name: "tomo 占位宠物",
      slug: "tomo-placeholder",
      kind: "creature",
      tags: ["placeholder"],
      note: "开发用占位宠物，正式发布前必须替换",
    },
    null,
    2,
  ) + "\n",
)
console.log(`[gen-placeholder-pet] 已生成 ${outDir}/spritesheet.png (${W}x${H})`)
