import { describe, expect, it } from "vitest"

import {
  chatAudioResUrl,
  eventAudioResUrl,
  isSafeChatAudioFile,
  isSafeEventAudioFile,
  parseTomoResUrl,
  petdexResUrl,
} from "./tomo-res-url"

describe("parseTomoResUrl（char 根）", () => {
  it("解析 char host + id + 相对路径", () => {
    expect(parseTomoResUrl("tomo-res://char/5/avatar.png")).toEqual({
      kind: "char",
      characterId: 5,
      rel: "avatar.png",
    })
  })

  it("相对路径中的 %2F 还原为 /", () => {
    expect(parseTomoResUrl("tomo-res://char/5/audio%2F0.wav")).toEqual({
      kind: "char",
      characterId: 5,
      rel: "audio/0.wav",
    })
  })

  it("外链 Windows 绝对路径（反斜杠）原样还原", () => {
    const url = "tomo-res://char/5/" + encodeURIComponent("D:\\声音库\\小忍\\催促.mp3")
    expect(parseTomoResUrl(url)).toEqual({
      kind: "char",
      characterId: 5,
      rel: "D:\\声音库\\小忍\\催促.mp3",
    })
  })

  it("外链绝对路径（正斜杠）经 %2F 还原不串段", () => {
    const url = "tomo-res://char/5/" + encodeURIComponent("D:/声音库/小忍/催促.mp3")
    expect(parseTomoResUrl(url)).toEqual({
      kind: "char",
      characterId: 5,
      rel: "D:/声音库/小忍/催促.mp3",
    })
  })

  it("查询串不影响解析", () => {
    expect(parseTomoResUrl("tomo-res://char/5/avatar.png?v=1")).toEqual({
      kind: "char",
      characterId: 5,
      rel: "avatar.png",
    })
  })

  it("拒绝缺 id、非法 id 或空相对路径", () => {
    expect(parseTomoResUrl("tomo-res://char/avatar.png")).toBeNull()
    expect(parseTomoResUrl("tomo-res://char/0/avatar.png")).toBeNull()
    expect(parseTomoResUrl("tomo-res://char/abc/avatar.png")).toBeNull()
    expect(parseTomoResUrl("tomo-res://char/5/")).toBeNull()
    expect(parseTomoResUrl("not a url")).toBeNull()
  })
})

describe("parseTomoResUrl（petdex 根）", () => {
  const url = petdexResUrl("petdex", "boba", "spritesheet.webp")

  it("拼出来的 URL 能被原样解析回去（构造器与解析器互为逆）", () => {
    expect(url).toBe("tomo-res://petdex/petdex/boba/spritesheet.webp")
    expect(parseTomoResUrl(url)).toEqual({
      kind: "petdex",
      source: "petdex",
      slug: "boba",
      rel: "spritesheet.webp",
    })
  })

  it("两个来源根都认，且来源真的进了返回值（不是恒等于某个默认值）", () => {
    expect(parseTomoResUrl(petdexResUrl("codex", "boba", "pet.json"))).toEqual({
      kind: "petdex",
      source: "codex",
      slug: "boba",
      rel: "pet.json",
    })
  })

  it("slug 里的特殊字符经编码后可往返", () => {
    const u = petdexResUrl("petdex", "噜噜 2.0", "spritesheet.webp")
    expect(parseTomoResUrl(u)).toEqual({
      kind: "petdex",
      source: "petdex",
      slug: "噜噜 2.0",
      rel: "spritesheet.webp",
    })
  })

  it("查询串（内容指纹）不影响解析", () => {
    expect(parseTomoResUrl(`${url}?v=123-456`)).toEqual({
      kind: "petdex",
      source: "petdex",
      slug: "boba",
      rel: "spritesheet.webp",
    })
  })

  it("拒绝未知来源——来源是资源根的判别式，多一个就等于多一个可读的目录", () => {
    expect(parseTomoResUrl("tomo-res://petdex/downloads/boba/pet.json")).toBeNull()
    expect(parseTomoResUrl("tomo-res://petdex//boba/pet.json")).toBeNull()
  })

  it("拒绝非单段 slug（它是目录名，多一段就意味着有人想拿它当路径用）", () => {
    expect(parseTomoResUrl("tomo-res://petdex/petdex/../../etc/passwd")).toBeNull()
    expect(parseTomoResUrl("tomo-res://petdex/petdex/..")).toBeNull()
    expect(parseTomoResUrl("tomo-res://petdex/petdex/./pet.json")).toBeNull()
    expect(parseTomoResUrl("tomo-res://petdex/petdex/")).toBeNull()
  })

  it("拒绝空相对路径（没有文件名就没有东西可给）", () => {
    expect(parseTomoResUrl("tomo-res://petdex/petdex/boba/")).toBeNull()
    expect(parseTomoResUrl("tomo-res://petdex/petdex/boba")).toBeNull()
  })
})

describe("host 判别", () => {
  it("拒绝纯数字 host（IPv4 规范化隐患，曾致 400）", () => {
    expect(parseTomoResUrl("tomo-res://5/avatar.png")).toBeNull()
    expect(parseTomoResUrl("tomo-res://0.0.0.5/avatar.png")).toBeNull()
  })

  it("拒绝三个合法根之外的 host", () => {
    expect(parseTomoResUrl("tomo-res://other/5/avatar.png")).toBeNull()
    expect(parseTomoResUrl("tomo-res://characters/5/avatar.png")).toBeNull()
  })
})

describe("chat-audio 根", () => {
  const file = "5/9/12/uuid.mp3"

  it("构造与解析往返", () => {
    expect(parseTomoResUrl(chatAudioResUrl(file))).toEqual({
      kind: "chat-audio",
      rel: file,
    })
  })

  it("形状校验：三段正整数 + mp3 文件", () => {
    expect(isSafeChatAudioFile(file)).toBe(true)
    expect(isSafeChatAudioFile("5/9/12/a.webp")).toBe(false)
    expect(isSafeChatAudioFile("0/9/12/a.mp3")).toBe(false)
    expect(isSafeChatAudioFile("5/x/12/a.mp3")).toBe(false)
    expect(isSafeChatAudioFile("5/9/12/../a.mp3")).toBe(false)
    expect(isSafeChatAudioFile("5/9/12/../../a.mp3")).toBe(false)
    expect(isSafeChatAudioFile("/5/9/12/a.mp3")).toBe(false)
  })

  it("解析层拒绝非法形状，不把协议变成读任意文件的跳板", () => {
    expect(parseTomoResUrl("tomo-res://chat-audio/5/9/12/a.mp3")).toEqual({
      kind: "chat-audio",
      rel: "5/9/12/a.mp3",
    })
    expect(parseTomoResUrl("tomo-res://chat-audio/5/9/12/../a.mp3")).toBeNull()
    expect(parseTomoResUrl("tomo-res://chat-audio/5/9/12/v1/a.mp3")).toBeNull()
    expect(parseTomoResUrl("tomo-res://chat-audio/5/9/12/a.wav")).toBeNull()
    expect(parseTomoResUrl("tomo-res://chat-audio/5/9/a.mp3")).toBeNull()
    expect(parseTomoResUrl("tomo-res://chat-audio/")).toBeNull()
  })
})

describe("parseTomoResUrl（event-audio 根）", () => {
  const file = "5/fixed-id.mp3"

  it("构造与解析往返", () => {
    expect(eventAudioResUrl(file)).toBe("tomo-res://event-audio/5/fixed-id.mp3")
    expect(parseTomoResUrl(eventAudioResUrl(file))).toEqual({
      kind: "event-audio",
      rel: file,
    })
  })

  it("形状校验：正整数角色 id + 安全文件名", () => {
    expect(isSafeEventAudioFile(file)).toBe(true)
    expect(isSafeEventAudioFile("5/a.wav")).toBe(false)
    expect(isSafeEventAudioFile("0/a.mp3")).toBe(false)
    expect(isSafeEventAudioFile("x/a.mp3")).toBe(false)
    expect(isSafeEventAudioFile("5/../a.mp3")).toBe(false)
    expect(isSafeEventAudioFile("5/9/a.mp3")).toBe(false)
    expect(isSafeEventAudioFile("/5/a.mp3")).toBe(false)
  })

  it("解析层拒绝非法形状", () => {
    expect(parseTomoResUrl("tomo-res://event-audio/5/../a.mp3")).toBeNull()
    expect(parseTomoResUrl("tomo-res://event-audio/5/a.wav")).toBeNull()
    expect(parseTomoResUrl("tomo-res://event-audio/5/9/a.mp3")).toBeNull()
    expect(parseTomoResUrl("tomo-res://event-audio/")).toBeNull()
  })
})
