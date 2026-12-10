import os from "node:os"
import path from "node:path"

import { JsonHooksAdapter } from "./JsonHooksAdapter"

/** Claude Code 适配器：把 tomo 转发 hook 写入/移出 ~/.claude/settings.json */
export class ClaudeCodeAdapter extends JsonHooksAdapter {
  constructor(userDataDir: string) {
    super("claude-code", userDataDir, {
      settingsPath: path.join(os.homedir(), ".claude", "settings.json"),
      marker: "tomo-forwarder",
    })
  }
}