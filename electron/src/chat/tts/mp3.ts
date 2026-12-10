/** MP3：ID3 头或 MPEG 帧同步；服务商返回 JSON/HTML 时尽早失败 */
export function isMp3(bytes: Uint8Array): boolean {
  if (bytes.length >= 3) {
    if (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) return true
  }
  return bytes.length >= 2 && bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0
}

// ---------------------------------------------------------------- 时长解析
//
// TTS 服务商不一定回时长（目前只有 MiniMax 回），统计需要真实时长落库。
// 只覆盖实际会遇到的 Layer III：ID3v2/ID3v1 跳过、Xing/Info 帧数优先、否则按 CBR 估算。
// 不处理 Layer I/II、VBRI 与逐帧重同步——返回 null 由调用方忽略，不猜。

const BITRATES_V1_L3 = [
  0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0,
]
const BITRATES_V2_L3 = [
  0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0,
]

/** 版本位（帧头 byte1 的 bit4-3）：0 = MPEG 2.5，2 = MPEG 2，3 = MPEG 1 */
const SAMPLE_RATES: Record<number, number[]> = {
  0: [11025, 12000, 8000],
  2: [22050, 24000, 16000],
  3: [44100, 48000, 32000],
}

function readU32BE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] << 24) |
      (bytes[offset + 1] << 16) |
      (bytes[offset + 2] << 8) |
      bytes[offset + 3]) >>>
    0
  )
}

function isTagAt(bytes: Uint8Array, offset: number, tag: string): boolean {
  if (offset + tag.length > bytes.length) return false
  for (let i = 0; i < tag.length; i++) {
    if (bytes[offset + i] !== tag.charCodeAt(i)) return false
  }
  return true
}

/**
 * 解析 MP3 时长（毫秒）；解析不出返回 null。
 *
 * - 跳过开头的 ID3v2 与末尾的 ID3v1；
 * - 定位第一个 MPEG Layer III 帧；有 Xing/Info 帧数走帧数计算；
 * - 否则把剩余字节按首帧码率当 CBR 估算。
 */
export function mp3DurationMs(bytes: Uint8Array): number | null {
  if (bytes.length < 4) return null

  let start = 0
  // ID3v2：10 字节头 + syncsafe 长度；footer 标志另加 10 字节
  if (isTagAt(bytes, 0, "ID3") && bytes.length >= 10) {
    const size =
      ((bytes[6] & 0x7f) << 21) |
      ((bytes[7] & 0x7f) << 14) |
      ((bytes[8] & 0x7f) << 7) |
      (bytes[9] & 0x7f)
    start = 10 + size
    if ((bytes[3] & 0x10) !== 0) start += 10
  }

  let end = bytes.length
  if (end - 128 >= 0 && isTagAt(bytes, end - 128, "TAG")) end -= 128
  if (start >= end) return null

  for (let offset = start; offset + 4 <= end; offset++) {
    if (bytes[offset] !== 0xff || (bytes[offset + 1] & 0xe0) !== 0xe0) continue

    const versionBits = (bytes[offset + 1] >> 3) & 0x3
    if (versionBits === 1) continue // reserved
    const layerBits = (bytes[offset + 1] >> 1) & 0x3
    if (layerBits !== 1) continue // 只解析 Layer III

    const bitrateIndex = (bytes[offset + 2] >> 4) & 0xf
    const sampleIndex = (bytes[offset + 2] >> 2) & 0x3
    const sampleRates = SAMPLE_RATES[versionBits]
    if (!sampleRates || sampleIndex === 3 || bitrateIndex === 0 || bitrateIndex === 15) {
      continue
    }

    const mpeg1 = versionBits === 3
    const bitrate = (mpeg1 ? BITRATES_V1_L3 : BITRATES_V2_L3)[bitrateIndex]
    const sampleRate = sampleRates[sampleIndex]
    if (bitrate === 0 || sampleRate === 0) continue

    const mono = (bytes[offset + 3] >> 6) === 3
    const samplesPerFrame = mpeg1 ? 1152 : 576
    const sideInfo = mpeg1 ? (mono ? 17 : 32) : (mono ? 9 : 17)
    const xingOffset = offset + 4 + sideInfo
    if (
      (isTagAt(bytes, xingOffset, "Xing") || isTagAt(bytes, xingOffset, "Info")) &&
      xingOffset + 12 <= end
    ) {
      const flags = readU32BE(bytes, xingOffset + 4)
      if ((flags & 0x1) !== 0) {
        const frames = readU32BE(bytes, xingOffset + 8)
        if (frames > 0) {
          return Math.round((frames * samplesPerFrame * 1000) / sampleRate)
        }
      }
    }

    // CBR：剩余字节（含首帧）÷ 码率
    return Math.round(((end - offset) * 8) / bitrate)
  }

  return null
}
