/**
 * 更新日志契约：更新源 changelog.json 的唯一解析入口，格式见 docs/更新机制.md。
 *
 * 运行时（parseChangelog）容忍未知 kind，归入「其他」——新客户端写出的新分类不能弄坏旧客户端；
 * 发版校验（parseAuthoredChangelog）只允许三类，把手误挡在发布前。两层校验缺一不可。
 */
import { compareVersions, parseVersion } from "./version"

export interface ChangelogChange {
  kind: string
  text: string
}

export interface ChangelogRelease {
  version: string
  date: string
  changes: ChangelogChange[]
}

export const KNOWN_CHANGELOG_KINDS = ["new", "improve", "fix"] as const
type KnownChangelogKind = (typeof KNOWN_CHANGELOG_KINDS)[number]
type ChangelogGroupKind = KnownChangelogKind | "other"

export const CHANGELOG_KIND_LABEL: Record<KnownChangelogKind, string> = {
  new: "新增",
  improve: "改进",
  fix: "修复",
}

function isKnownKind(kind: string): kind is KnownChangelogKind {
  return KNOWN_CHANGELOG_KINDS.some((known) => known === kind)
}

export function kindLabel(kind: string): string {
  return isKnownKind(kind) ? CHANGELOG_KIND_LABEL[kind] : "其他"
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function isDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false
  }
  const date = new Date(`${value}T00:00:00Z`)
  return (
    !Number.isNaN(date.getTime()) &&
    date.toISOString() === `${value}T00:00:00.000Z`
  )
}

export function parseChangelog(json: unknown): ChangelogRelease[] {
  if (!isObject(json)) throw new Error("更新日志根节点必须是 JSON 对象")
  if (!Array.isArray(json.releases)) throw new Error("releases 必须是数组")

  const versions = new Set<string>()
  return json.releases.map((release: unknown, index: number) => {
    const path = `releases[${index}]`
    if (!isObject(release)) throw new Error(`${path} 必须是对象`)
    const { version, date, changes } = release
    const parsed = parseVersion(version)
    if (!parsed || typeof version !== "string" || version !== version.trim()) {
      throw new Error(`${path}.version 必须是 x.y.z 版本号`)
    }
    const versionKey = parsed.join(".")
    if (versions.has(versionKey))
      throw new Error(`${path}.version 版本重复：${version}`)
    versions.add(versionKey)
    if (!isDate(date))
      throw new Error(`${path}.date 必须是有效的 YYYY-MM-DD 日期`)
    if (!Array.isArray(changes) || changes.length === 0) {
      throw new Error(`${path}.changes 必须是非空数组`)
    }

    return {
      version,
      date,
      changes: changes.map((change: unknown, changeIndex: number) => {
        const changePath = `${path}.changes[${changeIndex}]`
        if (!isObject(change)) throw new Error(`${changePath} 必须是对象`)
        const { kind, text } = change
        if (typeof kind !== "string")
          throw new Error(`${changePath}.kind 必须是字符串`)
        if (typeof text !== "string" || text.trim() === "") {
          throw new Error(`${changePath}.text 必须是非空字符串`)
        }
        return { kind, text }
      }),
    }
  })
}

export function parseAuthoredChangelog(json: unknown): ChangelogRelease[] {
  const releases = parseChangelog(json)
  releases.forEach(({ changes }, releaseIndex) => {
    changes.forEach(({ kind }, changeIndex) => {
      if (!isKnownKind(kind)) {
        throw new Error(
          `releases[${releaseIndex}].changes[${changeIndex}].kind 必须是 ${KNOWN_CHANGELOG_KINDS.join(" / ")}`
        )
      }
    })
  })
  return releases
}

export function sortChangelogReleases(
  releases: readonly ChangelogRelease[]
): ChangelogRelease[] {
  return releases.toSorted((a, b) => compareVersions(b.version, a.version))
}

export function changelogReleasesInRange(
  releases: readonly ChangelogRelease[],
  currentVersion: string,
  targetVersion: string
): ChangelogRelease[] {
  return sortChangelogReleases(
    releases.filter(
      ({ version }) =>
        compareVersions(version, currentVersion) > 0 &&
        compareVersions(version, targetVersion) <= 0
    )
  )
}

export function groupChangelogChanges(changes: readonly ChangelogChange[]) {
  const groups: Record<ChangelogGroupKind, ChangelogChange[]> = {
    new: [],
    improve: [],
    fix: [],
    other: [],
  }
  for (const change of changes) {
    groups[isKnownKind(change.kind) ? change.kind : "other"].push(change)
  }
  return [...KNOWN_CHANGELOG_KINDS, "other" as const]
    .filter((kind) => groups[kind].length > 0)
    .map((kind) => ({ kind, label: kindLabel(kind), changes: groups[kind] }))
}
