/**
 * 版本号工具：x.y.z 纯数字三段比较（发布流程只产生这种版本，见 scripts/release.mjs）。
 * 纯函数模块，不依赖 electron，供 GateService 与单元测试共用。
 */

/** 解析 x.y.z；非法返回 null */
export function parseVersion(v: unknown): [number, number, number] | null {
  if (typeof v !== "string") return null
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(v.trim())
  if (!m) return null
  return [Number(m[1]), Number(m[2]), Number(m[3])]
}

/** a<b → -1；a=b → 0；a>b → 1；任一版本号非法抛错 */
export function compareVersions(a: string, b: string): number {
  const pa = parseVersion(a)
  const pb = parseVersion(b)
  if (!pa || !pb) throw new Error(`非法版本号：${a} / ${b}`)
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] < pb[i] ? -1 : 1
  }
  return 0
}

/** 最低版本闸门清单（更新源 /updates/update-manifest.json） */
export interface UpdateManifest {
  minVersion: string
}

/** 解析闸门清单；格式非法抛错（GateService 捕获后 fail-open 放行） */
export function parseManifest(json: unknown): UpdateManifest {
  if (!json || typeof json !== "object") {
    throw new Error("闸门清单不是 JSON 对象")
  }
  const raw = (json as Record<string, unknown>).minVersion
  if (!parseVersion(raw)) {
    throw new Error(`闸门清单 minVersion 非法：${String(raw)}`)
  }
  return { minVersion: (raw as string).trim() }
}

/** 闸门判定：当前版本低于 minVersion → 拦截（强制更新） */
export function isGateBlocked(
  currentVersion: string,
  manifest: UpdateManifest,
): boolean {
  return compareVersions(currentVersion, manifest.minVersion) < 0
}

/** macOS 更新清单（更新源 /updates/mac-latest.json）：只用于提示，不参与自动安装 */
export interface MacUpdateManifest {
  version: string
  /** 两个下载页：官网与 GitHub Release（用户自行选择来源） */
  downloadUrl: { website: string; github: string }
}

/** 更新地址必须是 http(s) 绝对地址，避免把任意 scheme 交给系统打开 */
function parseHttpUrl(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`macOS 更新清单 ${field} 非法：${String(value)}`)
  }
  const url = value.trim()
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new Error(`macOS 更新清单 ${field} 不是合法 URL：${url}`)
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error(`macOS 更新清单 ${field} 必须使用 http(s)：${url}`)
  }
  return url
}

/** 解析 macOS 更新清单；格式非法抛错（检查方按失败处理） */
export function parseMacManifest(json: unknown): MacUpdateManifest {
  if (!json || typeof json !== "object") {
    throw new Error("macOS 更新清单不是 JSON 对象")
  }
  const obj = json as Record<string, unknown>
  if (!parseVersion(obj.version)) {
    throw new Error(`macOS 更新清单 version 非法：${String(obj.version)}`)
  }
  const urls = obj.downloadUrl
  if (!urls || typeof urls !== "object") {
    throw new Error("macOS 更新清单缺少 downloadUrl")
  }
  const record = urls as Record<string, unknown>
  return {
    version: (obj.version as string).trim(),
    downloadUrl: {
      website: parseHttpUrl(record.website, "downloadUrl.website"),
      github: parseHttpUrl(record.github, "downloadUrl.github"),
    },
  }
}
