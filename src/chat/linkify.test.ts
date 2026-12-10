import { describe, it, expect } from "vitest"

import { splitLinks } from "./linkify"

describe("splitLinks", () => {
  it("没有链接时原样返回一段文本", () => {
    expect(splitLinks("今天也在认真工作")).toEqual([
      { kind: "text", text: "今天也在认真工作" },
    ])
  })

  it("URL 前后的正文保留", () => {
    expect(splitLinks("看这个 https://example.com 很好用")).toEqual([
      { kind: "text", text: "看这个 " },
      { kind: "link", text: "https://example.com", href: "https://example.com" },
      { kind: "text", text: " 很好用" },
    ])
  })

  it("紧贴 URL 的中文句号不算链接，但仍留在正文", () => {
    expect(splitLinks("看这里https://example.com。")).toEqual([
      { kind: "text", text: "看这里" },
      { kind: "link", text: "https://example.com", href: "https://example.com" },
      { kind: "text", text: "。" },
    ])
  })

  it("英文逗号、句点与引号也剔除", () => {
    expect(splitLinks("see https://a.dev/path?x=1, ok")).toEqual([
      { kind: "text", text: "see " },
      { kind: "link", text: "https://a.dev/path?x=1", href: "https://a.dev/path?x=1" },
      { kind: "text", text: ", ok" },
    ])
  })

  it("URL 自带的成对括号保留，多余的右括号剔除", () => {
    expect(splitLinks("https://en.wikipedia.org/wiki/Foo_(bar)")).toEqual([
      {
        kind: "link",
        text: "https://en.wikipedia.org/wiki/Foo_(bar)",
        href: "https://en.wikipedia.org/wiki/Foo_(bar)",
      },
    ])
    expect(splitLinks("（https://example.com）")).toEqual([
      { kind: "text", text: "（" },
      { kind: "link", text: "https://example.com", href: "https://example.com" },
      { kind: "text", text: "）" },
    ])
  })

  it("一条消息里的多个链接分别识别", () => {
    expect(
      splitLinks("https://a.dev 和 https://b.dev"),
    ).toEqual([
      { kind: "link", text: "https://a.dev", href: "https://a.dev" },
      { kind: "text", text: " 和 " },
      { kind: "link", text: "https://b.dev", href: "https://b.dev" },
    ])
  })

  it("协议大小写不影响识别", () => {
    expect(splitLinks("HTTPS://EXAMPLE.COM")).toEqual([
      { kind: "link", text: "HTTPS://EXAMPLE.COM", href: "HTTPS://EXAMPLE.COM" },
    ])
  })

  it("非 http(s) 协议与半截流式 URL 按普通文本处理", () => {
    expect(splitLinks("ftp://files.example.com")).toEqual([
      { kind: "text", text: "ftp://files.example.com" },
    ])
    expect(splitLinks("https://")).toEqual([
      { kind: "text", text: "https://" },
    ])
    expect(splitLinks("https://exa")).toEqual([
      { kind: "link", text: "https://exa", href: "https://exa" },
    ])
  })
})
