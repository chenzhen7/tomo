/**
 * 版本号工具：x.y.z 纯数字三段比较（发布流程只产生这种版本，见 scripts/release.mjs）。
 * 纯函数模块，不依赖 electron，供更新清单与更新日志共用。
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
