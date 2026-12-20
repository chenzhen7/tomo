/**
 * 纯 TypeScript WebM（EBML）容器与封面图尺寸探测/校验器（主进程与单测共用，零原生依赖）。
 * 契约依据：docs/contracts/WebM宠物包格式.md §3
 */

export const WEBM_MAX_FILE_BYTES = 10 * 1024 * 1024
export const WEBM_COVER_MAX_BYTES = 5 * 1024 * 1024
export const WEBM_PACKAGE_MAX_BYTES = 200 * 1024 * 1024
export const WEBM_MIN_DIMENSION = 128
export const WEBM_MAX_DIMENSION = 1920
export const WEBM_MIN_DURATION_MS = 300
export const WEBM_MAX_DURATION_MS = 15_000
export const WEBM_ASPECT_TOLERANCE = 0.01

export interface WebmProbeResult {
  codec: string
  alphaMode: number
  width: number
  height: number
  durationMs: number
}

// EBML Element IDs（保留前导长度标记位）
const ID_EBML = 0x1a45dfa3
const ID_DOC_TYPE = 0x4282
const ID_SEGMENT = 0x18538067
const ID_SEEK_HEAD = 0x114d9b74
const ID_SEEK = 0x4dbb
const ID_SEEK_ID = 0x53ab
const ID_SEEK_POSITION = 0x53ac
const ID_INFO = 0x1549a966
const ID_TIMECODE_SCALE = 0x2ad7b1
const ID_DURATION = 0x4489
const ID_TRACKS = 0x1654ae6b
const ID_TRACK_ENTRY = 0xae
const ID_TRACK_TYPE = 0x83
const ID_CODEC_ID = 0x86
const ID_VIDEO = 0xe0
const ID_PIXEL_WIDTH = 0xb0
const ID_PIXEL_HEIGHT = 0xba
const ID_ALPHA_MODE = 0x53c0
const ID_CLUSTER = 0x1f43b675

interface VintRead {
  value: number
  length: number
  unknown: boolean
}

function vintLength(firstByte: number): number {
  if (firstByte === 0) return 0
  let mask = 0x80
  for (let len = 1; len <= 8; len++) {
    if ((firstByte & mask) !== 0) return len
    mask >>= 1
  }
  return 0
}

function readElementId(buf: Uint8Array, offset: number): VintRead | null {
  if (offset >= buf.length) return null
  const len = vintLength(buf[offset])
  if (len === 0 || len > 4 || offset + len > buf.length) return null
  let value = 0
  for (let i = 0; i < len; i++) {
    value = value * 256 + buf[offset + i]
  }
  return { value, length: len, unknown: false }
}

function readElementSize(buf: Uint8Array, offset: number): VintRead | null {
  if (offset >= buf.length) return null
  const len = vintLength(buf[offset])
  if (len === 0 || offset + len > buf.length) return null
  const firstMask = 0xff >> len
  let value = buf[offset] & firstMask
  let allOnes = value === firstMask
  for (let i = 1; i < len; i++) {
    const b = buf[offset + i]
    if (b !== 0xff) allOnes = false
    value = value * 256 + b
  }
  return { value, length: len, unknown: allOnes }
}

function readUint(buf: Uint8Array, start: number, size: number): number {
  let value = 0
  for (let i = 0; i < size; i++) {
    value = value * 256 + buf[start + i]
  }
  return value
}

function readFloat(buf: Uint8Array, start: number, size: number): number {
  const view = new DataView(buf.buffer, buf.byteOffset + start, size)
  if (size === 4) return view.getFloat32(0, false)
  if (size === 8) return view.getFloat64(0, false)
  return NaN
}

function readAscii(buf: Uint8Array, start: number, size: number): string {
  let end = start + size
  while (end > start && buf[end - 1] === 0) end--
  let out = ""
  for (let i = start; i < end; i++) {
    out += String.fromCharCode(buf[i])
  }
  return out
}

function parseInfo(
  buf: Uint8Array,
  start: number,
  end: number,
): { timecodeScale: number; durationRaw: number | null } {
  let timecodeScale = 1_000_000
  let durationRaw: number | null = null
  let pos = start
  while (pos < end) {
    const id = readElementId(buf, pos)
    if (!id) break
    const sz = readElementSize(buf, pos + id.length)
    if (!sz || sz.unknown) break
    const dataStart = pos + id.length + sz.length
    const dataEnd = Math.min(dataStart + sz.value, end)
    if (id.value === ID_TIMECODE_SCALE) {
      timecodeScale = readUint(buf, dataStart, dataEnd - dataStart)
    } else if (id.value === ID_DURATION) {
      durationRaw = readFloat(buf, dataStart, dataEnd - dataStart)
    }
    pos = dataEnd
  }
  return { timecodeScale, durationRaw }
}

function parseVideo(
  buf: Uint8Array,
  start: number,
  end: number,
): { width: number; height: number; alphaMode: number } {
  let width = 0
  let height = 0
  let alphaMode = 0
  let pos = start
  while (pos < end) {
    const id = readElementId(buf, pos)
    if (!id) break
    const sz = readElementSize(buf, pos + id.length)
    if (!sz || sz.unknown) break
    const dataStart = pos + id.length + sz.length
    const dataEnd = Math.min(dataStart + sz.value, end)
    if (id.value === ID_PIXEL_WIDTH) {
      width = readUint(buf, dataStart, dataEnd - dataStart)
    } else if (id.value === ID_PIXEL_HEIGHT) {
      height = readUint(buf, dataStart, dataEnd - dataStart)
    } else if (id.value === ID_ALPHA_MODE) {
      alphaMode = readUint(buf, dataStart, dataEnd - dataStart)
    }
    pos = dataEnd
  }
  return { width, height, alphaMode }
}

interface ParsedTrack {
  trackType: number
  codec: string
  width: number
  height: number
  alphaMode: number
  hasVideo: boolean
}

function parseTracks(buf: Uint8Array, start: number, end: number): ParsedTrack | null {
  let pos = start
  while (pos < end) {
    const id = readElementId(buf, pos)
    if (!id) break
    const sz = readElementSize(buf, pos + id.length)
    if (!sz || sz.unknown) break
    const dataStart = pos + id.length + sz.length
    const dataEnd = Math.min(dataStart + sz.value, end)
    if (id.value === ID_TRACK_ENTRY) {
      let trackType = 0
      let codec = ""
      let width = 0
      let height = 0
      let alphaMode = 0
      let hasVideo = false
      let tPos = dataStart
      while (tPos < dataEnd) {
        const tid = readElementId(buf, tPos)
        if (!tid) break
        const tsz = readElementSize(buf, tPos + tid.length)
        if (!tsz || tsz.unknown) break
        const tDataStart = tPos + tid.length + tsz.length
        const tDataEnd = Math.min(tDataStart + tsz.value, dataEnd)
        if (tid.value === ID_TRACK_TYPE) {
          trackType = readUint(buf, tDataStart, tDataEnd - tDataStart)
        } else if (tid.value === ID_CODEC_ID) {
          codec = readAscii(buf, tDataStart, tDataEnd - tDataStart)
        } else if (tid.value === ID_VIDEO) {
          hasVideo = true
          const v = parseVideo(buf, tDataStart, tDataEnd)
          width = v.width
          height = v.height
          alphaMode = v.alphaMode
        }
        tPos = tDataEnd
      }
      if (trackType === 1 || hasVideo) {
        return { trackType, codec, width, height, alphaMode, hasVideo }
      }
    }
    pos = dataEnd
  }
  return null
}

function parseSeekHeadInfoOffset(buf: Uint8Array, start: number, end: number): number | null {
  let pos = start
  while (pos < end) {
    const id = readElementId(buf, pos)
    if (!id) break
    const sz = readElementSize(buf, pos + id.length)
    if (!sz || sz.unknown) break
    const dataStart = pos + id.length + sz.length
    const dataEnd = Math.min(dataStart + sz.value, end)
    if (id.value === ID_SEEK) {
      let seekId: number | null = null
      let seekPos: number | null = null
      let sPos = dataStart
      while (sPos < dataEnd) {
        const sid = readElementId(buf, sPos)
        if (!sid) break
        const ssz = readElementSize(buf, sPos + sid.length)
        if (!ssz || ssz.unknown) break
        const sDataStart = sPos + sid.length + ssz.length
        const sDataEnd = Math.min(sDataStart + ssz.value, dataEnd)
        if (sid.value === ID_SEEK_ID) {
          seekId = readUint(buf, sDataStart, sDataEnd - sDataStart)
        } else if (sid.value === ID_SEEK_POSITION) {
          seekPos = readUint(buf, sDataStart, sDataEnd - sDataStart)
        }
        sPos = sDataEnd
      }
      if (seekId === ID_INFO && seekPos !== null) {
        return seekPos
      }
    }
    pos = dataEnd
  }
  return null
}

/**
 * 解析 WebM 文件头（EBML + Segment Info/Tracks），提取编码、透明通道、分辨率与时长。
 * 若容器非法或缺失关键元数据则抛错。
 */
export function probeWebm(buf: Uint8Array): WebmProbeResult {
  if (buf.length < 12) {
    throw new Error("WebM 文件过小，不是有效的 EBML 容器")
  }
  const ebmlId = readElementId(buf, 0)
  if (!ebmlId || ebmlId.value !== ID_EBML) {
    throw new Error("缺少 EBML 魔数（0x1A45DFA3），不是有效的 WebM 文件")
  }
  const ebmlSize = readElementSize(buf, ebmlId.length)
  if (!ebmlSize || ebmlSize.unknown) {
    throw new Error("EBML 头部长度无效")
  }
  const ebmlStart = ebmlId.length + ebmlSize.length
  const ebmlEnd = Math.min(ebmlStart + ebmlSize.value, buf.length)

  let docType = ""
  let pos = ebmlStart
  while (pos < ebmlEnd) {
    const id = readElementId(buf, pos)
    if (!id) break
    const sz = readElementSize(buf, pos + id.length)
    if (!sz || sz.unknown) break
    const dStart = pos + id.length + sz.length
    const dEnd = Math.min(dStart + sz.value, ebmlEnd)
    if (id.value === ID_DOC_TYPE) {
      docType = readAscii(buf, dStart, dEnd - dStart)
    }
    pos = dEnd
  }
  if (docType !== "webm") {
    throw new Error(`容器 DocType 不是 "webm"（实际：${docType || "空"}）`)
  }

  const segId = readElementId(buf, ebmlEnd)
  if (!segId || segId.value !== ID_SEGMENT) {
    throw new Error("缺少 WebM Segment 块")
  }
  const segSize = readElementSize(buf, ebmlEnd + segId.length)
  if (!segSize) {
    throw new Error("WebM Segment 长度无效")
  }
  const segStart = ebmlEnd + segId.length + segSize.length
  const segEnd = segSize.unknown ? buf.length : Math.min(segStart + segSize.value, buf.length)

  let info: { timecodeScale: number; durationRaw: number | null } | null = null
  let track: ParsedTrack | null = null
  let seekInfoRelOffset: number | null = null

  pos = segStart
  while (pos < segEnd) {
    const id = readElementId(buf, pos)
    if (!id) break
    const sz = readElementSize(buf, pos + id.length)
    if (!sz) break
    const dStart = pos + id.length + sz.length
    // Cluster 可能为未知长度，且之后无需再按顺序扫描（除非 Info 在后面靠 SeekHead 定位）
    if (id.value === ID_CLUSTER) {
      if (info && track) break
      if (sz.unknown) break
    }
    if (sz.unknown) break
    const dEnd = Math.min(dStart + sz.value, segEnd)

    if (id.value === ID_SEEK_HEAD && seekInfoRelOffset === null) {
      seekInfoRelOffset = parseSeekHeadInfoOffset(buf, dStart, dEnd)
    } else if (id.value === ID_INFO) {
      info = parseInfo(buf, dStart, dEnd)
    } else if (id.value === ID_TRACKS) {
      track = parseTracks(buf, dStart, dEnd)
    }

    if (info && track) break
    pos = dEnd
  }

  // 若 Info 放在 Segment 末尾且 SeekHead 提供了偏移，跳读该位置
  if (!info && seekInfoRelOffset !== null) {
    const target = segStart + seekInfoRelOffset
    if (target >= segStart && target < segEnd) {
      const id = readElementId(buf, target)
      const sz = id ? readElementSize(buf, target + id.length) : null
      if (id && id.value === ID_INFO && sz && !sz.unknown) {
        const dStart = target + id.length + sz.length
        const dEnd = Math.min(dStart + sz.value, segEnd)
        info = parseInfo(buf, dStart, dEnd)
      }
    }
  }

  if (!track) {
    throw new Error("WebM 缺少视频轨道（Tracks）")
  }
  if (!info || info.durationRaw === null || !Number.isFinite(info.durationRaw)) {
    throw new Error("WebM 缺少有效的时长元数据（Info.Duration）")
  }

  const durationMs = Math.round((info.durationRaw * info.timecodeScale) / 1_000_000)
  return {
    codec: track.codec,
    alphaMode: track.alphaMode,
    width: track.width,
    height: track.height,
    durationMs,
  }
}

/**
 * 按契约校验单个 WebM 缓冲是否满足 `tomo-webm` 全部安全与格式要求。
 */
export function validateWebmBuffer(buf: Uint8Array, label = "video.webm"): WebmProbeResult {
  if (buf.byteLength > WEBM_MAX_FILE_BYTES) {
    throw new Error(`${label} 体积超过 10MB 上限`)
  }
  const probe = probeWebm(buf)
  if (probe.codec !== "V_VP9") {
    throw new Error(`${label} 视频编码必须为 V_VP9（当前：${probe.codec || "未知"}）`)
  }
  if (probe.alphaMode !== 1) {
    throw new Error(`${label} 缺少透明通道（要求 AlphaMode=1，请确认已用 yuva420p 压制）`)
  }
  if (
    probe.width < WEBM_MIN_DIMENSION ||
    probe.width > WEBM_MAX_DIMENSION ||
    probe.height < WEBM_MIN_DIMENSION ||
    probe.height > WEBM_MAX_DIMENSION
  ) {
    throw new Error(
      `${label} 分辨率 ${probe.width}×${probe.height} 超出范围（要求 ${WEBM_MIN_DIMENSION}–${WEBM_MAX_DIMENSION}）`,
    )
  }
  if (
    !Number.isFinite(probe.durationMs) ||
    probe.durationMs < WEBM_MIN_DURATION_MS ||
    probe.durationMs > WEBM_MAX_DURATION_MS
  ) {
    throw new Error(
      `${label} 时长 ${probe.durationMs}ms 超出范围（要求 ${WEBM_MIN_DURATION_MS}–${WEBM_MAX_DURATION_MS}ms）`,
    )
  }
  return probe
}

/**
 * 读取 PNG 或 WebP 封面图的像素宽高（零原生依赖，用于校验与 WebM 视频的宽高比一致性）。
 */
export function probeImageDimensions(
  buf: Uint8Array,
  label = "cover",
): { width: number; height: number } {
  // PNG: 8-byte signature + IHDR chunk
  if (
    buf.length >= 24 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
    const width = view.getUint32(16, false)
    const height = view.getUint32(20, false)
    if (width > 0 && height > 0) return { width, height }
  }

  // WebP: RIFF....WEBP + VP8 / VP8L / VP8X
  if (
    buf.length >= 30 &&
    readAscii(buf, 0, 4) === "RIFF" &&
    readAscii(buf, 8, 4) === "WEBP"
  ) {
    const chunk = readAscii(buf, 12, 4)
    const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
    if (chunk === "VP8 " && buf[23] === 0x9d && buf[24] === 0x01 && buf[25] === 0x2a) {
      const width = view.getUint16(26, true) & 0x3fff
      const height = view.getUint16(28, true) & 0x3fff
      if (width > 0 && height > 0) return { width, height }
    } else if (chunk === "VP8L" && buf[20] === 0x2f) {
      const bits = view.getUint32(21, true)
      const width = (bits & 0x3fff) + 1
      const height = ((bits >> 14) & 0x3fff) + 1
      if (width > 0 && height > 0) return { width, height }
    } else if (chunk === "VP8X") {
      const width = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16))
      const height = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16))
      if (width > 0 && height > 0) return { width, height }
    }
  }

  throw new Error(`${label} 不是有效的 PNG 或 WebP 图片`)
}

export interface ImageDimensions {
  width: number
  height: number
}

export const WEBM_ALLOWED_ASPECTS = ["1:1", "9:16", "16:9"] as const
export type WebmAspectRatio = (typeof WEBM_ALLOWED_ASPECTS)[number]

const WEBM_ASPECT_TARGETS: readonly { label: WebmAspectRatio; ratio: number }[] = [
  { label: "1:1", ratio: 1 },
  { label: "9:16", ratio: 9 / 16 },
  { label: "16:9", ratio: 16 / 9 },
]

function matchesRatio(dim: ImageDimensions, targetRatio: number, tolerance: number): boolean {
  if (dim.width <= 0 || dim.height <= 0) return false
  const ratio = dim.width / dim.height
  return Math.abs(ratio - targetRatio) / Math.max(ratio, targetRatio) <= tolerance
}

/** 校验尺寸是否为 1:1 比例（默认误差 <= 1%） */
export function isSquareAspect(
  dim: ImageDimensions,
  tolerance = WEBM_ASPECT_TOLERANCE,
): boolean {
  return matchesRatio(dim, 1, tolerance)
}

/** 判定视频尺寸是否命中 {1:1, 9:16, 16:9} 三档之一（默认误差 <= 1%），未命中返回 null */
export function classifyWebmAspect(
  dim: ImageDimensions,
  tolerance = WEBM_ASPECT_TOLERANCE,
): WebmAspectRatio | null {
  for (const target of WEBM_ASPECT_TARGETS) {
    if (matchesRatio(dim, target.ratio, tolerance)) return target.label
  }
  return null
}
