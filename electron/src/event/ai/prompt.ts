/**
 * 事件通知的提示词组装（纯函数）。
 *
 * 不走 PromptAssembler：事件通知不需要摘要/记忆/贴纸/工作快照，只需要
 * 「角色人格 + 一条固定指令 + 事件会话最近若干轮」。
 * 人格为空时复用聊天内核提示词，避免两处各写一句。
 */

import {
  relationshipPrompt,
  type AffinityStage,
} from "../../../../src/shared/affinity"
import { KERNEL_PROMPT } from "../../chat/PromptAssembler"
import type { ChatMessage } from "../../chat/provider/types"
import type { EventNoticeRow } from "../../database/repository/EventNoticeRepository"

export const EVENT_NOTICE_INSTRUCTION = `【任务】
你就是用户正在使用的 AI Agent助手。下面这条事件是你自己刚经历的工作的事件回调片段，请用角色自己的口吻说一句话，让用户知道发生了什么。
要求：
- 只输出这一句话本身，不要加引号、括号说明、报幕、事件名或 Markdown；
- 不超过 50 个字，不要换行；
- 不要编造事件里没有的信息；
- 不要提及网址、链接或代码；
- 不要使用 emoji；
- 参考最近几条通知，禁止重复上一句的措辞和句式的雷同。`

export interface EventPromptInput {
  /** 角色人格；null/空白 = 回退聊天内核 */
  persona: string | null
  /** 关系阶段；null = 不注入（没有角色/旧调用路径） */
  relationshipStage?: AffinityStage | null
  /** 事件会话窗口（时间升序，最旧在前） */
  history: Pick<EventNoticeRow, "requestText" | "responseText">[]
  /** 本轮事件消息（已清洗） */
  eventMessage: string
}

export interface EventPrompt {
  system: string
  messages: ChatMessage[]
}

/** 历史按 user=事件 / assistant=通知 原样交替，当前事件永远是最后一条 user */
export function buildEventPrompt(input: EventPromptInput): EventPrompt {
  const persona = input.persona?.trim()
  const system = [
    persona || KERNEL_PROMPT,
    ...(input.relationshipStage ? [relationshipPrompt(input.relationshipStage)] : []),
    EVENT_NOTICE_INSTRUCTION,
  ].join("\n\n")

  const messages: ChatMessage[] = []
  for (const round of input.history) {
    // 正常写入的轮次两段都非空；空串只可能来自手工数据，跳过避免发出空消息
    if (round.requestText.trim()) {
      messages.push({ role: "user", content: round.requestText })
    }
    if (round.responseText.trim()) {
      messages.push({ role: "assistant", content: round.responseText })
    }
  }
  messages.push({ role: "user", content: input.eventMessage })

  // Anthropic 要求首条为 user；正常写入的会话总是 user 开头，这里只防手工数据
  if (messages[0]?.role === "assistant") {
    messages.unshift({ role: "user", content: "（开始对话）" })
  }
  return { system, messages }
}
