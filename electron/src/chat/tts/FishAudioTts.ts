/**
 * Fish Audio：POST /v1/tts；模型走 header，body 的 reference_id 是音色。
 * 端点/字段以 skills/make-character/tts.py 的已验证实现为准。
 */

import type { TtsVoice, TtsVoicePage } from "../../../../src/shared/tts"
import { TtsError } from "./errors"
import {
  joinUrl,
  requestBytes,
  requestJson,
  type FetchLike,
} from "./http"
import {
  authBearer,
  authJson,
  requireKey,
  type TtsAdapter,
  type TtsLookupRequest,
  type TtsSynthesisRequest,
  type TtsSynthesisResult,
} from "./types"

export class FishAudioTts implements TtsAdapter {
  private readonly fetchImpl: FetchLike

  constructor(fetchImpl: FetchLike = fetch) {
    this.fetchImpl = fetchImpl
  }

  async synthesize(request: TtsSynthesisRequest): Promise<TtsSynthesisResult> {
    const key = requireKey(request.apiKey)
    const bytes = await requestBytes({
      fetchImpl: this.fetchImpl,
      url: joinUrl(request.baseURL, "/v1/tts"),
      init: {
        method: "POST",
        headers: {
          ...authJson(key),
          // Fish 的模型走 header，不在 body 里
          model: request.model,
        },
        body: JSON.stringify({
          text: request.text,
          reference_id: request.voiceId,
          format: "mp3",
        }),
      },
      secret: key,
      signal: request.signal,
    })
    return { bytes }
  }

  async listVoices(request: TtsLookupRequest): Promise<TtsVoicePage> {
    const key = requireKey(request.apiKey)
    const page = request.page !== undefined && request.page > 0 ? request.page : 1
    const query = new URLSearchParams({
      page_size: String(FISH_VOICE_PAGE_SIZE),
      page_number: String(page),
      self: "false",
      sort_by: FISH_VOICE_SORT,
    })
    if (request.query?.trim()) query.set("title", request.query.trim())
    const data = await requestJson<unknown>({
      fetchImpl: this.fetchImpl,
      url: `${joinUrl(request.baseURL, "/model")}?${query.toString()}`,
      init: { headers: authBearer(key) },
      secret: key,
      signal: request.signal,
    })
    return parseFishVoices(data, page)
  }

  async probe(request: Omit<TtsLookupRequest, "query" | "page">): Promise<void> {
    const key = requireKey(request.apiKey)
    await requestJson<unknown>({
      fetchImpl: this.fetchImpl,
      url: `${joinUrl(request.baseURL, "/model")}?self=true&page_size=1`,
      init: { headers: authBearer(key) },
      secret: key,
      signal: request.signal,
    })
  }
}

const FISH_VOICE_PAGE_SIZE = 50
/** 默认口径：全语言 + 按使用量（热度）排序；不按语言收窄，否则中文以外的音色整体搜不到 */
const FISH_VOICE_SORT = "task_count"

/**
 * 公开音色库的 cover_image 是对象存储路径（如 `coverimage/<id>`），不是完整 URL；
 * fish.audio 前端用这个 CDN 根拼接，照抄同一约定。
 */
const FISH_COVER_BASE = "https://public-platform.r2.fish.audio"

function resolveCoverUrl(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined
  const value = raw.trim()
  if (!value) return undefined
  if (/^https?:\/\//i.test(value)) return value
  return `${FISH_COVER_BASE}/${value.replace(/^\/+/, "")}`
}

/** 公开音色库返回 `{ items: [...], has_more? }` */
function parseFishVoices(data: unknown, page: number): TtsVoicePage {
  const row = typeof data === "object" && data !== null ? data : null
  const items = Array.isArray(data) ? data : row ? (row as { items?: unknown }).items : null
  if (!Array.isArray(items)) {
    throw new TtsError("bad_request", "Fish Audio 音色列表响应格式不正确")
  }
  const voices: TtsVoice[] = []
  for (const item of items) {
    if (typeof item !== "object" || item === null) continue
    const model = item as Record<string, unknown>
    const voiceId = typeof model._id === "string" ? model._id : model.id
    if (typeof voiceId !== "string" || voiceId.length === 0) continue
    const label =
      typeof model.title === "string" && model.title.length > 0
        ? model.title
        : voiceId
    const languages = Array.isArray(model.languages)
      ? model.languages.filter((lang): lang is string => typeof lang === "string")
      : []
    const tags = Array.isArray(model.tags)
      ? model.tags.filter((tag): tag is string => typeof tag === "string")
      : []
    const note = [languages.join("/"), tags.slice(0, 4).join(" ")]
      .filter(Boolean)
      .join(" · ")
    const coverUrl = resolveCoverUrl(model.cover_image)
    voices.push({
      voiceId,
      label,
      ...(note ? { note } : {}),
      ...(coverUrl ? { coverUrl } : {}),
    })
  }
  const hasMoreField =
    row && typeof (row as { has_more?: unknown }).has_more === "boolean"
      ? ((row as { has_more: boolean }).has_more)
      : items.length === FISH_VOICE_PAGE_SIZE
  // 空页一律视为到底，避免越界后还在让用户点「加载更多」
  return { voices, page, hasMore: hasMoreField && voices.length > 0 }
}
