import { spawn, spawnSync } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import type { AddressInfo } from "node:net"
import os from "node:os"
import path from "node:path"
import { pathToFileURL } from "node:url"

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { HOOK_EVENT_MAP } from "../../../src/shared/events"
import {
  buildDshPluginSource,
  buildMinimaxHookSource,
  buildPiExtensionSource,
} from "./plugin-source"

/** 端到端跑一遍生成的插件源码：真实 HTTP 回环，验证券信封与 MiniMax 的 stdout 契约 */
let tmpRoot: string
let runtimePath: string
let server: http.Server
let received: Array<Record<string, unknown>>

beforeEach(async () => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "tomo-plugin-"))
  runtimePath = path.join(tmpRoot, "runtime.json")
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
  fs.writeFileSync(runtimePath, JSON.stringify({ port, token: "test-token" }))
})

afterEach(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()))
  fs.rmSync(tmpRoot, { recursive: true, force: true })
})

describe("plugin-source", () => {
  it("Pi 扩展：烘焙 agent、runtime 路径与映射表，并在工厂顶层注册事件", () => {
    const src = buildPiExtensionSource(runtimePath)

    expect(src).toContain('const AGENT = "pi"')
    expect(src).toContain(JSON.stringify(runtimePath))
    expect(src).toContain(JSON.stringify(HOOK_EVENT_MAP.pi))
    expect(src).toContain("export default function (pi)")
    for (const native of Object.keys(HOOK_EVENT_MAP.pi)) {
      // tool_result_failure 是映射层合成键，由 tool_result 分支选择，不会直接注册
      if (native === "tool_result_failure") continue
      expect(src, `缺 ${native} 的注册`).toContain(`pi.on("${native}"`)
    }
    expect(src).toContain('event.isError ? "tool_result_failure" : "tool_result"')
  })

  it("MiniMax hook：读 stdin 的 hook_event_name，先回 {} 再投递", () => {
    const src = buildMinimaxHookSource(runtimePath)

    expect(src).toContain('const AGENT = "minimax"')
    expect(src).toContain(JSON.stringify(HOOK_EVENT_MAP.minimax))
    expect(src).toContain("raw.hook_event_name")
    expect(src).toContain('process.stdout.write("{}\\n")')
    // stdout 必须在投递前应答，观察钩子不能等网络
    expect(src.indexOf("answer()\n  postEvent")).toBeGreaterThan(-1)
  })

  it("DSH 插件：Cordis 函数式导出，订阅公开 seam 且不混用 default export", () => {
    const src = buildDshPluginSource(runtimePath)

    expect(src).toContain('const AGENT = "deepseek-harness"')
    expect(src).toContain(JSON.stringify(HOOK_EVENT_MAP["deepseek-harness"]))
    expect(src).toContain("export function apply(ctx)")
    expect(src).not.toContain("export default")
    for (const event of [
      "session/created",
      "session/event",
      "session/disposed",
      "approval/request",
    ]) {
      expect(src, `缺 ${event} 的订阅`).toContain(`ctx.on("${event}"`)
    }
    expect(src).toContain('return next()')
  })

  it("投递失败直接丢弃，不带重试/补发", () => {
    const src = buildPiExtensionSource(runtimePath)
    expect(src).toContain(".catch(() => {})")
    expect(src).not.toContain("retry")
  })

  it("生成的源码是合法 ESM（写入宿主前先过语法检查）", () => {
    for (const src of [
      buildPiExtensionSource(runtimePath),
      buildMinimaxHookSource(runtimePath),
      buildDshPluginSource(runtimePath),
    ]) {
      const result = spawnSync(
        process.execPath,
        ["--input-type=module", "--check", "-"],
        { input: src, encoding: "utf8" },
      )
      expect(result.status, result.stderr).toBe(0)
    }
  })

  it("MiniMax hook 真实执行：stdout 回 {}，事件按 hook_event_name 投递", async () => {
    const scriptPath = path.join(tmpRoot, "tomo-hook.mjs")
    fs.writeFileSync(scriptPath, buildMinimaxHookSource(runtimePath))

    const stdout = await new Promise<string>((resolve, reject) => {
      const child = spawn(process.execPath, [scriptPath])
      let out = ""
      child.stdout.on("data", (chunk) => (out += chunk))
      child.on("error", reject)
      child.on("close", (code) =>
        code === 0 ? resolve(out) : reject(new Error(`hook exited ${code}`)),
      )
      child.stdin.end(
        JSON.stringify({ hook_event_name: "SessionEnd", cwd: "C:\\work" }),
      )
    })

    expect(stdout.trim()).toBe("{}")
    await vi.waitFor(() => expect(received).toHaveLength(1))
    expect(received[0]).toMatchObject({
      agent: "minimax",
      event: "session-end",
      cwd: "C:\\work",
    })
  })

  it("DSH 插件真实执行：工具失败分流，审批立即 next()", async () => {
    const pluginPath = path.join(tmpRoot, "dsh-index.mjs")
    fs.writeFileSync(pluginPath, buildDshPluginSource(runtimePath))
    const mod = (await import(pathToFileURL(pluginPath).href)) as {
      apply: (ctx: {
        on: (name: string, fn: (...args: unknown[]) => unknown) => void
      }) => void
    }

    const handlers = new Map<string, (...args: unknown[]) => unknown>()
    mod.apply({ on: (name, fn) => handlers.set(name, fn) })
    handlers.get("session/created")!({ id: "s1", header: { cwd: "C:\\work" } })
    await vi.waitFor(() => expect(received).toHaveLength(1))
    expect(received[0]).toMatchObject({
      agent: "deepseek-harness",
      event: "session-start",
      cwd: "C:\\work",
    })

    handlers.get("session/event")!(
      { id: "s1", header: { cwd: "C:\\work" } },
      { type: "tool/result", data: { error: { name: "boom" } } },
    )
    await vi.waitFor(() => expect(received).toHaveLength(2))
    expect(received[1]).toMatchObject({ event: "post-tool-use-failure" })

    const next = vi.fn(() => Promise.resolve("allowed-once"))
    handlers.get("approval/request")!(
      { toolName: "read", callId: "c1", agent: { session: { header: {} } } },
      next,
    )
    expect(next).toHaveBeenCalledTimes(1)
    await vi.waitFor(() => expect(received).toHaveLength(3))
    expect(received[2]).toMatchObject({ event: "permission-request" })
  })

  it("Pi 扩展真实执行：tool_result 按 isError 分流", async () => {
    const extensionPath = path.join(tmpRoot, "index.mjs")
    fs.writeFileSync(extensionPath, buildPiExtensionSource(runtimePath))
    const mod = (await import(pathToFileURL(extensionPath).href)) as {
      default: (pi: { on: (name: string, fn: (...args: unknown[]) => void) => void }) => void
    }

    const handlers = new Map<string, (...args: unknown[]) => void>()
    mod.default({ on: (name, fn) => handlers.set(name, fn) })
    handlers.get("tool_result")!({ isError: true }, { cwd: "C:\\work" })

    await vi.waitFor(() => expect(received).toHaveLength(1))
    expect(received[0]).toMatchObject({
      agent: "pi",
      event: "post-tool-use-failure",
      cwd: "C:\\work",
    })
  })
})
