import { describe, expect, it } from "vitest"

import { cn, formatCallDuration, shortenPath } from "./utils"

describe("cn", () => {
  it("合并多个类名", () => {
    expect(cn("px-2", "text-sm")).toBe("px-2 text-sm")
  })

  it("过滤 falsy 值", () => {
    expect(cn("px-2", false, null, undefined, "text-sm")).toBe("px-2 text-sm")
  })

  it("冲突的 tailwind 类后者优先", () => {
    expect(cn("px-2", "px-4")).toBe("px-4")
  })
})

describe("formatCallDuration", () => {
  it("按 mm:ss 显示，不足两位数补零", () => {
    expect(formatCallDuration(0)).toBe("00:00")
    expect(formatCallDuration(65_000)).toBe("01:05")
  })

  it("分钟不截断到 60，和通话界面计时一致", () => {
    expect(formatCallDuration(3_600_000)).toBe("60:00")
  })
})

describe("shortenPath", () => {
  it("段数 ≤2 时原样返回", () => {
    expect(shortenPath("C:\\repo")).toBe("C:\\repo")
    expect(shortenPath("tomo")).toBe("tomo")
  })

  it("长路径保留首段与末段，中间缩写为 …", () => {
    expect(shortenPath("C:\\projects\\tomo")).toBe("C:\\…\\tomo")
  })

  it("兼容正斜杠分隔", () => {
    expect(shortenPath("C:/projects/tomo")).toBe("C:\\…\\tomo")
  })
})
