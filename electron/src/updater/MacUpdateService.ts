import type {
  UpdateDownloadSource,
  UpdateStatus,
  UpdateView,
} from "../../../src/shared/types"
import { compareVersions } from "../../../src/shared/version"
import type { NativePrompt, UpdaterService } from "./UpdaterService"
import { parseMacManifest, type MacUpdateManifest } from "./version"

/** 清单请求超时：超时按检查失败处理（启动静默、手动检查 toast） */
const TIMEOUT_MS = 5000

interface MacUpdateHooks {
  /** 状态变化时推送渲染进程 */
  emit: (view: UpdateView) => void
  /** 在系统浏览器打开 dmg 下载地址 */
  openUrl: (url: string) => Promise<void>
  /** 强制模式的系统弹窗；退出应用 */
  prompt: NativePrompt
  quit: () => void
}

interface MacUpdateDeps {
  fetchImpl?: typeof fetch
}

const errMsg = (err: unknown) =>
  err instanceof Error ? err.message : String(err)

/**
 * macOS 更新：ad-hoc 签名无法通过 Squirrel.Mac 做应用内安装，因此只检查
 * 更新源上的 mac-latest.json，发现新版本后由用户确认，在浏览器打开对应架构的 dmg，
 * 下载后手动拖入「应用程序」。
 *
 * 状态机与 Windows 共用 UpdateView，installMode = "manual"（渲染进程据此改文案与按钮）；
 * 不会进入 downloading / downloaded 状态。
 */
export class MacUpdateService implements UpdaterService {
  private status: UpdateStatus = { state: "idle" }
  private available: MacUpdateManifest | null = null
  private readonly currentVersion: string
  private readonly manifestUrl: string
  private forced: boolean
  private readonly hooks: MacUpdateHooks
  private readonly fetchImpl: typeof fetch

  constructor(
    currentVersion: string,
    manifestUrl: string,
    forced: boolean,
    hooks: MacUpdateHooks,
    deps: MacUpdateDeps = {}
  ) {
    this.currentVersion = currentVersion
    this.manifestUrl = manifestUrl
    this.forced = forced
    this.hooks = hooks
    this.fetchImpl = deps.fetchImpl ?? fetch
  }

  setForced(forced: boolean): void {
    this.forced = forced
  }

  view(): UpdateView {
    return {
      currentVersion: this.currentVersion,
      supported: true,
      forced: this.forced,
      installMode: "manual",
      status: this.status,
    }
  }

  /**
   * 检查更新：拉清单比对版本。
   * available/downloading/downloaded 状态下幂等返回当前视图；
   * 失败：状态落 error 并抛错（手动检查由渲染进程 toast，启动检查由 start 兜底）。
   */
  async check(): Promise<UpdateView> {
    if (this.status.state !== "idle" && this.status.state !== "error") {
      return this.view()
    }
    this.setStatus({ state: "checking" })
    try {
      const res = await this.fetchImpl(this.manifestUrl, {
        signal: AbortSignal.timeout(TIMEOUT_MS),
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const manifest = parseMacManifest(await res.json())
      if (compareVersions(this.currentVersion, manifest.version) < 0) {
        this.available = manifest
        this.setStatus({ state: "available", version: manifest.version })
      } else {
        this.available = null
        this.setStatus({ state: "idle" })
      }
    } catch (err) {
      this.available = null
      this.setStatus({ state: "error", message: errMsg(err) })
      throw err
    }
    return this.view()
  }

  /**
   * 「下载」即在浏览器打开用户选择的来源（官网 / GitHub）；完成后状态回 idle，弹窗随之关闭。
   * 仅 available 状态有效（其余状态为空操作，防重复触发）。
   */
  async download(source: UpdateDownloadSource = "website"): Promise<void> {
    if (this.status.state !== "available" || !this.available) return
    const url =
      source === "github"
        ? this.available.downloadUrl.github
        : this.available.downloadUrl.website
    try {
      await this.hooks.openUrl(url)
    } catch (err) {
      this.setStatus({ state: "error", message: errMsg(err) })
      throw err
    }
    this.available = null
    this.setStatus({ state: "idle" })
  }

  /** 手动安装模式没有应用内安装步骤；UI 不会展示该入口，这里只防误调用 */
  quitAndInstall(): void {
    console.warn("[updater] macOS 手动安装模式没有应用内安装步骤")
  }

  /** 启动时检查：非强制静默；强制模式失败/完成均走原生弹窗 */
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
      let view: UpdateView
      try {
        view = await this.check()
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
        continue
      }
      if (view.status.state === "available") {
        if (await this.openForcedDownload()) return
        continue
      }
      // 闸门要求更新却没有可用包：异常状态，只能退出
      await this.hooks.prompt({
        title: "更新失败",
        message: "未找到可用的安装包，请联系开发者。",
        buttons: ["退出应用"],
      })
      this.hooks.quit()
      return
    }
  }

  /** 强制模式：打开下载页后退出（安装完重新打开即进入新版本）；打开失败可重试 */
  private async openForcedDownload(): Promise<boolean> {
    const version = this.available?.version ?? ""
    try {
      await this.download("website")
    } catch (err) {
      const choice = await this.hooks.prompt({
        title: "更新失败",
        message: `打开下载页面失败：${errMsg(err)}`,
        buttons: ["重试", "退出应用"],
      })
      if (choice === 0) return false
      this.hooks.quit()
      return true
    }
    await this.hooks.prompt({
      title: "更新已就绪",
      message: `新版本 v${version} 的下载页面已在浏览器打开，请下载安装后重新打开 tomo。`,
      buttons: ["退出应用"],
    })
    this.hooks.quit()
    return true
  }

  private setStatus(status: UpdateStatus): void {
    this.status = status
    this.hooks.emit(this.view())
  }
}
