import { describe, expect, it } from "vitest"

import type { ChatModelConfig } from "../../../src/shared/providers"
import { openDatabase } from "../database/db"
import { SettingsRepository } from "../database/repository/SettingsRepository"
import {
  PromptAssembler,
  type PromptAssemblyInput,
  type PromptHistoryMessage,
} from "./PromptAssembler"
import { TokenEstimator } from "./TokenEstimator"

const MODEL: ChatModelConfig = {
  providerId: "p1",
  vendor: "custom",
  model: "m1",
  maxTokens: 1024,
  contextWindow: 4096,
}

function assembler(): PromptAssembler {
  const settings = new SettingsRepository(openDatabase(":memory:"))
  return new PromptAssembler(new TokenEstimator(settings))
}

type HistoryEntry = [PromptHistoryMessage["role"], string]

function history(...entries: HistoryEntry[]): PromptHistoryMessage[] {
  return entries.map(([role, content], index) => ({
    id: index + 1,
    role,
    content,
  }))
}

function input(overrides: Partial<PromptAssemblyInput> = {}): PromptAssemblyInput {
  return {
    persona: null,
    model: MODEL,
    history: history(["user", "你好"]),
    summary: null,
    ...overrides,
  }
}

const SUMMARY = {
  text: "之前聊过工作。",
  model: "p1/m1",
  updatedAt: "2026-10-27T00:00:00.000Z",
}

/** 长到足以撑爆旧预算的中文消息（CJK ≈ 1 token/字） */
const long = (label: string) => `${label}${"字".repeat(400)}`

describe("PromptAssembler", () => {
  it("人格占槽位 1，system 只保留运行时机制，尾部只剩用户原文", () => {
    const prompt = assembler().build(
      input({
        persona: "你是水神，骄傲但嘴硬心软。",
        history: history(["user", "早上好"], ["assistant", "早"], ["user", "今天好累"]),
      }),
    )

    const system = prompt.slots.filter((slot) => slot.placement === "system")
    expect(system.map((slot) => slot.key)).toEqual([
      "main_prompt",
      "speaking_style",
      "context_note",
    ])
    expect(prompt.system).toContain("你是水神，骄傲但嘴硬心软。")
    expect(prompt.system).toContain("像真人当面说话那样")
    expect(prompt.slots.some((slot) => slot.key === "kernel")).toBe(false)

    const tail = prompt.slots.filter((slot) => slot.placement === "tail")
    expect(tail.map((slot) => slot.key)).toEqual(["user_input"])
    expect(tail[0]).toMatchObject({ slot: 7, content: "今天好累" })

    const last = prompt.messages.at(-1)
    expect(last?.role).toBe("user")
    expect(last?.content).toBe("今天好累")
  })

  it("语音标记指令在尾部、用户原文之前，不进入 system", () => {
    const prompt = assembler().build(
      input({ voiceStyle: { mode: "multi", model: "s3-pro" } }),
    )

    const tail = prompt.slots.filter((slot) => slot.placement === "tail")
    expect(tail.map((slot) => slot.key)).toEqual(["voice_style", "user_input"])
    expect(tail[0]).toMatchObject({ slot: 7, role: "user" })
    expect(tail[0].content).toContain("【语音标记】")

    // system 保持稳定：语音开关切换不会破坏前缀缓存
    expect(prompt.system).not.toContain("【语音标记】")
    const last = prompt.messages.at(-1)
    expect(last?.content).toContain("【语音标记】")
    expect(last?.content.endsWith("你好")).toBe(true)
  })

  it("drama-3 使用导演指令风格的语音标记指令", () => {
    const prompt = assembler().build(
      input({ voiceStyle: { mode: "multi", model: "drama-3" } }),
    )

    const slot = prompt.slots.find((item) => item.key === "voice_style")
    expect(slot?.content).toContain("像给配音演员讲戏一样")
    expect(slot?.content).toContain("[voice trembling, forcing a smile]")
    expect(slot?.content).toContain("<whisper>小声</whisper>")
    expect(slot?.content).toContain("[shyly, glancing away] 那、那个……谢谢。")
    expect(slot?.content).not.toContain("简短的英文描述")
  })

  it("人格为空时回退内核，并保留上下文说明", () => {
    const prompt = assembler().build(input())

    const system = prompt.slots.filter((slot) => slot.placement === "system")
    expect(system[0].key).toBe("kernel")
    expect(system[1].key).toBe("speaking_style")
    expect(system[2].key).toBe("context_note")
    expect(prompt.system).toContain("你是一个住在用户桌面上的角色陪伴程序")
    expect(prompt.system).toContain("【上下文说明】")
    expect(prompt.system).not.toContain("YYYY-MM-DD HH:mm")
  })

  it("摘要作为独立 user 消息放在历史之前，不合并", () => {
    const prompt = assembler().build(
      input({
        history: history(["user", "第一句"], ["assistant", "回答"], ["user", "最后"]),
        summary: SUMMARY,
      }),
    )

    const summarySlot = prompt.slots.find((slot) => slot.key === "session_summary")
    expect(summarySlot).toMatchObject({ slot: 4, placement: "summary", role: "user" })
    expect(prompt.messages[0]).toMatchObject({
      role: "user",
      content: `<session_summary>\n${SUMMARY.text}\n</session_summary>`,
    })
    // 历史与摘要都是 user 时不合并
    expect(prompt.messages[1]).toMatchObject({ role: "user", content: "第一句" })
    expect(prompt.messages.at(-1)?.content).toBe("最后")
  })

  it("历史消息不再带时间戳，本轮用户原文与摘要保持原样", () => {
    const prompt = assembler().build(
      input({
        history: history(
          ["user", "早"],
          ["assistant", "早"],
          ["user", "现在呢"],
        ),
        summary: SUMMARY,
      }),
    )

    const historySlots = prompt.slots.filter((slot) => slot.placement === "history")
    expect(historySlots.map((slot) => slot.content)).toEqual(["早", "早"])
    const last = prompt.messages.at(-1)
    expect(last?.content).toBe("现在呢")
  })

  it("时间上下文作为尾部槽位，位于用户原文之前", () => {
    const timeContext = "【系统指令】\n现在是 2026-12-04 18:30。"
    const prompt = assembler().build(input({ timeContext }))

    const tail = prompt.slots.filter((slot) => slot.placement === "tail")
    expect(tail.map((slot) => slot.key)).toEqual(["time_context", "user_input"])
    expect(tail[0]).toMatchObject({ slot: 7, content: timeContext })
    expect(prompt.messages.at(-1)?.content).toBe(`${timeContext}\n\n你好`)
  })

  it("搭话指令已含时间上下文，不再重复注入", () => {
    const instruction = "【系统指令】\n现在是 2026-12-04 18:30。"
    const prompt = assembler().build(
      input({
        history: history(["user", "在吗"], ["assistant", "在的"]),
        timeContext: "不应出现",
        proactiveInstruction: instruction,
      }),
    )
    expect(
      prompt.slots.filter((slot) => slot.placement === "tail").map((slot) => slot.key),
    ).toEqual(["proactive_instruction"])
    expect(prompt.messages.at(-1)?.content).toBe(instruction)
  })

  it("没有摘要且历史以 assistant 开头时补隐藏 user", () => {
    const prompt = assembler().build(
      input({
        history: history(
          ["assistant", "开场白"],
          ["user", "你好"],
          ["assistant", "嗯"],
          ["user", "再说点"],
        ),
      }),
    )

    expect(prompt.slots.some((slot) => slot.key === "history_pad")).toBe(true)
    expect(prompt.messages[0].role).toBe("user")
    expect(prompt.messages[0].content).toBe("（开始对话）")
  })

  it("有摘要时历史以 assistant 开头不再补位（摘要已是 user）", () => {
    const prompt = assembler().build(
      input({
        history: history(["assistant", "开场白"], ["user", "最后"]),
        summary: SUMMARY,
      }),
    )

    expect(prompt.slots.some((slot) => slot.key === "history_pad")).toBe(false)
    expect(prompt.messages[0].content).toContain("<session_summary>")
  })

  it("历史内部相邻同角色消息会合并", () => {
    const prompt = assembler().build(
      input({
        history: history(
          ["user", "第一句"],
          ["user", "第二句"],
          ["assistant", "回答"],
          ["user", "最后"],
        ),
      }),
    )

    expect(prompt.messages[0]).toMatchObject({
      role: "user",
      content: "第一句\n\n第二句",
    })
  })

  it("缓存断点落在 system 最后一块与历史最后一条", () => {
    const prompt = assembler().build(
      input({
        persona: "你是水神。",
        history: history(["user", "一"], ["assistant", "二"], ["user", "最后"]),
      }),
    )

    const system = prompt.slots.filter((slot) => slot.placement === "system")
    expect(system.at(-1)?.cacheBreakpoint).toBe(true)
    const historySlots = prompt.slots.filter((slot) => slot.placement === "history")
    expect(historySlots.at(-1)?.cacheBreakpoint).toBe(true)
    const lastAssistant = prompt.messages.filter((m) => m.role === "assistant").at(-1)
    expect(lastAssistant?.cacheBreakpoint).toBe(true)
    expect(prompt.messages.at(-1)?.cacheBreakpoint).toBeUndefined()
  })

  it("工作快照作为槽位 5 放进尾部，位于用户原文之前", () => {
    const prompt = assembler().build(
      input({
        history: history(["user", "早"], ["assistant", "早"], ["user", "现在呢"]),
        workContext: "project: tomo\nrecent_file_kind: code\ntool_category: edit",
      }),
    )

    const work = prompt.slots.find((slot) => slot.key === "work_context")
    expect(work).toMatchObject({ slot: 5, placement: "tail", role: "user" })
    expect(work?.content).toBe(
      "<work_context>\nproject: tomo\nrecent_file_kind: code\ntool_category: edit\n</work_context>",
    )
    const tailKeys = prompt.slots
      .filter((slot) => slot.placement === "tail")
      .map((slot) => slot.key)
    expect(tailKeys).toEqual(["work_context", "user_input"])
    expect(prompt.messages.at(-1)?.content.indexOf("<work_context>")).toBeLessThan(
      prompt.messages.at(-1)!.content.indexOf("现在呢"),
    )
  })

  it("工作快照不设预算上限", () => {
    const prompt = assembler().build(input({ workContext: "字".repeat(2000) }))
    expect(prompt.slots.some((slot) => slot.key === "work_context")).toBe(true)
    expect(prompt.slots.some((slot) => slot.key === "user_input")).toBe(true)
  })

  it("角色贴纸目录、记忆工具与索引都始终发送", () => {
    const prompt = assembler().build(
      input({
        stickerIds: Array.from({ length: 24 }, () => "字".repeat(100)),
        memoryToolsEnabled: true,
        memoryIndex: "字".repeat(2000),
      }),
    )
    expect(prompt.slots.some((slot) => slot.key === "sticker_catalog")).toBe(true)
    expect(prompt.slots.some((slot) => slot.key === "memory_tools")).toBe(true)
    expect(prompt.slots.some((slot) => slot.key === "memory_index")).toBe(true)
  })

  it("不再按估算裁剪：超长人格与超小窗口也能组装", () => {
    const prompt = assembler().build(
      input({
        persona: long("很长的人格"),
        model: { ...MODEL, contextWindow: 256, maxTokens: 128 },
        history: history(["user", long("一")], ["assistant", long("二")], ["user", "最后"]),
      }),
    )
    expect(prompt.slots.some((slot) => slot.key === "main_prompt")).toBe(true)
    expect(prompt.slots.filter((slot) => slot.placement === "history")).toHaveLength(2)
    expect(prompt.messages.at(-1)?.content).toBe("最后")
  })

  it("工具 schema 的估算计入 estimatedInput", () => {
    const base = assembler().build(input({ memoryToolsEnabled: true }))
    const withTools = assembler().build(
      input({ memoryToolsEnabled: true, toolOverheadTokens: 100 }),
    )
    expect(withTools.estimatedInput - base.estimatedInput).toBe(100)
  })

  it("estimatedInput 包含摘要、全部历史与尾部", () => {
    const prompt = assembler().build(
      input({
        history: history(["user", "一"], ["assistant", "二"], ["user", "最后"]),
        summary: SUMMARY,
      }),
    )
    const slotTokens = prompt.slots.reduce((sum, slot) => sum + slot.tokens, 0)
    expect(prompt.estimatedInput).toBeGreaterThan(slotTokens)
  })

  it("estimateNextInput 与 build 同源：同一轮历史只差一条消息开销", () => {
    const a = assembler()
    const h = history(["user", "一"], ["assistant", "二"], ["user", "最后"])
    const variants: Array<Partial<PromptAssemblyInput>> = [
      {},
      { summary: SUMMARY },
      { workContext: "project: tomo", timeContext: "【系统指令】\n现在" },
    ]
    for (const extra of variants) {
      const built = a.build(input({ history: h, ...extra }))
      // 估算是「下一轮」：最后一条 user 进入历史（+4 开销），尾部只剩一条空消息的开销
      expect(a.estimateNextInput(input({ history: h, ...extra }))).toBe(
        built.estimatedInput + 4,
      )
    }
  })

  it("estimateNextInput 允许历史以 assistant 结尾（用户还没输入）", () => {
    const used = assembler().estimateNextInput(
      input({ history: history(["user", "在吗"], ["assistant", "在的"]) }),
    )
    expect(used).toBeGreaterThan(0)
  })

  it("estimateNextInput 计入工具 schema 开销", () => {
    const base = assembler().estimateNextInput(
      input({ memoryToolsEnabled: true }),
    )
    const withTools = assembler().estimateNextInput(
      input({ memoryToolsEnabled: true, toolOverheadTokens: 100 }),
    )
    expect(withTools - base).toBe(100)
  })

  it("最后一条不是 user 时报错", () => {
    expect(() =>
      assembler().build(input({ history: history(["user", "你好"], ["assistant", "在"]) })),
    ).toThrow("没有可发送的消息")
  })

  it("主动搭话：历史可以以 assistant 结尾，尾部换成系统指令", () => {
    const instruction = "【系统指令】\n请主动开口"
    const prompt = assembler().build(
      input({
        history: history(["user", "在吗"], ["assistant", "在的"]),
        proactiveInstruction: instruction,
      }),
    )

    const tail = prompt.slots.filter((slot) => slot.placement === "tail")
    expect(tail.map((slot) => slot.key)).toEqual(["proactive_instruction"])
    expect(tail[0]).toMatchObject({ slot: 7, content: instruction })
    expect(prompt.messages.at(-1)).toEqual({
      role: "user",
      content: instruction,
    })
    // 历史原样保留，包含最后一条 assistant
    expect(
      prompt.slots
        .filter((slot) => slot.placement === "history")
        .map((slot) => slot.role),
    ).toEqual(["user", "assistant"])
    expect(prompt.slots.some((slot) => slot.key === "user_input")).toBe(false)
  })

  it("主动搭话指令为空时抛错", () => {
    expect(() =>
      assembler().build(
        input({
          history: history(["assistant", "在的"]),
          proactiveInstruction: "   ",
        }),
      ),
    ).toThrow("主动搭话指令不能为空")
  })

  it("关系阶段是 system 槽位 8，只放阶段文案；缺省不注入", () => {
    const withStage = assembler().build(
      input({ relationshipStage: "close" }),
    )
    const system = withStage.slots.filter((slot) => slot.placement === "system")
    expect(system.map((slot) => slot.key)).toEqual([
      "kernel",
      "speaking_style",
      "context_note",
      "relationship",
    ])
    expect(system[3]).toMatchObject({ slot: 8, key: "relationship" })
    expect(system[3].content).toContain("【关系阶段】")
    expect(system[3].content).toContain("亲近")
    // 分值/进度不进 Prompt
    expect(withStage.system).not.toContain("300")
    // 缓存断点仍落在 system 最后一块
    expect(system.at(-1)?.cacheBreakpoint).toBe(true)

    const without = assembler().build(input())
    expect(without.slots.some((slot) => slot.key === "relationship")).toBe(false)
  })
})
