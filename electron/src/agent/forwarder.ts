import { HOOK_EVENT_MAP } from "../../../src/shared/events"

/**
 * 生成薄转发器源码：所有 Agent 的 hook 事件共用同一份 tomo-forwarder.cjs。
 * 命令为 `node "…\tomo-forwarder.cjs" <agent> [<native>]`：
 * - agent 走 argv[2]（身份唯一来源）
 * - 事件优先取 argv[3]（Antigravity 载荷里没有事件名；新适配器统一显式传入），
 *   否则回退到各家载荷字段：hook_event_name / hookEventName / agent_action_name
 * - **翻译在本地完成**：各 Agent 的原生名 → 抽象名的映射表烤进源码（MAP），
 *   投递出去的信封里 event 已是抽象名，Runtime 全链路只见抽象名
 * - fire-and-forget：tomo 未运行或投递失败的事件直接丢弃——陪伴语音过期即无意义，不补发
 */
export function buildForwarderSource(): string {
  return `// tomo 薄转发器：各 Agent 的 command hook → tomo 本地服务。由 tomo 安装器生成，勿手改。
// fire-and-forget：投递失败直接丢弃，不 spool 不补发（过期的陪伴语音没有意义）。
const fs = require("fs")
const path = require("path")

// 原生事件名 → 抽象事件名（tomo 事件目录契约）。查不到 = 该事件不接入，直接丢弃。
const MAP = ${JSON.stringify(HOOK_EVENT_MAP)}
const runtimePath = path.join(__dirname, "..", "runtime.json")

// Gemini 同步解析 stdout 为 JSON；Antigravity 的 Stop 需要 decision 字段；
// ZCode 的 config hook 同样按 JSON 解析 stdout，state 事件回 {}。
// 其它 Agent 保持静默（既有行为），写 stdout 反而可能被当成输出展示（Kiro 会转发给模型）。
const RESPOND_AGENTS = new Set(["gemini-cli", "antigravity", "zcode"])
function respond(agent, native) {
  if (!RESPOND_AGENTS.has(agent)) return
  if (agent === "antigravity" && native === "Stop") {
    fs.writeSync(1, '{"decision":"allow"}\\n')
  } else {
    fs.writeSync(1, '{}\\n')
  }
}

let input = ""
process.stdin.setEncoding("utf8")
process.stdin.on("data", (c) => (input += c))
process.stdin.on("end", () => {
  let raw = {}
  try {
    const parsed = JSON.parse(input || "{}")
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) raw = parsed
  } catch {
    // 载荷不是 JSON：Agent 侧的 hook 输入异常，没有可投递的事件
    respond(process.argv[2], process.argv[3])
    process.exit(0)
  }
  const agent = process.argv[2]
  const native =
    process.argv[3] ||
    raw.hook_event_name ||
    raw.hookEventName ||
    raw.agent_action_name
  // Grok 也加载 ~/.claude/settings.json 与 ~/.cursor/hooks.json。它执行别的 Agent 的
  // 命令时 GROK_HOOK_EVENT 仍在环境里；不拦住就会把已有 hook 当成 Grok 事件投递。
  if (process.env.GROK_HOOK_EVENT && agent !== "grok") process.exit(0)
  // TRAE 同样合并 ~/.claude/settings.json 的 hooks。它执行别的 Agent 的命令时
  // TRAE_PROJECT_DIR 已在环境里；不拦住就会把 TRAE 内的活动记到 claude-code 名下，
  // 并与 TRAE 自己 hooks.json 的投递重复。
  if (process.env.TRAE_PROJECT_DIR && agent !== "trae") process.exit(0)
  const table = MAP[agent]
  const event = table && typeof native === "string" ? table[native] : undefined
  if (!event) {
    respond(agent, native)
    process.exit(0)
  }
  const envelope = JSON.stringify({
    agent,
    event,
    cwd:
      typeof raw.cwd === "string"
        ? raw.cwd
        : typeof (raw.tool_info && raw.tool_info.cwd) === "string"
          ? raw.tool_info.cwd
          : Array.isArray(raw.workspacePaths) && typeof raw.workspacePaths[0] === "string"
            ? raw.workspacePaths[0]
            : null,
    at: new Date().toISOString(),
    raw,
  })
  let rt
  // runtime.json 读不到 = tomo 未运行，事件直接丢弃
  try { rt = JSON.parse(fs.readFileSync(runtimePath, "utf8")) } catch {
    respond(agent, native)
    process.exit(0)
  }
  respond(agent, native)
  post(rt, envelope)
})

function post(rt, body) {
  const http = require("http")
  const req = http.request(
    {
      host: "127.0.0.1",
      port: rt.port,
      path: "/event",
      method: "POST",
      timeout: 400,
      headers: {
        "Content-Type": "application/json",
        "X-Tomo-Token": rt.token,
        "Content-Length": Buffer.byteLength(body),
      },
    },
    (res) => res.resume(),
  )
  // async hook 的输出无人接收，失败无处可报；按设计丢弃（见文件头注释）
  req.on("timeout", () => req.destroy())
  req.on("error", () => {})
  req.end(body)
}
`
}