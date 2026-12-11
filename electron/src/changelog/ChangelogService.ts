import {
  parseChangelog,
  type ChangelogRelease,
} from "../../../src/shared/changelog"

const TIMEOUT_MS = 5000

export function changelogUrlForUpdateSource(baseUrl: string): string {
  return `${baseUrl.replace(/\/+$/, "")}/changelog.json`
}

/**
 * 更新日志读取：与 UpdateService 的状态机解耦，弹窗和「关于」页共用。
 * 走 systemFetch 跟随系统代理；失败原样抛给渲染进程展示，不在这里兜底。
 */
export class ChangelogService {
  private readonly changelogUrl: string
  private readonly fetchImpl: typeof fetch

  constructor(changelogUrl: string, deps: { fetchImpl?: typeof fetch } = {}) {
    this.changelogUrl = changelogUrl
    this.fetchImpl = deps.fetchImpl ?? fetch
  }

  async get(): Promise<ChangelogRelease[]> {
    const res = await this.fetchImpl(this.changelogUrl, {
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return parseChangelog(await res.json())
  }
}
