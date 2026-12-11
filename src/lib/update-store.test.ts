import { describe, expect, it } from "vitest"

import { dialogOpenFor, statusKey } from "./update-store"
import type { UpdateStatus, UpdateView } from "./types"

const view = (status: UpdateStatus, forced = false): UpdateView => ({
  currentVersion: "0.1.5",
  supported: true,
  forced,
  installMode: "auto",
  status,
})

const available = view({ state: "available", version: "0.2.0" })
const downloading = view({ state: "downloading", percent: 42 })
const downloaded = view({ state: "downloaded", version: "0.2.0" })

describe("statusKey", () => {
  it("带版本的状态含版本号，不带的用状态名", () => {
    expect(statusKey(available.status)).toBe("available:0.2.0")
    expect(statusKey(downloading.status)).toBe("downloading")
    expect(statusKey({ state: "idle" })).toBe("idle")
  })
})

describe("dialogOpenFor", () => {
  it("available / downloading / downloaded 弹出", () => {
    expect(dialogOpenFor(available, null)).toBe(true)
    expect(dialogOpenFor(downloading, null)).toBe(true)
    expect(dialogOpenFor(downloaded, null)).toBe(true)
  })

  it("idle / checking / error 不弹出", () => {
    expect(dialogOpenFor(view({ state: "idle" }), null)).toBe(false)
    expect(dialogOpenFor(view({ state: "checking" }), null)).toBe(false)
    expect(dialogOpenFor(view({ state: "error", message: "x" }), null)).toBe(false)
  })

  it("dismissedKey 命中当前状态键则不弹出", () => {
    expect(dialogOpenFor(available, "available:0.2.0")).toBe(false)
    expect(dialogOpenFor(downloading, "downloading")).toBe(false)
    expect(dialogOpenFor(downloaded, "downloaded:0.2.0")).toBe(false)
  })

  it("下载途中关掉弹窗，下载完成时键变化重新唤出", () => {
    const dismissed = statusKey(downloading.status) // 用户在下载中点了关闭
    expect(dialogOpenFor(downloading, dismissed)).toBe(false)
    expect(dialogOpenFor(downloaded, dismissed)).toBe(true)
  })

  it("同一版本再次出现 available（手动检查重置 dismissed 后）仍弹出", () => {
    expect(dialogOpenFor(available, "downloaded:0.1.9")).toBe(true)
  })
})
