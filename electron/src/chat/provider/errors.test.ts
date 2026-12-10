import { describe, expect, it } from "vitest"

import { toProviderError } from "./errors"

describe("toProviderError", () => {
  // net.fetch 走 Chromium 网络栈，失败时给的是 net::ERR_* 而不是 Node 的 "fetch failed"
  it("代理连不上归为 network", () => {
    expect(
      toProviderError(new Error("net::ERR_PROXY_CONNECTION_FAILED")).code,
    ).toBe("network")
  })

  it("Chromium 超时归为 timeout", () => {
    expect(toProviderError(new Error("net::ERR_TIMED_OUT")).code).toBe("timeout")
  })

  it("错误文案里的 Key 仍然被抹掉", () => {
    const err = toProviderError(
      new Error("net::ERR_CONNECTION_REFUSED sk-secret"),
      undefined,
      "sk-secret",
    )
    expect(err.message).not.toContain("sk-secret")
    expect(err.message).toContain("[redacted]")
  })
})
