import { describe, expect, it, vi } from "vitest"

import {
  ChangelogService,
  changelogUrlForUpdateSource,
} from "./ChangelogService"

const UPDATE_SOURCE = "https://cdn.example.com/updates"
const URL_FROM_MAIN = `${UPDATE_SOURCE}/changelog.json`
const releases = [
  {
    version: "1.0.0",
    date: "2024-02-29",
    changes: [{ kind: "fix", text: "测试条目" }],
  },
]

describe("ChangelogService", () => {
  it.each(["", "/", "///"])("拼接更新源 URL（尾部 %j）", (suffix) => {
    expect(changelogUrlForUpdateSource(UPDATE_SOURCE + suffix)).toBe(
      URL_FROM_MAIN
    )
  })

  it("以主进程传入的完整 URL 获取日志，每次读取都重新发出请求", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () =>
      Response.json({ releases })
    )
    const service = new ChangelogService(URL_FROM_MAIN, { fetchImpl })

    await expect(service.get()).resolves.toEqual(releases)
    await expect(service.get()).resolves.toEqual(releases)
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    expect(fetchImpl).toHaveBeenCalledWith(URL_FROM_MAIN, {
      cache: "no-store",
      signal: expect.any(AbortSignal),
    })
  })

  it("报告 HTTP 失败", async () => {
    const fetchImpl: typeof fetch = async () =>
      new Response("not found", { status: 404 })
    await expect(
      new ChangelogService(URL_FROM_MAIN, { fetchImpl }).get()
    ).rejects.toThrow("HTTP 404")
  })

  it("报告非法 JSON", async () => {
    const fetchImpl: typeof fetch = async () => new Response("{")
    await expect(
      new ChangelogService(URL_FROM_MAIN, { fetchImpl }).get()
    ).rejects.toThrow(SyntaxError)
  })

  it("报告不符合契约的 JSON", async () => {
    const fetchImpl: typeof fetch = async () =>
      Response.json({ releases: [null] })
    await expect(
      new ChangelogService(URL_FROM_MAIN, { fetchImpl }).get()
    ).rejects.toThrow("releases[0] 必须是对象")
  })

  it("使用 5 秒超时并向调用方传递中止错误", async () => {
    const controller = new AbortController()
    const timeout = vi
      .spyOn(AbortSignal, "timeout")
      .mockReturnValue(controller.signal)
    const fetchImpl: typeof fetch = (_url, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener(
          "abort",
          () => reject(init.signal?.reason),
          { once: true }
        )
      })
    try {
      const request = new ChangelogService(URL_FROM_MAIN, { fetchImpl }).get()
      const reason = new DOMException("请求超时", "TimeoutError")
      controller.abort(reason)
      await expect(request).rejects.toBe(reason)
      expect(timeout).toHaveBeenCalledWith(5000)
    } finally {
      timeout.mockRestore()
    }
  })
})
