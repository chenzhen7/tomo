import { EventEmitter } from "node:events"

import type { HookEnvelope } from "../../../src/shared/types"

/**
 * 进程内事件总线。V0.1 只有一条链路（server → processor），
 * 用 typed EventEmitter 占位，V0.2 情绪/角色引擎也从这里订阅。
 */
export class EventBus {
  private emitter = new EventEmitter()

  emitHookEvent(env: HookEnvelope) {
    this.emitter.emit("hook", env)
  }

  onHookEvent(cb: (env: HookEnvelope) => void) {
    this.emitter.on("hook", cb)
  }
}
