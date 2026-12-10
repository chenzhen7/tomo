import { describe, expect, it } from "vitest"

import { toTtsError } from "./errors"

describe("toTtsError", () => {
  // 与聊天模型相同：net.fetch 失败给 net::ERR_*，不是 Node 的 "fetch failed"
  it("代理连不上归为 network", () => {
    expect(
      toTtsError(new Error("net::ERR_PROXY_CONNECTION_FAILED")).code,
    ).toBe("network")
  })

  it("Chromium 超时归为 timeout", () => {
    expect(toTtsError(new Error("net::ERR_TIMED_OUT")).code).toBe("timeout")
  })
})
