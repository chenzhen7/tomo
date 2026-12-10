import fs from "node:fs"
import os from "node:os"
import path from "node:path"

import type { AgentAdapter, HookInstallResult } from "./AgentAdapter"
import {
  assertPluginDirOwned,
  buildPiExtensionSource,
  removeTomoDir,
  writeTomoMarker,
} from "./plugin-source"

/**
 * Pi：进程内扩展，自动发现 `~/.pi/agent/extensions/<name>/index.js`（一层目录）。
 * tomo 写自己的 tomo/ 目录，卸载整目录删除；目录名冲突时抛错，不覆盖别人的扩展。
 *
 * 扩展与 Pi 同进程，安装/更新后需要重启 Pi 或执行 `/reload` 才生效（排障卡有提示）。
 * skillDir 用官方 Agent Skills 用户级路径 `~/.agents/skills`（不是 ~/.pi 下的私有目录）。
 */
export class PiAdapter implements AgentAdapter {
  readonly id = "pi" as const
  private userDataDir: string

  constructor(userDataDir: string) {
    this.userDataDir = userDataDir
  }

  get configDir() {
    return path.join(os.homedir(), ".pi", "agent")
  }

  private get extensionDir() {
    return path.join(this.configDir, "extensions", "tomo")
  }

  get configFile() {
    return path.join(this.extensionDir, "index.js")
  }

  get skillDir() {
    return path.join(os.homedir(), ".agents", "skills")
  }

  install(): HookInstallResult {
    if (!fs.existsSync(this.configDir)) {
      return { warnings: [`未检测到 Pi（${this.configDir} 不存在），跳过扩展安装`] }
    }
    assertPluginDirOwned(this.extensionDir, this.id, "Pi 扩展")
    fs.mkdirSync(this.extensionDir, { recursive: true })
    // 先落归属标记：后续写文件失败时目录仍能被下一次 install 认领
    writeTomoMarker(this.extensionDir, this.id)
    fs.writeFileSync(
      this.configFile,
      buildPiExtensionSource(path.join(this.userDataDir, "runtime.json")),
    )
    return {}
  }

  uninstall(): void {
    removeTomoDir(this.extensionDir, this.id, "Pi 扩展")
  }
}
