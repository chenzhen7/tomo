import * as React from "react"

/** 已播 / 已展开的语音段 key 集合；按会话存 localStorage，重启后保持 */
export interface VoiceUiState {
  played: string[]
  expanded: string[]
}

const STORAGE_PREFIX = "tomo.chat.voice:"
/** 防止 localStorage 无限增长：保留最近 N 个 key（按首次加入顺序） */
const MAX_KEYS = 500

const EMPTY: VoiceUiState = { played: [], expanded: [] }

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string")
}

function parseState(raw: string | null): VoiceUiState {
  if (raw === null) return EMPTY
  try {
    const parsed = JSON.parse(raw) as unknown
    if (typeof parsed !== "object" || parsed === null) {
      throw new Error("不是对象")
    }
    const row = parsed as Record<string, unknown>
    if (!isStringArray(row.played) || !isStringArray(row.expanded)) {
      throw new Error("played/expanded 不是字符串数组")
    }
    return { played: row.played, expanded: row.expanded }
  } catch (err) {
    console.warn("[chat] 语音本地状态损坏，已重置：", err)
    return EMPTY
  }
}

export function loadVoiceState(sessionId: number): VoiceUiState {
  try {
    return parseState(localStorage.getItem(`${STORAGE_PREFIX}${sessionId}`))
  } catch (err) {
    console.warn("[chat] 读取语音本地状态失败：", err)
    return EMPTY
  }
}

export function saveVoiceState(sessionId: number, state: VoiceUiState): void {
  try {
    localStorage.setItem(`${STORAGE_PREFIX}${sessionId}`, JSON.stringify(state))
  } catch (err) {
    console.warn("[chat] 保存语音本地状态失败：", err)
  }
}

/** 并集 + 保留最近 MAX_KEYS 个；插入顺序不变 */
export function appendVoiceKeys(current: string[], keys: string[]): string[] {
  const set = new Set(current)
  for (const key of keys) set.add(key)
  return Array.from(set).slice(-MAX_KEYS)
}

export function useVoiceState(sessionId: number) {
  // MessageList 以 sessionId 为 key 重挂载，切会话时初始值自然重读
  const [state, setState] = React.useState<VoiceUiState>(() =>
    loadVoiceState(sessionId),
  )
  const persistedRef = React.useRef(state)

  React.useEffect(() => {
    if (state === persistedRef.current) return
    persistedRef.current = state
    saveVoiceState(sessionId, state)
  }, [sessionId, state])

  const playedSet = React.useMemo(() => new Set(state.played), [state.played])
  const expandedSet = React.useMemo(
    () => new Set(state.expanded),
    [state.expanded],
  )

  const markPlayed = React.useCallback((key: string) => {
    setState((prev) =>
      prev.played.includes(key)
        ? prev
        : { ...prev, played: appendVoiceKeys(prev.played, [key]) },
    )
  }, [])

  const expand = React.useCallback((keys: string[]) => {
    if (keys.length === 0) return
    setState((prev) => {
      const next = appendVoiceKeys(prev.expanded, keys)
      return next.length === prev.expanded.length
        ? prev
        : { ...prev, expanded: next }
    })
  }, [])

  const isPlayed = React.useCallback(
    (key: string) => playedSet.has(key),
    [playedSet],
  )
  const isExpanded = React.useCallback(
    (key: string) => expandedSet.has(key),
    [expandedSet],
  )

  return { isPlayed, isExpanded, markPlayed, expand }
}
