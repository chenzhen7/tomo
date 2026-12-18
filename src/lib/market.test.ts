import { describe, expect, it } from "vitest"

import { parseDetailData, parseListPage, parsePublishedAt, parseSummary } from "./market"

const validSummary = {
  id: "furina-01",
  name: "芙宁娜",
  description: "元气水神",
  author: "chenzhen",
  coverUrl: null,
  tags: ["元气", "原神"],
  lang: "zh",
  eventCount: 9,
  audioCount: 23,
  previewAudioUrl: "https://cdn.example.com/furina/preview.mp3",
  packageSize: 18_600_000,
  // 后缀有意保留 .tomochar：未改版的服务端就是这么发的直链，
  // 这条夹具顺带守住「下载路径对后缀无感知」——别顺手改成 .zip
  packageUrl: "https://cdn.example.com/furina.tomochar",
  downloads: 128,
  // 契约：北京时间 `yyyy-MM-dd HH:mm:ss`、无时区标记（不是 ISO）
  publishedAt: "2026-08-01 00:00:00",
}

const validEvents = [
  {
    event: "session-start",
    audios: [{ label: "欢迎回来，主人。", url: "https://cdn.example.com/furina/open.mp3" }],
  },
  { event: "turn-complete", audios: [] },
]

describe("parseSummary", () => {
  it("合法字段完整解析", () => {
    const s = parseSummary({ ...validSummary, coverUrl: "https://x/cover.png" })
    expect(s).toEqual({
      ...validSummary,
      coverUrl: "https://x/cover.png",
      bodyType: "petdex",
      coverImageUrl: null,
      idleVideoUrl: null,
    })
  })

  it("解析 WebM v5 市场列表字段", () => {
    const s = parseSummary({
      ...validSummary,
      bodyType: "webm",
      coverImageUrl: "https://x/cover.webp",
      idleVideoUrl: "https://x/idle.webm",
    })
    expect(s.bodyType).toBe("webm")
    expect(s.coverImageUrl).toBe("https://x/cover.webp")
    expect(s.idleVideoUrl).toBe("https://x/idle.webm")
  })

  it("previewAudioUrl 为 null（包内无音频）解析为 null", () => {
    const s = parseSummary({ ...validSummary, previewAudioUrl: null })
    expect(s.previewAudioUrl).toBeNull()
  })

  // 服务端 tags 是可 NULL 的 JSON 列（上传可不填标签），NULL 与空数组是同一事实：
  // 若在此抛错，一条无标签的角色会让整个角色库页面加载失败
  it.each([
    ["null", null],
    ["字段缺失", undefined],
  ])("tags 为 %s 收成空数组（服务端 JSON 列可为 NULL）", (_name, tags) => {
    expect(parseSummary({ ...validSummary, tags }).tags).toEqual([])
  })

  // 同理：上传表单 description 可不填，DB 列为 NULL
  it.each([
    ["null", null],
    ["字段缺失", undefined],
  ])("description 为 %s 收成空串", (_name, description) => {
    expect(parseSummary({ ...validSummary, description }).description).toBe("")
  })

  it("tags 为 null 的项不影响同页其他项", () => {
    const r = parseListPage({
      code: 200,
      total: 2,
      rows: [validSummary, { ...validSummary, tags: null, description: null }],
    })
    expect(r.items.map((i) => i.tags)).toEqual([["元气", "原神"], []])
  })

  it.each([
    ["非对象", null, "不是对象"],
    ["缺字段", { ...validSummary, name: undefined }, "类型错误"],
    ["缺 previewAudioUrl", { ...validSummary, previewAudioUrl: undefined }, "类型错误"],
    ["字段类型错", { ...validSummary, downloads: "128" }, "类型错误"],
    ["tags 非数组", { ...validSummary, tags: "元气" }, "tags"],
    ["tags 数组含非字符串", { ...validSummary, tags: [1] }, "tags"],
    ["description 非字符串", { ...validSummary, description: 42 }, "类型错误"],
  ])("校验失败（%s）抛错", (_name, input, msg) => {
    expect(() => parseSummary(input)).toThrow(msg)
  })
})

describe("parseListPage（统一分页壳）", () => {
  it("rows + total 解析", () => {
    const r = parseListPage({ code: 200, msg: "查询成功", total: 100, rows: [validSummary] })
    expect(r.items).toHaveLength(1)
    expect(r.total).toBe(100)
  })

  it("code != 200 用 msg 抛错", () => {
    expect(() => parseListPage({ code: 500, msg: "服务器开小差了" })).toThrow("服务器开小差了")
    expect(() => parseListPage({ code: 403 })).toThrow("code 403")
  })

  it("缺 rows 数组抛错", () => {
    expect(() => parseListPage({ code: 200, total: 0 })).toThrow("rows")
  })

  it("任一项非法则整体抛错（不静默丢弃）", () => {
    expect(() =>
      parseListPage({ code: 200, total: 2, rows: [validSummary, { bad: true }] }),
    ).toThrow()
  })
})

/** 详情 = Summary + events + 完整图集直链 + 人格（契约 CharacterDetail） */
const validDetail = {
  ...validSummary,
  events: validEvents,
  spritesheetUrl: "https://cdn.example.com/furina/spritesheet.webp",
  persona: "你是芙宁娜，水神。",
}

describe("parseDetailData（统一响应壳）", () => {
  it("data 携带 events 时完整解析", () => {
    const d = parseDetailData({ code: 200, msg: "操作成功", data: validDetail })
    expect(d.name).toBe("芙宁娜")
    expect(d.events).toEqual(validEvents)
    // 详情页播真动画要用它，与列表那条 1/8 大小的预览条（coverUrl）是两回事
    expect(d.spritesheetUrl).toBe("https://cdn.example.com/furina/spritesheet.webp")
    expect(d.persona).toBe("你是芙宁娜，水神。")
  })

  it("persona 为 null（v3 存量条目）解析为 null", () => {
    const d = parseDetailData({
      code: 200,
      msg: "操作成功",
      data: { ...validDetail, persona: null },
    })
    expect(d.persona).toBeNull()
  })

  it("缺 persona 键抛错（契约必填字段，不静默当 null）", () => {
    const withoutPersona: Record<string, unknown> = { ...validDetail }
    delete withoutPersona.persona
    expect(() =>
      parseDetailData({ code: 200, msg: "操作成功", data: withoutPersona }),
    ).toThrow("类型错误")
  })

  // 2.2.0 先于服务端上线：空窗期线上仍回旧字段 name，统一收成 label
  it("音频条目旧字段 name 收成 label（服务端升级前的空窗期）", () => {
    const d = parseDetailData({
      code: 200,
      msg: "操作成功",
      data: {
        ...validDetail,
        events: [
          {
            event: "session-start",
            audios: [{ name: "开场.wav", url: "https://cdn.example.com/furina/open.mp3" }],
          },
        ],
      },
    })
    expect(d.events?.[0].audios).toEqual([
      { label: "开场.wav", url: "https://cdn.example.com/furina/open.mp3" },
    ])
  })

  it("音频条目 label 与 name 都缺时抛错", () => {
    expect(() =>
      parseDetailData({
        code: 200,
        msg: "操作成功",
        data: {
          ...validDetail,
          events: [{ event: "turn-complete", audios: [{ url: "https://cdn.example.com/a.mp3" }] }],
        },
      }),
    ).toThrow("label")
  })

  it("events 为 null（存量角色）解析为 null", () => {
    const d = parseDetailData({
      code: 200,
      msg: "操作成功",
      data: { ...validDetail, events: null },
    })
    expect(d.events).toBeNull()
  })

  it("缺 spritesheetUrl 抛错（契约必填字段，不静默降级成 null）", () => {
    const withoutSheet: Record<string, unknown> = { ...validDetail }
    delete withoutSheet.spritesheetUrl
    expect(() =>
      parseDetailData({ code: 200, msg: "操作成功", data: withoutSheet }),
    ).toThrow("类型错误")
  })

  it.each([
    ["缺 events 字段", { ...validSummary }, "events"],
    ["events 非数组", { ...validSummary, events: "x" }, "events"],
    [
      "audios 非数组",
      { ...validSummary, events: [{ event: "turn-complete", audios: "x" }] },
      "audios",
    ],
    [
      "音频条目缺 url",
      { ...validSummary, events: [{ event: "turn-complete", audios: [{ label: "a" }] }] },
      "类型错误",
    ],
  ])("events 非法（%s）抛错", (_name, data, msg) => {
    expect(() => parseDetailData({ code: 200, msg: "操作成功", data })).toThrow(msg)
  })

  it("data 为 null = 角色不存在或已下架", () => {
    expect(() => parseDetailData({ code: 200, msg: "操作成功", data: null })).toThrow(
      "不存在或已下架",
    )
  })

  it("code != 200 抛错", () => {
    expect(() => parseDetailData({ code: 500, msg: "失败" })).toThrow("失败")
  })
})

describe("parsePublishedAt（北京时间，无时区标记）", () => {
  // 钉到 UTC 瞬时：裸解在本机（UTC+8）恰好也对，只看本地结果永远发现不了时区问题
  it.each([
    ["2026-08-18 12:00:00", "2026-08-18T04:00:00.000Z"],
    // 旧契约把北京时间的墙上时间标成 UTC，18:00 就落到次日 02:00
    ["2026-08-18 18:00:00", "2026-08-18T10:00:00.000Z"],
  ])("%s → %s", (input, iso) => {
    expect(parsePublishedAt(input).toISOString()).toBe(iso)
  })

  it("串里自带时区标记时得到 Invalid Date（不兜底）", () => {
    expect(Number.isNaN(parsePublishedAt("2026-08-18T12:00:00Z").getTime())).toBe(true)
  })
})
