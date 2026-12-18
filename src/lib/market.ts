/**
 * 角色库（市场）API client：渲染进程唯一直连远端服务的模块。
 * 契约见《角色库公开接口契约》。
 */
import { WEBM_ALL_STATES, type PetBodyKind, type WebmState } from "@/shared/pet"
import { MARKET_BASE_URL } from "@/shared/urls"

import { backend } from "./backend"

/** 市场测试服务地址（dev 模式写死，见契约文档；生产地址在 src/shared/urls.ts） */
export const MARKET_TEST_BASE_URL = "http://localhost:8811"

export type MarketSort = "latest" | "downloads"

export interface MarketPetBody {
  states: Partial<Record<WebmState, string[]>>
  extras: string[]
}

/** 列表项（契约 CharacterSummary） */
export interface MarketCharacterSummary {
  id: string
  name: string
  /** 简介（≤200 字）；服务端上传表单可不填，列为 NULL 时收成空串 */
  description: string
  author: string
  /** 预览图 URL：PetDex 时为图集第一行；WebM 时为 null */
  coverUrl: string | null
  /** 身体类型：petdex 或 webm（老服务端未下发时默认为 petdex） */
  bodyType: PetBodyKind
  /** WebM 静态封面图 URL（`v5`） */
  coverImageUrl: string | null
  /** WebM 首条 idle 视频 URL（`v5` 列表预览用） */
  idleVideoUrl: string | null
  /** 自由标签（最多展示前 4 个）。服务端该列可为 NULL，`null` 与 `[]` 同义，统一收成空数组 */
  tags: string[]
  /** 语言标签（独立字段，如 zh / ja / en） */
  lang: string
  eventCount: number
  audioCount: number
  /** 列表页试听音频 URL（包内首个音频的对象存储直链）；无音频时为 null */
  previewAudioUrl: string | null
  /** 角色包大小（字节） */
  packageSize: number
  /** 角色包 CDN 直链（下载直接 GET 此 URL；后缀由服务端决定，客户端不解析） */
  packageUrl: string
  downloads: number
  /** 发布时间：北京时间 `yyyy-MM-dd HH:mm:ss`、无时区标记（不是 ISO）。要时刻走 `parsePublishedAt()` */
  publishedAt: string
}

/** 详情项音频试听条目（契约 CharacterAudio） */
export interface MarketCharacterAudio {
  /** 音频原台词（角色包 manifest audios[].label）；老服务端字段名是 name，解析时统一收成 label */
  label: string
  /** 音频对象存储/CDN 公网直链，可直接 <audio> 播放 */
  url: string
}

/** 详情项事件条目（契约 CharacterEvent） */
export interface MarketCharacterEvent {
  /** 抽象事件名（与包内 manifest.events[].event 一致，见事件目录契约） */
  event: string
  audios: MarketCharacterAudio[]
}

/** 详情项（契约 CharacterDetail）：Summary + events + 整图集 + 人格；存量角色 events 为 null 或空数组 */
export interface MarketCharacterDetail extends MarketCharacterSummary {
  events: MarketCharacterEvent[] | null
  /**
   * 完整图集的对象存储公网直链（上传时原图上传）。详情页据此播真动画——
   * 一屏只开一只，下载数百 KB 图集可接受；列表页不给这个字段（它用 1/9 大小的 `coverUrl`）。
   */
  spritesheetUrl: string | null
  /** WebM 身体各状态与额外动作 OSS 直链清单（v5） */
  petBody: MarketPetBody | null
  /** 人格提示词（v4/v5 包 persona.txt）；v3 存量条目为 null，客户端整块不渲染 */
  persona: string | null
}

export interface MarketListResult {
  items: MarketCharacterSummary[]
  /** 符合条件总数（分页用） */
  total: number
}

export interface MarketQuery {
  tag?: string
  lang?: string
  keyword?: string
  sort?: MarketSort
  /** 页码，从 1 开始 */
  pageNum?: number
  pageSize?: number
}

export interface MarketApi {
  list: (query: MarketQuery) => Promise<MarketListResult>
  /** 详情 = Summary + events（事件与试听音频清单） */
  detail: (id: string) => Promise<MarketCharacterDetail>
  /** 上报下载计数（POST /download，仅计数，不返回文件） */
  reportDownload: (id: string) => Promise<void>
  /** 从 CDN 直链拉角色包为内存数据（不落临时文件，交由主进程 buffer 导入） */
  downloadPackage: (url: string) => Promise<Uint8Array>
}

// ---------------------------------------------------------------- 响应解析（纯函数，可单测）

const str = (v: unknown): string => {
  if (typeof v !== "string") throw new Error(`市场响应字段类型错误：期望 string，收到 ${typeof v}`)
  return v
}

const strOrNull = (v: unknown): string | null => (v === null ? null : str(v))

/** 服务端该列可为 NULL 的展示型字符串字段：null/缺失收成空串；类型真错照旧抛错 */
const strOrEmpty = (v: unknown): string => (v === null || v === undefined ? "" : str(v))

/** 校验并收窄 tags：null/缺失等价于「无标签」收成空数组；真类型错照旧抛错 */
function parseTags(v: unknown): string[] {
  if (v === null || v === undefined) return []
  if (!Array.isArray(v) || !v.every((t) => typeof t === "string")) {
    throw new Error("市场响应字段类型错误：tags 期望 string[]")
  }
  return v
}

const num = (v: unknown): number => {
  if (typeof v !== "number" || !Number.isFinite(v)) {
    throw new Error(`市场响应字段类型错误：期望 number，收到 ${typeof v}`)
  }
  return v
}

/**
 * `publishedAt` → 时刻。契约串不带时区标记，**必须补上 `+08:00`**：非 ISO 串各引擎按本机
 * 时区兜底解析，换个时区就差一天。
 */
export function parsePublishedAt(publishedAt: string): Date {
  return new Date(`${publishedAt.replace(" ", "T")}+08:00`)
}

/**
 * 校验并收窄 CharacterSummary：字段缺失/类型错直接抛错（不静默兜底），
 * 例外只有 `tags`、`description` 两处「该列可为 NULL 且 NULL 与空值同义」的展示字段
 */
const optStrOrNull = (v: unknown): string | null =>
  v === undefined || v === null ? null : str(v)

function parseBodyType(v: unknown): PetBodyKind {
  if (v === undefined || v === null) return "petdex"
  if (v === "petdex" || v === "webm") return v
  throw new Error(`市场响应字段类型错误：bodyType 期望 petdex 或 webm，收到 ${String(v)}`)
}

function parseMarketPetBody(v: unknown): MarketPetBody | null {
  if (v === undefined || v === null) return null
  if (typeof v !== "object") throw new Error("市场响应字段类型错误：petBody 期望对象或 null")
  const obj = v as Record<string, unknown>
  const states: Partial<Record<WebmState, string[]>> = {}
  if (obj.states !== undefined && obj.states !== null) {
    if (typeof obj.states !== "object" || Array.isArray(obj.states)) {
      throw new Error("市场响应字段类型错误：petBody.states 期望对象")
    }
    const allowed = new Set<string>(WEBM_ALL_STATES)
    for (const [k, val] of Object.entries(obj.states as Record<string, unknown>)) {
      if (!allowed.has(k)) continue
      const list = typeof val === "string" ? [val] : Array.isArray(val) ? val : null
      if (!list || !list.every((u) => typeof u === "string")) {
        throw new Error(`市场响应字段类型错误：petBody.states.${k} 期望 string[]`)
      }
      if (list.length > 0) states[k as WebmState] = list
    }
  }
  const extras = parseTags(obj.extras)
  return { states, extras }
}

export function parseSummary(v: unknown): MarketCharacterSummary {
  if (typeof v !== "object" || v === null) throw new Error("市场响应格式错误：列表项不是对象")
  const o = v as Record<string, unknown>
  return {
    id: str(o.id),
    name: str(o.name),
    description: strOrEmpty(o.description),
    author: str(o.author),
    coverUrl: strOrNull(o.coverUrl),
    bodyType: parseBodyType(o.bodyType),
    coverImageUrl: optStrOrNull(o.coverImageUrl),
    idleVideoUrl: optStrOrNull(o.idleVideoUrl),
    tags: parseTags(o.tags),
    lang: str(o.lang),
    eventCount: num(o.eventCount),
    audioCount: num(o.audioCount),
    previewAudioUrl: strOrNull(o.previewAudioUrl),
    packageSize: num(o.packageSize),
    packageUrl: str(o.packageUrl),
    downloads: num(o.downloads),
    publishedAt: str(o.publishedAt),
  }
}

/** 若依风格统一响应壳：code != 200 用 msg 抛错 */
function unwrapEnvelope(v: unknown): Record<string, unknown> {
  if (typeof v !== "object" || v === null) throw new Error("市场响应格式错误：响应不是对象")
  const o = v as Record<string, unknown>
  if (typeof o.code !== "number") throw new Error("市场响应格式错误：缺少 code")
  if (o.code !== 200) {
    throw new Error(typeof o.msg === "string" ? o.msg : `市场服务错误（code ${o.code}）`)
  }
  return o
}

/** 解析列表响应壳（{ code, msg, total, rows }） */
export function parseListPage(v: unknown): MarketListResult {
  const o = unwrapEnvelope(v)
  if (!Array.isArray(o.rows)) throw new Error("市场响应格式错误：缺少 rows 数组")
  return { items: o.rows.map(parseSummary), total: num(o.total) }
}

/**
 * 校验并收窄 CharacterAudio。服务端 v3 起字段为 `label`（原台词）；
 * 2.2.0 先于服务端上线，空窗期线上仍回 `name`——两个都没有才算坏数据。
 */
function parseAudio(v: unknown): MarketCharacterAudio {
  if (typeof v !== "object" || v === null) throw new Error("市场响应格式错误：音频条目不是对象")
  const o = v as Record<string, unknown>
  const label = o.label ?? o.name
  if (typeof label !== "string") {
    throw new Error("市场响应字段类型错误：音频条目缺少 label（原台词）")
  }
  return { label, url: str(o.url) }
}

/** 校验并收窄 CharacterEvent */
function parseEvent(v: unknown): MarketCharacterEvent {
  if (typeof v !== "object" || v === null) throw new Error("市场响应格式错误：事件条目不是对象")
  const o = v as Record<string, unknown>
  if (!Array.isArray(o.audios)) throw new Error("市场响应字段类型错误：audios 期望数组")
  return { event: str(o.event), audios: o.audios.map(parseAudio) }
}

/** 校验并收窄 events：null = 存量角色无事件数据（契约允许）；缺失/类型错抛错（不静默兜底） */
function parseEvents(v: unknown): MarketCharacterEvent[] | null {
  if (v === null) return null
  if (!Array.isArray(v)) throw new Error("市场响应字段类型错误：events 期望数组或 null")
  return v.map(parseEvent)
}

/** 解析详情响应壳（{ code, msg, data }）；data 为 null = 角色不存在或已下架 */
export function parseDetailData(v: unknown): MarketCharacterDetail {
  const o = unwrapEnvelope(v)
  if (o.data === null) throw new Error("角色不存在或已下架")
  if (typeof o.data !== "object") throw new Error("市场响应格式错误：详情 data 不是对象")
  const d = o.data as Record<string, unknown>
  return {
    ...parseSummary(d),
    events: parseEvents(d.events),
    spritesheetUrl: strOrNull(d.spritesheetUrl),
    petBody: parseMarketPetBody(d.petBody),
    // 契约必填字段（可为 null）：缺键说明服务端没同步到 v4，按格式错误抛出而不是静默当 null
    persona: strOrNull(d.persona),
  }
}

// ---------------------------------------------------------------- 真实 client

/** 生效地址：开发模式（vite dev）走测试环境，打包产物走生产 */
const ACTIVE_BASE_URL = import.meta.env.DEV ? MARKET_TEST_BASE_URL : MARKET_BASE_URL

/** HTTP 层非 2xx（网关/网络错误）统一抛错；业务错误在响应壳 code 字段，由 parse 层处理 */
async function request(path: string, init?: RequestInit): Promise<Response> {
  const res = await fetch(`${ACTIVE_BASE_URL}${path}`, init)
  if (!res.ok) throw new Error(`市场服务错误（HTTP ${res.status}）`)
  return res
}

/** 客户端每页条数（契约允许客户端控制 pageSize） */
export const MARKET_PAGE_SIZE = 20

const realMarket: MarketApi = {
  list: async (query) => {
    const params = new URLSearchParams()
    if (query.tag) params.set("tag", query.tag)
    if (query.lang) params.set("lang", query.lang)
    if (query.keyword) params.set("keyword", query.keyword)
    if (query.sort) params.set("sort", query.sort)
    params.set("pageNum", String(query.pageNum ?? 1))
    params.set("pageSize", String(query.pageSize ?? MARKET_PAGE_SIZE))
    const res = await request(`/api/v1/characters?${params}`)
    return parseListPage(await res.json())
  },
  detail: async (id) =>
    parseDetailData(await (await request(`/api/v1/characters/${encodeURIComponent(id)}`)).json()),
  reportDownload: async (id) => {
    const res = await request(`/api/v1/characters/${encodeURIComponent(id)}/download`, {
      method: "POST",
    })
    unwrapEnvelope(await res.json())
  },
  downloadPackage: async (url) => {
    const res = await fetch(url)
    if (!res.ok) throw new Error(`下载角色包失败（HTTP ${res.status}）`)
    return new Uint8Array(await res.arrayBuffer())
  },
}

/** 市场访问点：Electron 渲染进程直连真实服务 */
export function market(): MarketApi {
  return realMarket
}

/** 下载并导入市场角色：上报计数 → 拉 CDN 包 → 主进程 buffer 导入（与本地导入同一管道）。 */
export async function downloadAndImport(c: MarketCharacterSummary) {
  // 计数上报失败不阻断下载（统计口径问题不该影响用户拿包），但要留日志
  await market()
    .reportDownload(c.id)
    .catch((err) => console.error("[market] 下载计数上报失败:", err))
  const data = await market().downloadPackage(c.packageUrl)
  return backend().importCharacterPackage(data)
}
