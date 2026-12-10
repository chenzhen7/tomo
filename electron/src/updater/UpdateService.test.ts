import { describe, expect, it, vi } from "vitest"

import type { UpdateView } from "../../../src/shared/types"
import { UpdateService, type UpdaterLike } from "./UpdateService"

/** 最小 fake：事件同步触发，行为由 checkBehavior / downloadBehavior 控制 */
class FakeUpdater implements UpdaterLike {
  autoDownload = true
  autoInstallOnAppQuit = false
  checkBehavior: "available" | "none" | "fail" = "none"
  downloadBehavior: "ok" | "fail" = "ok"
  checkForUpdates = vi.fn(async () => {
    if (this.checkBehavior === "fail") throw new Error("check failed")
    if (this.checkBehavior === "available") {
      this.fire("update-available", { version: "0.2.0" })
    } else {
      this.fire("update-not-available", { version: "0.1.4" })
    }
  })
  downloadUpdate = vi.fn(async () => {
    if (this.downloadBehavior === "fail") throw new Error("download failed")
    this.fire("download-progress", { percent: 50 })
    this.fire("update-downloaded", { version: "0.2.0" })
  })
  quitAndInstall = vi.fn()

  private listeners = new Map<string, ((...args: unknown[]) => void)[]>()
  on(event: string, listener: (...args: never[]) => void): void {
    const arr = this.listeners.get(event) ?? []
    arr.push(listener as (...args: unknown[]) => void)
    this.listeners.set(event, arr)
  }
  fire(event: string, ...args: unknown[]): void {
    for (const l of this.listeners.get(event) ?? []) l(...args)
  }
}

function setup(forced = false) {
  const updater = new FakeUpdater()
  const emitted: UpdateView[] = []
  const prompt = vi.fn(async () => 0)
  const quit = vi.fn()
  const service = new UpdateService(updater, "0.1.4", forced, {
    emit: (v) => emitted.push(v),
    prompt,
    quit,
  })
  return { updater, emitted, prompt, quit, service }
}

/** 等微任务队列清空（forced 流程里 void 掉的异步链） */
const flush = () => new Promise((r) => setTimeout(r, 0))

describe("UpdateService", () => {
  it("构造时配置 autoUpdater：关自动下载、退出时兜底安装", () => {
    const { updater } = setup()
    expect(updater.autoDownload).toBe(false)
    expect(updater.autoInstallOnAppQuit).toBe(true)
  })

  it("检查发现新版本：idle → checking → available", async () => {
    const { service, updater } = setup()
    updater.checkBehavior = "available"

    const view = await service.check()

    expect(view.status).toEqual({ state: "available", version: "0.2.0" })
    expect(view.currentVersion).toBe("0.1.4")
    expect(view.forced).toBe(false)
  })

  it("检查无更新：回 idle", async () => {
    const { service } = setup()
    const view = await service.check()
    expect(view.status).toEqual({ state: "idle" })
  })

  it("检查失败：状态落 error 并抛错；error 状态允许重试", async () => {
    const { service, updater } = setup()
    updater.checkBehavior = "fail"

    await expect(service.check()).rejects.toThrow("check failed")
    expect(service.view().status.state).toBe("error")

    updater.checkBehavior = "none"
    const view = await service.check()
    expect(view.status.state).toBe("idle")
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(2)
  })

  it("available 状态下重复检查幂等（不再请求）", async () => {
    const { service, updater } = setup()
    updater.checkBehavior = "available"
    await service.check()

    const view = await service.check()

    expect(view.status.state).toBe("available")
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(1)
  })

  it("完整流程：available → downloading → downloaded → quitAndInstall", async () => {
    const { service, updater } = setup()
    updater.checkBehavior = "available"
    await service.check()

    await service.download()
    expect(service.view().status).toEqual({ state: "downloaded", version: "0.2.0" })

    service.quitAndInstall()
    expect(updater.quitAndInstall).toHaveBeenCalledOnce()
  })

  it("download 守卫：非 available 状态为空操作", async () => {
    const { service, updater } = setup()
    await service.download()
    expect(updater.downloadUpdate).not.toHaveBeenCalled()
  })

  it("quitAndInstall 守卫：非 downloaded 状态不执行并告警", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const { service, updater } = setup()

    service.quitAndInstall()

    expect(updater.quitAndInstall).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledOnce()
    warn.mockRestore()
  })

  it("下载失败：状态落 error 并抛错", async () => {
    const { service, updater } = setup()
    updater.checkBehavior = "available"
    updater.downloadBehavior = "fail"
    await service.check()

    await expect(service.download()).rejects.toThrow("download failed")
    expect(service.view().status.state).toBe("error")
  })

  it("状态变化都推送给渲染进程", async () => {
    const { service, updater, emitted } = setup()
    updater.checkBehavior = "available"
    await service.check()
    await service.download()

    const states = emitted.map((v) => v.status.state)
    expect(states).toEqual(["checking", "available", "downloading", "downloading", "downloaded"])
  })

  // ---- 强制模式（闸门拦截）----

  it("强制模式：发现新版本后自动下载（跳过「是否下载」）", async () => {
    const { service, updater } = setup(true)
    updater.checkBehavior = "available"

    await service.check()
    await flush()

    expect(updater.downloadUpdate).toHaveBeenCalledOnce()
  })

  it("强制模式：下载完成后原生弹窗并重启安装", async () => {
    const { service, updater, prompt } = setup(true)
    updater.checkBehavior = "available"

    await service.check()
    await flush()

    expect(prompt).toHaveBeenCalledWith(
      expect.objectContaining({ buttons: ["重启更新"] }),
    )
    expect(updater.quitAndInstall).toHaveBeenCalledOnce()
  })

  it("强制模式：无可用更新包 → 弹窗后退出应用", async () => {
    const { service, prompt, quit } = setup(true)

    await service.check()
    await flush()

    expect(prompt).toHaveBeenCalledWith(
      expect.objectContaining({ title: "更新失败", buttons: ["退出应用"] }),
    )
    expect(quit).toHaveBeenCalledOnce()
  })

  it("start：非强制静默消化失败，强制模式弹窗（重试/退出）", async () => {
    // 非强制：失败不抛出
    const a = setup()
    a.updater.checkBehavior = "fail"
    await a.service.start()
    expect(a.prompt).not.toHaveBeenCalled()

    // 强制：弹窗选「退出应用」（prompt 返回 1）→ quit
    const b = setup(true)
    b.updater.checkBehavior = "fail"
    b.prompt.mockResolvedValue(1)
    await b.service.start()
    expect(b.quit).toHaveBeenCalledOnce()
  })
})
