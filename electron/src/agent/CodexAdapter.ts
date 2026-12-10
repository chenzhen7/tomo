import os from "node:os"
import path from "node:path"

import { JsonHooksAdapter } from "./JsonHooksAdapter"

/**
 * Codex 适配器：把 tomo 转发 hook 写入/移出 ~/.codex/hooks.json。
 * 注意：Codex 对非托管 command hook 强制「/hooks 手动信任」，且信任按 command 哈希记录。
 * 全部事件共用一个 command（node …\tomo-forwarder.cjs codex），故只需信任一次；
 * hook 集本身固定（见 events.ts 的 HOOK_EVENTS），不会因用户操作而增删，也就不会触发重新信任。
 */
export class CodexAdapter extends JsonHooksAdapter {
  constructor(userDataDir: string) {
    super("codex", userDataDir, {
      settingsPath: path.join(os.homedir(), ".codex", "hooks.json"),
      marker: "tomo-forwarder",
    })
  }
}