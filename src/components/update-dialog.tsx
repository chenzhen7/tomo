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
import { dialogOpenFor, statusKey, useUpdateStore } from "@/lib/update-store"

/**
 * 更新弹窗（App 根挂载）：发现新版本 → 问「是否下载」→ 进度条 → 问「是否重启」。
 * 强制模式（闸门拦截）：不可关闭、无「以后再说」（错误重试走主进程原生弹窗）。
 * 开合是派生值（dialogOpenFor，不做 effect setState）：available/downloading/downloaded 弹出；
 * 「以后再说/稍后/关闭」记 dismissedKey，状态再变化自动失效重新弹出。
 * 普通模式下载途中可关掉弹窗（下载继续），进度仍可在设置页「软件更新」卡片看到。
 * 错误不入弹窗：手动操作失败由 toast 覆盖，强制流程失败走原生弹窗。
 */
export function UpdateDialog() {
  const view = useUpdateStore((s) => s.view)
  const dismissedKey = useUpdateStore((s) => s.dismissedKey)

  if (!view) return null
  const status = view.status
  const forced = view.forced
  const open = dialogOpenFor(view, dismissedKey)
  const close = () => useUpdateStore.getState().dismiss(statusKey(status))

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
                  : "，是否下载？"}
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              {!forced && (
                <Button variant="outline" onClick={close}>
                  以后再说
                </Button>
              )}
              <Button
                onClick={() =>
                  void backend()
                    .downloadUpdate()
                    .catch(toastError("下载更新"))
                }
              >
                下载
              </Button>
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
