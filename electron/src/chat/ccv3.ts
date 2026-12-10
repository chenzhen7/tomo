import { personaLengthError } from "../../../src/shared/chat"

/**
 * Character Card V2/V3 导入：把卡里的结构化字段无损转写成一段人格提示词。
 *
 * JSON 卡是 `{ spec, spec_version, data }`；PNG 卡把同一份 JSON 以 base64 写进
 * tEXt 块，V2 用 `chara`、V3 用 `ccv3`。两处都有时优先 `ccv3`（酒馆的读取顺序）。
 * `creator_notes` / `tags` / `creator` 等元数据与图片本身一律丢弃——tomo 不做头像；
 * 卡名也不进文本（角色名以 `characters.name` 为准）。
 */

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function hasPngSignature(bytes: Uint8Array): boolean {
  return (
    bytes.length >= PNG_SIGNATURE.length &&
    PNG_SIGNATURE.every((byte, i) => bytes[i] === byte)
  )
}

/** PNG tEXt 块里找 `chara` / `ccv3`；两个都有时优先 `ccv3` */
function readPngCardText(bytes: Uint8Array, fileName: string): string {
  const texts = new Map<string, string>()
  let offset = PNG_SIGNATURE.length
  while (offset + 8 <= bytes.length) {
    const length =
      ((bytes[offset] << 24) |
        (bytes[offset + 1] << 16) |
        (bytes[offset + 2] << 8) |
        bytes[offset + 3]) >>>
      0
    const type = new TextDecoder("ascii").decode(bytes.subarray(offset + 4, offset + 8))
    const dataStart = offset + 8
    const dataEnd = dataStart + length
    if (dataEnd + 4 > bytes.length) {
      throw new Error(`角色卡 PNG 数据不完整（${fileName}）`)
    }
    if (type === "tEXt") {
      const data = bytes.subarray(dataStart, dataEnd)
      const nul = data.indexOf(0)
      if (nul > 0) {
        const keyword = new TextDecoder("ascii").decode(data.subarray(0, nul))
        if (keyword === "chara" || keyword === "ccv3") {
          // tEXt 的正文是 Latin-1，但 CCv3 规定这里放 base64（纯 ASCII）
          texts.set(keyword, new TextDecoder("latin1").decode(data.subarray(nul + 1)))
        }
      }
    }
    offset = dataEnd + 4
  }

  const text = texts.get("ccv3") ?? texts.get("chara")
  if (text === undefined) {
    throw new Error(
      `角色卡 PNG 里没有 chara / ccv3 文本块（${fileName} 不是 Character Card V2/V3）`,
    )
  }
  return text
}

function parseCardJson(raw: string, fileName: string): unknown {
  try {
    return JSON.parse(raw) as unknown
  } catch (e) {
    throw new Error(
      `角色卡 JSON 解析失败（${fileName}）：${e instanceof Error ? e.message : String(e)}`,
      { cause: e },
    )
  }
}

/** tEXt 的值按规范是 base64；个别手工卡直接塞 JSON，这里也认 */
function decodeCardPayload(text: string, fileName: string): unknown {
  const trimmed = text.trim()
  if (trimmed.startsWith("{")) return parseCardJson(trimmed, fileName)
  // Buffer.from 对非法 base64 不抛错，只会产出乱码；由 JSON.parse 统一报解析失败
  return parseCardJson(Buffer.from(trimmed, "base64").toString("utf8"), fileName)
}

/**
 * 解析 JSON / PNG 角色卡，返回按固定小标题拼接的人格提示词。
 * 只接受 V2/V3：顶层必须有 `data` 对象；所有字段都可空，但拼接结果必须非空。
 */
export function parseCharacterCard(bytes: Uint8Array, fileName: string): string {
  const card = hasPngSignature(bytes)
    ? decodeCardPayload(readPngCardText(bytes, fileName), fileName)
    : parseCardJson(new TextDecoder().decode(bytes), fileName)

  if (!isRecord(card)) throw new Error(`角色卡格式不正确（${fileName}）`)
  const spec = card.spec
  if (
    spec !== undefined &&
    spec !== "chara_card_v2" &&
    spec !== "chara_card_v3"
  ) {
    throw new Error(`只支持 Character Card V2/V3（${fileName} 的 spec 是 ${String(spec)}）`)
  }
  const data = card.data
  if (!isRecord(data)) {
    throw new Error(`不是 Character Card V2/V3（${fileName} 缺少 data 对象）`)
  }

  const text = (key: string): string => {
    const value = data[key]
    if (value === undefined || value === null) return ""
    if (typeof value !== "string") {
      throw new Error(`角色卡字段 ${key} 必须是字符串（${fileName}）`)
    }
    return value.trim()
  }

  const rawGreetings = data.alternate_greetings
  if (
    rawGreetings !== undefined &&
    rawGreetings !== null &&
    (!Array.isArray(rawGreetings) ||
      !rawGreetings.every((item) => typeof item === "string"))
  ) {
    throw new Error(`角色卡字段 alternate_greetings 必须是字符串数组（${fileName}）`)
  }
  const greetings = ((rawGreetings as string[] | undefined) ?? [])
    .map((line) => line.trim())
    .filter((line) => line.length > 0)

  const sections: Array<[string, string]> = [
    ["身份与背景", text("description")],
    ["性格", text("personality")],
    ["场景", text("scenario")],
    ["示例对话", text("mes_example")],
    ["开场白", text("first_mes")],
    [
      "备用开场白",
      greetings.map((line, index) => `${index + 1}. ${line}`).join("\n"),
    ],
    ["补充提示词", text("system_prompt")],
    ["历史后指令", text("post_history_instructions")],
  ]

  const persona = sections
    .filter(([, content]) => content.length > 0)
    .map(([title, content]) => `【${title}】\n${content}`)
    .join("\n\n")
  if (!persona) throw new Error(`角色卡没有可用的人格文本（${fileName}）`)
  // 超限明确拒绝而不是截断：截掉哪一段都可能破坏卡的结构（示例对话、历史后指令尤其靠后）
  const lengthError = personaLengthError(persona)
  if (lengthError) throw new Error(`${lengthError}（${fileName}）`)
  return persona
}
