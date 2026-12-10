/**
 * 后台情绪分类：每轮回复完成后，用 `emotionModel`（空则跟随聊天模型）给角色打分。
 *
 * 只产出固定标签之一，存内存、不落库；下一轮覆盖，失败保留上一情绪（log.warn，不伪造）。
 * 情绪只驱动聊天页的小标签——**不换立绘、不改气泡、不改空闲动作**（P1），
 * 因此也不会覆盖桌宠的事件瞬时态（事件状态优先）。
 */

import {
  EMOTION_LABELS,
  isEmotionLabel,
  type ChatStreamPush,
  type EmotionLabel,
  type EmotionView,
} from "../../../src/shared/chat"
import {
  thinkingCapabilityFor,
  thinkingRequestFor,
} from "../../../src/shared/models"
import type { ChatModelConfig } from "../../../src/shared/providers"
import type { ChatStreamEvent } from "./provider/types"
import type { ProviderStreamRequest } from "./provider/ProviderRegistry"

/**
 * 输出上限。不能只给几个 token：推理型模型（如 DeepSeek Flash）会先输出
 * `reasoning_content`，预算太小时思考尚未结束就被截断，`content` 永远是空串。
 * 非推理模型只会输出一个标签，上限只是保底，不会真的用满。
 */
export const EMOTION_MAX_OUTPUT = 512

const EMOTION_SYSTEM_PROMPT = `只输出一个标签，从以下 ${EMOTION_LABELS.length} 个中选一个，不要输出其他内容：
${EMOTION_LABELS.join(" / ")}

根据角色最后一轮回复判断它此刻的情绪，可以结合用户刚才说的话。`

/** 只匹配完整单词，避免把 affectionate 之类误判成 affection */
const LABEL_PATTERN = new RegExp(`\\b(${EMOTION_LABELS.join("|")})\\b`, "i")

export interface EmotionModelSource {
  /** 情绪模型（独立配置优先，否则跟随聊天模型）；null = 两者都未配置 */
  resolveEmotionModelConfig(maxTokens: number): ChatModelConfig | null
}

export interface EmotionProviderSource {
  stream(
    providerId: string,
    request: ProviderStreamRequest,
  ): AsyncIterable<ChatStreamEvent>
}

export interface EmotionServiceDeps {
  models: EmotionModelSource
  providers: EmotionProviderSource
  emit: (event: ChatStreamPush) => void
  now?: () => Date
}

export class EmotionService {
  private readonly models: EmotionModelSource
  private readonly providers: EmotionProviderSource
  private readonly emit: (event: ChatStreamPush) => void
  private readonly now: () => Date

  private readonly emotions = new Map<number, EmotionView>()
  /** 每个会话最多一个在跑的请求；新回复到达时取消旧任务 */
  private readonly running = new Map<number, AbortController>()

  constructor(deps: EmotionServiceDeps) {
    this.models = deps.models
    this.providers = deps.providers
    this.emit = deps.emit
    this.now = deps.now ?? (() => new Date())
  }

  get(sessionId: number): EmotionView | null {
    return this.emotions.get(sessionId) ?? null
  }

  /** 一轮回复完成：后台分类，不阻塞聊天、不抛错给调用方 */
  observe(sessionId: number, userText: string, replyText: string): void {
    const reply = replyText.trim()
    if (!reply) return

    this.running.get(sessionId)?.abort()
    const controller = new AbortController()
    this.running.set(sessionId, controller)

    void this.run(sessionId, userText.trim(), reply, controller)
      .catch((err) => {
        // 新任务已经接管时旧任务的失败没有意义，也不再覆盖上一情绪
        if (controller.signal.aborted) return
        console.warn(`[chat] 情绪分类失败（session=${sessionId}），保留上一情绪：`, err)
      })
      .finally(() => {
        if (this.running.get(sessionId) === controller) {
          this.running.delete(sessionId)
        }
      })
  }

  /** 会话删除：中止任务并清掉情绪 */
  forget(sessionId: number): void {
    this.running.get(sessionId)?.abort()
    this.running.delete(sessionId)
    this.emotions.delete(sessionId)
  }

  /** 应用退出：中止全部后台任务，不再推事件 */
  shutdown(): void {
    for (const controller of this.running.values()) controller.abort()
    this.running.clear()
    this.emotions.clear()
  }

  private async run(
    sessionId: number,
    userText: string,
    replyText: string,
    controller: AbortController,
  ): Promise<void> {
    const model = this.models.resolveEmotionModelConfig(EMOTION_MAX_OUTPUT)
    if (!model) throw new Error("尚未配置情绪模型")

    const thinking = thinkingRequestFor(
      null,
      thinkingCapabilityFor(model.model, model.vendor),
      "aux",
    )
    const request: ProviderStreamRequest = {
      model: model.model,
      system: EMOTION_SYSTEM_PROMPT,
      messages: [
        {
          role: "user",
          content: `用户：${userText || "（无）"}\n角色：${replyText}`,
        },
      ],
      // 辅助调用不指定输出上限；能关思考的模型显式关
      contextWindow: model.contextWindow,
      ...(thinking ? { thinking } : {}),
      signal: controller.signal,
    }

    let text = ""
    for await (const event of this.providers.stream(model.providerId, request)) {
      if (event.type === "text") {
        text += event.text
        continue
      }
      if (event.type === "error") throw new Error(event.message)
      if (event.type === "done") break
    }

    const label = parseEmotionLabel(text)
    if (!label) {
      throw new Error(`情绪模型返回了无法识别的标签：${text.trim().slice(0, 40)}`)
    }
    if (controller.signal.aborted) return

    const emotion: EmotionView = { label, at: this.now().toISOString() }
    this.emotions.set(sessionId, emotion)
    this.emit({ type: "emotion", sessionId, emotion })
  }
}

/** 从模型输出里取第一个合法标签（容忍 "emotion: joy" 之类的包装） */
export function parseEmotionLabel(text: string): EmotionLabel | null {
  const match = LABEL_PATTERN.exec(text.trim())
  if (!match) return null
  const label = match[1].toLowerCase()
  return isEmotionLabel(label) ? label : null
}
