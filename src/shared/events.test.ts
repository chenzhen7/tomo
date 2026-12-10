/**
 * 抽象事件层护栏（契约：docs/contracts/事件目录契约.md §六）。
 *
 * 两条「结构上已保证、不需要测试」的性质，在此注明以防有人再加冗余断言：
 * - 同 Agent 内 native → abstract 单射：NATIVE_TO_ABSTRACT 的 Record 形状保证键唯一
 * - ABSTRACT_EVENT_META / PET_ACTION 的完整性：Record<AbstractEvent, …> 由编译期兜底
 */
import { describe, expect, it } from "vitest"

import {
  ABSTRACT_EVENTS,
  ABSTRACT_EVENT_META,
  HOOK_EVENTS,
  NATIVE_TO_ABSTRACT,
  PET_EVENTS,
  VOICE_EVENTS,
  isAbstractEvent,
  isBindable,
  missingVoiceEvents,
  isReachable,
  toAbstract,
  type AbstractEvent,
} from "./events"
import { AGENT_IDS, type AgentId } from "./types"

/**
 * 各 Agent 实际会写进 hook 配置的原生事件集。
 * 这份清单是**故意重复**的：hook 集会落到用户的 Agent 配置文件里，增减必须是经过思考的动作，
 * 不能因为改了 NATIVE_TO_ABSTRACT 就悄悄漂移。改动此表 = 承认「该 Agent 的 hook 集变了」。
 */
const EXPECTED_HOOK_EVENTS: Record<AgentId, string[]> = {
  "claude-code": [
    "SessionStart",
    "UserPromptSubmit",
    "PermissionRequest",
    "PostToolUse",
    "PostToolUseFailure",
    "SubagentStart",
    "SubagentStop",
    "TaskCreated",
    "TaskCompleted",
    "Stop",
    "StopFailure",
    "PreCompact",
    "PostCompact",
    "SessionEnd",
  ],
  codex: [
    "SessionStart",
    "SessionEnd",
    "UserPromptSubmit",
    "PostToolUse",
    "PermissionRequest",
    "Stop",
    "PreCompact",
    "PostCompact",
    "SubagentStart",
    "SubagentStop",
  ],
  opencode: [
    "session.created",
    "session.idle",
    "session.error",
    "session.compacted",
    "tool.execute.after",
    "permission.asked",
    "file.edited",
  ],
  cursor: [
    "sessionStart",
    "sessionEnd",
    "beforeSubmitPrompt",
    "postToolUse",
    "postToolUseFailure",
    "subagentStart",
    "subagentStop",
    "preCompact",
    "stop",
    "afterFileEdit",
  ],
  "kimi-code": [
    "UserPromptSubmit",
    "Stop",
    "PostToolUse",
    "PostToolUseFailure",
    "PermissionRequest",
    "SessionStart",
    "SessionEnd",
    "SubagentStart",
    "SubagentStop",
    "StopFailure",
    "PreCompact",
    "PostCompact",
  ],
  copilot: [
    "SessionStart",
    "UserPromptSubmit",
    "PostToolUse",
    "PostToolUseFailure",
    "PermissionRequest",
    "Stop",
    "SubagentStart",
    "SubagentStop",
    "PreCompact",
    "SessionEnd",
  ],
  grok: [
    "SessionStart",
    "SessionEnd",
    "UserPromptSubmit",
    "PostToolUse",
    "PostToolUseFailure",
    "Stop",
    "StopFailure",
    "SubagentStart",
    "SubagentStop",
    "PreCompact",
    "PostCompact",
  ],
  "gemini-cli": [
    "SessionStart",
    "SessionEnd",
    "BeforeAgent",
    "AfterTool",
    "AfterAgent",
    "PreCompress",
  ],
  antigravity: ["SessionStart", "PostToolUse", "Stop"],
  windsurf: [
    "pre_user_prompt",
    "post_read_code",
    "post_run_command",
    "post_mcp_tool_use",
    "post_write_code",
    "post_cascade_response",
  ],
  codebuddy: [
    "SessionStart",
    "SessionEnd",
    "UserPromptSubmit",
    "PostToolUse",
    "PostToolUseFailure",
    "PermissionRequest",
    "Stop",
    "StopFailure",
    "SubagentStart",
    "SubagentStop",
    "PreCompact",
    "PostCompact",
    "TaskCreated",
    "TaskCompleted",
  ],
  trae: ["SessionStart", "UserPromptSubmit", "PostToolUse", "Stop"],
  "qwen-code": [
    "SessionStart",
    "SessionEnd",
    "UserPromptSubmit",
    "PostToolUse",
    "PostToolUseFailure",
    "PermissionRequest",
    "Stop",
    "StopFailure",
    "SubagentStart",
    "SubagentStop",
    "PreCompact",
    "PostCompact",
    "TaskCreated",
    "TaskCompleted",
    "FileChanged",
  ],
  qoder: [
    "SessionStart",
    "SessionEnd",
    "UserPromptSubmit",
    "PostToolUse",
    "PostToolUseFailure",
    "PermissionRequest",
    "Stop",
    "StopFailure",
    "SubagentStart",
    "SubagentStop",
    "PreCompact",
    "PostCompact",
    "TaskCreated",
    "TaskCompleted",
    "FileChanged",
  ],
  kiro: ["SessionStart", "UserPromptSubmit", "PostToolUse", "Stop"],
  zcode: [
    "SessionStart",
    "UserPromptSubmit",
    "PostToolUse",
    "PostToolUseFailure",
    "PermissionRequest",
    "Stop",
  ],
  pi: [
    "session_start",
    "session_shutdown",
    "turn_start",
    "tool_result",
    "tool_result_failure",
    "agent_end",
    "session_before_compact",
    "session_compact",
    "session_compact_failed",
  ],
  minimax: [
    "SessionStart",
    "SessionEnd",
    "UserPromptSubmit",
    "PostToolUse",
    "Stop",
    "PreCompact",
    "PostCompact",
    "SubagentStart",
    "SubagentStop",
    "PermissionRequest",
  ],
  "deepseek-harness": [
    "session/created",
    "turn/start",
    "tool/result",
    "tool/result_failure",
    "turn/end",
    "turn/end_failure",
    "session/disposed",
    "approval/request",
  ],
}

describe("HOOK_EVENTS（两条通道需求的反查结果）", () => {
  it("等于 reverse(NATIVE_TO_ABSTRACT, VOICE_EVENTS ∪ PET_EVENTS)——推导式与实际不得漂移", () => {
    const needed = new Set<AbstractEvent>([...VOICE_EVENTS, ...PET_EVENTS])
    for (const agent of AGENT_IDS) {
      const expected = Object.entries(NATIVE_TO_ABSTRACT[agent])
        .filter(([, abstract]) => needed.has(abstract))
        .map(([native]) => native)
      expect([...HOOK_EVENTS[agent]].sort()).toEqual(expected.sort())
    }
  })

  it("逐 Agent 精确等于契约登记的 hook 集", () => {
    for (const agent of AGENT_IDS) {
      expect([...HOOK_EVENTS[agent]].sort(), `${agent} 的 hook 集变了`).toEqual(
        [...EXPECTED_HOOK_EVENTS[agent]].sort(),
      )
    }
  })

  it("每个 Agent 的 hook 集非空（空集 = 该 Agent 装了等于没装）", () => {
    for (const agent of AGENT_IDS) {
      expect(HOOK_EVENTS[agent].length, `${agent} 的 hook 集为空`).toBeGreaterThan(0)
    }
  })

  it("不含任何未映射的原生事件（护栏 3：写不进 hook 的事件不存在）", () => {
    for (const agent of AGENT_IDS) {
      for (const native of HOOK_EVENTS[agent]) {
        expect(
          NATIVE_TO_ABSTRACT[agent][native],
          `${agent} 的 hook 集含未映射事件 ${native}`,
        ).toBeDefined()
      }
    }
  })
})

describe("两条通道的默认层", () => {
  it("VOICE_EVENTS ⊆ PET_EVENTS（语音层是宠物层的子集）", () => {
    for (const event of VOICE_EVENTS) {
      expect(PET_EVENTS, `语音事件 ${event} 不在宠物层`).toContain(event)
    }
  })

  it("PET_EVENTS 恰为抽象事件目录全体", () => {
    expect([...PET_EVENTS].sort()).toEqual([...ABSTRACT_EVENTS].sort())
  })

  it("每个抽象事件至少被一个 Agent 触达（无死词汇）", () => {
    for (const event of ABSTRACT_EVENTS) {
      const reachable = AGENT_IDS.filter((a) => isReachable(a, event))
      expect(reachable.length, `抽象事件 ${event} 没有任何 Agent 能触达`).toBeGreaterThan(0)
    }
  })

  it("每个抽象事件都有非空的展示元数据", () => {
    for (const event of ABSTRACT_EVENTS) {
      expect(ABSTRACT_EVENT_META[event].label.length, `${event} 缺 label`).toBeGreaterThan(0)
      expect(
        ABSTRACT_EVENT_META[event].description.length,
        `${event} 缺 description`,
      ).toBeGreaterThan(0)
    }
  })
})

describe("VOICE_EVENTS（可绑语音的 8 个，白名单）", () => {
  /** 白名单之外的那 8 个：仍驱动桌宠状态，但不进语音（见 pet-action.ts） */
  const outside = ABSTRACT_EVENTS.filter(
    (e) => !(VOICE_EVENTS as readonly string[]).includes(e),
  )

  it("恰 8 个、无重复、都是抽象事件目录里的词条", () => {
    expect(VOICE_EVENTS.length).toBe(8)
    expect(new Set(VOICE_EVENTS).size).toBe(8)
    for (const e of VOICE_EVENTS) expect(ABSTRACT_EVENTS).toContain(e)
  })

  it("isBindable 只认这 8 个：白名单外的抽象事件、原生名、非字符串一律不认", () => {
    for (const e of VOICE_EVENTS) expect(isBindable(e)).toBe(true)
    // 目录 16 个 − 白名单 8 个 = 另外 8 个必须全部落在白名单外
    expect(outside.length).toBe(8)
    for (const e of outside) expect(isBindable(e), e).toBe(false)
    expect(isBindable("Stop")).toBe(false) // 各家 Agent 的原生名
    expect(isBindable(undefined)).toBe(false)
  })

  it("missingVoiceEvents：空绑定 = 全缺，配满 = 空数组，按 VOICE_EVENTS 顺序点名", () => {
    // 一条都没有 → 8 个全缺
    expect(missingVoiceEvents([])).toEqual([...VOICE_EVENTS])
    // 配满（含重复与非字符串）→ 一个不缺
    expect(missingVoiceEvents([...VOICE_EVENTS, ...VOICE_EVENTS])).toEqual([])
    expect(missingVoiceEvents(["turn-complete", "不是事件名"])).toEqual(
      VOICE_EVENTS.filter((e) => e !== "turn-complete"),
    )
  })
})

describe("toAbstract / isReachable", () => {
  it("每个映射条目都能反查回自己的抽象事件", () => {
    for (const agent of AGENT_IDS) {
      for (const [native, abstract] of Object.entries(NATIVE_TO_ABSTRACT[agent])) {
        expect(toAbstract(agent, native)).toBe(abstract)
        expect(isReachable(agent, abstract)).toBe(true)
      }
    }
  })

  it("未映射的原生事件返回 null（转发器据此不投递）", () => {
    expect(toAbstract("claude-code", "PreToolUse")).toBeNull()
    expect(toAbstract("cursor", "preToolUse")).toBeNull()
    expect(toAbstract("opencode", "tool.execute.before")).toBeNull()
    expect(toAbstract("kimi-code", "Notification")).toBeNull()
    expect(toAbstract("copilot", "PreToolUse")).toBeNull()
    expect(toAbstract("codex", "Nonexistent")).toBeNull()
    // 新接入的四家：预工具事件与无陪伴语义的事件一律不进映射
    expect(toAbstract("grok", "PreToolUse")).toBeNull()
    expect(toAbstract("grok", "PermissionDenied")).toBeNull()
    expect(toAbstract("gemini-cli", "BeforeTool")).toBeNull()
    expect(toAbstract("antigravity", "PreInvocation")).toBeNull()
    expect(toAbstract("windsurf", "pre_write_code")).toBeNull()
    expect(toAbstract("codebuddy", "PreToolUse")).toBeNull()
    expect(toAbstract("codebuddy", "Notification")).toBeNull()
    expect(toAbstract("trae", "PreToolUse")).toBeNull()
    expect(toAbstract("trae", "Notification")).toBeNull()
    // 第一批新接入的四家
    expect(toAbstract("qwen-code", "PreToolUse")).toBeNull()
    expect(toAbstract("qoder", "PermissionDenied")).toBeNull()
    expect(toAbstract("kiro", "SessionEnd")).toBeNull()
    expect(toAbstract("zcode", "PreToolUse")).toBeNull()
    // 第二批（插件式）
    expect(toAbstract("pi", "tool_execution_end")).toBeNull()
    expect(toAbstract("minimax", "PreToolUse")).toBeNull()
    expect(toAbstract("minimax", "PermissionDenied")).toBeNull()
    // DSH 的预工具事件与消息事件不进映射
    expect(toAbstract("deepseek-harness", "tool/call")).toBeNull()
    expect(toAbstract("deepseek-harness", "session/event")).toBeNull()
  })

  it("非字符串输入返回 null（stdin 的 hook_event_name 可能缺失）", () => {
    expect(toAbstract("claude-code", undefined)).toBeNull()
    expect(toAbstract("claude-code", 42)).toBeNull()
    expect(toAbstract("claude-code", { name: "Stop" })).toBeNull()
  })

  it("够不到的抽象事件 isReachable 为 false（Codex 无失败事件）", () => {
    expect(isReachable("codex", "turn-failure")).toBe(false)
    expect(isReachable("codex", "post-tool-use-failure")).toBe(false)
    expect(isReachable("cursor", "permission-request")).toBe(false)
    expect(isReachable("opencode", "session-end")).toBe(false)
    // 新接入的四家
    expect(isReachable("grok", "permission-request")).toBe(false)
    expect(isReachable("gemini-cli", "post-compact")).toBe(false)
    expect(isReachable("antigravity", "prompt-submit")).toBe(false)
    expect(isReachable("windsurf", "session-start")).toBe(false)
    // TRAE 只有 4 个事件：会话结束 / 失败 / 权限 / 压缩 / 子代理全都够不到
    expect(isReachable("trae", "session-end")).toBe(false)
    expect(isReachable("trae", "permission-request")).toBe(false)
    // Kiro 只写基础 trigger；ZCode 没有 SessionEnd
    expect(isReachable("kiro", "session-end")).toBe(false)
    expect(isReachable("zcode", "session-end")).toBe(false)
    // Pi 没有权限请求事件；MiniMax 没有工具失败事件
    expect(isReachable("pi", "permission-request")).toBe(false)
    expect(isReachable("minimax", "post-tool-use-failure")).toBe(false)
    expect(isReachable("minimax", "turn-failure")).toBe(false)
    // DSH 没有压缩事件
    expect(isReachable("deepseek-harness", "pre-compact")).toBe(false)
    expect(isReachable("deepseek-harness", "post-compact")).toBe(false)
  })
})

describe("isAbstractEvent", () => {
  it("只认 16 个抽象事件名，不认原生名", () => {
    expect(isAbstractEvent("turn-complete")).toBe(true)
    expect(isAbstractEvent("Stop")).toBe(false)
    expect(isAbstractEvent("")).toBe(false)
    expect(isAbstractEvent(null)).toBe(false)
  })
})
