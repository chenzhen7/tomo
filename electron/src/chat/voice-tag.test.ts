import { describe, expect, it } from "vitest"

import {
  VoiceTagFilter,
  stripVoiceTags,
  visibleVoiceText,
} from "./voice-tag"

describe("stripVoiceTags", () => {
  it("剥离句首与句中的英文标记", () => {
    expect(stripVoiceTags("[sad]你好")).toBe("你好")
    expect(stripVoiceTags("我没事……[sighs]真的。")).toBe("我没事……真的。")
    expect(stripVoiceTags("[sad][gentle]今天有点累。")).toBe("今天有点累。")
  })

  it("代码块、行内代码、URL、Markdown 链接里的方括号不动", () => {
    expect(stripVoiceTags("看 ```ts\nconst a = [sad]\n``` 这段")).toBe(
      "看 ```ts\nconst a = [sad]\n``` 这段"
    )
    expect(stripVoiceTags("这是 `[sad]` 行内代码")).toBe(
      "这是 `[sad]` 行内代码"
    )
    expect(stripVoiceTags("打开 https://x.test/[sad] 看看")).toBe(
      "打开 https://x.test/[sad] 看看"
    )
    expect(stripVoiceTags("[文档](https://x.test/[sad])好了")).toBe(
      "[文档](https://x.test/[sad])好了"
    )
  })

  it("贴纸标记、纯数字、中文、空括号、超长括号都不算语音标记", () => {
    expect(stripVoiceTags("[sticker:happy_01]")).toBe("[sticker:happy_01]")
    expect(stripVoiceTags("[1]")).toBe("[1]")
    expect(stripVoiceTags("[注]")).toBe("[注]")
    expect(stripVoiceTags("[]")).toBe("[]")
    expect(stripVoiceTags(`[${"a".repeat(81)}]`)).toBe(`[${"a".repeat(81)}]`)
  })

  it("未闭合的方括号按普通文字保留", () => {
    expect(stripVoiceTags("普通 [sad")).toBe("普通 [sad")
  })
})

describe("尖括号标签（drama-3）", () => {
  it("剥掉成对标签，保留被包住的词；未开启 paired 时原样保留", () => {
    const text = "这<emphasis>真的</emphasis>很重要，<whisper>别声张</whisper>。"
    expect(stripVoiceTags(text, { paired: true })).toBe(
      "这真的很重要，别声张。"
    )
    expect(stripVoiceTags(text)).toBe(text)
  })

  it("不枚举标签名：没见过的标签同样剥离", () => {
    expect(stripVoiceTags("<sigh>唉</sigh>好吧", { paired: true })).toBe(
      "唉好吧"
    )
    expect(stripVoiceTags("<sing>啦啦</sing>", { paired: true })).toBe("啦啦")
    expect(
      stripVoiceTags("<|phoneme_start|>EH1<|phoneme_end|>", { paired: true })
    ).toBe("EH1")
    expect(stripVoiceTags("<div>正文</div>", { paired: true })).toBe("正文")
  })

  it("代码里的尖括号不动", () => {
    expect(stripVoiceTags("`<soft>x</soft>`", { paired: true })).toBe(
      "`<soft>x</soft>`"
    )
    expect(
      stripVoiceTags("见 https://x.test/<fast> 说明", { paired: true })
    ).toBe("见 https://x.test/<fast> 说明")
    expect(
      stripVoiceTags("```ts\n<div>x</div>\n```", { paired: true })
    ).toBe("```ts\n<div>x</div>\n```")
  })

  it("流式期间压住没拼完的尖括号标签", () => {
    expect(visibleVoiceText("你好 <whis", { paired: true })).toBe("你好 ")
    expect(visibleVoiceText("你好 <x", { paired: true })).toBe("你好 ")
    expect(visibleVoiceText("你好 </soft>啊", { paired: true })).toBe(
      "你好 啊"
    )
    expect(visibleVoiceText("3 <4 个", { paired: true })).toBe("3 <4 个")
  })
})

describe("visibleVoiceText", () => {
  it("流式期间压住仍在拼写的标记", () => {
    expect(visibleVoiceText("[sa")).toBe("")
    expect(visibleVoiceText("你好 [sa")).toBe("你好 ")
    expect(visibleVoiceText("[sad]好")).toBe("好")
  })

  it("不像标记的未闭合方括号不压住", () => {
    expect(visibleVoiceText("数组 [1")).toBe("数组 [1")
    expect(visibleVoiceText("注释 [注")).toBe("注释 [注")
  })
})

describe("VoiceTagFilter", () => {
  it("逐字符喂入与整串 visibleVoiceText 结果一致（含代码/URL/链接）", () => {
    const samples = [
      "[sad]你好啊[sighs]！",
      "看 ```ts\nconst a = [sad]\n``` 这段[gentle]",
      "这是 `[sad]` 行内代码",
      "打开 https://x.test/[sad] 看看",
      "[文档](https://x.test/[sad])好了",
      "[sticker:happy_01]嗯嗯",
      "数组 [1 和注释 [注",
    ]
    for (const sample of samples) {
      const filter = new VoiceTagFilter()
      let out = ""
      for (const ch of sample) out += filter.push(ch)
      expect(out).toBe(visibleVoiceText(sample))
    }
  })

  it("paired 模式下逐字符剥离 drama-3 尖括号标签", () => {
    const sample = "这<emphasis>真的</emphasis>很重要，<whisper>别声张</whisper>。"
    const filter = new VoiceTagFilter({ paired: true })
    let out = ""
    for (const ch of sample) out += filter.push(ch)
    expect(out).toBe(visibleVoiceText(sample, { paired: true }))
  })
})
