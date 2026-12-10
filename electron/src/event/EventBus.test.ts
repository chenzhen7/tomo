import { describe, expect, it, vi } from "vitest"

import type { HookEnvelope } from "../../../src/shared/types"
import { EventBus } from "./EventBus"

const envelope: HookEnvelope = {
  agent: "claude-code",
  event: "turn-complete",
  cwd: null,
  at: "2026-08-18T00:00:00.000Z",
}

describe("EventBus", () => {
  it("emit 的信封原样投递给订阅者", () => {
    const bus = new EventBus()
    const cb = vi.fn()
    bus.onHookEvent(cb)

    bus.emitHookEvent(envelope)

    expect(cb).toHaveBeenCalledTimes(1)
    expect(cb).toHaveBeenCalledWith(envelope)
  })

  it("多个订阅者都会收到同一事件", () => {
    const bus = new EventBus()
    const a = vi.fn()
    const b = vi.fn()
    bus.onHookEvent(a)
    bus.onHookEvent(b)

    bus.emitHookEvent(envelope)

    expect(a).toHaveBeenCalledWith(envelope)
    expect(b).toHaveBeenCalledWith(envelope)
  })

  it("未订阅时 emit 不抛错", () => {
    const bus = new EventBus()
    expect(() => bus.emitHookEvent(envelope)).not.toThrow()
  })
})
