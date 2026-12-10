import { describe, expect, it } from "vitest"

import { splitContentThinking } from "./think-tags"
import type { ChatStreamEvent } from "./types"

async function* source(events: ChatStreamEvent[]): AsyncIterable<ChatStreamEvent> {
  for (const event of events) yield event
}

async function collect(
  events: ChatStreamEvent[],
  enabled = true,
): Promise<ChatStreamEvent[]> {
  const out: ChatStreamEvent[] = []
  for await (const event of splitContentThinking(source(events), enabled)) {
    out.push(event)
  }
  return out
}

describe("splitContentThinking", () => {
  it("没有思考标签时原样透传（包括被拆开的正文）", async () => {
    expect(
      await collect([
        { type: "text", text: "你" },
        { type: "text", text: "好" },
        { type: "done" },
      ]),
    ).toEqual([
      { type: "text", text: "你" },
      { type: "text", text: "好" },
      { type: "done" },
    ])
  })

  it("正文开头的 <think>…</think> 拆成 reasoning + text，跨 chunk", async () => {
    expect(
      await collect([
        { type: "text", text: "<thi" },
        { type: "text", text: "nk>先想" },
        { type: "text", text: "再想</thi" },
        { type: "text", text: "nk>回答" },
        { type: "done" },
      ]),
    ).toEqual([
      { type: "reasoning", text: "先想" },
      { type: "reasoning", text: "再想" },
      { type: "text", text: "回答" },
      { type: "done" },
    ])
  })

  it("未闭合时剩余正文全部算思考", async () => {
    expect(
      await collect([
        { type: "text", text: "<think>只有思考" },
        { type: "done" },
      ]),
    ).toEqual([
      { type: "reasoning", text: "只有思考" },
      { type: "done" },
    ])
  })

  it("原生 reasoning 事件出现后不再解析正文标签", async () => {
    expect(
      await collect([
        { type: "reasoning", text: "原生思考" },
        { type: "text", text: "<think>正文里的字</think>回答" },
        { type: "done" },
      ]),
    ).toEqual([
      { type: "reasoning", text: "原生思考" },
      { type: "text", text: "<think>正文里的字</think>回答" },
      { type: "done" },
    ])
  })

  it("前导空白不算「正文最开头」，不剥离", async () => {
    expect(
      await collect([
        { type: "text", text: " <think>不是思考</think>" },
        { type: "done" },
      ]),
    ).toEqual([
      { type: "text", text: " <think>不是思考</think>" },
      { type: "done" },
    ])
  })

  it("enabled=false 时不做任何处理", async () => {
    expect(
      await collect(
        [
          { type: "text", text: "<think>思考</think>正文" },
          { type: "done" },
        ],
        false,
      ),
    ).toEqual([
      { type: "text", text: "<think>思考</think>正文" },
      { type: "done" },
    ])
  })
})
