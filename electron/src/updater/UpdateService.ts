import type { UpdateStatus, UpdateView } from "../../../src/shared/types"
import type { NativePrompt, UpdaterService } from "./UpdaterService"

/**
 * electron-updater 的 autoUpdater 最小切面（真实实现由 main.ts 注入；
 * 单元测试用 fake 注入，本模块因此不 import electron / electron-updater）。
 */
export interface UpdaterLike {
  autoDownload: boolean
  autoInstallOnAppQuit: boolean
  on(event: string, listener: (...args: never[]) => void): void
  checkForUpdates(): Promise<unknown>
  downloadUpdate(): Promise<unknown>
  quitAndInstall(): void
}

interface UpdateServiceHooks {
  /** 状态变化时推送渲染进程 */
  emit: (view: UpdateView) => void
  /** 强制模式的系统弹窗；退出应用 */
  prompt: NativePrompt
  quit: () => void
}

const errMsg = (err: unknown) =>
  err instanceof Error ? err.message : String(err)

/**
 * 更新状态机：idle → checking → available → downloading → downloaded，失败 → error。
 * autoDownload = false：下载前必须经用户确认（弹窗「是否下载」）；
 * autoInstallOnAppQuit = true：用户已同意下载但选择「稍后重启」时，自然退出兜底安装。
 *
 * 强制模式（闸门拦截）：发现新版本后跳过「是否下载」直接下载
 * （用户已在闸门弹窗同意更新），下载完成 / 失败均走原生弹窗。
 */
export class UpdateService implements UpdaterService {
  private status: UpdateStatus = { state: "idle" }
  private readonly updater: UpdaterLike
  private readonly currentVersion: string
  private forced: boolean
  private readonly hooks: UpdateServiceHooks

  constructor(
    updater: UpdaterLike,
    currentVersion: string,
    forced: boolean,
    hooks: UpdateServiceHooks,
  ) {
    this.updater = updater
    this.currentVersion = currentVersion
    this.forced = forced
    this.hooks = hooks
    updater.autoDownload = false
    updater.autoInstallOnAppQuit = true

    updater.on("update-available", (info) => {
      const version = (info as { version: string }).version
      this.setStatus({ state: "available", version })
      if (this.forced) {
        void this.download().catch((err) => this.onForcedFailure(err))
      }
    })
    updater.on("update-not-available", () => {
      this.setStatus({ state: "idle" })
      // 闸门要求更新却没有可用包：异常状态，只能退出（无法继续使用被拦截的版本）
      if (this.forced) {
        void this.hooks
          .prompt({
            title: "更新失败",
            message: "未找到可用的更新包，请联系开发者。",
            buttons: ["退出应用"],
          })
          .then(() => this.hooks.quit())
      }
    })
    updater.on("download-progress", (p) => {
      this.setStatus({
        state: "downloading",
        percent: Math.floor((p as { percent: number }).percent),
      })
    })
    updater.on("update-downloaded", (info) => {
      const version = (info as { version: string }).version
      this.setStatus({ state: "downloaded", version })
      if (this.forced) {
        void this.hooks
          .prompt({
            title: "更新已就绪",
            message: `新版本 v${version} 已下载完成，重启后生效。`,
            buttons: ["重启更新"],
          })
          .then(() => this.updater.quitAndInstall())
      }
    })
    updater.on("error", (err) => {
      console.error("[updater] 更新出错：", err)
      this.setStatus({ state: "error", message: errMsg(err) })
    })
  }

  setForced(forced: boolean): void {
    this.forced = forced
  }

  view(): UpdateView {
    return {
      currentVersion: this.currentVersion,
      supported: true,
      forced: this.forced,
      installMode: "auto",
      status: this.status,
    }
  }

  /**
   * 检查更新。available/downloading/downloaded 状态下幂等返回当前视图；
   * 检查失败：状态落 error 并抛错（手动检查由渲染进程 toast；启动检查由 start 兜底）。
   */
  async check(): Promise<UpdateView> {
    if (this.status.state !== "idle" && this.status.state !== "error") {
      return this.view()
    }
    this.setStatus({ state: "checking" })
    try {
      await this.updater.checkForUpdates()
    } catch (err) {
      this.setStatus({ state: "error", message: errMsg(err) })
      throw err
    }
    return this.view()
  }

  /** 下载更新：仅 available 状态有效；其余状态为空操作（防重复触发） */
  async download(): Promise<void> {
    if (this.status.state !== "available") return
    this.setStatus({ state: "downloading", percent: 0 })
    try {
      await this.updater.downloadUpdate()
    } catch (err) {
      // error 事件通常也会触发，这里兜底保证状态可见
      this.setStatus({ state: "error", message: errMsg(err) })
      throw err
    }
  }

  /** 重启安装：仅 downloaded 状态有效（非法状态直接守卫，不依赖异常） */
  quitAndInstall(): void {
    if (this.status.state !== "downloaded") {
      console.warn(
        `[updater] 非法调用 quitAndInstall：当前状态 ${this.status.state}`,
      )
      return
    }
    this.updater.quitAndInstall()
  }

  /** 启动时检查：非强制静默（失败仅记日志）；强制模式失败走原生弹窗（重试/退出） */
  async start(): Promise<void> {
    if (!this.forced) {
      try {
        await this.check()
      } catch (err) {
        console.error("[updater] 启动时自动检查更新失败：", err)
      }
      return
    }
    for (;;) {
      try {
        await this.check()
        return
      } catch (err) {
        const choice = await this.hooks.prompt({
          title: "更新失败",
          message: `检查更新失败：${errMsg(err)}`,
          buttons: ["重试", "退出应用"],
        })
        if (choice !== 0) {
          this.hooks.quit()
          return
        }
      }
    }
  }

  /** 强制模式下载失败：原生弹窗（重试/退出） */
  private async onForcedFailure(err: unknown): Promise<void> {
    const choice = await this.hooks.prompt({
      title: "更新失败",
      message: `下载更新失败：${errMsg(err)}`,
      buttons: ["重试", "退出应用"],
    })
    if (choice === 0) {
      // 状态已落 error，check() 允许从 error 重新发起
      void this.start()
    } else {
      this.hooks.quit()
    }
  }

  private setStatus(status: UpdateStatus): void {
    this.status = status
    this.hooks.emit(this.view())
  }
}
