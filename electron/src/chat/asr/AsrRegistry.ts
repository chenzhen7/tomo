/** ASR 适配器注册表：按默认供应商的配置分派，与 TtsRegistry 同一形状。 */

import type {
  AsrVendorId,
  ResolvedAsrConfig,
} from "../../../../src/shared/call"
import { DashscopeAsr } from "./dashscope"
import type { AsrAdapter, AsrSessionCallbacks, AsrUtterance } from "./types"
import { VolcengineAsr } from "./volcengine"

export class AsrRegistry {
  private readonly adapters: Record<AsrVendorId, AsrAdapter>

  constructor() {
    this.adapters = {
      volcengine: new VolcengineAsr(),
      dashscope: new DashscopeAsr(),
    }
  }

  start(
    config: ResolvedAsrConfig,
    callbacks: AsrSessionCallbacks,
  ): AsrUtterance {
    return this.adapters[config.vendor].start(config, callbacks)
  }
}
