import os from "node:os"
import path from "node:path"

import type { AgentId } from "../../../src/shared/types"
import { JsonHooksAdapter, type HookEntry } from "./JsonHooksAdapter"

/**
 * TRAE CN：本地 command hook 写在 ~/.trae-cn/hooks.json（`version: 1`，缺省即 1）。
 * 企业 Hook 只支持 HTTP、旗舰版限定，与本适配器无关。
 *
 * TRAE 还会读取并合并 ~/.claude/settings.json 的 hooks；当它执行那些其它 Agent 的
 * tomo hook 时，转发器用 TRAE_PROJECT_DIR 守卫把它们拦住（见 forwarder.ts），
 * 避免事件被算到 claude-code 名下、并与 TRAE 自己的投递重复。
 * Windows 上 command 由 PowerShell 执行。
 */
export class TraeAdapter extends JsonHooksAdapter {
  constructor(userDataDir: string) {
    super("trae" satisfies AgentId, userDataDir, {
      settingsPath: path.join(os.homedir(), ".trae-cn", "hooks.json"),
      marker: "tomo-forwarder",
    })
  }

  /** timeout 单位秒（默认 30）；事件名显式走 argv[3]，不依赖载荷字段名 */
  protected handlerFor(native: string): HookEntry {
    return { type: "command", command: this.commandFor(native), timeout: 2 }
  }
}
