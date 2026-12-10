/**
 * 语音识别（ASR）的业务校验与读写：通话把用户语音转写后仍走 ChatService，
 * 因此这条链路只需要「默认供应商 + 一份可用配置」，不做每角色配置。
 *
 * 设置页按 TTS 条目的方式管理：已配置的厂商才出现在列表里，添加/编辑/测试/删除；
 * 其中一家标记为通话默认。Key 与聊天/语音模型同一套安全例外：明文落 settings，
 * 视图只回 hasKey，IPC 永不回传。
 */

import {
  ASR_VENDOR_IDS,
  ASR_VENDOR_PRESETS,
  isAsrVendorId,
  type AsrSettingsView,
  type AsrTestResult,
  type AsrVendorId,
  type AsrVendorView,
  type ResolvedAsrConfig,
  type SaveAsrVendorInput,
} from "../../../../src/shared/call"
import type { SettingsRepository } from "../../database/repository/SettingsRepository"
import type { AsrRegistry } from "./AsrRegistry"
import type { AsrUtterance } from "./types"

const MAX_MODEL_LENGTH = 160
const MAX_LABEL_LENGTH = 60
/** 测试要有兜底：适配器自己的超时先到，这里防注册表/适配器卡死 */
const TEST_TIMEOUT_MS = 12_000
/** 100ms 16k/16bit/mono 静音；推满 1 秒走完一整轮 */
const TEST_SILENCE_CHUNK = Buffer.alloc(3_200)
const TEST_SILENCE_CHUNKS = 10

export class AsrSettingsService {
  private readonly settings: SettingsRepository
  private readonly registry: AsrRegistry

  constructor(settings: SettingsRepository, registry: AsrRegistry) {
    this.settings = settings
    this.registry = registry
  }

  /** 只列已配置的厂商（有保存的配置或有 Key），顺序固定为预设顺序 */
  view(): AsrSettingsView {
    const saved = this.settings.getAsrVendors()
    const vendors: AsrVendorView[] = []
    for (const vendor of ASR_VENDOR_IDS) {
      const config = saved.find((item) => item.vendor === vendor)
      const hasKey = this.settings.getAsrKey(vendor) !== null
      if (!config && !hasKey) continue
      const preset = ASR_VENDOR_PRESETS[vendor]
      const model = config?.model ?? preset.defaultModel
      const endpoint = config?.endpoint ?? preset.endpoint
      vendors.push({
        vendor,
        label:
          config?.label?.trim() || preset.label,
        model,
        endpoint,
        hasKey,
      })
    }
    return { vendors, defaultVendor: this.settings.getAsrDefaultVendor() }
  }

  /**
   * 保存一家厂商的展示名/模型/端点/Key。第一个拿到 Key 的厂商自动成为默认，
   * 清掉默认厂商的 Key 时默认一并清空（绝不在用户不知情时换一家厂商兜底）。
   * 编辑时 `previousVendor` 与原厂商不同 = 把这一条切换到另一家。
   */
  saveVendor(input: SaveAsrVendorInput): AsrSettingsView {
    const { vendor, label, model, endpoint } = normalizeVendorDraft(input)
    const vendors = this.settings.getAsrVendors()
    const original = input.previousVendor ?? vendor
    const switching = original !== vendor

    if (switching) {
      if (!vendors.some((item) => item.vendor === original)) {
        throw new Error("语音识别服务不存在")
      }
      if (vendors.some((item) => item.vendor === vendor)) {
        throw new Error("目标厂商已经配置，不能直接切换")
      }
      this.settings.setAsrVendors([
        ...vendors.filter((item) => item.vendor !== original),
        { vendor, label, model, endpoint },
      ])
      this.settings.setAsrKey(original, null)
      if (this.settings.getAsrDefaultVendor() === original) {
        this.settings.setAsrDefaultVendor(null)
      }
    } else {
      const index = vendors.findIndex((item) => item.vendor === vendor)
      const next = { vendor, label, model, endpoint }
      if (index >= 0) vendors[index] = next
      else vendors.push(next)
      this.settings.setAsrVendors(vendors)
    }

    if (input.apiKey !== undefined) {
      this.settings.setAsrKey(vendor, input.apiKey?.trim() || null)
    }

    const hasKey = this.settings.getAsrKey(vendor) !== null
    const defaultVendor = this.settings.getAsrDefaultVendor()
    if (!hasKey && defaultVendor === vendor) {
      this.settings.setAsrDefaultVendor(null)
    } else if (hasKey && defaultVendor === null) {
      this.settings.setAsrDefaultVendor(vendor)
    }
    return this.view()
  }

  /** 删除一家厂商的配置与 Key；它若是通话默认，默认一并清空 */
  deleteVendor(vendor: AsrVendorId): AsrSettingsView {
    if (!isAsrVendorId(vendor)) throw new Error("未知的语音识别厂商")
    const vendors = this.settings.getAsrVendors()
    const next = vendors.filter((item) => item.vendor !== vendor)
    const hadKey = this.settings.getAsrKey(vendor) !== null
    if (next.length === vendors.length && !hadKey) {
      throw new Error("语音识别服务不存在")
    }
    this.settings.setAsrVendors(next)
    this.settings.setAsrKey(vendor, null)
    if (this.settings.getAsrDefaultVendor() === vendor) {
      this.settings.setAsrDefaultVendor(null)
    }
    return this.view()
  }

  /** 切换默认供应商；null = 清空（通话前检查会拦住） */
  setDefaultVendor(vendor: AsrVendorId | null): AsrSettingsView {
    if (vendor !== null) {
      if (!isAsrVendorId(vendor)) throw new Error("未知的语音识别厂商")
      if (this.settings.getAsrKey(vendor) === null) {
        throw new Error("请先为这家厂商填写 API Key")
      }
    }
    this.settings.setAsrDefaultVendor(vendor)
    return this.view()
  }

  /**
   * 连接测试：用当前草稿（Key 省略时回退到已保存的 Key）跑一轮一秒静音的识别。
   * 能拿到最终结果就说明地址、鉴权和协议都通了；不落库。
   */
  async testVendor(input: SaveAsrVendorInput): Promise<AsrTestResult> {
    const draft = normalizeVendorDraft(input)
    const apiKey =
      input.apiKey === undefined
        ? this.settings.getAsrKey(draft.vendor)
        : input.apiKey?.trim() || null
    if (!apiKey) {
      return { ok: false, latencyMs: 0, message: "请先填写 API Key" }
    }
    return this.testConnection({ ...draft, apiKey })
  }

  /** 通话实际用的配置；未选择或缺 Key 返回 null（由通话前置检查给出原因） */
  resolveDefault(): ResolvedAsrConfig | null {
    const vendor = this.settings.getAsrDefaultVendor()
    if (vendor === null) return null
    const apiKey = this.settings.getAsrKey(vendor)
    if (apiKey === null) return null
    const preset = ASR_VENDOR_PRESETS[vendor]
    const config = this.settings
      .getAsrVendors()
      .find((item) => item.vendor === vendor)
    return {
      vendor,
      model: config?.model ?? preset.defaultModel,
      endpoint: config?.endpoint ?? preset.endpoint,
      apiKey,
    }
  }

  private testConnection(config: ResolvedAsrConfig): Promise<AsrTestResult> {
    return new Promise((resolve) => {
      const startedAt = Date.now()
      const elapsed = () => Date.now() - startedAt
      let utterance: AsrUtterance | null = null
      let timer: NodeJS.Timeout | null = null
      let settled = false

      const finish = (result: AsrTestResult) => {
        if (settled) return
        settled = true
        if (timer) clearTimeout(timer)
        if (!result.ok) utterance?.cancel()
        resolve(result)
      }

      timer = setTimeout(() => {
        finish({
          ok: false,
          latencyMs: elapsed(),
          message: "测试超时：服务没有返回识别结果",
        })
      }, TEST_TIMEOUT_MS)

      try {
        utterance = this.registry.start(config, {
          onPartial: () => {},
          onFinal: () => finish({ ok: true, latencyMs: elapsed() }),
          onError: (error) =>
            finish({ ok: false, latencyMs: elapsed(), message: error.message }),
        })
        for (let index = 0; index < TEST_SILENCE_CHUNKS; index += 1) {
          utterance.push(TEST_SILENCE_CHUNK)
        }
        utterance.finish()
      } catch (err) {
        finish({
          ok: false,
          latencyMs: elapsed(),
          message: err instanceof Error ? err.message : String(err),
        })
      }
    })
  }
}

function normalizeVendorDraft(input: SaveAsrVendorInput): {
  vendor: AsrVendorId
  label: string
  model: string
  endpoint: string
} {
  if (!isAsrVendorId(input.vendor)) throw new Error("未知的语音识别厂商")
  const preset = ASR_VENDOR_PRESETS[input.vendor]
  const model = input.model.trim()
  if (!model) throw new Error("请填写模型 ID")
  if (model.length > MAX_MODEL_LENGTH) {
    throw new Error(`模型 ID 不能超过 ${MAX_MODEL_LENGTH} 个字符`)
  }
  return {
    vendor: input.vendor,
    label: labelOf(input.label, preset.label),
    model,
    endpoint: normalizeEndpoint(input.endpoint ?? preset.endpoint),
  }
}

function labelOf(input: string | undefined, vendorLabel: string): string {
  const label = input?.trim() || vendorLabel
  if (label.length > MAX_LABEL_LENGTH) {
    throw new Error(`名称不能超过 ${MAX_LABEL_LENGTH} 个字符`)
  }
  return label
}

/** 只接受 ws/wss：识别是长连接，http(s) 端点填进来只会到运行时才炸 */
function normalizeEndpoint(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) throw new Error("请填写 WebSocket 端点")
  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    throw new Error("端点是非法地址")
  }
  if (url.protocol !== "ws:" && url.protocol !== "wss:") {
    throw new Error("端点必须是 ws:// 或 wss://")
  }
  return trimmed
}
