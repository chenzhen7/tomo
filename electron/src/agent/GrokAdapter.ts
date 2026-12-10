import os from "node:os"
import path from "node:path"

import type { AgentId } from "../../../src/shared/types"
import { JsonHooksAdapter, type HookEntry } from "./JsonHooksAdapter"

/**
 * Grok Build CLI：用户级 hooks 目录里每个 *.json 都是独立的 hook 配置，
 * 因此 tomo 只写自己的 tomo.json，避免与用户文件混在一起。
 *
 * Grok 还会读取 ~/.claude/settings.json 与 ~/.cursor/hooks.json；如果那些文件里
 * 已有 tomo 的 hook，Grok 也会执行它们。转发器用 GROK_HOOK_EVENT 守卫把这些
 * 执行拦住，防止事件被归到错误的 Agent 上（见 forwarder.ts）。
 */
export class GrokAdapter extends JsonHooksAdapter {
  constructor(userDataDir: string) {
    super("grok" satisfies AgentId, userDataDir, {
      settingsPath: path.join(os.homedir(), ".grok", "hooks", "tomo.json"),
      // tsconfig 会把它推成 ~/.grok/hooks；skillDir 必须落在 ~/.grok/skills
      configDir: path.join(os.homedir(), ".grok"),
      marker: "tomo-forwarder",
    })
  }

  /** Grok 的 timeout 单位是秒（默认 5） */
  protected handlerFor(native: string): HookEntry {
    return { type: "command", command: this.commandFor(native), timeout: 2 }
  }
}
