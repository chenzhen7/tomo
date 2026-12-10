import os from "node:os"
import path from "node:path"

import type { AgentId } from "../../../src/shared/types"
import type { HookInstallResult } from "./AgentAdapter"
import { JsonHooksAdapter, type HookEntry } from "./JsonHooksAdapter"

/**
 * Qwen Code：hooks 与 Claude Code 同构，写在 ~/.qwen/settings.json，
 * 与其它设置共存——安装/卸载只剥自己的事件组（JsonHooksAdapter 已保证）。
 *
 * timeout 单位是秒；不写 `async`——各家对未知字段的校验松紧不一，取交集最稳。
 * `disableAllHooks` 是用户的全局开关：tomo 不改它，只在安装后读一次并报告——
 * 开着它时 hook 一条都不会执行，静默的话用户只会看到「装了没反应」。
 */
export class QwenCodeAdapter extends JsonHooksAdapter {
  constructor(userDataDir: string) {
    super("qwen-code" satisfies AgentId, userDataDir, {
      settingsPath: path.join(os.homedir(), ".qwen", "settings.json"),
      marker: "tomo-forwarder",
    })
  }

  /** timeout 单位秒（默认 60）；事件名显式走 argv[3]，不依赖载荷字段名 */
  protected handlerFor(native: string): HookEntry {
    return { type: "command", command: this.commandFor(native), timeout: 2 }
  }

  install(): HookInstallResult {
    super.install()
    return this.readJson().disableAllHooks === true
      ? { warnings: ["Qwen Code 已开启 disableAllHooks，tomo 的 hook 不会执行"] }
      : {}
  }
}
