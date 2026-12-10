import { isGateBlocked, parseManifest, type UpdateManifest } from "./version"

/** 清单请求超时：超时按失败处理（fail-open） */
const TIMEOUT_MS = 5000

export interface GateResult {
  blocked: boolean
  /** 读取成功时的 minVersion；失败（fail-open）为 null */
  minVersion: string | null
}

/**
 * 最低版本闸门：启动时读更新源上的 update-manifest.json（仅配置了更新源的构建才会创建），
 * 当前版本低于 minVersion → 拦截（强制更新）。
 * 任何读取/解析失败一律 fail-open 放行 + warn 日志：闸门不是安全边界，
 * CDN 故障不应锁死本地应用（真正的兜底是角色库等功能级报错提示升级）。
 */
export class GateService {
  private readonly currentVersion: string
  private readonly manifestUrl: string
  private readonly fetchImpl: typeof fetch

  constructor(
    currentVersion: string,
    manifestUrl: string,
    fetchImpl: typeof fetch = fetch,
  ) {
    this.currentVersion = currentVersion
    this.manifestUrl = manifestUrl
    this.fetchImpl = fetchImpl
  }

  async check(): Promise<GateResult> {
    let manifest: UpdateManifest
    try {
      const res = await this.fetchImpl(this.manifestUrl, {
        signal: AbortSignal.timeout(TIMEOUT_MS),
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      manifest = parseManifest(await res.json())
    } catch (err) {
      console.warn("[updater] 闸门清单读取失败，fail-open 放行：", err)
      return { blocked: false, minVersion: null }
    }
    return {
      blocked: isGateBlocked(this.currentVersion, manifest),
      minVersion: manifest.minVersion,
    }
  }
}
