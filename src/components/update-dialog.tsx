import { toast } from "sonner"

import {
  ChangelogEntries,
  ChangelogNotice,
  ChangelogSkeleton,
} from "@/components/changelog-list"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { backend, toastError } from "@/lib/backend"
import type { UpdateDownloadSource } from "@/lib/types"
import { dialogOpenFor, statusKey, useUpdateStore } from "@/lib/update-store"
import { useChangelog } from "@/lib/use-changelog"
import { changelogReleasesInRange } from "@/shared/changelog"

/**
 * 更新弹窗（App 根挂载）：发现新版本 → 问「是否下载」→ 进度条 → 问「是否重启」。
 * macOS（installMode=manual）：提供「官网下载 / GitHub 下载」两个来源，在浏览器打开后由用户手动安装。
 * 强制模式（闸门拦截）：不可关闭、无「以后再说」（错误重试走主进程原生弹窗）。
 * 开合是派生值（dialogOpenFor，不做 effect setState）：available/downloading/downloaded 弹出；
 * 「以后再说/稍后/关闭」记 dismissedKey，状态再变化自动失效重新弹出。
 * 普通模式下载途中可关掉弹窗（下载继续），进度仍可在设置页「软件更新」卡片看到。
 * 更新操作失败由 toast 提示，强制流程失败走原生弹窗。
 */
export function UpdateDialog() {
  const view = useUpdateStore((s) => s.view)
  const dismissedKey = useUpdateStore((s) => s.dismissedKey)

  if (!view) return null
  const status = view.status
  const forced = view.forced
  /** macOS 走浏览器下载 + 手动安装：按钮与文案不同，下载后不会进入 downloading/downloaded */
  const manual = view.installMode === "manual"
  const open = dialogOpenFor(view, dismissedKey)
  const close = () => useUpdateStore.getState().dismiss(statusKey(status))
  const openDownload = (source?: UpdateDownloadSource) =>
    void backend()
      .downloadUpdate(source)
      .then(() => {
        if (manual) toast.success("已在浏览器打开下载页，请手动安装")
      })
      .catch(toastError(manual ? "打开下载页" : "下载更新"))

  return (
    <Dialog
      open={open}
      onOpenChange={forced ? undefined : (v) => !v && close()}
    >
      <DialogContent showCloseButton={!forced}>
        {status.state === "available" && (
          <>
            <DialogHeader>
              <DialogTitle>发现新版本</DialogTitle>
              <DialogDescription>
                新版本 v{status.version}（当前 v{view.currentVersion}）
                {forced
                  ? "。当前版本已停止支持，必须更新后才能继续使用。"
                  : manual
                    ? "。请选择下载来源，下载后手动安装。"
                    : "，是否下载？"}
              </DialogDescription>
            </DialogHeader>
            <UpdateChangelog
              currentVersion={view.currentVersion}
              targetVersion={status.version}
            />
            <DialogFooter>
              {!forced && (
                <Button variant="outline" onClick={close}>
                  以后再说
                </Button>
              )}
              {manual ? (
                <>
                  <Button
                    variant="outline"
                    onClick={() => openDownload("github")}
                  >
                    GitHub 下载
                  </Button>
                  <Button onClick={() => openDownload("website")}>
                    官网下载
                  </Button>
                </>
              ) : (
                <Button onClick={() => openDownload()}>下载</Button>
              )}
            </DialogFooter>
          </>
        )}
        {status.state === "downloading" && (
          <>
            <DialogHeader>
              <DialogTitle>正在下载更新</DialogTitle>
              <DialogDescription>{status.percent}%</DialogDescription>
            </DialogHeader>
            <div className="h-2 w-full overflow-hidden rounded-full bg-secondary">
              <div
                className="h-full bg-primary transition-all"
                style={{ width: `${status.percent}%` }}
              />
            </div>
          </>
        )}
        {status.state === "downloaded" && (
          <>
            <DialogHeader>
              <DialogTitle>更新已就绪</DialogTitle>
              <DialogDescription>
                新版本 v{status.version} 已下载完成，重启后生效。
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              {!forced && (
                <Button variant="outline" onClick={close}>
                  稍后
                </Button>
              )}
              <Button
                onClick={() =>
                  void backend().quitAndInstallUpdate().catch(toastError("重启安装更新"))
                }
              >
                立即重启
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}

function UpdateChangelog({
  currentVersion,
  targetVersion,
}: {
  currentVersion: string
  targetVersion: string
}) {
  const { state, reload } = useChangelog()

  if (state.status === "loading") return <ChangelogSkeleton />
  if (state.status === "error") {
    return (
      <ChangelogNotice
        message={`更新内容加载失败：${state.message}`}
        reload={reload}
      />
    )
  }
  if (state.status === "unsupported") {
    return (
      <ChangelogNotice
        message="此构建未配置更新源，无法加载更新内容"
        reload={reload}
      />
    )
  }

  const releases = changelogReleasesInRange(state.releases, currentVersion, targetVersion)
  if (releases.length === 0) {
    return <ChangelogNotice message="该版本暂无更新说明" reload={reload} />
  }

  return (
    <div className="-mr-1.5 flex max-h-[280px] flex-col gap-4 overflow-y-auto overscroll-contain pr-1.5 [scrollbar-color:var(--border)_transparent] [scrollbar-width:thin]">
      {releases[0].version !== targetVersion && (
        <ChangelogNotice
          message={`v${targetVersion} 暂无更新说明`}
          reload={reload}
        />
      )}
      {releases.map((release, index) => (
        <div key={release.version} className={index > 0 ? "border-t pt-4" : undefined}>
          <div className="mb-2.5 flex items-baseline gap-2">
            <span className="text-[13px] font-semibold tracking-[-0.01em] tabular-nums">
              v{release.version}
            </span>
            <time
              dateTime={release.date}
              className="text-xs text-muted-foreground tabular-nums"
            >
              {release.date}
            </time>
          </div>
          <ChangelogEntries changes={release.changes} />
        </div>
      ))}
    </div>
  )
}
