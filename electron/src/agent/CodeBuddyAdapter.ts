import os from "node:os"
import path from "node:path"

import type { AgentId } from "../../../src/shared/types"
import { JsonHooksAdapter, type HookEntry } from "./JsonHooksAdapter"

/**
 * CodeBuddy Code：hooks 与 Claude Code 同构，写在 ~/.codebuddy/settings.json。
 * WorkBuddy 复用同一套 hook 机制与同一配置文件，因此接入 CodeBuddy 即覆盖 WorkBuddy。
 *
 * 与 Claude Code 的两点差异：
 * - 不支持 `async`——hook 同步执行，因此把 timeout 压到 2 秒（HTTP 投递本身也有 2 秒上限）；
 * - 会话启动时给 hooks 拍快照，外部改文件不热加载：激活后需 `/hooks` 审核或重开会话。
 * Windows 上 command 由 Git Bash 执行（不是 cmd/PowerShell）。
 */
export class CodeBuddyAdapter extends JsonHooksAdapter {
  constructor(userDataDir: string) {
    super("codebuddy" satisfies AgentId, userDataDir, {
      settingsPath: path.join(os.homedir(), ".codebuddy", "settings.json"),
      marker: "tomo-forwarder",
    })
  }

  /** timeout 单位秒（默认 60）；事件名显式走 argv[3]，不依赖载荷字段名 */
  protected handlerFor(native: string): HookEntry {
    return { type: "command", command: this.commandFor(native), timeout: 2 }
  }
}
