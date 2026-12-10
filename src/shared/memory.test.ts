import { describe, expect, it } from "vitest"

import {
  MEMORY_LIMITS,
  containsSensitiveMemory,
  isMemoryStatus,
  memoryCharCount,
  memoryInputError,
  normalizeMemoryContent,
  normalizeMemoryDescription,
  normalizeSourceExcerpt,
} from "./memory"

describe("memory contracts", () => {
  it("描述折叠成单行，正文保留换行并统一 CRLF", () => {
    expect(normalizeMemoryDescription("  喜欢  被\n叫昵称 ")).toBe(
      "喜欢 被 叫昵称",
    )
    expect(normalizeMemoryContent("第一行\r\n第二行")).toBe("第一行\n第二行")
  })

  it("按码位计数，emoji 算一个字", () => {
    expect(memoryCharCount("🐱🐱")).toBe(2)
    expect(memoryCharCount("你好")).toBe(2)
  })

  it("来源摘录折叠空白并截断", () => {
    const text = "a".repeat(MEMORY_LIMITS.sourceExcerptChars + 10)
    expect(normalizeSourceExcerpt(text)).toHaveLength(
      MEMORY_LIMITS.sourceExcerptChars,
    )
  })

  it("校验空值、超长与控制字符", () => {
    expect(memoryInputError({ description: " ", content: "x" })).toContain(
      "描述",
    )
    expect(memoryInputError({ description: "x", content: " " })).toContain(
      "正文",
    )
    expect(
      memoryInputError({
        description: "x".repeat(MEMORY_LIMITS.descriptionChars + 1),
        content: "y",
      }),
    ).toContain("描述")
    expect(
      memoryInputError({
        description: "x",
        content: "y".repeat(MEMORY_LIMITS.contentChars + 1),
      }),
    ).toContain("正文")
    expect(
      memoryInputError({ description: "x", content: "a\u0000b" }),
    ).toContain("控制字符")
  })

  it("拒绝密钥形态，但不误伤普通词语", () => {
    expect(containsSensitiveMemory("sk-abcdefghijklmnopqrstuvwxyz")).toBe(true)
    expect(containsSensitiveMemory("password: hunter2hunter2")).toBe(true)
    expect(containsSensitiveMemory("我的密码学笔记很有趣")).toBe(false)
    expect(containsSensitiveMemory("用户不喜欢被夸")).toBe(false)
    expect(
      memoryInputError({
        description: "密钥",
        content: "-----BEGIN RSA PRIVATE KEY-----",
      }),
    ).toContain("敏感")
  })

  it("status 只接受 active / archived", () => {
    expect(isMemoryStatus("active")).toBe(true)
    expect(isMemoryStatus("archived")).toBe(true)
    expect(isMemoryStatus("deleted")).toBe(false)
  })
})
