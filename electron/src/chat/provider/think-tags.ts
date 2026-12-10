/**
 * 「思考写进正文」的本地模型兼容层。
 *
 * 只认正文**最开头**的 `<think>…</think>`（没有前导空白），且仅对 Ollama /
 * Chat Completions 兼容启用；原生 `reasoning` 事件一旦出现就放弃标签解析，
 * 避免同一段内容被算两次。未闭合时剩余正文全部算思考。
 */

import type { ChatStreamEvent } from "./types"

const PREFIX = "<think>"
const SUFFIX = "</think>"

type Mode = "undecided" | "text" | "thinking"

export async function* splitContentThinking(
  events: AsyncIterable<ChatStreamEvent>,
  enabled: boolean,
): AsyncIterable<ChatStreamEvent> {
  if (!enabled) {
    for await (const event of events) yield event
    return
  }

  let mode: Mode = "undecided"
  let buffer = ""
  let hasNativeReasoning = false

  /** 在 thinking 模式下消费一段正文：尽量流式吐出，只留后缀长度的尾巴 */
  const consumeThinking = (text: string): ChatStreamEvent[] => {
    const out: ChatStreamEvent[] = []
    buffer += text
    const index = buffer.indexOf(SUFFIX)
    if (index >= 0) {
      if (index > 0) {
        out.push({ type: "reasoning", text: buffer.slice(0, index) })
      }
      const rest = buffer.slice(index + SUFFIX.length)
      buffer = ""
      mode = "text"
      if (rest) out.push({ type: "text", text: rest })
      return out
    }
    const keep = SUFFIX.length - 1
    if (buffer.length > keep) {
      out.push({ type: "reasoning", text: buffer.slice(0, -keep) })
      buffer = buffer.slice(-keep)
    }
    return out
  }

  for await (const event of events) {
    if (event.type === "reasoning") {
      hasNativeReasoning = true
      // 原生字段出现即放弃标签解析；已经当思考收到的内容只能保持现状，避免重复
      if (mode === "thinking" && buffer) {
        yield { type: "text", text: buffer }
        buffer = ""
        mode = "text"
      } else if (mode === "undecided" && buffer) {
        yield { type: "text", text: buffer }
        buffer = ""
        mode = "text"
      }
      yield event
      continue
    }

    if (event.type !== "text") {
      if (event.type === "done" || event.type === "error") {
        if (mode === "thinking" && buffer) {
          yield { type: "reasoning", text: buffer }
          buffer = ""
        } else if (mode === "undecided" && buffer) {
          yield { type: "text", text: buffer }
          buffer = ""
        }
        mode = "text"
      }
      yield event
      continue
    }

    if (hasNativeReasoning || mode === "text") {
      yield event
      continue
    }

    if (mode === "thinking") {
      for (const out of consumeThinking(event.text)) yield out
      continue
    }

    // undecided：先攒够前缀长度，再决定是思考还是正文
    buffer += event.text
    if (buffer.length < PREFIX.length && PREFIX.startsWith(buffer)) continue
    if (buffer.startsWith(PREFIX)) {
      mode = "thinking"
      buffer = buffer.slice(PREFIX.length)
      for (const out of consumeThinking("")) yield out
      continue
    }
    mode = "text"
    yield { type: "text", text: buffer }
    buffer = ""
  }

  if (mode === "thinking" && buffer) {
    yield { type: "reasoning", text: buffer }
  } else if (mode === "undecided" && buffer) {
    yield { type: "text", text: buffer }
  }
}
