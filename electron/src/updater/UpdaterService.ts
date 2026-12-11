import type {
  UpdateDownloadSource,
  UpdateView,
} from "../../../src/shared/types"

/** 强制流程的原生弹窗（渲染进程可能尚未就绪，故走主进程系统对话框） */
export type NativePrompt = (opts: {
  title: string
  message: string
  buttons: string[]
}) => Promise<number>

/**
 * 更新服务的最小契约：main.ts 与 IPC 只依赖它。
 * Windows 由 UpdateService（electron-updater 自动下载安装）实现，
 * macOS 由 MacUpdateService（检查清单 + 浏览器下载手动安装）实现。
 */
export interface UpdaterService {
  view(): UpdateView
  check(): Promise<UpdateView>
  download(source?: UpdateDownloadSource): Promise<void>
  quitAndInstall(): void
  start(): Promise<void>
}
