import type { ToolCall } from "./types"

/**
 * 把模型给出的 JSON 参数解析成对象。
 * 非法参数不抛错：保留原因，由工具层返回可读错误给模型修正。
 */
export function buildToolCall(
  id: string,
  name: string,
  argumentsText: string,
): ToolCall {
  if (!argumentsText.trim()) {
    return { id, name, arguments: {}, argumentsText }
  }
  try {
    const parsed: unknown = JSON.parse(argumentsText)
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return {
        id,
        name,
        arguments: {},
        argumentsText,
        argumentsError: "工具参数不是 JSON 对象",
      }
    }
    return { id, name, arguments: parsed as Record<string, unknown>, argumentsText }
  } catch (err) {
    return {
      id,
      name,
      arguments: {},
      argumentsText,
      argumentsError: err instanceof Error ? err.message : String(err),
    }
  }
}

/** 部分 Provider 不返回调用 id（Ollama）；用序号合成，保证同轮内唯一 */
export function syntheticToolCallId(index: number): string {
  return `call-${index}`
}
