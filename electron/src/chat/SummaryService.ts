/**
 * 书签式增量摘要。
 *
 * 摘要挂在「第一条未摘要消息」（书签）的 `MessageData.summary` 上：它之前的消息都已摘要，
 * 它及之后的消息原样发送。每轮生成成功后按估算占用判断是否触发；触发时把书签之后、
 * 最近 N 条之前的消息折叠进摘要，书签随之前移。没有候选 / 任务失败都不改动旧摘要。
 *
 * 所有消息写入都经过 MessageRepository，书签移动与清除在同一个事务里完成。
 */

import {
  type ChatStreamPush,
  type SummaryPanelView,
} from "../../../src/shared/chat"
import {
  thinkingCapabilityFor,
  thinkingRequestFor,
} from "../../../src/shared/models"
import type { ChatModelConfig } from "../../../src/shared/providers"
import type { MessageRepository, MessageRow } from "../database/repository/MessageRepository"
import { messagePromptTextOf } from "../database/repository/MessageRepository"
import type { SessionRepository } from "../database/repository/SessionRepository"
import type { SettingsRepository } from "../database/repository/SettingsRepository"
import type { ChatStreamEvent } from "./provider/types"
import type { ProviderStreamRequest } from "./provider/ProviderRegistry"
import {
  calibrationKey,
  DEFAULT_OUTPUT_RESERVE,
  TokenEstimator,
} from "./TokenEstimator"

/** 摘要本身的输出上限（docs/tomo3.4-摘要重构实施计划.md §5.5） */
export const SUMMARY_MAX_OUTPUT = 800

/** 单次请求的输入预算：模型的 60% 再减去输出上限，给标签与提示留余量 */
const INPUT_BUDGET_RATIO = 0.6
const MIN_CHUNK_TOKENS = 512

/** 摘要提示词：角色 / 核心原则 / 输出结构；`{summary_max_tokens}` 由用户提供的占位符 */
const SUMMARY_SYSTEM_PROMPT = `# Role
你是一个专注于情感陪伴与长期记忆管理的后台记忆整理助手。你的任务是将【历史记忆摘要】与【新增对话记录】合并，更新为一份高度凝练、有温度且结构化的长期记忆档案。

# Core Rules (核心原则)
1. **第一/第三人称严格对齐**：统一使用“用户”和“AI（或角色名）”来指代双方，避免代词混乱。
2. **只增不减的硬性事实**：用户的基础档案、重要人际关系、宠物、明确表达过的厌恶/雷区，除非用户明确推翻，否则**永久保留**，严禁在滚动更新中遗漏。
3. **动态覆盖短期状态**：用户的“当前情绪”、“正在进行的日常话题”应随最新对话实时刷新，旧的日常琐事可淡化或归档。
4. **保留情感颗粒度**：不要只写干巴巴的事实（如“用户工作累”），要保留情绪触发点和沟通偏好（如“用户因方案被否定感到委屈，需要被无条件站队安慰，反感理性说教”）。
5. **字数控制**：总输出严格控制在 ${SUMMARY_MAX_OUTPUT} 字/Token 以内，语言精炼、客观但保留关键细节。

# Output Structure (必须严格按以下 Markdown 结构输出)

## 1. 核心画像与生活锚点 (永久保留，只增不改)
- **基础信息**：（昵称、生日/星座、职业/学校、所在城市、作息习惯等，无则填“待了解”）
- **重要关系网**：（家人、伴侣、死党、宠物名字及特征，例如：养了一只叫“煤球”的英短）
- **偏好与雷区**：
  - 喜欢：（食物、爱好、喜欢的聊天方式，如“喜欢被叫小名”、“喜欢睡前听故事”）
  - 雷区/禁忌：（绝对不能提的话题、讨厌的语气，如“讨厌被催促早睡”、“近期刚分手，勿提前任”）

## 2. 关系进展与专属梗 (长期记忆)
- **当前关系定位**：（如：初识破冰 / 暧昧升温 / 灵魂挚友 / 恋人模式 / 欢喜冤家）
- **共同经历与专属梗**：（双方约定过的暗号、爱称、一起聊过的高光时刻或未完成的约定，如“约定周末一起看《星际穿越》”）

## 3. 近期情感轨迹与核心事件 (动态滚动，保留近3-5天重点)
- **核心事件脉络**：（按时间顺序简述近期发生的重要事情及后续进展，已彻底翻篇的小事可合并）
- **情绪变化曲线**：（如：前两天因考试焦虑低落 -> 昨晚成绩出来后释怀开心）

## 4. 当前状态与待跟进话题 (用于衔接下一轮对话)
- **此刻情绪与状态**：（用户最新一条消息展现出的情绪、所处场景，如“刚下班在地铁上，疲惫但有点小期待”）
- **主动关怀切入点**：（下次聊天时 AI 可以自然提起或关心的事，如“明天上午用户要去医院拔智齿，记得关心恢复情况”）

---
# Input Data
【历史记忆摘要】：
{existing_summary}

【新增对话记录】：
{new_conversation_chunk}

请输出更新后的记忆档案：`

type RunMode = "auto" | "absorb" | "rebuild"

export interface SummaryModelSource {
  /** 摘要模型（独立配置优先，否则跟随聊天模型）；null = 两者都未配置 */
  resolveSummaryModelConfig(maxTokens: number): ChatModelConfig | null
}

export interface SummaryProviderSource {
  stream(
    providerId: string,
    request: ProviderStreamRequest,
  ): AsyncIterable<ChatStreamEvent>
}

export interface SummaryServiceDeps {
  sessions: SessionRepository
  messages: MessageRepository
  settings: SettingsRepository
  models: SummaryModelSource
  providers: SummaryProviderSource
  /** 与聊天共用同一个估算器（含真实 usage 校准） */
  estimator: TokenEstimator
  emit: (event: ChatStreamPush) => void
  now?: () => Date
}

interface Plan {
  rows: MessageRow[]
  anchor: MessageRow | null
  /** 本次要折叠进摘要的消息（书签之后、最近 N 条之前） */
  candidates: MessageRow[]
  /** 新书签：第一条不参与本次摘要的消息 */
  newAnchor: MessageRow
}

interface RunningTask {
  controller: AbortController
  /** 任务快照里的消息 id；被删除即作废 */
  coveredIds: number[]
  /** 写入目标书签；删除/截断会连带删掉它 */
  anchorId: number
  invalidated: boolean
}

export class SummaryService {
  private readonly sessions: SessionRepository
  private readonly messages: MessageRepository
  private readonly settings: SettingsRepository
  private readonly models: SummaryModelSource
  private readonly providers: SummaryProviderSource
  private readonly emit: (event: ChatStreamPush) => void
  private readonly now: () => Date
  private readonly estimator: TokenEstimator

  private readonly running = new Map<number, RunningTask>()
  /** 当前任务结束后需要重新判断的会话 */
  private readonly pending = new Set<number>()
  /** 最近一次 afterTurn 的需求/容量，排队重算时复用 */
  private readonly lastDemand = new Map<
    number,
    { demand: number; capacity: number }
  >()

  constructor(deps: SummaryServiceDeps) {
    this.sessions = deps.sessions
    this.messages = deps.messages
    this.settings = deps.settings
    this.models = deps.models
    this.providers = deps.providers
    this.emit = deps.emit
    this.now = deps.now ?? (() => new Date())
    this.estimator = deps.estimator
  }

  view(sessionId: number): SummaryPanelView {
    const anchor = this.messages.summaryAnchor(sessionId)
    const rows = this.messages.list(sessionId)
    const anchorIndex = anchor
      ? rows.findIndex((row) => row.id === anchor.id)
      : -1
    return {
      summary: anchor?.data.summary ?? null,
      anchorMessageId: anchor?.id ?? null,
      anchorSeq: anchor?.seq ?? null,
      coveredCount: anchorIndex >= 0 ? anchorIndex : 0,
      running: this.running.has(sessionId),
      pending: this.pending.has(sessionId),
      error: this.sessions.getMeta(sessionId).summaryError ?? null,
    }
  }

  isRunning(sessionId: number): boolean {
    return this.running.has(sessionId)
  }

  /** ChatGenerationService 每轮生成成功后调用；demand/capacity 都是估算值 */
  afterTurn(sessionId: number, demand: number, capacity: number): void {
    this.lastDemand.set(sessionId, { demand, capacity })
    if (this.running.has(sessionId)) {
      this.pending.add(sessionId)
      this.emit({ type: "summary", sessionId })
      return
    }
    if (capacity <= 0) return
    const percent = this.settings.getSummaryTriggerPercent()
    if (demand / capacity < percent / 100) return
    const plan = this.plan(sessionId)
    if (!plan || !hasSummarizable(plan.candidates)) return
    void this.run(sessionId, plan, "auto", plan.newAnchor.id, false)
  }

  /** 手动立即摘要：忽略阈值；没有候选时报错 */
  async absorb(sessionId: number): Promise<SummaryPanelView> {
    this.assertIdle(sessionId)
    const plan = this.plan(sessionId)
    if (!plan || !hasSummarizable(plan.candidates)) {
      throw new Error("没有需要摘要的新消息")
    }
    await this.run(sessionId, plan, "absorb", plan.newAnchor.id, true)
    return this.view(sessionId)
  }

  /** 重建：重算书签之前的全部消息，书签不动 */
  async rebuild(sessionId: number): Promise<SummaryPanelView> {
    this.assertIdle(sessionId)
    const anchor = this.messages.summaryAnchor(sessionId)
    if (!anchor) throw new Error("还没有可重建的摘要")
    const rows = this.messages.list(sessionId)
    const anchorIndex = rows.findIndex((row) => row.id === anchor.id)
    if (anchorIndex <= 0) throw new Error("摘要覆盖的消息已不存在")
    const covered = rows.slice(0, anchorIndex)
    if (!hasSummarizable(covered)) throw new Error("摘要覆盖的消息已不存在")
    const plan: Plan = {
      rows,
      anchor,
      candidates: covered,
      newAnchor: anchor,
    }
    await this.run(sessionId, plan, "rebuild", anchor.id, true)
    return this.view(sessionId)
  }

  /** 手动编辑正文；空文本 = 清除摘要（书签消失，之前的消息重新变成未摘要） */
  edit(sessionId: number, text: string): SummaryPanelView {
    this.assertIdle(sessionId)
    const clean = text.trim()
    if (!clean) {
      this.messages.clearSummary(sessionId)
      this.clearError(sessionId)
      this.emit({ type: "summary", sessionId })
      return this.view(sessionId)
    }
    const anchor = this.messages.summaryAnchor(sessionId)
    if (!anchor?.data.summary) throw new Error("还没有可编辑的摘要")
    this.messages.setSummary(anchor.id, {
      text: clean,
      model: anchor.data.summary.model,
      updatedAt: this.nowIso(),
    })
    this.clearError(sessionId)
    this.emit({ type: "summary", sessionId })
    return this.view(sessionId)
  }

  /** 消息被删除/截断：正在跑的任务若覆盖到它们就作废，结果不再写库 */
  noteMessagesDeleted(sessionId: number, ids: number[]): void {
    const task = this.running.get(sessionId)
    if (!task) return
    const doomed = new Set(ids)
    if (
      doomed.has(task.anchorId) ||
      task.coveredIds.some((id) => doomed.has(id))
    ) {
      task.invalidated = true
    }
  }

  /** 会话删除：中止并忘掉该会话的一切任务 */
  forget(sessionId: number): void {
    this.running.get(sessionId)?.controller.abort()
    this.running.delete(sessionId)
    this.pending.delete(sessionId)
    this.lastDemand.delete(sessionId)
  }

  /** 应用退出：中止全部后台任务，不再写库 */
  shutdown(): void {
    for (const task of this.running.values()) task.controller.abort()
    this.running.clear()
    this.pending.clear()
    this.lastDemand.clear()
  }

  // ---------------------------------------------------------------- 任务

  private plan(sessionId: number): Plan | null {
    const rows = this.messages.list(sessionId)
    if (rows.length === 0) return null
    const anchorIndex = rows.findIndex((row) => row.data.summary !== undefined)
    const start = anchorIndex >= 0 ? anchorIndex : 0
    const keep = this.settings.getSummaryKeepMessages()
    if (rows.length - start <= keep) return null
    return {
      rows,
      anchor: anchorIndex >= 0 ? rows[anchorIndex] : null,
      candidates: rows.slice(start, rows.length - keep),
      newAnchor: rows[rows.length - keep],
    }
  }

  private async run(
    sessionId: number,
    plan: Plan,
    mode: RunMode,
    anchorId: number,
    throwOnError: boolean,
  ): Promise<void> {
    const task: RunningTask = {
      controller: new AbortController(),
      coveredIds: plan.candidates.map((row) => row.id),
      anchorId,
      invalidated: false,
    }
    this.running.set(sessionId, task)
    // 任务开始也推一次：摘要面板据此显示「后台生成中」
    this.emit({ type: "summary", sessionId })

    let failure: Error | null = null
    let succeeded = false
    try {
      if (task.controller.signal.aborted) return
      const model = this.models.resolveSummaryModelConfig(SUMMARY_MAX_OUTPUT)
      if (!model) throw new Error("尚未配置摘要模型")

      const inputRows = plan.candidates.filter(
        (row) => messagePromptTextOf(row).length > 0,
      )
      if (inputRows.length === 0) {
        throw new Error("没有可摘要的消息内容")
      }
      const baseSummary =
        mode === "rebuild" ? "" : (plan.anchor?.data.summary?.text ?? "")
      const text = await this.summarize(
        baseSummary,
        inputRows,
        model,
        task.controller.signal,
      )
      if (task.controller.signal.aborted) return
      if (task.invalidated) return

      const target = this.messages.get(anchorId)
      if (!target) return
      this.messages.setSummary(anchorId, {
        text,
        model: `${model.providerId}/${model.model}`,
        updatedAt: this.nowIso(),
      })
      this.clearError(sessionId)
      this.emit({ type: "summary", sessionId })
      succeeded = true
    } catch (e) {
      failure = e instanceof Error ? e : new Error(String(e))
      if (!task.controller.signal.aborted) {
        this.recordFailure(sessionId, failure.message)
        this.emit({ type: "summaryError", sessionId, message: failure.message })
      }
    } finally {
      this.running.delete(sessionId)
      // 失败/作废不立即重试：下一轮生成成功时会重新判断（没有额外退避）
      if (succeeded) this.startPending(sessionId)
      else this.pending.delete(sessionId)
    }

    if (failure && throwOnError) throw failure
  }

  private startPending(sessionId: number) {
    if (!this.pending.has(sessionId)) return
    this.pending.delete(sessionId)
    const last = this.lastDemand.get(sessionId)
    if (!last) return
    this.afterTurn(sessionId, last.demand, last.capacity)
  }

  /** 失败保留旧摘要，把原因写进会话 meta；不阻塞聊天 */
  private recordFailure(sessionId: number, message: string) {
    if (!this.sessions.get(sessionId)) return
    const meta = this.sessions.getMeta(sessionId)
    this.sessions.setMeta(sessionId, { ...meta, summaryError: message })
  }

  private clearError(sessionId: number) {
    const meta = this.sessions.getMeta(sessionId)
    if (meta.summaryError === undefined) return
    this.sessions.setMeta(sessionId, {})
  }

  private assertIdle(sessionId: number) {
    if (this.running.has(sessionId)) {
      throw new Error("摘要正在生成，请稍后再试")
    }
  }

  // ---------------------------------------------------------------- 模型调用

  /** 按模型窗口切块折叠；旧摘要作为第一块的前置上下文 */
  private async summarize(
    baseSummary: string,
    rows: MessageRow[],
    model: ChatModelConfig,
    signal: AbortSignal,
  ): Promise<string> {
    const modelKey = calibrationKey(model.providerId, model.model)
    // 旧摘要也占输入预算：不扣掉它，折叠后几轮就可能把窗口撑爆
    const summaryTokens = this.estimator.estimateText(baseSummary, modelKey)
    const budget = Math.max(
      MIN_CHUNK_TOKENS,
      Math.floor(model.contextWindow * INPUT_BUDGET_RATIO) -
        (model.maxTokens ?? DEFAULT_OUTPUT_RESERVE) -
        summaryTokens,
    )

    const chunks: MessageRow[][] = []
    let current: MessageRow[] = []
    let currentTokens = 0
    for (const row of rows) {
      const tokens = this.estimator.estimateText(dialogueLine(row), modelKey)
      if (tokens > budget) {
        throw new Error(
          `有单条消息超出摘要模型的输入预算（${tokens} > ${budget} token），请换更大的摘要模型`,
        )
      }
      if (current.length > 0 && currentTokens + tokens > budget) {
        chunks.push(current)
        current = []
        currentTokens = 0
      }
      current.push(row)
      currentTokens += tokens
    }
    if (current.length > 0) chunks.push(current)

    let summary = baseSummary
    for (const chunk of chunks) {
      summary = await this.callModel(
        summary,
        chunk.map(dialogueLine).join("\n"),
        model,
        signal,
      )
      if (signal.aborted) break
    }
    return summary
  }

  private async callModel(
    baseSummary: string,
    dialogue: string,
    model: ChatModelConfig,
    signal: AbortSignal,
  ): Promise<string> {
    const thinking = thinkingRequestFor(
      null,
      thinkingCapabilityFor(model.model, model.vendor),
      "aux",
    )
    const request: ProviderStreamRequest = {
      model: model.model,
      system: SUMMARY_SYSTEM_PROMPT,
      messages: [
        {
          role: "user",
          content: `【历史记忆摘要】：\n${baseSummary.trim() || "（无）"}\n\n【新增对话记录】：\n${dialogue}`,
        },
      ],
      // 摘要输出上限固定 800；能关思考的模型显式关
      contextWindow: model.contextWindow,
      maxTokens: SUMMARY_MAX_OUTPUT,
      ...(thinking ? { thinking } : {}),
      signal,
    }

    let text = ""
    for await (const event of this.providers.stream(model.providerId, request)) {
      if (event.type === "text") {
        text += event.text
        continue
      }
      if (event.type === "error") {
        throw new Error(event.message)
      }
      if (event.type === "done") break
    }

    const clean = text.trim()
    if (!clean) throw new Error("摘要模型返回了空内容")
    return clean
  }

  private nowIso(): string {
    return this.now().toISOString()
  }
}

/** 摘要输入只包含有正文/贴纸的消息；空占位计入 N，但不进摘要 */
function hasSummarizable(rows: MessageRow[]): boolean {
  return rows.some((row) => messagePromptTextOf(row).length > 0)
}

function dialogueLine(row: MessageRow): string {
  const who = row.role === "user" ? "用户" : "角色"
  const stamp = formatLocalTime(row.createdAt)
  const prefix = stamp ? `[${stamp}] ` : ""
  return `${prefix}${who}：${messagePromptTextOf(row)}`
}

/** `[YYYY-MM-DD HH:mm]`，本地时区、24 小时制；时间缺失/非法返回 null */
function formatLocalTime(iso: string | null): string | null {
  if (!iso) return null
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return null
  const pad = (n: number) => String(n).padStart(2, "0")
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
    `${pad(date.getHours())}:${pad(date.getMinutes())}`
  )
}
