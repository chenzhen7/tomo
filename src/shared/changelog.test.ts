import { describe, expect, it } from "vitest"

import {
  changelogReleasesInRange,
  groupChangelogChanges,
  parseAuthoredChangelog,
  parseChangelog,
  sortChangelogReleases,
} from "./changelog"

const valid = {
  version: "1.0.0",
  date: "2024-02-29",
  changes: [{ kind: "new", text: "测试条目" }],
}

describe("parseChangelog", () => {
  it("接受空列表、闰日和额外字段", () => {
    expect(parseChangelog({ releases: [], extra: true })).toEqual([])
    expect(parseChangelog({ releases: [valid], extra: true })).toEqual([valid])
  })

  it.each([
    [[], "根节点"],
    [{ releases: {} }, "releases 必须是数组"],
    [{ releases: [null] }, "releases[0]"],
    [{ releases: [{ ...valid, version: "v1.0.0" }] }, "releases[0].version"],
    [{ releases: [{ ...valid, date: "2024-2-29" }] }, "releases[0].date"],
    [{ releases: [{ ...valid, date: "2023-02-29" }] }, "releases[0].date"],
    [{ releases: [{ ...valid, date: "2024-04-31" }] }, "releases[0].date"],
    [{ releases: [{ ...valid, changes: [] }] }, "releases[0].changes"],
    [{ releases: [{ ...valid, changes: [false] }] }, "releases[0].changes[0]"],
    [
      { releases: [{ ...valid, changes: [{ kind: 1, text: "测试" }] }] },
      "releases[0].changes[0].kind",
    ],
    [
      { releases: [{ ...valid, changes: [{ kind: "fix", text: " " }] }] },
      "releases[0].changes[0].text",
    ],
    [{ releases: [valid, valid] }, "releases[1].version 版本重复"],
  ])("拒绝非法结构 %j 并指出字段路径", (input, message) => {
    expect(() => parseChangelog(input)).toThrow(message)
  })

  it("仅运行时接受未知 kind", () => {
    const release = { ...valid, changes: [{ kind: "future", text: "测试" }] }
    expect(parseChangelog({ releases: [release] })).toEqual([release])
    expect(() => parseAuthoredChangelog({ releases: [release] })).toThrow(
      "releases[0].changes[0].kind"
    )
    expect(parseAuthoredChangelog({ releases: [valid] })).toEqual([valid])
  })
})

it("按数值版本降序并筛选当前版以上、目标版以内的记录", () => {
  const versions = ["1.2.0", "1.10.0", "1.1.0", "1.0.0", "2.0.0"]
  const releases = versions.map((version) => ({ ...valid, version }))

  expect(sortChangelogReleases(releases).map((r) => r.version)).toEqual([
    "2.0.0",
    "1.10.0",
    "1.2.0",
    "1.1.0",
    "1.0.0",
  ])
  expect(
    changelogReleasesInRange(releases, "1.1.0", "1.10.0").map((r) => r.version)
  ).toEqual(["1.10.0", "1.2.0"])
  expect(changelogReleasesInRange(releases, "2.0.0", "2.0.0")).toEqual([])
  expect(releases.map((r) => r.version)).toEqual(versions)
})

it("按固定顺序分组，合并未知 kind 并保留组内顺序", () => {
  const changes = [
    { kind: "future", text: "第一个其他条目" },
    { kind: "fix", text: "修复条目" },
    { kind: "improve", text: "改进条目" },
    { kind: "new", text: "第一个新增条目" },
    { kind: "constructor", text: "第二个其他条目" },
    { kind: "new", text: "第二个新增条目" },
  ]
  expect(groupChangelogChanges(changes)).toEqual([
    { kind: "new", label: "新增", changes: [changes[3], changes[5]] },
    { kind: "improve", label: "改进", changes: [changes[2]] },
    { kind: "fix", label: "修复", changes: [changes[1]] },
    { kind: "other", label: "其他", changes: [changes[0], changes[4]] },
  ])
  expect(groupChangelogChanges([changes[2]])).toEqual([
    { kind: "improve", label: "改进", changes: [changes[2]] },
  ])
})
