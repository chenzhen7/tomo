import { spawn } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import type { AddressInfo } from "node:net"
import os from "node:os"
import path from "node:path"

import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { buildForwarderSource } from "./forwarder"

/**
 * 端到端跑一遍生成的 tomo-forwarder.cjs：真实 spawn Node、真实 HTTP 回环，
 * 覆盖各 Agent 载荷的事件名字段差异、cwd 回退、同步 Agent 的 stdout 契约与 Grok 守卫。
 */
let tmpRoot: string
let forwarderPath: string
let server: http.Server
let received: Array<Record<string, unknown>>

beforeEach(async () => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "tomo-forwarder-"))
  const dir = path.join(tmpRoot, "tomo")
  fs.mkdirSync(dir, { recursive: true })
  forwarderPath = path.join(dir, "tomo-forwarder.cjs")
  fs.writeFileSync(forwarderPath, buildForwarderSource())

  received = []
  server = http.createServer((req, res) => {
    let body = ""
    req.on("data", (chunk) => (body += chunk))
    req.on("end", () => {
      received.push(JSON.parse(body))
      res.writeHead(204).end()
    })
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const { port } = server.address() as AddressInfo
  fs.writeFileSync(
    path.join(tmpRoot, "runtime.json"),
    JSON.stringify({ port, token: "test-token" }),
  )
})

afterEach(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()))
  fs.rmSync(tmpRoot, { recursive: true, force: true })
})

function run(
  agent: string,
  native: string | null,
  payload: unknown,
  env: Record<string, string> = {},
): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [forwarderPath, agent, ...(native ? [native] : [])], {
      env: { ...process.env, ...env },
    })
    let stdout = ""
    child.stdout.on("data", (chunk) => (stdout += chunk))
    child.on("error", reject)
    child.on("close", (code) =>
      code === 0 ? resolve(stdout) : reject(new Error(`forwarder exited ${code}`)),
    )
    child.stdin.end(JSON.stringify(payload))
  })
}

describe("tomo-forwarder.cjs", () => {
  it("Grok 的 camelCase hookEventName 也能翻译，cwd 原样保留", async () => {
    await run("grok", null, { hookEventName: "PostToolUse", cwd: "C:\\work" })

    expect(received).toHaveLength(1)
    expect(received[0].agent).toBe("grok")
    expect(received[0].event).toBe("post-tool-use")
    expect(received[0].cwd).toBe("C:\\work")
  })

  it("Gemini CLI 用 hook_event_name，同步 Agent 输出合法 JSON", async () => {
    const stdout = await run("gemini-cli", null, {
      hook_event_name: "BeforeAgent",
      cwd: "/work",
    })

    expect(received[0].event).toBe("prompt-submit")
    expect(JSON.parse(stdout)).toEqual({})
  })

  it("Antigravity 靠 argv 事件名，cwd 取 workspacePaths[0]，Stop 返回允许停止", async () => {
    const stdout = await run("antigravity", "Stop", { workspacePaths: ["/ws", "/ws2"] })

    expect(received[0].event).toBe("turn-complete")
    expect(received[0].cwd).toBe("/ws")
    expect(JSON.parse(stdout)).toEqual({ decision: "allow" })
  })

  it("Windsurf 用 agent_action_name，没传 cwd 时为 null", async () => {
    await run("windsurf", null, { agent_action_name: "pre_user_prompt" })

    expect(received[0].event).toBe("prompt-submit")
    expect(received[0].cwd).toBeNull()
  })

  it("既有 Agent 行为不变：事件走 stdin、stdout 保持空", async () => {
    const stdout = await run("claude-code", null, { hook_event_name: "Stop", cwd: "/x" })

    expect(received[0].event).toBe("turn-complete")
    expect(stdout).toBe("")
  })

  it("Grok 执行 Claude/Cursor 的 hook 时被 GROK_HOOK_EVENT 守卫拦住，不串台", async () => {
    await run("claude-code", null, { hookEventName: "Stop" }, { GROK_HOOK_EVENT: "Stop" })

    expect(received).toHaveLength(0)
  })

  it("CodeBuddy 用 hook_event_name，与 Claude Code 同名事件翻译一致", async () => {
    await run("codebuddy", null, { hook_event_name: "PostToolUse", cwd: "/cb" })

    expect(received).toHaveLength(1)
    expect(received[0].agent).toBe("codebuddy")
    expect(received[0].event).toBe("post-tool-use")
    expect(received[0].cwd).toBe("/cb")
  })

  it("TRAE 执行 Claude 的 hook 时被 TRAE_PROJECT_DIR 守卫拦住；TRAE 自己的 hook 照常投递", async () => {
    await run("claude-code", null, { hook_event_name: "Stop" }, { TRAE_PROJECT_DIR: "/ws" })
    expect(received).toHaveLength(0)

    await run("trae", "Stop", { hook_event_name: "Stop", cwd: "/ws" }, { TRAE_PROJECT_DIR: "/ws" })
    expect(received).toHaveLength(1)
    expect(received[0]).toMatchObject({ agent: "trae", event: "turn-complete", cwd: "/ws" })
  })

  it("ZCode 的 process hook 用 argv 事件名，stdout 回空决策 JSON", async () => {
    const stdout = await run("zcode", "SessionStart", { cwd: "/z" })

    expect(received[0]).toMatchObject({ agent: "zcode", event: "session-start", cwd: "/z" })
    expect(JSON.parse(stdout)).toEqual({})
  })

  it("未映射的事件不投递；同步 Agent 仍返回合法 JSON", async () => {
    const stdout = await run("gemini-cli", "BeforeTool", {})

    expect(received).toHaveLength(0)
    expect(JSON.parse(stdout)).toEqual({})
  })
})
