import { describe, expect, it } from "vitest"

import { KERNEL_PROMPT } from "../../chat/PromptAssembler"
import { buildEventPrompt, EVENT_NOTICE_INSTRUCTION } from "./prompt"

const history = [
  { requestText: "【事件】turn-complete\n旧事件 1", responseText: "旧通知 1" },
  { requestText: "【事件】turn-failure\n旧事件 2", responseText: "旧通知 2" },
]

describe("buildEventPrompt", () => {
  it("人格为空时回退聊天内核", () => {
    const { system } = buildEventPrompt({
      persona: null,
      history: [],
      eventMessage: "本轮事件",
    })

    expect(system.startsWith(KERNEL_PROMPT)).toBe(true)
    expect(system).toContain(EVENT_NOTICE_INSTRUCTION)
  })

  it("人格非空时整段替换内核，仍带固定指令", () => {
    const { system } = buildEventPrompt({
      persona: "  你是芙宁娜。  ",
      history: [],
      eventMessage: "本轮事件",
    })

    expect(system.startsWith("你是芙宁娜。")).toBe(true)
    expect(system).not.toContain(KERNEL_PROMPT)
    expect(system).toContain(EVENT_NOTICE_INSTRUCTION)
  })

  it("历史按 user/assistant 交替，当前事件位于最后一条 user", () => {
    const { messages } = buildEventPrompt({
      persona: "角色",
      history,
      eventMessage: "本轮事件",
    })

    expect(messages).toEqual([
      { role: "user", content: history[0].requestText },
      { role: "assistant", content: history[0].responseText },
      { role: "user", content: history[1].requestText },
      { role: "assistant", content: history[1].responseText },
      { role: "user", content: "本轮事件" },
    ])
  })

  it("有关系阶段时插在人格与固定指令之间；缺省不注入", () => {
    const withStage = buildEventPrompt({
      persona: "你是芙宁娜。",
      relationshipStage: "trusted",
      history: [],
      eventMessage: "本轮事件",
    }).system
    expect(withStage.indexOf("你是芙宁娜。")).toBeLessThan(
      withStage.indexOf("【关系阶段】"),
    )
    expect(withStage.indexOf("【关系阶段】")).toBeLessThan(
      withStage.indexOf(EVENT_NOTICE_INSTRUCTION),
    )
    expect(withStage).toContain("信赖")

    const without = buildEventPrompt({
      persona: "你是芙宁娜。",
      history: [],
      eventMessage: "本轮事件",
    }).system
    expect(without).not.toContain("【关系阶段】")
  })

  it("历史以 assistant 开头时补一条隐藏 user（Anthropic 要求首条为 user）", () => {
    const { messages } = buildEventPrompt({
      persona: null,
      history: [{ requestText: "", responseText: "孤儿通知" }],
      eventMessage: "本轮事件",
    })

    expect(messages[0]).toEqual({ role: "user", content: "（开始对话）" })
    expect(messages.at(-1)).toEqual({ role: "user", content: "本轮事件" })
  })
})
