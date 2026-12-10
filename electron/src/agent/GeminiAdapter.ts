import os from "node:os"
import path from "node:path"

import type { AgentId } from "../../../src/shared/types"
import { JsonHooksAdapter, type HookEntry } from "./JsonHooksAdapter"

/**
 * Gemini CLI：hooks 写在 ~/.gemini/settings.json 的 hooks 键下，与其它设置共存，
 * 因此安装/卸载只剥自己的事件组，保留用户其余字段（JsonHooksAdapter 已保证）。
 */
export class GeminiAdapter extends JsonHooksAdapter {
  constructor(userDataDir: string) {
    super("gemini-cli" satisfies AgentId, userDataDir, {
      settingsPath: path.join(os.homedir(), ".gemini", "settings.json"),
      marker: "tomo-forwarder",
    })
  }

  /** Gemini 的 timeout 单位是毫秒（默认 60000），不能照抄 Cursor 的 2 秒 */
  protected handlerFor(native: string): HookEntry {
    return { type: "command", command: this.commandFor(native), timeout: 2000 }
  }
}
