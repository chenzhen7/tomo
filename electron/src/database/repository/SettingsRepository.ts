import { eq } from "drizzle-orm"
import {
  DEFAULT_PET_BUBBLE_FONT,
  DEFAULT_PET_BUBBLE_FONT_SIZE,
  DEFAULT_PET_BUBBLE_STYLE,
  DEFAULT_PET_OUTLINE_STYLE,
  DEFAULT_PET_TOOLBAR_POSITION,
  DEFAULT_PET_SCALE,
  PET_BUBBLE_FONT_SIZE_MAX,
  PET_BUBBLE_FONT_SIZE_MIN,
  isPetBubbleFont,
  isPetBubbleFontSize,
  isPetBubbleStyle,
  isPetOutlineStyle,
  isPetToolbarPosition,
  isPetScale,
  type PetBubbleFont,
  type PetBubbleSettings,
  type PetBubbleStyle,
  type PetOutlineStyle,
  type PetToolbarPosition,
} from "../../../../src/shared/pet"

import { isAgentId, DEFAULT_GUARD, type AgentId, type GuardInternal } from "../../../../src/shared/types"
import {
  DEFAULT_STICKER_FREQUENCY,
  DEFAULT_SUMMARY_KEEP_MESSAGES,
  DEFAULT_SUMMARY_TRIGGER_PERCENT,
  isStickerFrequency,
  SUMMARY_KEEP_MESSAGES_MAX,
  SUMMARY_KEEP_MESSAGES_MIN,
  SUMMARY_TRIGGER_PERCENT_MAX,
  SUMMARY_TRIGGER_PERCENT_MIN,
  type ChatWindowBounds,
  type StickerFrequency,
} from "../../../../src/shared/chat"
import {
  isModelEntry,
  isThinkingState,
  type ModelEntry,
  type ThinkingState,
  type TokenCalibration,
} from "../../../../src/shared/providers"
import {
  DEFAULT_VOICE_FREQUENCY_PERCENT,
  isCharacterVoice,
  isTtsEntry,
  isTtsVendorId,
  isVoiceFrequencyPercent,
  type CharacterVoice,
  type TtsEntry,
  type VoiceFrequencyPercent,
} from "../../../../src/shared/tts"
import { isAsrVendorId, type AsrVendorId } from "../../../../src/shared/call"
import {
  localDayKey,
  NUDGE_DAILY_LIMIT,
  type NudgeBudget,
} from "../../../../src/shared/nudge"
import { settings } from "../schema"
import { BaseRepository } from "./BaseRepository"

/** 激活角色指针的 settings key（3.0 起全局唯一；旧 `activeCharacter:<agent>` 已在 v4 迁移清空） */
const ACTIVE_CHARACTER_KEY = "activeCharacter"

/** 当前 Agent 的 settings key（门控宠物/语音服务对象，见 docs/agent接入机制.md §6） */
const CURRENT_AGENT_KEY = "currentAgent"

/** 当前 Agent 的兜底值：指针缺失/损坏时用它，不阻断启动 */
const DEFAULT_CURRENT_AGENT: AgentId = "claude-code"

/** 桌面宠物总开关的 settings key（与 `pet:position` 同一命名前缀，都是宠物窗口的状态） */
const PET_VISIBLE_KEY = "pet:visible"

/** 宠物窗口上次停靠位置的 settings key（与 `PET_VISIBLE_KEY` 同一命名前缀） */
const PET_POSITION_KEY = "pet:position"

const PET_TOOLBAR_POSITION_KEY = "pet:toolbarPosition"
const PET_SCALE_KEY = "pet:scale"

/** 气泡外观：样式 / 字体 / 字号（全局共用，设置页「桌面宠物」分区） */
const PET_BUBBLE_STYLE_KEY = "pet:bubbleStyle"
const PET_BUBBLE_FONT_KEY = "pet:bubbleFont"
const PET_BUBBLE_FONT_SIZE_KEY = "pet:bubbleFontSize"

/** 本体描边颜色（全局；宽度固定在渲染层，不落库） */
const PET_OUTLINE_STYLE_KEY = "pet:outlineStyle"

/** 开机自启的 settings key（缺省 true；2.2 起所有安装默认开启） */
const AUTOSTART_KEY = "app:autostart"
/** 上次随应用升级自动刷新内置制作工具 skill 的版本号 */
const MAKER_TOOLS_SYNCED_VERSION_KEY = "makerTools:syncedVersion"

// ---------- 3.0 模型配置 ----------

/** 已添加的模型条目（不含 Key）；未添加过为空数组 */
const MODELS_KEY = "models"

/** `modelKey:<id>`：**明文** API Key（用户明确拍板的安全例外；IPC 永不回传） */
const modelKeyOf = (id: string) => `modelKey:${id}`

/** 当前聊天模型的条目 id；null = 未配置 */
const CHAT_MODEL_ID_KEY = "chatModelId"

/** 摘要模型的条目 id；null = 跟随聊天模型 */
const SUMMARY_MODEL_ID_KEY = "summaryModelId"

/** 情绪分类模型的条目 id；null = 跟随聊天模型 */
const EMOTION_MODEL_ID_KEY = "emotionModelId"

/** 事件语音模型的条目 id；null = 跟随聊天模型 */
const EVENT_MODEL_ID_KEY = "eventModelId"

/** 全局思考状态（所有会话共用；`modelId` 用于识别聊天模型切换） */
const THINKING_STATE_KEY = "thinkingState"

/** 启发式 Token 估算的真实 usage 校准系数（按 providerId/model 维护） */
const TOKEN_CALIBRATION_KEY = "tokenCalibration"

/** 是否把当前工作快照注入聊天 Prompt（默认关；开启后注入，关闭 = 整段不注入） */
const WORK_SNAPSHOT_KEY = "privacy.workSnapshot"

/** `characterStickerFrequency:<id>`：每角色发贴纸的频率档位（未设置为「偶尔」） */
const characterStickerFrequencyOf = (characterId: number) =>
  `characterStickerFrequency:${characterId}`

/** 多气泡回复开关（默认开；只影响新生成，历史按已存 segments 显示） */
const MULTI_BUBBLE_KEY = "chat.multiBubble"

/** 角色主动搭话开关（默认开；关闭后不再发起新的搭话） */
const NUDGE_ENABLED_KEY = "chat.nudgeEnabled"

/** 每日搭话额度：`{ day: 本地 YYYY-MM-DD, count }`，跨日读取时懒重置 */
const NUDGE_BUDGET_KEY = "chat.nudgeBudget"

/** 聊天页主题是否跟随角色形象（默认开；关闭后固定用默认樱花粉） */
const CHARACTER_THEME_KEY = "chat.characterTheme"

/** 全局暂停记忆工具（默认关闭 = 启用；暂停后不注入索引、不发送 memory_* tools） */
const MEMORY_TOOLS_PAUSED_KEY = "chat.memoryToolsPaused"

/** 摘要触发阈值（估算占用百分比，60–90） */
const SUMMARY_TRIGGER_PERCENT_KEY = "chat.summaryTriggerPercent"

/** 摘要保留的最近消息条数（4–30） */
const SUMMARY_KEEP_MESSAGES_KEY = "chat.summaryKeepMessages"

// ---------- P1 聊天语音 ----------

/** 全局语音模型条目（不含 Key）；所有角色共用 */
const TTS_ENTRIES_KEY = "ttsEntries"

/** `ttsKey:<id>`：**明文** API Key，与模型 Key 同一安全例外；IPC 永不回传 */
const ttsKeyOf = (id: string) => `ttsKey:${id}`

/** `characterVoice:<id>`：每角色音色（引用全局语音模型条目） */
const characterVoiceOf = (characterId: number) => `characterVoice:${characterId}`

/** `characterVoiceFrequency:<id>`：每角色发语音概率（0-100；与音色分开存，未选音色时也能保留） */
const characterVoiceFrequencyOf = (characterId: number) =>
  `characterVoiceFrequency:${characterId}`

// ---------- 角色通话（ASR） ----------

/** 已保存的 ASR 厂商配置（不含 Key） */
const ASR_VENDORS_KEY = "asrVendors"

/** `asrKey:<vendor>`：**明文** API Key，与聊天/语音模型同一安全例外；IPC 永不回传 */
const asrKeyOf = (vendor: AsrVendorId) => `asrKey:${vendor}`

/** 通话实际使用的 ASR 供应商；null = 未选择 */
const ASR_DEFAULT_VENDOR_KEY = "asrDefaultVendor"

/** 设置里落库的一家 ASR 配置（Key 另存） */
export interface AsrVendorConfig {
  vendor: AsrVendorId
  /** 展示名；老数据没有，读取时由 AsrSettingsService 用厂商预设名补 */
  label?: string
  model: string
  endpoint: string
}

function isAsrVendorConfig(v: unknown): v is AsrVendorConfig {
  if (typeof v !== "object" || v === null) return false
  const c = v as Record<string, unknown>
  return (
    isAsrVendorId(c.vendor) &&
    (c.label === undefined || typeof c.label === "string") &&
    typeof c.model === "string" &&
    c.model.length > 0 &&
    typeof c.endpoint === "string" &&
    c.endpoint.length > 0
  )
}

/** `eventAi:<id>`：该角色是否让 AI 生成事件通知（未设置 = 关闭） */
const characterEventAiOf = (characterId: number) => `eventAi:${characterId}`

/** 聊天窗口上次的位置尺寸 */
const CHAT_WINDOW_BOUNDS_KEY = "chat:windowBounds"

/** 「上次选择目录」的 settings key（按对话框用途分开记） */
const lastDirKey = (kind: DialogKind) => `lastDir:${kind}`

/** 文件对话框的用途（各记各的"上次所在目录"）。avatar 随头像功能退场已删除（决策 16） */
export type DialogKind = "audio" | "package" | "sticker"

function isNudgeBudget(v: unknown): v is NudgeBudget {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return false
  const value = v as Record<string, unknown>
  return (
    typeof value.day === "string" &&
    typeof value.count === "number" &&
    Number.isInteger(value.count) &&
    value.count >= 0
  )
}

function isTokenCalibrationMap(v: unknown): v is Record<string, TokenCalibration> {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return false
  return Object.values(v).every((item) => {
    if (typeof item !== "object" || item === null) return false
    const c = item as Record<string, unknown>
    return (
      typeof c.factor === "number" &&
      Number.isFinite(c.factor) &&
      c.factor > 0 &&
      typeof c.samples === "number" &&
      Number.isInteger(c.samples) &&
      c.samples >= 0
    )
  })
}

/** 守卫参数、激活角色指针等散配置（settings 表，key/value JSON） */
export class SettingsRepository extends BaseRepository {
  /**
   * settings 表的进程内镜像：key → 原始 JSON 文本，`null` = 已确认不存在。
   *
   * 设置项在事件 / 聊天热路径上被反复读，而每次都要一条 SQL + JSON.parse。
   * 写路径全部经过本类：首次读回填、每次写同步更新，之后读命中内存。
   * 单进程单连接，运行中外部改库不会被感知——设置只允许经 IPC 改，这是有意的取舍。
   */
  private readonly cache = new Map<string, string | null>()

  /** 首次启动播种：默认守卫参数 */
  seedDefaults() {
    this.db.$client.transaction(() => {
      for (const [key, value] of Object.entries(DEFAULT_GUARD)) {
        if (this.readRaw(key) !== null) continue
        this.writeJson(key, value)
      }
    })()
  }

  getGuard(): GuardInternal {
    const guard = { ...DEFAULT_GUARD }
    for (const k of Object.keys(DEFAULT_GUARD) as (keyof GuardInternal)[]) {
      const raw = this.readRaw(k)
      if (raw === null) continue
      try {
        ;(guard as Record<string, unknown>)[k] = JSON.parse(raw)
      } catch (e) {
        console.warn(`[tomo] 设置项 ${k} 的值损坏，回退默认：`, e)
      }
    }
    return guard
  }

  setGuard(patch: Partial<GuardInternal>) {
    this.db.$client.transaction(() => {
      for (const [key, value] of Object.entries(patch)) {
        this.writeJson(key, value)
      }
    })()
  }

  // ---------- 模型条目与指针 ----------

  /** 全部模型条目（不含 Key）；未添加过为空数组 */
  getModels(): ModelEntry[] {
    const raw = this.readStrictJson(MODELS_KEY)
    if (raw === null) return []
    if (!Array.isArray(raw) || !raw.every(isModelEntry)) {
      throw new Error("设置项 models 损坏：期望模型条目数组")
    }
    return raw
  }

  setModels(models: ModelEntry[]) {
    this.writeJson(MODELS_KEY, models)
  }

  /** 明文 API Key；没有/空字符串都返回 null（IPC 侧只回传 hasKey） */
  getModelKey(id: string): string | null {
    const raw = this.readStrictJson(modelKeyOf(id))
    if (raw === null) return null
    if (typeof raw !== "string") {
      throw new Error(`设置项 modelKey:${id} 损坏：期望字符串`)
    }
    return raw.length > 0 ? raw : null
  }

  /** 写/清 Key（null 即删除该键） */
  setModelKey(id: string, key: string | null) {
    if (key === null || key.length === 0) {
      this.deleteKey(modelKeyOf(id))
      return
    }
    this.writeJson(modelKeyOf(id), key)
  }

  /** 当前聊天模型条目 id；未配置为 null */
  getChatModelId(): string | null {
    return this.readIdKey(CHAT_MODEL_ID_KEY, "chatModelId")
  }

  setChatModelId(id: string | null) {
    this.writeIdKey(CHAT_MODEL_ID_KEY, id)
  }

  /** 摘要模型条目 id；null = 跟随聊天模型 */
  getSummaryModelId(): string | null {
    return this.readIdKey(SUMMARY_MODEL_ID_KEY, "summaryModelId")
  }

  setSummaryModelId(id: string | null) {
    this.writeIdKey(SUMMARY_MODEL_ID_KEY, id)
  }

  /** 情绪分类模型条目 id；null = 跟随聊天模型 */
  getEmotionModelId(): string | null {
    return this.readIdKey(EMOTION_MODEL_ID_KEY, "emotionModelId")
  }

  setEmotionModelId(id: string | null) {
    this.writeIdKey(EMOTION_MODEL_ID_KEY, id)
  }

  /** 事件语音模型条目 id；null = 跟随聊天模型 */
  getEventModelId(): string | null {
    return this.readIdKey(EVENT_MODEL_ID_KEY, "eventModelId")
  }

  setEventModelId(id: string | null) {
    this.writeIdKey(EVENT_MODEL_ID_KEY, id)
  }

  /** 全局思考状态；未设置/模型未配置为 null */
  getThinkingState(): ThinkingState | null {
    const raw = this.readStrictJson(THINKING_STATE_KEY)
    if (raw === null) return null
    if (!isThinkingState(raw)) {
      throw new Error("设置项 thinkingState 损坏：期望 { modelId, enabled, level }")
    }
    return raw
  }

  setThinkingState(state: ThinkingState | null) {
    if (state === null) {
      this.deleteKey(THINKING_STATE_KEY)
      return
    }
    this.writeJson(THINKING_STATE_KEY, state)
  }

  private readIdKey(key: string, label: string): string | null {
    const raw = this.readStrictJson(key)
    if (raw === null) return null
    if (typeof raw !== "string" || raw.length === 0) {
      throw new Error(`设置项 ${label} 损坏：期望模型条目 id`)
    }
    return raw
  }

  private writeIdKey(key: string, id: string | null) {
    if (id === null) {
      this.deleteKey(key)
      return
    }
    this.writeJson(key, id)
  }

  /** 条目 id/model → 估算校准系数；未校准过为空对象 */
  getTokenCalibration(): Record<string, TokenCalibration> {
    const raw = this.readStrictJson(TOKEN_CALIBRATION_KEY)
    if (raw === null) return {}
    if (!isTokenCalibrationMap(raw)) {
      throw new Error("设置项 tokenCalibration 损坏：期望 { factor, samples } 映射")
    }
    return raw
  }

  setTokenCalibration(map: Record<string, TokenCalibration>) {
    this.writeJson(TOKEN_CALIBRATION_KEY, map)
  }

  /** 是否把当前工作快照注入聊天 Prompt（默认关）；关闭 = 整段不注入 */
  getWorkSnapshotEnabled(): boolean {
    return this.getBooleanSetting(WORK_SNAPSHOT_KEY, false)
  }

  setWorkSnapshotEnabled(enabled: boolean) {
    this.setBooleanSetting(WORK_SNAPSHOT_KEY, enabled)
  }

  /** 每角色发贴纸的频率档位；未设置 = 偶尔（损坏抛错，不静默回退） */
  getCharacterStickerFrequency(characterId: number): StickerFrequency {
    const raw = this.readStrictJson(characterStickerFrequencyOf(characterId))
    if (raw === null) return DEFAULT_STICKER_FREQUENCY
    if (!isStickerFrequency(raw)) {
      throw new Error(
        `设置项 characterStickerFrequency:${characterId} 损坏：期望 off/occasional/frequent/always`,
      )
    }
    return raw
  }

  setCharacterStickerFrequency(
    characterId: number,
    frequency: StickerFrequency | null,
  ) {
    const key = characterStickerFrequencyOf(characterId)
    if (frequency === null) {
      this.deleteKey(key)
      return
    }
    if (!isStickerFrequency(frequency)) {
      throw new Error("贴纸频率必须是 off/occasional/frequent/always")
    }
    this.writeJson(key, frequency)
  }

  /** 多气泡回复（默认开）；关闭 = 文本不切分、贴纸归末尾，只影响新生成 */
  getMultiBubbleEnabled(): boolean {
    return this.getBooleanSetting(MULTI_BUBBLE_KEY, true)
  }

  setMultiBubbleEnabled(enabled: boolean) {
    this.setBooleanSetting(MULTI_BUBBLE_KEY, enabled)
  }

  /** 角色主动搭话总开关（默认开；关闭后调度器不再发起新的搭话） */
  getNudgeEnabled(): boolean {
    return this.getBooleanSetting(NUDGE_ENABLED_KEY, true)
  }

  setNudgeEnabled(enabled: boolean) {
    this.setBooleanSetting(NUDGE_ENABLED_KEY, enabled)
  }

  /**
   * 今天的搭话额度。跨到新的本地日时返回 `count: 0`（懒重置，不写库）；
   * 下次 `consumeNudgeBudget` 会把新日期一起写回。
   */
  getNudgeBudget(now = new Date()): NudgeBudget {
    const day = localDayKey(now)
    const raw = this.readStrictJson(NUDGE_BUDGET_KEY)
    if (raw === null) return { day, count: 0 }
    if (!isNudgeBudget(raw)) {
      throw new Error("设置项 chat.nudgeBudget 损坏：期望 { day, count }")
    }
    return raw.day === day ? { day, count: raw.count } : { day, count: 0 }
  }

  /**
   * 消耗一次搭话额度；额度用完返回 false 且不写库。
   * 调用时机是「真正开始生成」——预检失败不算一次发送。
   */
  consumeNudgeBudget(now = new Date()): boolean {
    const budget = this.getNudgeBudget(now)
    if (budget.count >= NUDGE_DAILY_LIMIT) return false
    this.writeJson(NUDGE_BUDGET_KEY, {
      day: budget.day,
      count: budget.count + 1,
    })
    return true
  }

  /** 聊天页主题是否从角色形象取色（默认开）；关闭后固定用默认樱花粉 */
  getCharacterThemeEnabled(): boolean {
    return this.getBooleanSetting(CHARACTER_THEME_KEY, true)
  }

  setCharacterThemeEnabled(enabled: boolean) {
    this.setBooleanSetting(CHARACTER_THEME_KEY, enabled)
  }

  /** 全局暂停记忆工具（默认 false = 启用）；只影响下一轮生成 */
  getMemoryToolsPaused(): boolean {
    return this.getBooleanSetting(MEMORY_TOOLS_PAUSED_KEY, false)
  }

  setMemoryToolsPaused(paused: boolean) {
    this.setBooleanSetting(MEMORY_TOOLS_PAUSED_KEY, paused)
  }

  /** 摘要触发阈值（60–90）；缺失用默认，越界 clamp，非数字抛错 */
  getSummaryTriggerPercent(): number {
    return this.getClampedIntSetting(
      SUMMARY_TRIGGER_PERCENT_KEY,
      DEFAULT_SUMMARY_TRIGGER_PERCENT,
      SUMMARY_TRIGGER_PERCENT_MIN,
      SUMMARY_TRIGGER_PERCENT_MAX,
    )
  }

  setSummaryTriggerPercent(percent: number) {
    if (
      !Number.isInteger(percent) ||
      percent < SUMMARY_TRIGGER_PERCENT_MIN ||
      percent > SUMMARY_TRIGGER_PERCENT_MAX
    ) {
      throw new Error(
        `摘要触发阈值必须是 ${SUMMARY_TRIGGER_PERCENT_MIN}–${SUMMARY_TRIGGER_PERCENT_MAX} 的整数`,
      )
    }
    this.writeJson(SUMMARY_TRIGGER_PERCENT_KEY, percent)
  }

  /** 最近保留的消息条数（4–30）；缺失用默认，越界 clamp，非数字抛错 */
  getSummaryKeepMessages(): number {
    return this.getClampedIntSetting(
      SUMMARY_KEEP_MESSAGES_KEY,
      DEFAULT_SUMMARY_KEEP_MESSAGES,
      SUMMARY_KEEP_MESSAGES_MIN,
      SUMMARY_KEEP_MESSAGES_MAX,
    )
  }

  setSummaryKeepMessages(count: number) {
    if (
      !Number.isInteger(count) ||
      count < SUMMARY_KEEP_MESSAGES_MIN ||
      count > SUMMARY_KEEP_MESSAGES_MAX
    ) {
      throw new Error(
        `摘要保留条数必须是 ${SUMMARY_KEEP_MESSAGES_MIN}–${SUMMARY_KEEP_MESSAGES_MAX} 的整数`,
      )
    }
    this.writeJson(SUMMARY_KEEP_MESSAGES_KEY, count)
  }

  // ---------- 聊天语音 ----------

  /** 全部语音模型条目（不含 Key）；未添加过为空数组 */
  getTtsEntries(): TtsEntry[] {
    const raw = this.readStrictJson(TTS_ENTRIES_KEY)
    if (raw === null) return []
    if (!Array.isArray(raw)) {
      throw new Error("设置项 ttsEntries 损坏：期望语音模型条目数组")
    }
    const kept: TtsEntry[] = []
    const removed: string[] = []
    for (const item of raw) {
      if (isTtsEntry(item)) {
        kept.push(item)
        continue
      }
      // 厂商下线后旧条目无法再合成：丢弃并落库，否则每次读取都会失败
      if (isRemovedVendorEntry(item)) {
        removed.push(item.vendor)
        const id = (item as { id?: unknown }).id
        if (typeof id === "string") this.setTtsKey(id, null)
        continue
      }
      throw new Error("设置项 ttsEntries 损坏：期望语音模型条目数组")
    }
    if (removed.length > 0) {
      console.warn(
        `[settings] 已移除的语音厂商条目被丢弃：${[...new Set(removed)].join(", ")}`,
      )
      this.setTtsEntries(kept)
    }
    return kept
  }

  setTtsEntries(entries: TtsEntry[]) {
    this.writeJson(TTS_ENTRIES_KEY, entries)
  }

  /** 明文 TTS Key；没有/空字符串都返回 null（IPC 侧只回传 hasKey） */
  getTtsKey(id: string): string | null {
    const raw = this.readStrictJson(ttsKeyOf(id))
    if (raw === null) return null
    if (typeof raw !== "string") {
      throw new Error(`设置项 ttsKey:${id} 损坏：期望字符串`)
    }
    return raw.length > 0 ? raw : null
  }

  setTtsKey(id: string, key: string | null) {
    if (key === null || key.length === 0) {
      this.deleteKey(ttsKeyOf(id))
      return
    }
    this.writeJson(ttsKeyOf(id), key)
  }

  /** 每角色发语音概率（0-100）；未设置 = 30（损坏抛错，不静默回退） */
  getCharacterVoiceFrequency(characterId: number): VoiceFrequencyPercent {
    const raw = this.readStrictJson(characterVoiceFrequencyOf(characterId))
    if (raw === null) return DEFAULT_VOICE_FREQUENCY_PERCENT
    if (!isVoiceFrequencyPercent(raw)) {
      throw new Error(
        `设置项 characterVoiceFrequency:${characterId} 损坏：期望 0-100 的整数`,
      )
    }
    return raw
  }

  setCharacterVoiceFrequency(
    characterId: number,
    frequency: VoiceFrequencyPercent | null,
  ) {
    const key = characterVoiceFrequencyOf(characterId)
    if (frequency === null) {
      this.deleteKey(key)
      return
    }
    if (!isVoiceFrequencyPercent(frequency)) {
      throw new Error("语音频率必须是 0-100 的整数")
    }
    this.writeJson(key, frequency)
  }

  /** 每角色音色；没配为 null（损坏抛错） */
  getCharacterVoice(characterId: number): CharacterVoice | null {
    const raw = this.readStrictJson(characterVoiceOf(characterId))
    if (raw === null) return null
    if (!isCharacterVoice(raw)) {
      throw new Error(`设置项 characterVoice:${characterId} 损坏：期望 { entryId, voiceId }`)
    }
    return raw
  }

  /** 每角色 AI 模式开关；未设置 = 关闭（bool 损坏按默认处理，与其它开关一致） */
  getCharacterEventAi(characterId: number): boolean {
    return this.getBooleanSetting(characterEventAiOf(characterId), false)
  }

  setCharacterEventAi(characterId: number, enabled: boolean) {
    this.setBooleanSetting(characterEventAiOf(characterId), enabled)
  }

  setCharacterVoice(characterId: number, voice: CharacterVoice | null) {
    if (voice === null) {
      this.deleteKey(characterVoiceOf(characterId))
      return
    }
    this.writeJson(characterVoiceOf(characterId), voice)
  }

  // ---------- 角色通话（ASR） ----------

  /** 已保存的 ASR 厂商配置；未配置过为空数组（损坏抛错，不静默回退） */
  getAsrVendors(): AsrVendorConfig[] {
    const raw = this.readStrictJson(ASR_VENDORS_KEY)
    if (raw === null) return []
    if (!Array.isArray(raw) || !raw.every(isAsrVendorConfig)) {
      throw new Error("设置项 asrVendors 损坏：期望 ASR 厂商配置数组")
    }
    return raw
  }

  setAsrVendors(vendors: AsrVendorConfig[]) {
    this.writeJson(ASR_VENDORS_KEY, vendors)
  }

  /** 明文 ASR Key；没有/空字符串都返回 null（IPC 侧只回传 hasKey） */
  getAsrKey(vendor: AsrVendorId): string | null {
    const raw = this.readStrictJson(asrKeyOf(vendor))
    if (raw === null) return null
    if (typeof raw !== "string") {
      throw new Error(`设置项 asrKey:${vendor} 损坏：期望字符串`)
    }
    return raw.length > 0 ? raw : null
  }

  setAsrKey(vendor: AsrVendorId, key: string | null) {
    if (key === null || key.length === 0) {
      this.deleteKey(asrKeyOf(vendor))
      return
    }
    this.writeJson(asrKeyOf(vendor), key)
  }

  /** 通话默认 ASR 供应商；null = 未选择（损坏抛错） */
  getAsrDefaultVendor(): AsrVendorId | null {
    const raw = this.readStrictJson(ASR_DEFAULT_VENDOR_KEY)
    if (raw === null) return null
    if (!isAsrVendorId(raw)) {
      throw new Error("设置项 asrDefaultVendor 损坏：期望 ASR 厂商 id")
    }
    return raw
  }

  setAsrDefaultVendor(vendor: AsrVendorId | null) {
    if (vendor === null) {
      this.deleteKey(ASR_DEFAULT_VENDOR_KEY)
      return
    }
    this.writeJson(ASR_DEFAULT_VENDOR_KEY, vendor)
  }

  /** 聊天窗口上次的位置尺寸；未记录过为 null（用默认居中） */
  getChatWindowBounds(): ChatWindowBounds | null {
    const raw = this.readStrictJson(CHAT_WINDOW_BOUNDS_KEY)
    if (raw === null) return null
    if (typeof raw !== "object") {
      throw new Error("设置项 chat:windowBounds 损坏：期望 { x, y, width, height }")
    }
    const b = raw as Record<string, unknown>
    const values = ["x", "y", "width", "height"] as const
    if (
      values.some(
        (key) =>
          typeof b[key] !== "number" ||
          !Number.isFinite(b[key]) ||
          (key !== "x" && key !== "y" && b[key] <= 0),
      )
    ) {
      throw new Error("设置项 chat:windowBounds 损坏：坐标或尺寸非法")
    }
    return {
      x: Math.round(b.x as number),
      y: Math.round(b.y as number),
      width: Math.round(b.width as number),
      height: Math.round(b.height as number),
    }
  }

  setChatWindowBounds(bounds: ChatWindowBounds) {
    this.writeJson(CHAT_WINDOW_BOUNDS_KEY, bounds)
  }

  // ---------- 激活角色指针 ----------

  /** 当前激活的角色 id（全局唯一）；零角色时为 null */
  getActiveCharacter(): number | null {
    const raw = this.readRaw(ACTIVE_CHARACTER_KEY)
    if (raw === null) return null
    try {
      const id = JSON.parse(raw) as number
      return typeof id === "number" ? id : null
    } catch (e) {
      // 指针损坏按零角色处理，不阻断启动
      console.warn("[tomo] 激活角色指针损坏，按零角色处理：", e)
      return null
    }
  }

  /** 设置/清除激活角色指针（null 时删除该 key） */
  setActiveCharacter(id: number | null) {
    if (id === null) {
      this.deleteKey(ACTIVE_CHARACTER_KEY)
      return
    }
    this.writeJson(ACTIVE_CHARACTER_KEY, id)
  }

  // ---------- 当前 Agent ----------

  /**
   * 当前 Agent：宠物窗口与语音通道只服务它下面的激活角色。
   * 这是运行时门控的唯一事实源（渲染进程的切换器经 IPC 读写它）。
   */
  getCurrentAgent(): AgentId {
    const raw = this.readRaw(CURRENT_AGENT_KEY)
    if (raw === null) return DEFAULT_CURRENT_AGENT
    try {
      const agent = JSON.parse(raw) as unknown
      return isAgentId(agent) ? agent : DEFAULT_CURRENT_AGENT
    } catch (e) {
      // 指针损坏按默认值处理，不阻断启动
      console.warn("[tomo] 当前 Agent 指针损坏，按默认处理：", e)
      return DEFAULT_CURRENT_AGENT
    }
  }

  setCurrentAgent(agent: AgentId) {
    this.writeJson(CURRENT_AGENT_KEY, agent)
  }

  // ---------- 宠物窗口位置 ----------

  /** 宠物窗口上次停靠位置；未记录过为 null（用默认右下角） */
  getPetPosition(): { x: number; y: number } | null {
    const raw = this.readRaw(PET_POSITION_KEY)
    if (raw === null) return null
    try {
      const pos = JSON.parse(raw) as { x: number; y: number }
      return typeof pos.x === "number" && typeof pos.y === "number" ? pos : null
    } catch (e) {
      // 值损坏按未记录处理，回默认位置
      console.warn("[tomo] 宠物位置记录损坏，回默认位置：", e)
      return null
    }
  }

  /** 拖拽结束持久化宠物位置（重启恢复） */
  setPetPosition(pos: { x: number; y: number }) {
    this.writeJson(PET_POSITION_KEY, pos)
  }

  /**
   * 忘掉上次停靠位置（设置页「重置位置」）——**删记录而不是写一个坐标**：
   * 默认位置是按**当时的**主屏工作区算的（任务栏挪过、分辨率改过都会变），
   * 写死一份坐标等于把此刻的屏幕布局冻进库里，换台显示器就又不是默认了。
   */
  clearPetPosition() {
    this.deleteKey(PET_POSITION_KEY)
  }

  // ---------- 桌面宠物总开关 ----------

  /**
   * 用户允许显示桌面宠物吗（缺省 true）。
   *
   * 与「当前 Agent 有激活角色」「该角色有身体」是**三道独立的门**（决策 19 + 决策 37）：
   * 前两道由数据决定，这一道由用户决定。分开记是因为混在一起就答不出
   * 「我明明有宠物，为什么没有」——三道门各有各的原因与各自的解法。
   *
   * 存的是 `visible` 而不是 `hidden`：与 IPC 和界面的说法一致，少一层取反就少一处会写错的地方。
   */
  getPetVisible(): boolean {
    const raw = this.readRaw(PET_VISIBLE_KEY)
    if (raw === null) return true
    try {
      const v = JSON.parse(raw) as unknown
      return typeof v === "boolean" ? v : true
    } catch (e) {
      // 值损坏按显示处理：宁可多显示一只宠物，也不要让用户以为宠物坏了
      console.warn("[tomo] 桌面宠物开关损坏，按显示处理：", e)
      return true
    }
  }

  setPetVisible(visible: boolean) {
    this.writeJson(PET_VISIBLE_KEY, visible)
  }

  getPetToolbarPosition(): PetToolbarPosition {
    const value = this.readStrictJson(PET_TOOLBAR_POSITION_KEY)
    if (value === null) return DEFAULT_PET_TOOLBAR_POSITION
    if (!isPetToolbarPosition(value)) {
      throw new Error(
        "设置项 pet:toolbarPosition 损坏：期望 bottom / left / right"
      )
    }
    return value
  }

  setPetToolbarPosition(position: PetToolbarPosition) {
    if (!isPetToolbarPosition(position)) throw new Error("非法的悬停操作栏位置")
    this.writeJson(PET_TOOLBAR_POSITION_KEY, position)
  }

  getPetScale(): number {
    const value = this.readStrictJson(PET_SCALE_KEY, DEFAULT_PET_SCALE)
    if (!isPetScale(value)) throw new Error("设置项 pet:scale 损坏：非法的宠物大小")
    return value
  }

  setPetScale(scale: number) {
    if (!isPetScale(scale)) throw new Error("非法的宠物大小")
    this.writeJson(PET_SCALE_KEY, scale)
  }

  // ---------- 气泡外观（全局） ----------

  getPetBubbleSettings(): PetBubbleSettings {
    return {
      style: this.getPetBubbleStyle(),
      font: this.getPetBubbleFont(),
      fontSize: this.getPetBubbleFontSize(),
    }
  }

  getPetBubbleStyle(): PetBubbleStyle {
    const value = this.readStrictJson(PET_BUBBLE_STYLE_KEY)
    if (value === null) return DEFAULT_PET_BUBBLE_STYLE
    if (!isPetBubbleStyle(value)) {
      throw new Error(
        "设置项 pet:bubbleStyle 损坏：期望 comic / novel / note / variety / soft"
      )
    }
    return value
  }

  setPetBubbleStyle(style: PetBubbleStyle) {
    if (!isPetBubbleStyle(style)) throw new Error("非法的气泡样式")
    this.writeJson(PET_BUBBLE_STYLE_KEY, style)
  }

  getPetBubbleFont(): PetBubbleFont {
    const value = this.readStrictJson(PET_BUBBLE_FONT_KEY)
    if (value === null) return DEFAULT_PET_BUBBLE_FONT
    if (!isPetBubbleFont(value)) {
      throw new Error(
        "设置项 pet:bubbleFont 损坏：期望 kuaile / wenkai / yahei / youyuan / kaiti / dengxian"
      )
    }
    return value
  }

  setPetBubbleFont(font: PetBubbleFont) {
    if (!isPetBubbleFont(font)) throw new Error("非法的气泡字体")
    this.writeJson(PET_BUBBLE_FONT_KEY, font)
  }

  getPetBubbleFontSize(): number {
    const value = this.readStrictJson(PET_BUBBLE_FONT_SIZE_KEY)
    if (value === null) return DEFAULT_PET_BUBBLE_FONT_SIZE
    if (!isPetBubbleFontSize(value)) {
      throw new Error(
        `设置项 pet:bubbleFontSize 损坏：期望 ${PET_BUBBLE_FONT_SIZE_MIN}–${PET_BUBBLE_FONT_SIZE_MAX} 的整数`
      )
    }
    return value
  }

  setPetBubbleFontSize(fontSize: number) {
    if (!isPetBubbleFontSize(fontSize)) throw new Error("非法的气泡字号")
    this.writeJson(PET_BUBBLE_FONT_SIZE_KEY, fontSize)
  }

  // ---------- 本体描边（全局） ----------

  getPetOutlineStyle(): PetOutlineStyle {
    const value = this.readStrictJson(PET_OUTLINE_STYLE_KEY)
    if (value === null) return DEFAULT_PET_OUTLINE_STYLE
    if (!isPetOutlineStyle(value)) {
      throw new Error("设置项 pet:outlineStyle 损坏：期望 none / white / black")
    }
    return value
  }

  setPetOutlineStyle(style: PetOutlineStyle) {
    if (!isPetOutlineStyle(style)) throw new Error("非法的描边样式")
    this.writeJson(PET_OUTLINE_STYLE_KEY, style)
  }

  // ---------- 开机自启 ----------

  /** 是否随登录启动（缺省 true；损坏按开处理） */
  getAutostart(): boolean {
    return this.getBooleanSetting(AUTOSTART_KEY, true)
  }

  setAutostart(enabled: boolean) {
    this.setBooleanSetting(AUTOSTART_KEY, enabled)
  }

  /**
   * 整数设置：缺失返回默认；越界 clamp 到范围（用户导入/手改坏了不阻断聊天）；
   * 不是有限数字则抛错（形状损坏不静默回退）。
   */
  private getClampedIntSetting(
    key: string,
    fallback: number,
    min: number,
    max: number,
  ): number {
    const value = this.readStrictJson(key)
    if (value === null) return fallback
    if (typeof value !== "number" || !Number.isFinite(value)) {
      throw new Error(`设置项 ${key} 损坏：期望整数`)
    }
    return Math.min(max, Math.max(min, Math.round(value)))
  }

  private getBooleanSetting(key: string, fallback: boolean): boolean {
    const raw = this.readRaw(key)
    if (raw === null) return fallback
    try {
      const v = JSON.parse(raw) as unknown
      return typeof v === "boolean" ? v : fallback
    } catch (e) {
      console.warn(`[tomo] 设置项 ${key} 的值损坏，回退默认：`, e)
      return fallback
    }
  }

  private setBooleanSetting(key: string, enabled: boolean) {
    this.writeJson(key, enabled)
  }

  // ---------- 文件对话框「上次目录」 ----------

  /** 该用途上次成功选择文件所在目录；未记录过为 null */
  getLastDir(kind: DialogKind): string | null {
    const raw = this.readRaw(lastDirKey(kind))
    if (raw === null) return null
    try {
      const dir = JSON.parse(raw) as string
      return typeof dir === "string" ? dir : null
    } catch (e) {
      // 值损坏按未记录处理，不阻断对话框打开
      console.warn(`[tomo] 上次目录记录损坏（${kind}），按未记录处理：`, e)
      return null
    }
  }

  /** 记录某用途上次选择文件所在目录（覆盖旧值） */
  setLastDir(kind: DialogKind, dir: string) {
    this.writeJson(lastDirKey(kind), dir)
  }

  /** 上次随应用更新自动同步制作工具 skill 时的应用版本；未记录过为 null */
  getMakerToolsSyncedVersion(): string | null {
    const raw = this.readRaw(MAKER_TOOLS_SYNCED_VERSION_KEY)
    if (raw === null) return null
    try {
      const version = JSON.parse(raw) as unknown
      return typeof version === "string" && version ? version : null
    } catch (e) {
      console.warn("[tomo] 制作工具同步版本记录损坏，按未同步处理：", e)
      return null
    }
  }

  /** 记录本次随应用更新已完成制作工具 skill 同步的应用版本 */
  setMakerToolsSyncedVersion(version: string) {
    this.writeJson(MAKER_TOOLS_SYNCED_VERSION_KEY, version)
  }

  /** 仅缺失的设置使用默认值；已存在但损坏的 JSON 必须抛错。 */
  private readStrictJson(key: string, missing: unknown = null): unknown {
    const raw = this.readRaw(key)
    if (raw === null) return missing
    try {
      return JSON.parse(raw) as unknown
    } catch (e) {
      throw new Error(
        `设置项 ${key} 不是合法 JSON：${e instanceof Error ? e.message : String(e)}`,
        { cause: e },
      )
    }
  }

  /** 读一条原始 JSON：首次走主键查询并回填，之后（含「确实不存在」）都走内存 */
  private readRaw(key: string): string | null {
    if (this.cache.has(key)) return this.cache.get(key) ?? null
    const row = this.db
      .select()
      .from(settings)
      .where(eq(settings.key, key))
      .get()
    const value = row?.value ?? null
    this.cache.set(key, value)
    return value
  }

  private writeJson(key: string, value: unknown) {
    const json = JSON.stringify(value)
    this.db
      .insert(settings)
      .values({ key, value: json })
      .onConflictDoUpdate({ target: settings.key, set: { value: json } })
      .run()
    this.cache.set(key, json)
  }

  /** 删键并记下「不存在」，避免后续读反复查库 */
  private deleteKey(key: string) {
    this.db.delete(settings).where(eq(settings.key, key)).run()
    this.cache.set(key, null)
  }
}

/** 旧版本留下的已下线厂商条目（如已移除的 MiniMax）；未知厂商不等于数据损坏 */
function isRemovedVendorEntry(v: unknown): v is { vendor: string } {
  if (typeof v !== "object" || v === null) return false
  const vendor = (v as { vendor?: unknown }).vendor
  return typeof vendor === "string" && !isTtsVendorId(vendor)
}
