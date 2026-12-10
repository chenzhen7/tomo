import { app } from "electron"

/** 登录自启参数：只起托盘与宠物，不弹管理窗口 */
export const HIDDEN_ARG = "--hidden"

/** 给定 argv 是否带登录自启标记（second-instance 事件里要用第二个进程的 argv 判断） */
export function hasHiddenArg(argv: readonly string[]): boolean {
  return argv.includes(HIDDEN_ARG)
}

/** 应用 ready 后检查本次启动是否需要隐藏窗口 */
export function isStartedHidden(): boolean {
  if (hasHiddenArg(process.argv)) return true
  // 登录项的 args 只在 Windows 生效，macOS 必须从系统读取这次启动的来源。
  return (
    process.platform === "darwin" && app.isPackaged && app.getLoginItemSettings().wasOpenedAtLogin
  )
}

/**
 * 写系统登录项。开发态（`!app.isPackaged`）不碰用户机器——
 * 开发用的可执行文件路径不稳定，写进去可能在下次登录时已失效。
 */
export function applyAutostart(enabled: boolean): void {
  if (!app.isPackaged) return
  app.setLoginItemSettings(
    process.platform === "win32"
      ? { openAtLogin: enabled, args: [HIDDEN_ARG] }
      : { openAtLogin: enabled },
  )
}
