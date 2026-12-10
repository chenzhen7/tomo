import fs from "node:fs"
import os from "node:os"
import path from "node:path"

import type { AgentId } from "../../../src/shared/types"
import type { HookInstallResult } from "./AgentAdapter"
import { JsonHooksAdapter, type HookEntry } from "./JsonHooksAdapter"

/**
 * Qoder：hooks 与 Claude Code 同构，用户级配置在 ~/.qoder/settings.json；
 * 国内版是 ~/.qoder-cn/settings.json，schema 相同。
 *
 * 配置目录按「存在哪个用哪个」探测，两个都不存在视为未安装：不替用户创建未装版本的
 * 目录（否则 CN 用户会看到凭空出现的 ~/.qoder，还会以为装错了版本）。
 */
export class QoderAdapter extends JsonHooksAdapter {
  constructor(userDataDir: string) {
    super("qoder" satisfies AgentId, userDataDir, {
      settingsPath: resolveSettingsPath(),
      marker: "tomo-forwarder",
    })
  }

  /** timeout 单位秒（默认 60）；事件名显式走 argv[3]，不依赖载荷字段名 */
  protected handlerFor(native: string): HookEntry {
    return { type: "command", command: this.commandFor(native), timeout: 2 }
  }

  install(): HookInstallResult {
    if (!fs.existsSync(this.configDir)) {
      return { warnings: [`未检测到 Qoder（${this.configDir} 不存在），跳过 hook 安装`] }
    }
    super.install()
    return {}
  }
}

/** 两个版本都装过时优先国际版（~/.qoder）；都不存在时返回国际版路径供 UI 展示 */
function resolveSettingsPath(): string {
  const home = os.homedir()
  const standard = path.join(home, ".qoder")
  if (fs.existsSync(standard)) return path.join(standard, "settings.json")
  const cn = path.join(home, ".qoder-cn")
  if (fs.existsSync(cn)) return path.join(cn, "settings.json")
  return path.join(standard, "settings.json")
}
