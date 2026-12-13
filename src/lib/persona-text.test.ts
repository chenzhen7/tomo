import { describe, expect, it } from "vitest"

import { parsePersonaBlocks, personaExcerpt } from "./persona-text"

describe("parsePersonaBlocks", () => {
  it("把空行分隔的普通行合成段落", () => {
    const blocks = parsePersonaBlocks("第一行\n第二行\n\n另一段")
    expect(blocks).toEqual([
      { kind: "paragraph", text: "第一行\n第二行" },
      { kind: "paragraph", text: "另一段" },
    ])
  })

  it("识别【小节】并保留标题内容", () => {
    const blocks = parsePersonaBlocks("开场\n\n【身份】\n你是水神")
    expect(blocks).toEqual([
      { kind: "paragraph", text: "开场" },
      { kind: "heading", text: "身份" },
      { kind: "paragraph", text: "你是水神" },
    ])
  })

  it("识别三种列表符号并从文本里去掉符号", () => {
    const blocks = parsePersonaBlocks("- 短句\n· 停顿\n• 沉默")
    expect(blocks).toEqual([
      { kind: "bullet", text: "短句" },
      { kind: "bullet", text: "停顿" },
      { kind: "bullet", text: "沉默" },
    ])
  })

  it("兼容 CRLF 与行首尾空白", () => {
    const blocks = parsePersonaBlocks(
      "  第一段  \r\n\r\n【边界】\r\n  - 不跳出角色  "
    )
    expect(blocks).toEqual([
      { kind: "paragraph", text: "第一段" },
      { kind: "heading", text: "边界" },
      { kind: "bullet", text: "不跳出角色" },
    ])
  })

  it("空文本返回空数组", () => {
    expect(parsePersonaBlocks("")).toEqual([])
    expect(parsePersonaBlocks("\n\n  \n")).toEqual([])
  })

  it("不把普通 Markdown 符号当格式", () => {
    const blocks = parsePersonaBlocks("## 不是标题\n**不是加粗**")
    expect(blocks).toEqual([
      { kind: "paragraph", text: "## 不是标题\n**不是加粗**" },
    ])
  })
})

describe("personaExcerpt", () => {
  it("跳过【小节】标题并去掉列表符号", () => {
    expect(personaExcerpt("【身份】\n- 你是住在电脑里的桌宠\n其他内容")).toBe(
      "你是住在电脑里的桌宠",
    )
  })

  it("仅有标题时回退到第一行并按字符数截断", () => {
    expect(personaExcerpt("【只有标题】")).toBe("【只有标题】")
    expect(personaExcerpt("一二三四五六", 4)).toBe("一二三四…")
    expect(personaExcerpt("   \n  ")).toBeNull()
    expect(personaExcerpt(null)).toBeNull()
  })
})
