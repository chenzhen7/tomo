import { describe, expect, it } from "vitest"

import { parseCharacterCard } from "./ccv3"

const utf8 = (s: string) => new TextEncoder().encode(s)

/** 最小 PNG 容器：签名 + 若干块（解析器不校验 CRC，这里填 0） */
function png(chunks: Array<{ type: string; data: Uint8Array }>): Uint8Array {
  const parts: Uint8Array[] = [new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])]
  for (const { type, data } of chunks) {
    const header = new Uint8Array(8)
    new DataView(header.buffer).setUint32(0, data.length)
    header.set(utf8(type), 4)
    parts.push(header, data, new Uint8Array(4))
  }
  const total = parts.reduce((n, part) => n + part.length, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

function textChunk(keyword: string, value: string): { type: string; data: Uint8Array } {
  return {
    type: "tEXt",
    data: new Uint8Array([...utf8(keyword), 0, ...utf8(value)]),
  }
}

const base64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64")

const card = (data: Record<string, unknown>, spec = "chara_card_v3") => ({
  spec,
  spec_version: "3.0",
  data: {
    name: "芙宁娜",
    description: "水神",
    personality: "骄傲 / 戏精",
    scenario: "一起写代码",
    first_mes: "你来了。",
    mes_example: "<START>\n{{char}}: 哼。",
    system_prompt: "保持角色。",
    post_history_instructions: "不要出戏。",
    alternate_greetings: ["又见面了。", "今天也要努力哦。"],
    creator_notes: "不应进入人格",
    tags: ["原神"],
    creator: "某人",
    ...data,
  },
})

const FULL_TEXT = `【身份与背景】
水神

【性格】
骄傲 / 戏精

【场景】
一起写代码

【示例对话】
<START>
{{char}}: 哼。

【开场白】
你来了。

【备用开场白】
1. 又见面了。
2. 今天也要努力哦。

【补充提示词】
保持角色。

【历史后指令】
不要出戏。`

describe("parseCharacterCard", () => {
  it("JSON V3：结构化字段无损转成固定模板，元数据与卡名丢弃", () => {
    const persona = parseCharacterCard(utf8(JSON.stringify(card({}))), "card.json")
    expect(persona).toBe(FULL_TEXT)
    expect(persona).not.toContain("芙宁娜")
    expect(persona).not.toContain("creator_notes")
    expect(persona).not.toContain("不应进入人格")
  })

  it("JSON V2 同样接受", () => {
    const persona = parseCharacterCard(
      utf8(JSON.stringify(card({ description: "旧卡背景" }, "chara_card_v2"))),
      "v2.json",
    )
    expect(persona).toContain("【身份与背景】\n旧卡背景")
  })

  it("空字段整段跳过", () => {
    const persona = parseCharacterCard(
      utf8(
        JSON.stringify({
          spec: "chara_card_v2",
          data: { name: "只有背景", description: "  \n背景\n\n" },
        }),
      ),
      "min.json",
    )
    expect(persona).toBe("【身份与背景】\n背景")
  })

  it("PNG：读 chara tEXt 的 base64", () => {
    const data = png([
      textChunk("chara", base64(card({ description: "PNG 背景" }, "chara_card_v2"))),
    ])
    expect(parseCharacterCard(data, "card.png")).toContain("PNG 背景")
  })

  it("PNG：chara 与 ccv3 并存时优先 ccv3", () => {
    const data = png([
      textChunk("chara", base64(card({ description: "V2 背景" }, "chara_card_v2"))),
      textChunk("ccv3", base64(card({ description: "V3 背景" }))),
    ])
    const persona = parseCharacterCard(data, "both.png")
    expect(persona).toContain("V3 背景")
    expect(persona).not.toContain("V2 背景")
  })

  it("转写后超过 10000 字符时拒绝，不截断", () => {
    const payload = card({ description: "a".repeat(10_001) })

    expect(() => parseCharacterCard(utf8(JSON.stringify(payload)), "long.json")).toThrow(
      "人格文本不能超过 10000 个字符",
    )
  })

  it("PNG 没有文本块时拒绝", () => {
    expect(() => parseCharacterCard(png([]), "empty.png")).toThrow("chara / ccv3")
  })

  it("PNG 文本块不是 base64 JSON 时拒绝", () => {
    const data = png([textChunk("chara", "not-json")])
    expect(() => parseCharacterCard(data, "bad.png")).toThrow("JSON 解析失败")
  })

  it.each([
    ["spec 不是 V2/V3", { spec: "chara_card_v1", data: { name: "x" } }, "只支持"],
    ["缺 data", { spec: "chara_card_v3", name: "x" }, "缺少 data"],
    ["只有名字没有内容", card({ name: "只有名字", description: "", personality: "", scenario: "", first_mes: "", mes_example: "", system_prompt: "", post_history_instructions: "", alternate_greetings: [] }), "没有可用的人格文本"],
    ["字段类型不对", card({ description: 42 }), "description 必须是字符串"],
    ["开场候选不是字符串数组", card({ alternate_greetings: [1] }), "alternate_greetings"],
  ])("拒绝非法角色卡（%s）", (_name, payload, message) => {
    expect(() => parseCharacterCard(utf8(JSON.stringify(payload)), "bad.json")).toThrow(message)
  })
})
