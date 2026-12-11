import { describe, expect, it, vi } from "vitest"

import type { UpdateView } from "../../../src/shared/types"
import { MacUpdateService } from "./MacUpdateService"

const MANIFEST_URL = "https://updates.example.com/mac-latest.json"

const manifest = (version = "0.2.0") => ({
  version,
  downloadUrl: {
    website: "https://tomo.vocallabs.cn",
    github: "https://github.com/chenzhen7/tomo/releases/tag/v0.2.0",
  },
})

const fetchOk = (json: unknown): typeof fetch =>
  vi.fn(async () => ({
    ok: true,
    status: 200,
    json: async () => json,
  })) as unknown as typeof fetch

const fetchHttpError = (status: number): typeof fetch =>
  vi.fn(async () => ({ ok: false, status })) as unknown as typeof fetch

const fetchThrow = (err: unknown): typeof fetch =>
  vi.fn(async () => {
    throw err
  }) as unknown as typeof fetch

function setup(
  options: {
    forced?: boolean
    fetchImpl?: typeof fetch
  } = {}
) {
  const emitted: UpdateView[] = []
  const openUrl = vi.fn(async () => {})
  const prompt = vi.fn(async () => 0)
  const quit = vi.fn()
  const service = new MacUpdateService(
    "0.1.4",
    MANIFEST_URL,
    options.forced ?? false,
    {
      emit: (view) => emitted.push(view),
      openUrl,
      prompt,
      quit,
    },
    { fetchImpl: options.fetchImpl ?? fetchOk(manifest()) }
  )
  return { service, emitted, openUrl, prompt, quit }
}

describe("MacUpdateService", () => {
  it("视图标记为手动安装模式", () => {
    const { service } = setup()
    expect(service.view()).toMatchObject({
      currentVersion: "0.1.4",
      supported: true,
      forced: false,
      installMode: "manual",
    })
  })

  it("清单版本更新：idle → checking → available", async () => {
    const { service, emitted } = setup()
    const view = await service.check()

    expect(view.status).toEqual({ state: "available", version: "0.2.0" })
    expect(emitted.map((v) => v.status.state)).toEqual([
      "checking",
      "available",
    ])
  })

  it("清单版本相同或更旧：回 idle", async () => {
    for (const version of ["0.1.4", "0.1.3"]) {
      const { service } = setup({ fetchImpl: fetchOk(manifest(version)) })
      expect((await service.check()).status).toEqual({ state: "idle" })
    }
  })

  it("检查失败：落 error 并抛错", async () => {
    const { service } = setup({
      fetchImpl: fetchThrow(new Error("network down")),
    })
    await expect(service.check()).rejects.toThrow("network down")
    expect(service.view().status).toEqual({
      state: "error",
      message: "network down",
    })
  })

  it("HTTP 错误按检查失败处理", async () => {
    const { service } = setup({ fetchImpl: fetchHttpError(500) })
    await expect(service.check()).rejects.toThrow("HTTP 500")
  })

  it("清单格式非法按检查失败处理", async () => {
    const { service } = setup({ fetchImpl: fetchOk({ version: "beta" }) })
    await expect(service.check()).rejects.toThrow()
  })

  it("下载：默认打开官网，选择 GitHub 时打开 GitHub，然后回 idle", async () => {
    const site = setup()
    await site.service.check()
    await site.service.download()
    expect(site.openUrl).toHaveBeenCalledWith("https://tomo.vocallabs.cn")
    expect(site.service.view().status).toEqual({ state: "idle" })

    const github = setup()
    await github.service.check()
    await github.service.download("github")
    expect(github.openUrl).toHaveBeenCalledWith(
      "https://github.com/chenzhen7/tomo/releases/tag/v0.2.0"
    )
    expect(github.service.view().status).toEqual({ state: "idle" })
  })

  it("未发现更新时下载为空操作", async () => {
    const { service, openUrl } = setup()
    await service.download()
    expect(openUrl).not.toHaveBeenCalled()
  })

  it("打开浏览器失败：落 error 并抛错", async () => {
    const { service, openUrl } = setup()
    await service.check()
    openUrl.mockRejectedValueOnce(new Error("no browser"))
    await expect(service.download()).rejects.toThrow("no browser")
    expect(service.view().status).toEqual({
      state: "error",
      message: "no browser",
    })
  })

  it("启动检查失败只记日志（非强制不打扰用户）", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {})
    const { service, prompt } = setup({
      fetchImpl: fetchThrow(new Error("network down")),
    })
    await service.start()
    expect(prompt).not.toHaveBeenCalled()
    expect(error).toHaveBeenCalledOnce()
    error.mockRestore()
  })

  it("强制模式发现新版本：打开下载页 → 原生弹窗 → 退出", async () => {
    const { service, openUrl, prompt, quit } = setup({ forced: true })
    await service.start()

    expect(openUrl).toHaveBeenCalledOnce()
    expect(prompt).toHaveBeenCalledOnce()
    expect(prompt).toHaveBeenCalledWith({
      title: "更新已就绪",
      message: expect.stringContaining("v0.2.0"),
      buttons: ["退出应用"],
    })
    expect(quit).toHaveBeenCalledOnce()
  })

  it("强制模式但没有可用包：提示后退出", async () => {
    const { service, prompt, quit } = setup({
      forced: true,
      fetchImpl: fetchOk(manifest("0.1.4")),
    })
    await service.start()

    expect(prompt).toHaveBeenCalledWith({
      title: "更新失败",
      message: "未找到可用的安装包，请联系开发者。",
      buttons: ["退出应用"],
    })
    expect(quit).toHaveBeenCalledOnce()
  })

  it("强制模式检查失败：用户选择退出", async () => {
    const { service, prompt, quit } = setup({
      forced: true,
      fetchImpl: fetchThrow(new Error("network down")),
    })
    prompt.mockResolvedValueOnce(1)
    await service.start()

    expect(prompt).toHaveBeenCalledWith({
      title: "更新失败",
      message: "检查更新失败：network down",
      buttons: ["重试", "退出应用"],
    })
    expect(quit).toHaveBeenCalledOnce()
  })
})
