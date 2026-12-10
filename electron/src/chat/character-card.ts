import fs from "node:fs"
import path from "node:path"

import { dialog, type BrowserWindow, type OpenDialogOptions } from "electron"

import type { SettingsRepository } from "../database/repository/SettingsRepository"
import { parseCharacterCard } from "./ccv3"

/**
 * 选一个 CCv2/V3 角色卡并解析成人格文本；用户取消返回 null。
 * 管理窗口与聊天窗口共用这一步：覆盖确认在渲染层做（它知道有没有未保存草稿）。
 */
export async function pickCharacterCard(
  settings: SettingsRepository,
  parent: BrowserWindow | null,
): Promise<string | null> {
  const last = settings.getLastDir("package")
  const options: OpenDialogOptions = {
    title: "导入角色卡",
    ...(last && fs.existsSync(last) ? { defaultPath: last } : {}),
    properties: ["openFile"],
    filters: [{ name: "Character Card V2/V3", extensions: ["json", "png"] }],
  }
  const picked = parent
    ? await dialog.showOpenDialog(parent, options)
    : await dialog.showOpenDialog(options)
  if (picked.canceled || picked.filePaths.length === 0) return null

  const file = picked.filePaths[0]
  settings.setLastDir("package", path.dirname(file))
  return parseCharacterCard(
    new Uint8Array(fs.readFileSync(file)),
    path.basename(file),
  )
}
