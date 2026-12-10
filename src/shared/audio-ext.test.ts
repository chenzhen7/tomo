import { describe, expect, it } from "vitest"

import { audioDisplayName } from "./audio-ext"

describe("audioDisplayName（展示名默认值）", () => {
  it("已知音频扩展名去后缀", () => {
    expect(audioDisplayName("小忍-やれやれ.mp3")).toBe("小忍-やれやれ")
    expect(audioDisplayName("完成.WAV")).toBe("完成")
  })

  it("无扩展名 / 未知扩展名原样保留", () => {
    expect(audioDisplayName("无后缀")).toBe("无后缀")
    expect(audioDisplayName("台词.ver2")).toBe("台词.ver2")
  })

  it("点开头（隐藏文件风格）不剥", () => {
    expect(audioDisplayName(".mp3")).toBe(".mp3")
  })
})
