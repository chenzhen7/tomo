import fs from "node:fs"
import path from "node:path"

import { HOOK_EVENT_MAP } from "../../../src/shared/events"
import type { AgentId } from "../../../src/shared/types"

/** 插件目录归属标记：删除/覆盖前先证明这目录是 tomo 建的，绝不碰用户自己放的同名目录 */
const MARKER_FILE = ".tomo-managed.json"

function isTomoManaged(dir: string, integration: AgentId): boolean {
  try {
    const marker = JSON.parse(
      fs.readFileSync(path.join(dir, MARKER_FILE), "utf8"),
    ) as { app?: unknown; integration?: unknown; managed?: unknown }
    return marker.app === "tomo" && marker.integration === integration && marker.managed === true
  } catch {
    // 标记缺失或损坏 = 无法证明归属，按「不是 tomo 的」处理（不覆盖、不删除）
    return false
  }
}

/**
 * 写入前检查插件目录：不存在、空目录、或带 tomo 标记的目录可以直接用；
 * 其它内容一律抛错——覆盖用户自己的同名扩展比跳过安装的代价大得多。
 */
export function assertPluginDirOwned(dir: string, integration: AgentId, label: string): void {
  if (!fs.existsSync(dir)) return
  if (fs.readdirSync(dir).length === 0) return
  if (!isTomoManaged(dir, integration)) {
    throw new Error(
      `${dir} 已存在且不是 tomo 管理的 ${label}；请先移走该目录，再激活角色`,
    )
  }
}

export function writeTomoMarker(dir: string, integration: AgentId): void {
  fs.writeFileSync(
    path.join(dir, MARKER_FILE),
    JSON.stringify({ app: "tomo", integration, managed: true, version: 1 }, null, 2),
  )
}

/** 删除前确认归属；不是 tomo 的目录只告警、不删除 */
export function removeTomoDir(dir: string, integration: AgentId, label: string): void {
  if (!fs.existsSync(dir)) return
  if (!isTomoManaged(dir, integration)) {
    console.warn(`[tomo] ${dir} 不是 tomo 管理的 ${label}，跳过删除`)
    return
  }
  fs.rmSync(dir, { recursive: true, force: true })
}

/**
 * 进程内插件 / 命令脚本的共用投递片段，与 tomo-forwarder.cjs 同一套规则：
 * 映射烘焙进源码、查不到不投递、runtime 读不到或 POST 失败直接丢弃。
 *
 * 每次事件都重读 runtime.json：tomo 重启后端口与 token 会变，缓存一次就会永久失联。
 * 这两家（Pi / MiniMax）共用同一段，各自只负责「从哪里拿到原生事件」。
 */
function deliveryPrelude(agent: AgentId, runtimePath: string): string {
  return `import fs from "node:fs"

const AGENT = ${JSON.stringify(agent)}
const RUNTIME_PATH = ${JSON.stringify(runtimePath)}
const MAP = ${JSON.stringify(HOOK_EVENT_MAP[agent])}

function readRuntime() {
  try {
    const rt = JSON.parse(fs.readFileSync(RUNTIME_PATH, "utf8"))
    return rt && typeof rt.port === "number" && typeof rt.token === "string" ? rt : null
  } catch {
    // 读不到 = tomo 未运行，事件直接丢弃
    return null
  }
}

// fire-and-forget：投递失败直接丢弃，不 spool 不补发（过期的陪伴语音没有意义）
function postEvent(native, raw, cwd) {
  const event = native && MAP[native]
  if (!event) return
  const rt = readRuntime()
  if (!rt) return
  let envelope
  try {
    envelope = JSON.stringify({
      agent: AGENT,
      event,
      cwd: typeof cwd === "string" ? cwd : null,
      at: new Date().toISOString(),
      raw,
    })
  } catch {
    // 载荷不可序列化（宿主对象带循环引用）：没有可投递的载荷，直接丢弃
    return
  }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 2000)
  timer.unref?.()
  return fetch("http://127.0.0.1:" + rt.port + "/event", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Tomo-Token": rt.token },
    body: envelope,
    signal: controller.signal,
  })
    .catch(() => {})
    .finally(() => clearTimeout(timer))
}
`
}

/**
 * Pi 扩展源码：`~/.pi/agent/extensions/tomo/index.js`，由 Pi 在启动时经 jiti 加载。
 * 扩展与 Pi 同进程，`pi.on` 只能在工厂函数体的顶层注册（官方静态规则）。
 * `tool_result` 用 isError 分流到成功 / 失败两个抽象事件。
 */
export function buildPiExtensionSource(runtimePath: string): string {
  return `// tomo Pi 扩展：转发 Pi 生命周期事件到 tomo 本地服务。由 tomo 安装器生成，勿手改。
${deliveryPrelude("pi", runtimePath)}
export default function (pi) {
  const report = (native, event, ctx) => {
    void postEvent(native, event, ctx && ctx.cwd)
  }
  // 会话结束 / 回合结束可能紧接着宿主退出：返回 Promise 让 Pi 等投递落地，
  // 其余事件保持 fire-and-forget，绝不为投递拖慢工具循环
  const reportAndWait = (native, event, ctx) => postEvent(native, event, ctx && ctx.cwd)
  pi.on("session_start", (event, ctx) => report("session_start", event, ctx))
  pi.on("session_shutdown", (event, ctx) => reportAndWait("session_shutdown", event, ctx))
  pi.on("turn_start", (event, ctx) => report("turn_start", event, ctx))
  pi.on("tool_result", (event, ctx) =>
    report(event && event.isError ? "tool_result_failure" : "tool_result", event, ctx),
  )
  pi.on("agent_end", (event, ctx) => reportAndWait("agent_end", event, ctx))
  pi.on("session_before_compact", (event, ctx) => report("session_before_compact", event, ctx))
  pi.on("session_compact", (event, ctx) => report("session_compact", event, ctx))
  pi.on("session_compact_failed", (event, ctx) => report("session_compact_failed", event, ctx))
}
`
}

/**
 * DeepSeek Harness（DSH）Cordis 插件源码：随 bundle 安装进 `$DSH_HOME/profiles/<profile>`。
 *
 * 只订阅公开的 seam：session/created、session/event（turn/start / tool/result / turn/end）、
 * session/disposed、approval/request。审批只旁观——立刻 `next()` 交还给下游 answerer，
 * 投递不等网络、不代答。session 对象可能带服务引用，raw 只取 id + header，避免循环引用。
 */
export function buildDshPluginSource(runtimePath: string): string {
  return `// tomo DeepSeek Harness 插件：转发生命周期事件到 tomo 本地服务。由 tomo 安装器生成，勿手改。
${deliveryPrelude("deepseek-harness", runtimePath)}
function sessionCwd(session) {
  const header = session && session.header
  return header && typeof header.cwd === "string" ? header.cwd : null
}

function sessionRaw(session) {
  return { id: session && session.id, header: session && session.header }
}

function approvalCwd(req) {
  return sessionCwd(req && req.agent && req.agent.session)
}

// 0.1.x 把失败标在 content 项上，0.2.x 标在 message 上；三者都认
function toolFailed(data) {
  if (!data) return false
  if (data.error) return true
  if (data.message && data.message.isError === true) return true
  const content = data.message && data.message.content
  return Array.isArray(content) && content.some((item) => item && item.isError === true)
}

function turnFailed(reason) {
  const kind = reason && typeof reason === "object" ? reason.kind : reason
  return typeof kind === "string" && kind.toLowerCase() === "error"
}

export function apply(ctx) {
  if (!ctx || typeof ctx.on !== "function") return
  ctx.on("session/created", (session) => {
    postEvent("session/created", sessionRaw(session), sessionCwd(session))
  })
  ctx.on("session/event", (session, event) => {
    const type = event && event.type
    const cwd = sessionCwd(session)
    if (type === "turn/start") {
      postEvent("turn/start", event, cwd)
    } else if (type === "tool/result") {
      postEvent(toolFailed(event.data) ? "tool/result_failure" : "tool/result", event, cwd)
    } else if (type === "turn/end") {
      postEvent(turnFailed(event.data && event.data.reason) ? "turn/end_failure" : "turn/end", event, cwd)
    }
  })
  ctx.on("session/disposed", (session) => {
    postEvent("session/disposed", sessionRaw(session), sessionCwd(session))
  })
  // 审批只旁观：排到瀑布最前，立刻 next() 交给下游 answerer；
  // 不 prepend 的话，前面的 answerer 一旦认领，这里就收不到请求了
  ctx.on("approval/request", (req, next) => {
    postEvent("approval/request", {
      toolName: req && req.toolName,
      callId: req && req.callId,
      reason: req && req.reason,
    }, approvalCwd(req))
    return next()
  }, { prepend: true })
}
`
}

/**
 * MiniMax Code 插件 hook 源码：`<plugin>/io.minimax.mcode/hooks/scripts/tomo-hook.mjs`。
 *
 * MiniMax 按 Claude Code 兼容格式喂 stdin（`hook_event_name` / `cwd`），并要求 stdout
 * 始终是合法 JSON。所以先立刻回 `{}`（无意见，原生权限流程照走），再 fire-and-forget 投递——
 * 观察钩子绝不能等网络。stdin 一直不来时由安全定时器兜底应答。
 */
export function buildMinimaxHookSource(runtimePath: string): string {
  return `// tomo MiniMax Code 插件 hook：转发生命周期事件到 tomo 本地服务。由 tomo 安装器生成，勿手改。
${deliveryPrelude("minimax", runtimePath)}
function answer() {
  clearTimeout(safety)
  process.stdout.write("{}\\n")
}

const safety = setTimeout(() => {
  // stdin 一直不来：仍要给出合法 JSON；等写入回调再退出，避免管道未刷新就丢输出
  process.stdout.write("{}\\n", () => process.exit(0))
}, 2000)
safety.unref?.()

let input = ""
process.stdin.setEncoding("utf8")
process.stdin.on("data", (chunk) => (input += chunk))
process.stdin.on("end", () => {
  let raw = {}
  try {
    const parsed = JSON.parse(input || "{}")
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) raw = parsed
  } catch {
    // 载荷不是 JSON：Agent 侧输入异常，没有可投递的事件，按无意见应答
  }
  const native = typeof raw.hook_event_name === "string" ? raw.hook_event_name : null
  // 先应答再投递：MiniMax 对 stdout 有硬性要求，观察钩子也不能阻塞宿主
  answer()
  postEvent(native, raw, typeof raw.cwd === "string" ? raw.cwd : null)
})
`
}
