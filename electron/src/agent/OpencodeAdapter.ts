import fs from "node:fs"
import os from "node:os"
import path from "node:path"

import { HOOK_EVENT_MAP } from "../../../src/shared/events"
import type { AgentAdapter } from "./AgentAdapter"

/**
 * opencode 插件的官方命名约定：导出插件函数，opencode 启动时从插件目录加载。
 * 本项目用固定文件名 tomo-opencode-plugin.cjs，内容自包含、零外部依赖。
 *
 * 与 Claude/Codex 的 hook 载体不同，opencode 只有「全量 event hook」这一个入口：
 * 插件把 opencode 的原生事件名按烘焙进源码的映射表翻译成抽象名，查不到的**不投递**——
 * 过滤做在投递侧，与转发器同一套规则（契约 §四）。Runtime 只做「是不是抽象名」的形状校验。
 *
 * 注意：opencode 在启动时加载插件——tomo 写插件后需重启 opencode 才生效（排障卡有提示）。
 */

/** 生成插件源码；runtimePath 为 tomo runtime.json 的绝对路径，安装时烘焙 */
export function buildOpencodePluginSource(runtimePath: string): string {
  return `// tomo opencode 插件：转发 opencode 生命周期事件到 tomo 本地服务。由 tomo 安装器生成，勿手改。
// fire-and-forget：投递失败直接丢弃，不 spool 不补发（过期的陪伴语音没有意义）。
const fs = require("fs")

const AGENT = "opencode"
const RUNTIME_PATH = ${JSON.stringify(runtimePath)}
// opencode 原生事件名 → 抽象事件名（tomo 事件目录契约）。查不到 = 该事件不接入，直接丢弃。
const MAP = ${JSON.stringify(HOOK_EVENT_MAP.opencode)}

export const TomoOpencodePlugin = async ({ directory }) => {
  let cachedRt = null
  const readRuntime = () => {
    try {
      cachedRt = JSON.parse(fs.readFileSync(RUNTIME_PATH, "utf8"))
    } catch {
      cachedRt = null
    }
    return cachedRt
  }
  return {
    event: async ({ event }) => {
      const name = typeof event?.type === "string" ? event.type : null
      const mapped = name && MAP[name]
      if (!mapped) return
      // 进程内缓存 runtime.json；未运行或连接失败时才重读，避免每次事件同步读盘
      const rt = cachedRt || readRuntime()
      if (!rt) return
      const envelope = JSON.stringify({
        agent: AGENT,
        event: mapped,
        cwd: typeof directory === "string" ? directory : null,
        at: new Date().toISOString(),
        raw: event,
      })
      fetch("http://127.0.0.1:" + rt.port + "/event", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Tomo-Token": rt.token,
        },
        body: envelope,
        signal: AbortSignal.timeout(1000),
      }).catch(() => {
        // 端口可能已随 tomo 重启变更：清缓存待下一条事件重读
        cachedRt = null
      })
    },
  }
}
`
}

/** opencode 适配器：把 tomo 插件写入/移出 ~/.config/opencode/plugins/ */
export class OpencodeAdapter implements AgentAdapter {
  readonly id = "opencode" as const
  private userDataDir: string

  constructor(userDataDir: string) {
    this.userDataDir = userDataDir
  }

  get configDir() {
    return path.join(os.homedir(), ".config", "opencode")
  }

  private get pluginDir() {
    return path.join(this.configDir, "plugins")
  }

  get pluginPath() {
    return path.join(this.pluginDir, "tomo-opencode-plugin.cjs")
  }

  /** opencode 的 hook 载体是插件文件而非配置文件，「打开配置目录」选中插件 */
  get configFile() {
    return this.pluginPath
  }

  get skillDir() {
    return path.join(this.configDir, "skills")
  }

  install(): void {
    fs.mkdirSync(this.pluginDir, { recursive: true })
    fs.writeFileSync(
      this.pluginPath,
      buildOpencodePluginSource(path.join(this.userDataDir, "runtime.json")),
    )
  }

  uninstall(): void {
    try {
      fs.rmSync(this.pluginPath, { force: true })
    } catch (e) {
      // 插件删除失败不阻断卸载，但必须可见
      console.warn(`[tomo] 删除 opencode 插件失败：${this.pluginPath}`, e)
    }
  }
}