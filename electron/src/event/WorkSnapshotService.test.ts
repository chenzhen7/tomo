import { describe, expect, it } from "vitest"

import type { HookEnvelope } from "../../../src/shared/types"
import { WorkSnapshotService } from "./WorkSnapshotService"

const MINUTE = 60_000

function setup() {
  let now = new Date("2026-10-31T10:00:00.000Z")
  const service = new WorkSnapshotService({ now: () => now })
  return {
    service,
    advance: (ms: number) => {
      now = new Date(now.getTime() + ms)
    },
    envelope: (
      event: HookEnvelope["event"],
      raw: Record<string, unknown> = {},
      cwd: string | null = "G:/Study_Data/VSCode/tomo",
    ): HookEnvelope => ({ agent: "claude-code", event, cwd, raw }),
  }
}

describe("WorkSnapshotService", () => {
  it("session-start 建立完整快照：项目名、类别、计数、最近活跃", () => {
    const { service, advance, envelope } = setup()
    service.handle(envelope("session-start"))
    advance(5 * MINUTE)
    service.handle(
      envelope("post-tool-use", {
        tool_name: "Edit",
        tool_input: { file_path: "G:/Study_Data/VSCode/tomo/electron/src/main.ts" },
      }),
    )
    advance(3 * MINUTE)
    service.handle(envelope("turn-complete"))

    const snapshot = service.snapshot()
    expect(snapshot).toMatchObject({
      tier: "full",
      project: "tomo",
      recentFile: "main.ts",
      recentFileKind: "code",
      toolCategory: "edit",
      consecutiveFailures: 0,
      sessionMinutes: 8,
      completedTurns: 1,
      lastEvent: "turn-complete",
      lastActiveMinutesAgo: 0,
      ended: false,
    })

    const text = service.formatForPrompt()
    expect(text).toContain("project: tomo")
    expect(text).toContain("recent_file_kind: code")
    expect(text).toContain("recent_file: main.ts")
    expect(text).toContain("tool_category: edit")
    expect(text).toContain("consecutive_failures: 0")
    expect(text).toContain("session_minutes: 8")
    expect(text).toContain("completed_turns: 1")
    expect(text).toContain("last_event: turn-complete")
    expect(text).toContain("last_active_minutes_ago: 0")
  })

  it("工具失败累加，成功的工具调用与回合完成清零", () => {
    const { service, envelope } = setup()
    service.handle(envelope("session-start"))
    service.handle(envelope("post-tool-use-failure", { tool_name: "Bash" }))
    service.handle(
      envelope("post-tool-use-failure", { tool_name: "Bash", error: "不要收集正文" }),
    )
    expect(service.snapshot()?.consecutiveFailures).toBe(2)
    expect(service.snapshot()?.toolCategory).toBe("shell")

    service.handle(envelope("post-tool-use", { tool_name: "Grep" }))
    expect(service.snapshot()?.consecutiveFailures).toBe(0)
    expect(service.snapshot()?.toolCategory).toBe("search")

    service.handle(envelope("turn-failure"))
    expect(service.snapshot()?.consecutiveFailures).toBe(1)
    service.handle(envelope("turn-complete"))
    expect(service.snapshot()?.consecutiveFailures).toBe(0)
    expect(service.snapshot()?.completedTurns).toBe(1)
  })

  it("opencode 原生的 { type, properties } 形状也能提取工具与文件", () => {
    const { service, envelope } = setup()
    service.handle(envelope("session-start", {}, "G:/Study_Data/VSCode/other"))
    service.handle(
      envelope(
        "post-tool-use",
        {
          type: "tool.execute.after",
          properties: {
            tool: "edit",
            args: { filePath: "G:/Study_Data/VSCode/other/config.yml" },
          },
        },
        "G:/Study_Data/VSCode/other",
      ),
    )
    expect(service.snapshot()).toMatchObject({
      project: "other",
      recentFile: "config.yml",
      recentFileKind: "config",
      toolCategory: "edit",
    })

    service.handle(
      envelope(
        "file-edited",
        {
          type: "file.edited",
          properties: { file: "README.md" },
        },
        "G:/Study_Data/VSCode/other",
      ),
    )
    expect(service.snapshot()).toMatchObject({
      recentFile: "README.md",
      recentFileKind: "docs",
    })
  })

  it("新鲜度三档：30 分钟内完整、2 小时内只留项目名、超过 2 小时不注入", () => {
    const { service, advance, envelope } = setup()
    service.handle(envelope("session-start"))
    service.handle(envelope("post-tool-use", { tool_name: "Read" }))

    advance(30 * MINUTE)
    expect(service.snapshot()?.tier).toBe("full")

    advance(1 * MINUTE)
    expect(service.snapshot()).toMatchObject({
      tier: "project",
      project: "tomo",
      lastActiveMinutesAgo: 31,
    })
    expect(service.snapshot()?.toolCategory).toBeUndefined()
    expect(service.formatForPrompt()).toBe(
      "project: tomo\nlast_active_minutes_ago: 31",
    )

    advance(90 * MINUTE)
    expect(service.snapshot()).toBeNull()
    expect(service.formatForPrompt()).toBeNull()
  })

  it("session-end 后降级为项目档，新事件到达时按新会话重开", () => {
    const { service, advance, envelope } = setup()
    service.handle(envelope("session-start"))
    service.handle(envelope("turn-complete"))
    advance(5 * MINUTE)
    service.handle(envelope("session-end"))

    const ended = service.snapshot()
    expect(ended).toMatchObject({
      tier: "project",
      project: "tomo",
      ended: true,
      lastActiveMinutesAgo: 0,
    })
    expect(ended?.completedTurns).toBeUndefined()
    expect(ended?.sessionMinutes).toBeUndefined()

    advance(10 * MINUTE)
    service.handle(envelope("prompt-submit"))
    expect(service.snapshot()).toMatchObject({
      tier: "full",
      completedTurns: 0,
      sessionMinutes: 0,
      ended: false,
    })
  })

  it("缺失字段省略，不编造；reset 后为空", () => {
    const { service, envelope } = setup()
    service.handle(envelope("prompt-submit", {}, null))
    const text = service.formatForPrompt()
    expect(text).not.toContain("project:")
    expect(text).not.toContain("recent_file")
    expect(text).not.toContain("tool_category")
    expect(text).toContain("last_event: prompt-submit")
    expect(text).toContain("last_active_minutes_ago: 0")

    service.reset()
    expect(service.snapshot()).toBeNull()
    expect(service.formatForPrompt()).toBeNull()
  })
})
