import crypto from "node:crypto"
import fs from "node:fs"
import http from "node:http"

import { isAbstractEvent } from "../../src/shared/events"
import { isAgentId, type HookEnvelope } from "../../src/shared/types"

interface RuntimeInfo {
  port: number
  token: string
}

/**
 * 本地 HTTP 服务：接收薄转发器 POST /event。
 * 随机端口 + 本机 token 文件（userData/runtime.json，mode 0600）防伪。
 */
export class HookServer {
  private server: http.Server | null = null
  private info: RuntimeInfo
  private infoPath: string
  private onEvent: (env: HookEnvelope) => void

  constructor(infoPath: string, onEvent: (env: HookEnvelope) => void) {
    this.infoPath = infoPath
    this.onEvent = onEvent
    this.info = this.loadOrCreateInfo()
  }

  get port() {
    return this.info.port
  }

  private loadOrCreateInfo(): RuntimeInfo {
    try {
      const raw = JSON.parse(fs.readFileSync(this.infoPath, "utf8")) as RuntimeInfo
      if (typeof raw.port === "number" && typeof raw.token === "string") return raw
      console.warn(`[tomo] ${this.infoPath} 内容不完整，重新生成端口/token`)
    } catch (e) {
      // 首次运行文件不存在是正常路径；其余异常必须可见
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") {
        console.warn(`[tomo] 读取 ${this.infoPath} 失败，重新生成端口/token：`, e)
      }
    }
    return { port: 0, token: crypto.randomBytes(24).toString("hex") }
  }

  private persistInfo() {
    fs.writeFileSync(this.infoPath, JSON.stringify(this.info, null, 2), { mode: 0o600 })
  }

  async start(): Promise<void> {
    this.server = http.createServer((req, res) => this.handle(req, res))
    // 优先复用上次端口（转发器读的是这个文件），失败则随机
    for (const port of [this.info.port, 0]) {
      try {
        await new Promise<void>((resolve, reject) => {
          this.server!.once("error", reject)
          this.server!.listen(port, "127.0.0.1", () => resolve())
        })
        const addr = this.server.address()
        this.info.port = typeof addr === "object" && addr ? addr.port : 0
        this.persistInfo()
        return
      } catch (e) {
        console.warn(`[tomo] 端口 ${port} 监听失败，尝试下一个：`, e)
      }
    }
    throw new Error("[tomo] 本地 HTTP 服务无法监听任何端口")
  }

  private handle(req: http.IncomingMessage, res: http.ServerResponse) {
    if (req.method !== "POST" || req.url !== "/event") {
      res.writeHead(404).end()
      return
    }
    if (req.headers["x-tomo-token"] !== this.info.token) {
      res.writeHead(401).end()
      return
    }
    let body = ""
    req.setEncoding("utf8")
    req.on("data", (c) => {
      body += c
      if (body.length > 256 * 1024) req.destroy()
    })
    req.on("end", () => {
      try {
        const parsed = JSON.parse(body) as Record<string, unknown>
        // 投递侧已完成 native → abstract 翻译，这里只做形状校验（是不是 16 词表之一）
        if (!isAgentId(parsed.agent) || !isAbstractEvent(parsed.event)) {
          console.warn(
            `[tomo] 拒绝未知事件：agent=${String(parsed.agent)} event=${String(parsed.event)}（旧版转发器请重新安装 hooks）`,
          )
          res.writeHead(422).end()
          return
        }
        this.onEvent({
          agent: parsed.agent,
          event: parsed.event,
          cwd: typeof parsed.cwd === "string" ? parsed.cwd : null,
          raw: parsed.raw,
          at: typeof parsed.at === "string" ? parsed.at : undefined,
        })
        res.writeHead(204).end()
      } catch (e) {
        console.warn(`[tomo] 收到无法解析的事件请求体：`, e)
        res.writeHead(400).end()
      }
    })
  }

  stop() {
    this.server?.close()
  }
}
