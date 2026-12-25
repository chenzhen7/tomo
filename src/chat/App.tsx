import * as React from "react"
import { createPortal } from "react-dom"
import { toast } from "sonner"

import {
  AiBrain01Icon,
  Cancel01Icon,
  HistoryIcon,
  MessageAdd01Icon,
} from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"

import { AppToaster } from "@/components/app-toaster"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { chatBackend } from "@/lib/chat-backend"
import { errorText } from "@/lib/errors"
import {
  EMOTION_TEXT,
  type ChatBootstrap,
  type ChatCharacter,
  type ChatContextUsage,
  type ChatRunResult,
  type ChatStreamPush,
  type ChatVoiceTarget,
  type EmotionView,
  type MessageSegmentView,
  type MessageView,
  type PromptSlotSnapshot,
  type SessionView,
} from "@/shared/chat"
import {
  AFFINITY_STAGE_META,
  type AffinityView,
} from "@/shared/affinity"
import type { CallMissing } from "@/shared/call"
import { MEMORY_LIMITS } from "@/shared/memory"
import type { ThinkingLevel } from "@/shared/providers"

import { CallSetupDialog } from "./call-setup-dialog"
import { ChatMenu } from "./chat-menu"
import { CharacterAvatar } from "./character-avatar"
import { Composer, type ComposerHandle } from "./composer"
import { EmptyHero } from "./empty-hero"
import { MemoryPanel } from "./memory-panel"
import { MessageList } from "./message-list"
import { emotionChangeOf, type EmotionChange } from "./emotion-change"
import { PersonaDialog } from "./persona-dialog"
import { CallButton, CallMiniBar, CallOverlay, CHAT_MAIN_ELEMENT_ID } from "./pet-call-dialog"
import { PromptInspector } from "./prompt-inspector"
import { SessionHistoryDialog } from "./session-history-dialog"
import { SessionSidebar } from "./session-sidebar"
import { StickerManager } from "./sticker-manager"
import { SummaryPanel } from "./summary-panel"
import { useCallController } from "./use-call-controller"
import { useCharacterTheme } from "./use-character-theme"
import { useSegmentReveal } from "./use-segment-reveal"
import { VoiceDialog } from "./voice-dialog"

/** 能落到具体消息上的流式事件；会话/角色级通知在 applyStreamEvent 里就处理掉了，不进入缓冲 */
type MessageStreamPush = Extract<ChatStreamPush, { messageId: number }>

export function App() {
  const [bootstrap, setBootstrap] = React.useState<ChatBootstrap | null>(null)
  const [loadError, setLoadError] = React.useState<string | null>(null)
  /** 正在查看的角色；与全局激活角色无关（聊天窗口从不改写激活指针） */
  const [viewedId, setViewedId] = React.useState<number | null>(null)
  const [selectedId, setSelectedId] = React.useState<number | null>(null)
  /** 当前打开的会话视图；侧边栏与顶栏都按它渲染 */
  const [selectedSession, setSelectedSession] =
    React.useState<SessionView | null>(null)
  const [messages, setMessages] = React.useState<MessageView[]>([])
  const [activeRequestId, setActiveRequestId] = React.useState<string | null>(
    null,
  )
  const [loadingMessages, setLoadingMessages] = React.useState(false)
  const [inspectorOpen, setInspectorOpen] = React.useState(false)
  const [inspectedId, setInspectedId] = React.useState<number | null>(null)
  /**
   * 检查器快照：按「消息 id + 生成开始时间」缓存。重答会改写同一条消息，
   * 用开始时间做键让旧快照自然失效，不必在重答路径上手动清缓存。
   */
  const [inspectedPromptState, setInspectedPromptState] = React.useState<{
    key: string
    prompt: PromptSlotSnapshot[] | null
  } | null>(null)
  const [summaryOpen, setSummaryOpen] = React.useState(false)
  const [memoryOpen, setMemoryOpen] = React.useState(false)
  const [stickerOpen, setStickerOpen] = React.useState(false)
  const [personaOpen, setPersonaOpen] = React.useState(false)
  const [voiceOpen, setVoiceOpen] = React.useState(false)
  const [historyOpen, setHistoryOpen] = React.useState(false)
  /** 语音弹窗的目标角色：顶栏入口 = 当前角色，管理窗口跳转 = 指定角色 */
  const [voiceTarget, setVoiceTarget] = React.useState<ChatVoiceTarget | null>(null)
  /** 模型改动记忆后的系统气泡；锚定触发它的那条消息之后 */
  const [memoryNotice, setMemoryNotice] = React.useState<{
    characterId: number
    sessionId: number | null
    afterMessageId: number | null
    summary: string
    undoToken: string | null
  } | null>(null)
  /** 模型写入记忆后递增，记忆面板据此重新拉取 */
  const [memoryVersion, setMemoryVersion] = React.useState(0)
  /** 当前会话情绪（内存态；切会话时随 openSession 重取） */
  const [emotion, setEmotion] = React.useState<EmotionView | null>(null)
  /** 本次 App 会话里观察到的情绪变化，按触发它的回复挂到消息流里 */
  const [emotionChanges, setEmotionChanges] = React.useState<EmotionChange[]>([])
  /** 当前角色亲密度（随 bootstrap 与流事件更新） */
  const [affinity, setAffinity] = React.useState<AffinityView | null>(null)
  /** 当前会话的上下文占用；尚未取到或未配置模型时为 null */
  const [contextUsage, setContextUsage] =
    React.useState<ChatContextUsage | null>(null)

  // 启动数据没到时也要调用 hook（hooks 不能写在条件分支后），所以先在这里求一次
  const viewedCharacter =
    bootstrap?.characters.find((c) => c.id === viewedId) ?? null
  // 通话状态挂在 App 级：切走会话时通话继续，只把界面收成小条
  const call = useCallController()
  const callCharacter =
    bootstrap?.characters.find((c) => c.id === call.state.characterId) ?? null
  // 切到别的会话时把通话收成小条：声音和识别继续，界面不挡新会话
  const toggleCallMini = call.toggleMini
  const prevViewedIdRef = React.useRef(viewedId)
  React.useEffect(() => {
    if (prevViewedIdRef.current === viewedId) return
    prevViewedIdRef.current = viewedId
    if (
      call.state.status === "active" &&
      viewedId !== call.state.characterId &&
      !call.state.mini
    ) {
      toggleCallMini()
    }
  }, [
    viewedId,
    call.state.status,
    call.state.characterId,
    call.state.mini,
    toggleCallMini,
  ])
  // 启动数据到达前按「不跟随」渲染，关掉开关的用户不会先闪一下粉色
  const themed = bootstrap?.characterTheme ?? false
  useCharacterTheme(
    viewedCharacter?.petSheetUrl ?? null,
    themed,
    viewedCharacter?.petBody?.kind === "webm" ? viewedCharacter.petBody.coverUrl : null,
  )
  // 升阶提示要报角色名；用 ref 避免把 applyStreamEvent 的订阅绑在名字变化上
  const viewedCharacterNameRef = React.useRef<string | null>(null)
  React.useEffect(() => {
    viewedCharacterNameRef.current = viewedCharacter?.name ?? null
  }, [viewedCharacter])

  const [renameTarget, setRenameTarget] = React.useState<SessionView | null>(
    null,
  )
  const [renameValue, setRenameValue] = React.useState("")
  const [deleteSessionTarget, setDeleteSessionTarget] =
    React.useState<SessionView | null>(null)
  const [deleteMessageTarget, setDeleteMessageTarget] =
    React.useState<MessageView | null>(null)
  /** 编辑非末尾消息前的二次确认；Promise 让行内编辑框保持等待 */
  const [editConfirm, setEditConfirm] = React.useState<{
    content: string
    removeCount: number
    resolve: () => void
    reject: (reason: unknown) => void
  } | null>(null)

  const selectedRef = React.useRef<number | null>(null)
  const viewedRef = React.useRef<number | null>(null)
  const bootstrapRef = React.useRef<ChatBootstrap | null>(null)
  /** 首屏已选定查看角色；在此之前到达的同步/定位都不该抢先建会话 */
  const initializedRef = React.useRef(false)
  const activeRequestRef = React.useRef<string | null>(null)
  const knownIdsRef = React.useRef<Set<number>>(new Set())
  const pendingEventsRef = React.useRef<MessageStreamPush[]>([])
  const messagesRef = React.useRef<MessageView[]>([])
  /** 当前会话情绪的最新值：emotion 事件是异步来的，回调里不能读旧的渲染闭包 */
  const emotionRef = React.useRef<EmotionView | null>(null)
  /** messageStart 到达时回放缓冲事件：回调里不能直接引用自身 */
  const applyStreamEventRef = React.useRef<
    ((event: ChatStreamPush) => void) | null
  >(null)
  /** 切换会话前的草稿；按会话保存，发送成功才清空（只写 ref，不触发整页重渲染） */
  const draftsRef = React.useRef(new Map<number, string>())
  const composerRef = React.useRef<ComposerHandle | null>(null)
  const loadDraft = React.useCallback(
    (sessionId: number) => draftsRef.current.get(sessionId) ?? "",
    [],
  )
  const handleDraftChange = React.useCallback((value: string) => {
    const sessionId = selectedRef.current
    if (sessionId !== null) draftsRef.current.set(sessionId, value)
  }, [])
  React.useEffect(() => {
    bootstrapRef.current = bootstrap
  }, [bootstrap])

  const fail = React.useCallback((action: string, err: unknown) => {
    console.error(`[chat] ${action}失败:`, err)
    toast.error(`${action}失败：${errorText(err)}`)
  }, [])

  /**
   * 重新拉全部角色与当前会话摘要（不改正在看的会话）。
   * 生成结束、快速聊天写入、角色增删都会走这里；排序与预览因此保持最新。
   */
  const charactersRequestRef = React.useRef(0)
  const refreshCharacters = React.useCallback(async () => {
    const requestId = charactersRequestRef.current + 1
    charactersRequestRef.current = requestId
    try {
      const next = await chatBackend().getBootstrap()
      // 只认最后一次刷新：连续切会话时，早发出的请求可能后回来
      if (requestId !== charactersRequestRef.current) return
      bootstrapRef.current = next
      setBootstrap((prev) =>
        prev
          ? {
              ...prev,
              characters: next.characters,
              activeId: next.activeId,
              hasChatModel: next.hasChatModel,
              models: next.models,
              chatModelId: next.chatModelId,
              thinking: next.thinking,
              characterTheme: next.characterTheme,
            }
          : next,
      )
    } catch (err) {
      // 不打断当前操作，但必须留痕：失败意味着侧边栏停在旧预览
      console.error("[chat] 刷新角色列表失败:", err)
    }
  }, [])

  // 没点名某条时展示最后一份生成快照；检查器关闭时跳过扫描，切会话会清空 inspectedId
  const inspectedMessage = React.useMemo(() => {
    if (!inspectorOpen) return null
    return (
      messages.find((message) => message.id === inspectedId) ??
      [...messages].reverse().find((message) => message.generation) ??
      null
    )
  }, [inspectorOpen, messages, inspectedId])
  const inspectedMessageId = inspectedMessage?.id ?? null
  const inspectedGeneration = inspectedMessage?.generation
  const inspectedPromptKey =
    inspectedMessageId !== null && inspectedGeneration
      ? `${inspectedMessageId}:${inspectedGeneration.startedAt}`
      : null

  // 快照按条存在 message_prompts，打开检查器时才取；依赖只放主键与开关，
  // 流式 delta 反复刷新 messages 不会触发重复请求
  React.useEffect(() => {
    if (
      !inspectorOpen ||
      inspectedPromptKey === null ||
      inspectedMessageId === null
    ) {
      return
    }
    const messageId = inspectedMessageId
    const key = inspectedPromptKey
    let cancelled = false
    void chatBackend()
      .getPrompt(messageId)
      .then((prompt) => {
        if (!cancelled) setInspectedPromptState({ key, prompt })
      })
      .catch((err: unknown) => {
        if (!cancelled) setInspectedPromptState({ key, prompt: [] })
        fail("读取 Prompt 快照", err)
      })
    return () => {
      cancelled = true
    }
  }, [inspectorOpen, inspectedPromptKey, inspectedMessageId, fail])

  // 只认当前这条消息（及这次生成）的快照；换目标/重答期间显示读取中
  const inspectedPrompt =
    inspectedPromptKey !== null &&
    inspectedPromptState?.key === inspectedPromptKey
      ? inspectedPromptState.prompt
      : null

  const undoMemoryNotice = React.useCallback(() => {
    const token = memoryNotice?.undoToken
    if (!token) return
    void chatBackend()
      .undoMemory(token)
      .then(() => {
        setMemoryVersion((value) => value + 1)
        setMemoryNotice(null)
      })
      .catch((err: unknown) => {
        // token 过期说明提示也早该消失，顺手收起再报错
        setMemoryNotice(null)
        fail("撤销", err)
      })
  }, [memoryNotice, fail])

  React.useEffect(() => {
    if (!memoryNotice) return
    // 可撤销的提示要留到 token 过期；不可撤销的只是告知，短暂停留即可
    const timer = setTimeout(
      () => setMemoryNotice(null),
      memoryNotice.undoToken ? MEMORY_LIMITS.undoWindowMs : 8000,
    )
    return () => clearTimeout(timer)
  }, [memoryNotice])

  const setActiveRequest = React.useCallback((requestId: string | null) => {
    activeRequestRef.current = requestId
    setActiveRequestId(requestId)
  }, [])

  /** 占用请求序号：连续切会话/切模型时只认最后一次返回 */
  const contextUsageRequestRef = React.useRef(0)

  /**
   * 刷新输入框旁的上下文占用。主进程要为整段历史做一次估算，不跟随流式增量：
   * 打开会话、生成结束（done/error）、删除消息、摘要写入、切换模型时各拉一次。
   */
  const refreshContextUsage = React.useCallback(() => {
    const sessionId = selectedRef.current
    const requestId = contextUsageRequestRef.current + 1
    contextUsageRequestRef.current = requestId
    if (sessionId === null) {
      setContextUsage(null)
      return
    }
    void chatBackend()
      .getContextUsage(sessionId)
      .then((usage) => {
        if (requestId !== contextUsageRequestRef.current) return
        if (selectedRef.current !== sessionId) return
        setContextUsage(usage)
      })
      .catch((err: unknown) => {
        // 占用只是辅助信息：失败留痕，不弹 toast
        console.error("[chat] 读取上下文占用失败:", err)
      })
  }, [])

  /** 用户正看着这个会话且窗口可见：清掉未读（后台操作失败只留痕，不弹 toast） */
  const markSelectedRead = React.useCallback(() => {
    const sessionId = selectedRef.current
    if (sessionId === null) return
    if (document.visibilityState !== "visible") return
    void chatBackend()
      .markSessionRead(sessionId)
      .catch((err: unknown) => {
        console.error("[chat] 标记会话已读失败:", err)
      })
  }, [])

  /** 揭示队列把一段「放出来」：按 id upsert，重复 id 是更新而不是追加 */
  const applyRevealedSegment = React.useCallback(
    (messageId: number, segment: MessageSegmentView) => {
      const next = messagesRef.current.map((message) => {
        if (message.id !== messageId) return message
        const exists = message.segments.some((item) => item.id === segment.id)
        return {
          ...message,
          segments: exists
            ? message.segments.map((item) =>
                item.id === segment.id ? segment : item,
              )
            : [...message.segments, segment],
        }
      })
      // 同步更新 ref：同一 tick 的下一段要能立刻看到上一段已经显示
      messagesRef.current = next
      setMessages(next)
    },
    [],
  )

  const {
    enqueue: enqueueSegment,
    flush: flushReveals,
    reset: resetReveals,
    hasPending: hasPendingReveal,
    pending: revealingIds,
  } = useSegmentReveal({
    hasSegments: (messageId) =>
      (messagesRef.current.find((message) => message.id === messageId)
        ?.segments.length ?? 0) > 0,
    isVisible: (messageId, segmentId) =>
      messagesRef.current
        .find((message) => message.id === messageId)
        ?.segments.some((segment) => segment.id === segmentId) ?? false,
    apply: applyRevealedSegment,
  })

  /** 流式事件：当前会话才处理；消息还没进列表（IPC 返回值未到）时先缓冲 */
  const applyStreamEvent = React.useCallback(
    (event: ChatStreamPush) => {
      // 记忆是角色级事件：刷新面板，并在聊天区提示本次改动（新建可撤销）
      if (event.type === "memoryChanged") {
        if (event.characterId !== viewedRef.current) return
        setMemoryVersion((value) => value + 1)
        setMemoryNotice({
          characterId: event.characterId,
          sessionId: selectedRef.current,
          afterMessageId: messagesRef.current.at(-1)?.id ?? null,
          summary: event.summary,
          undoToken: event.undoToken ?? null,
        })
        return
      }
      // 亲密度是角色级事件：更新徽章，升阶时提示一次
      if (event.type === "affinity") {
        if (event.characterId !== viewedRef.current) return
        setAffinity(event.view)
        if (event.previousStage !== event.view.stage) {
          const name = viewedCharacterNameRef.current
          const stage = AFFINITY_STAGE_META[event.view.stage].label
          toast(
            name ? `和 ${name} 的关系进入「${stage}」` : `你们的关系进入「${stage}」`,
          )
        }
        return
      }
      // 情绪是会话级事件：更新角色名旁的标签，并把变化内联到触发它的回复下方
      if (event.type === "emotion") {
        if (event.sessionId !== selectedRef.current) return
        const previous = emotionRef.current
        emotionRef.current = event.emotion
        setEmotion(event.emotion)
        const lastReply = [...messagesRef.current]
          .reverse()
          .find((message) => message.role === "assistant")
        const change = emotionChangeOf(
          previous,
          event.emotion,
          lastReply?.id ?? null,
        )
        if (change) setEmotionChanges((list) => [...list, change])
        return
      }
      // 摘要是会话级事件，不参与消息流；摘要面板自己订阅。
      // 摘要写入会折叠历史，占用随之下降
      if (event.type === "summary" || event.type === "summaryError") {
        if (event.sessionId === selectedRef.current) refreshContextUsage()
        return
      }
      if (event.sessionId !== selectedRef.current) return

      // 主动搭话：用户没发起这次生成，占位只能由事件带进来
      if (event.type === "messageStart") {
        if (knownIdsRef.current.has(event.message.id)) return
        // 用户没发起这次生成，但会话已被它占住：显示停止按钮，发送会被拒绝
        setActiveRequest(event.requestId)
        knownIdsRef.current.add(event.message.id)
        const next = [...messagesRef.current, event.message]
        messagesRef.current = next
        setMessages(next)
        // 占位到达前缓冲的 delta/segment 现在可以回放
        const pending = pendingEventsRef.current
        pendingEventsRef.current = []
        for (const item of pending) {
          if (
            item.sessionId === event.sessionId &&
            item.messageId === event.message.id
          ) {
            applyStreamEventRef.current?.(item)
          } else {
            pendingEventsRef.current.push(item)
          }
        }
        return
      }
      if (event.type === "messageRemoved") {
        if (activeRequestRef.current === event.requestId) setActiveRequest(null)
        knownIdsRef.current.delete(event.messageId)
        pendingEventsRef.current = pendingEventsRef.current.filter(
          (item) => item.messageId !== event.messageId,
        )
        const next = messagesRef.current.filter(
          (message) => message.id !== event.messageId,
        )
        messagesRef.current = next
        setMessages(next)
        refreshContextUsage()
        return
      }

      // 语音失败是会话级提示：不依赖消息是否已进列表；主进程已保证每轮最多一条
      if (event.type === "voiceError") {
        toast.error(`语音合成失败，已回退为文字：${event.message}`)
        return
      }
      if (!knownIdsRef.current.has(event.messageId)) {
        pendingEventsRef.current.push(event)
        return
      }

      if (event.type === "segment" || event.type === "voice") {
        enqueueSegment(event.messageId, event.segment)
        return
      }

      if (event.type === "delta") {
        setMessages((prev) => {
          const next = prev.map((message) =>
            message.id === event.messageId
              ? {
                  ...message,
                  content: message.content + event.text,
                  status: "streaming" as const,
                }
              : message,
          )
          messagesRef.current = next
          return next
        })
        return
      }

      if (event.type === "reasoningDelta") {
        setMessages((prev) => {
          const next = prev.map((message) =>
            message.id === event.messageId
              ? {
                  ...message,
                  status: "streaming" as const,
                  reasoning: {
                    text: (message.reasoning?.text ?? "") + event.text,
                    ...(message.reasoning?.durationMs !== undefined
                      ? { durationMs: message.reasoning.durationMs }
                      : {}),
                  },
                }
              : message,
          )
          messagesRef.current = next
          return next
        })
        return
      }

      if (event.type === "reasoningDone") {
        setMessages((prev) => {
          const next = prev.map((message) =>
            message.id === event.messageId
              ? {
                  ...message,
                  reasoning: {
                    text: message.reasoning?.text ?? "",
                    durationMs: event.durationMs,
                    ...(event.hidden ? { hidden: true } : {}),
                  },
                }
              : message,
          )
          messagesRef.current = next
          return next
        })
        return
      }

      if (event.type === "done") {
        setMessages((prev) => {
          const next = prev.map((message) => {
            if (message.id !== event.messageId) return message
            // 多气泡模式没有 delta：终态用段拼回完整正文，复制/预览才不会为空
            const content = event.segments
              ? event.segments
                  .map((segment) =>
                    segment.kind === "text" ? segment.text : "",
                  )
                  .join("")
              : message.content
            return {
              ...message,
              content,
              status: "complete" as const,
              ...(event.reasoning ? { reasoning: event.reasoning } : {}),
              // 单气泡模式没有 segment 事件：终态整份段在这里补上。
              // 还有段在揭示队列里时不能用终态覆盖，否则会一次性全部弹出。
              ...(message.segments.length === 0 &&
              !hasPendingReveal(message.id) &&
              event.segments
                ? { segments: event.segments }
                : {}),
              generation: message.generation
                ? {
                    ...message.generation,
                    ...(event.usage?.inputTokens !== undefined
                      ? { inputTokens: event.usage.inputTokens }
                      : {}),
                    ...(event.usage?.outputTokens !== undefined
                      ? { outputTokens: event.usage.outputTokens }
                      : {}),
                    ...(event.finishReason !== undefined
                      ? { finishReason: event.finishReason }
                      : {}),
                  }
                : message.generation,
            }
          })
          messagesRef.current = next
          return next
        })
        if (activeRequestRef.current === event.requestId) setActiveRequest(null)
        // 正看着这条完成的消息：未读不该亮（窗口隐藏时 markSelectedRead 自己会跳过）
        markSelectedRead()
        // 会话内容变了：刷新各角色的当前会话摘要与排序（含快速聊天写入的会话）
        void refreshCharacters()
        refreshContextUsage()
        return
      }

      // error：取消不弹 toast（用户自己点的停止），失败必须可见
      setMessages((prev) => {
        const next = prev.map((message) => {
          if (message.id !== event.messageId) return message
          const content = event.segments
            ? event.segments
                .map((segment) =>
                  segment.kind === "text" ? segment.text : "",
                )
                .join("")
            : message.content
          return {
            ...message,
            content,
            status:
              event.code === "cancelled"
                ? ("cancelled" as const)
                : ("failed" as const),
            ...(event.reasoning ? { reasoning: event.reasoning } : {}),
            ...(message.segments.length === 0 &&
            !hasPendingReveal(message.id) &&
            event.segments
              ? { segments: event.segments }
              : {}),
            generation: message.generation
              ? { ...message.generation, error: event.message }
              : message.generation,
          }
        })
        messagesRef.current = next
        return next
      })
      if (activeRequestRef.current === event.requestId) setActiveRequest(null)
      if (event.code !== "cancelled") {
        toast.error(`生成失败：${event.message}`)
      }
      // 失败/取消也可能留下了用户消息或半截回复
      refreshContextUsage()
    },
    [
      enqueueSegment,
      hasPendingReveal,
      markSelectedRead,
      refreshCharacters,
      refreshContextUsage,
      setActiveRequest,
    ],
  )

  // messageStart 回放缓冲事件时要用最新一次回调；声明顺序保证它先于订阅 effect 生效
  React.useEffect(() => {
    applyStreamEventRef.current = applyStreamEvent
  }, [applyStreamEvent])

  /** 替换整份消息并回放缓冲事件（send 的 IPC 返回值与 delta 存在竞态） */
  const applyMessages = React.useCallback(
    (next: MessageView[]) => {
      knownIdsRef.current = new Set(next.map((message) => message.id))
      messagesRef.current = next
      setMessages(next)
      const pending = pendingEventsRef.current
      pendingEventsRef.current = []
      for (const event of pending) {
        if (event.sessionId !== selectedRef.current) continue
        if (knownIdsRef.current.has(event.messageId)) applyStreamEvent(event)
        else pendingEventsRef.current.push(event)
      }
    },
    [applyStreamEvent],
  )

  const clearSession = React.useCallback(() => {
    resetReveals()
    selectedRef.current = null
    setSelectedId(null)
    setSelectedSession(null)
    knownIdsRef.current = new Set()
    pendingEventsRef.current = []
    messagesRef.current = []
    setMessages([])
    setEmotion(null)
    setEmotionChanges([])
    setContextUsage(null)
    setActiveRequest(null)
    setLoadingMessages(false)
    composerRef.current?.setValue("")
  }, [resetReveals, setActiveRequest])

  const loadAffinity = React.useCallback((characterId: number) => {
    void chatBackend()
      .getAffinity(characterId)
      .then((view) => {
        if (viewedRef.current === characterId) setAffinity(view)
      })
      .catch((err: unknown) => {
        // 徽章不是阻断性信息：失败留痕，不弹 toast
        if (viewedRef.current === characterId) {
          console.error("[chat] 读取亲密度失败:", err)
        }
      })
  }, [])

  /** 切换正在查看的角色；激活指针纹丝不动（聊天窗口从不 activate） */
  const setViewed = React.useCallback(
    (characterId: number) => {
      if (viewedRef.current === characterId) return
      viewedRef.current = characterId
      setViewedId(characterId)
      setAffinity(null)
      loadAffinity(characterId)
    },
    [loadAffinity],
  )

  const openSession = React.useCallback(
    async (target: SessionView | number) => {
      const sessionId = typeof target === "number" ? target : target.id
      const known = typeof target === "number" ? null : target
      const sameSession = selectedRef.current === sessionId
      if (known) setViewed(known.characterId)
      resetReveals()
      selectedRef.current = sessionId
      setSelectedId(sessionId)
      setSelectedSession(known)
      knownIdsRef.current = new Set()
      pendingEventsRef.current = []
      messagesRef.current = []
      setMessages([])
      setEmotion(null)
      emotionRef.current = null
      setActiveRequest(null)
      if (!sameSession) {
        setEmotionChanges([])
        composerRef.current?.setValue(draftsRef.current.get(sessionId) ?? "")
        // 新会话的占用还没算出来：先别显示上一个会话的百分比
        setContextUsage(null)
      }
      setInspectedId(null)
      setLoadingMessages(true)
      try {
        const view = await chatBackend().openSession(sessionId)
        if (selectedRef.current !== sessionId) return
        setViewed(view.session.characterId)
        setSelectedSession(view.session)
        setActiveRequest(view.activeRequestId)
        setEmotion(view.emotion)
        emotionRef.current = view.emotion
        applyMessages(view.messages)
        refreshContextUsage()
        if (known?.unread || view.session.unread) {
          void refreshCharacters()
        }
      } catch (err) {
        if (selectedRef.current !== sessionId) return
        fail("加载消息", err)
        // 加载失败不把界面留在半截状态：退回空会话
        clearSession()
      } finally {
        if (selectedRef.current === sessionId) setLoadingMessages(false)
      }
    },
    [
      applyMessages,
      clearSession,
      fail,
      refreshCharacters,
      refreshContextUsage,
      resetReveals,
      setActiveRequest,
      setViewed,
    ],
  )

  /** 通话/打断后主进程可能裁剪了最后一条消息：正看着该会话时重拉一次 */
  React.useEffect(() => {
    if (call.state.revision === 0) return
    if (
      call.state.sessionId !== null &&
      selectedRef.current === call.state.sessionId
    ) {
      void openSession(call.state.sessionId)
    }
  }, [call.state.revision, call.state.sessionId, openSession])

  /**
   * 拨号：优先用当前会话；角色还没有会话时先建一条（和进入角色同一约定）。
   * 前置检查在控制器里，缺配置返回后弹「去设置」提醒。
   */
  const startCall = React.useCallback(
    async (character: ChatCharacter, session?: SessionView | null) => {
      if (call.state.status !== "idle") {
        toast.error("当前已有通话在进行中")
        return
      }
      try {
        let target = session ?? character.currentSession
        if (!target) target = await chatBackend().createSession(character.id)
        await call.start(character, target.id)
      } catch (err) {
        toast.error(`拨号失败：${errorText(err)}`)
      }
    },
    [call],
  )

  /** 缺配置提醒里的跳转：语音直接开聊天里的语音设置，其余开管理窗口设置页 */
  const jumpToCallSetting = (item: CallMissing) => {
    call.dismissMissing()
    if (item === "voice") {
      if (call.state.characterId === null) return
      setVoiceTarget({
        characterId: call.state.characterId,
        characterName: callCharacter?.name ?? "角色",
      })
      setVoiceOpen(true)
      return
    }
    void chatBackend()
      .openSettings(item === "model" ? "chat" : "asr")
      .catch((err: unknown) => fail("打开设置", err))
  }

  /**
   * 进入一个角色：有当前会话就打开它，没有就新建一条（Q10b/Q17 的约定）。
   * 只改「查看」，不改激活。
   */  const enterCharacter = React.useCallback(
    async (character: ChatCharacter) => {
      setViewed(character.id)
      if (character.currentSession) {
        await openSession(character.currentSession)
        return
      }
      try {
        // 指针为空但历史会话还在（脏数据/外部删除）：先接上最近一条，别造重复会话
        const sessions = await chatBackend().listSessions(character.id)
        // 等待期间用户可能已点去别的角色：迟到的结果只落库，不许把界面抢回来
        if (viewedRef.current !== character.id) return
        if (sessions[0]) {
          await openSession(sessions[0])
          return
        }
        const session = await chatBackend().createSession(character.id)
        if (viewedRef.current !== character.id) return
        await openSession(session)
      } catch (err) {
        fail("新建会话", err)
      }
    },
    [fail, openSession, setViewed],
  )

  /** 整份启动数据落到本地状态；亲密度按查看角色单独拉取 */
  const applyBootstrap = React.useCallback((next: ChatBootstrap) => {
    bootstrapRef.current = next
    setBootstrap(next)
  }, [])

  const loadBootstrap = React.useCallback(async () => {
    try {
      const next = await chatBackend().getBootstrap()
      applyBootstrap(next)
      // 管理页可能在窗口创建前就点了「打开聊天」：定位请求优先于激活角色
      const focusId = await chatBackend().takeFocusCharacter()
      initializedRef.current = true
      const target =
        (focusId === null
          ? undefined
          : next.characters.find((c) => c.id === focusId)) ??
        next.characters.find((c) => c.id === next.activeId) ??
        next.characters[0] ??
        null
      if (!target) {
        viewedRef.current = null
        setViewedId(null)
        setAffinity(null)
        clearSession()
        return
      }
      await enterCharacter(target)
    } catch (err) {
      setLoadError(errorText(err))
    }
  }, [applyBootstrap, clearSession, enterCharacter])

  /**
   * 主进程改了启动数据后的轻量同步：只换角色/模型/会话摘要，不动正在看的会话。
   * 激活角色变了**不再**重载页面——查看与激活已经解耦。
   */
  const syncBootstrap = React.useCallback(async () => {
    // 首屏还没选定角色：把定位/初始化交给 loadBootstrap，别在这里抢跑建会话
    if (!initializedRef.current) return
    try {
      const next = await chatBackend().getBootstrap()
      bootstrapRef.current = next
      setBootstrap((prev) =>
        prev
          ? {
              ...prev,
              characters: next.characters,
              activeId: next.activeId,
              hasChatModel: next.hasChatModel,
              models: next.models,
              chatModelId: next.chatModelId,
              thinking: next.thinking,
              characterTheme: next.characterTheme,
            }
          : next,
      )
      // 管理页「打开聊天」：取走定位请求，优先于「保持当前查看角色」
      const focusId = await chatBackend().takeFocusCharacter()
      if (focusId !== null) {
        const focusTarget = next.characters.find((c) => c.id === focusId)
        if (focusTarget) {
          await enterCharacter(focusTarget)
          return
        }
      }
      const currentViewed = viewedRef.current
      if (currentViewed === null) {
        // 启动时零角色，之后在管理页新建了角色：自动进入激活角色/第一行
        const target =
          next.characters.find((c) => c.id === next.activeId) ??
          next.characters[0] ??
          null
        if (target) await enterCharacter(target)
        return
      }
      const character = next.characters.find((c) => c.id === currentViewed)
      if (!character) {
        // 正在看的角色被删了：退回激活角色或列表第一行
        const targetId = next.activeId ?? next.characters[0]?.id ?? null
        if (targetId === null) {
          viewedRef.current = null
          setViewedId(null)
          setAffinity(null)
          clearSession()
          return
        }
        const target = next.characters.find((c) => c.id === targetId)
        if (target) await enterCharacter(target)
        return
      }
      // 角色还在：当前会话摘要可能被快速聊天改写，同步到选中项
      if (
        character.currentSession &&
        selectedRef.current === character.currentSession.id
      ) {
        setSelectedSession(character.currentSession)
      }
      // 窗口隐藏期间可能错过了亲密度推送：同步时顺带刷新徽章
      loadAffinity(currentViewed)
    } catch (err) {
      // 不打断用户当前操作，但必须留痕：失败意味着聊天页会停在旧状态
      console.error("[chat] 同步启动数据失败:", err)
    }
  }, [clearSession, enterCharacter, loadAffinity])

  React.useEffect(() => {
    const unsubscribe = chatBackend().onStreamEvent(applyStreamEvent)
    // 首屏拉取放到宏任务里：effect 体内同步调用会触发 react-hooks 的级联渲染告警，
    // 而 loadBootstrap 的 setState 本来就要等 IPC 返回
    const timer = setTimeout(() => {
      void loadBootstrap()
    }, 0)
    return () => {
      clearTimeout(timer)
      unsubscribe()
    }
  }, [applyStreamEvent, loadBootstrap])

  // 主进程改了启动数据（激活角色、模型配置）：重新同步；聊天窗口隐藏时也会收到
  React.useEffect(
    () => chatBackend().onBootstrapChanged(() => void syncBootstrap()),
    [syncBootstrap],
  )

  // 换模型 → 窗口不同，占用率要重算（首次挂载时也会拉一次，此时还没有会话则清空）
  const chatModelId = bootstrap?.chatModelId ?? null
  React.useEffect(() => {
    refreshContextUsage()
  }, [chatModelId, refreshContextUsage])

  // 会话打开、或窗口重新可见时清除未读（覆盖「隐藏期间收到搭话」）
  React.useEffect(() => {
    markSelectedRead()
    document.addEventListener("visibilitychange", markSelectedRead)
    return () =>
      document.removeEventListener("visibilitychange", markSelectedRead)
  }, [selectedId, markSelectedRead])

  // 管理窗口「AI 模式」缺音色时跳转过来：直接弹出目标角色的语音设置
  React.useEffect(
    () =>
      chatBackend().onOpenVoiceSettings((target) => {
        setVoiceTarget(target)
        setVoiceOpen(true)
      }),
    [],
  )

  const applyRunResult = React.useCallback(
    (result: ChatRunResult) => {
      // IPC 返回前用户已经切走：只刷新侧边栏，不能把旧会话的消息盖到当前视图上
      if (selectedRef.current !== result.session.id) {
        void refreshCharacters()
        return
      }
      // 新一轮生成从空段开始；上一轮的揭示队列不能带过来
      resetReveals()
      // 首句会顺手改会话标题，选中项与侧边栏都要立刻跟上
      setSelectedSession(result.session)
      void refreshCharacters()
      setActiveRequest(result.requestId)
      // 重答的目标消息可能已在列表里，delta 会先于 IPC 返回值到达；
      // 仍是流式状态且已收到更长内容时保留它，避免被「刚启动时的空内容」覆盖。
      // 用 Map O(N) 查找，且历史未变的消息复用旧引用保住 React.memo。
      const prevById = new Map(
        messagesRef.current.map((item) => [item.id, item]),
      )
      const merged = result.messages.map((message) => {
        const previous = prevById.get(message.id)
        if (!previous) return message
        if (
          previous.status === "streaming" &&
          message.status === "streaming" &&
          previous.content.length > message.content.length
        ) {
          return { ...message, content: previous.content }
        }
        if (isSameHistoricalMessage(previous, message)) return previous
        return message
      })
      applyMessages(merged)
    },
    [applyMessages, refreshCharacters, resetReveals, setActiveRequest],
  )

  const handleNewSession = React.useCallback(
    async (characterId: number) => {
      try {
        const session = await chatBackend().createSession(characterId)
        await openSession(session)
      } catch (err) {
        fail("新建会话", err)
      }
    },
    [fail, openSession],
  )

  const handleSend = React.useCallback(
    async (text: string) => {
      const sessionId = selectedRef.current
      if (sessionId === null || !text) return
      // 揭示期间发送：先把还没出现的气泡全部放出来，别让旧回合拖住新回合
      flushReveals()
      draftsRef.current.delete(sessionId)
      try {
        const result = await chatBackend().sendMessage(sessionId, text)
        applyRunResult(result)
      } catch (err) {
        // 失败把原文放回去，别让用户重打
        if (selectedRef.current === sessionId && !draftsRef.current.get(sessionId)) {
          draftsRef.current.set(sessionId, text)
          composerRef.current?.setValue(text)
        }
        fail("发送消息", err)
      }
    },
    [applyRunResult, fail, flushReveals],
  )

  const handleStop = React.useCallback(async () => {
    const requestId = activeRequestRef.current
    if (!requestId) return
    try {
      await chatBackend().cancel(requestId)
    } catch (err) {
      fail("停止生成", err)
    }
  }, [fail])

  const handleRegenerate = React.useCallback(
    (messageId: number) => {
      chatBackend()
        .regenerate(messageId)
        .then(applyRunResult)
        .catch((err: unknown) => fail("重答", err))
    },
    [applyRunResult, fail]
  )

  const handleEdit = React.useCallback(
    async (messageId: number, content: string) => {
      const index = messagesRef.current.findIndex(
        (message) => message.id === messageId,
      )
      const removeCount =
        index >= 0 ? messagesRef.current.length - index - 1 : 0
      // 编辑旧消息 = 从这一刻重新开始：先让用户确认后面的消息会被删掉
      if (removeCount > 0) {
        await new Promise<void>((resolve, reject) => {
          setEditConfirm({ content, removeCount, resolve, reject })
        })
      }
      try {
        applyRunResult(await chatBackend().editMessage(messageId, content))
      } catch (err) {
        fail("编辑消息", err)
        throw err
      }
    },
    [applyRunResult, fail]
  )

  const confirmDeleteMessage = async () => {
    const target = deleteMessageTarget
    if (!target) return
    try {
      const view = await chatBackend().deleteMessage(target.id)
      if (selectedRef.current === target.sessionId) {
        applyMessages(view)
        refreshContextUsage()
      }
      setDeleteMessageTarget(null)
    } catch (err) {
      fail("删除消息", err)
    }
  }

  const handleInspect = React.useCallback((message: MessageView) => {
    setInspectedId(message.id)
    setInspectorOpen(true)
  }, [])

  const confirmRename = async () => {
    const target = renameTarget
    if (!target) return
    const title = renameValue.trim()
    if (!title) {
      toast.error("会话标题不能为空")
      return
    }
    try {
      const updated = await chatBackend().renameSession(target.id, title)
      setSelectedSession((prev) =>
        prev && prev.id === updated.id ? updated : prev,
      )
      void refreshCharacters()
      setRenameTarget(null)
    } catch (err) {
      fail("重命名会话", err)
    }
  }

  const confirmDeleteSession = async () => {
    const target = deleteSessionTarget
    if (!target) return
    try {
      await chatBackend().deleteSession(target.id)
      setDeleteSessionTarget(null)
      const next = await chatBackend().getBootstrap()
      bootstrapRef.current = next
      setBootstrap((prev) =>
        prev
          ? {
              ...prev,
              characters: next.characters,
              activeId: next.activeId,
            }
          : next,
      )
      if (selectedRef.current === target.id) {
        // 主进程已把当前指针回退到剩余会话（没有则清空）
        const character = next.characters.find((c) => c.id === target.characterId)
        if (character?.currentSession) await openSession(character.currentSession)
        else clearSession()
      }
    } catch (err) {
      fail("删除会话", err)
    }
  }

  const openSettings = React.useCallback(() => {
    void chatBackend()
      .openSettings()
      .catch((err: unknown) => fail("打开设置", err))
  }, [fail])

  // 侧边栏搜索取数：稳定引用，避免每次渲染都重置搜索防抖
  const searchForSidebar = React.useCallback(
    (query: string) => chatBackend().searchSessions(query),
    [],
  )

  const handleSelectCharacter = React.useCallback(
    (character: ChatCharacter) => void enterCharacter(character),
    [enterCharacter],
  )
  const handleSelectNewSession = React.useCallback(
    (characterId: number) => void handleNewSession(characterId),
    [handleNewSession],
  )
  const handleSelectSession = React.useCallback(
    (session: SessionView) => void openSession(session),
    [openSession],
  )
  const handleCallCharacter = React.useCallback(
    (character: ChatCharacter) => void startCall(character),
    [startCall],
  )
  const handleSendMessage = React.useCallback(
    (text: string) => void handleSend(text),
    [handleSend],
  )
  const handleStopGeneration = React.useCallback(
    () => void handleStop(),
    [handleStop],
  )
  const handleCloseInspector = React.useCallback(
    () => setInspectorOpen(false),
    [],
  )

  const useModel = React.useCallback(
    (modelId: string) => {
      void chatBackend()
        .useChatModel(modelId)
        .then(applyBootstrap)
        .catch((err: unknown) => fail("切换模型", err))
    },
    [applyBootstrap, fail],
  )

  const handleThinkingChange = React.useCallback(
    (enabled: boolean, level: ThinkingLevel | null) => {
      void chatBackend()
        .setThinking(enabled, level)
        .then(applyBootstrap)
        .catch((err: unknown) => fail("修改思考设置", err))
    },
    [applyBootstrap, fail],
  )

  const viewedCharacterId = viewedCharacter?.id ?? null
  const messageNotice = React.useMemo(() => {
    if (
      memoryNotice === null ||
      memoryNotice.characterId !== viewedCharacterId ||
      memoryNotice.sessionId !== selectedId
    ) {
      return undefined
    }
    return {
      afterId: memoryNotice.afterMessageId,
      content: (
        <div
          role="status"
          className="flex items-center justify-center gap-2 text-[11.5px] text-muted-foreground"
        >
          <HugeiconsIcon
            icon={AiBrain01Icon}
            className="size-3.5 shrink-0"
          />
          <span className="min-w-0 truncate">{memoryNotice.summary}</span>
          {memoryNotice.undoToken && (
            <button
              type="button"
              className="shrink-0 cursor-pointer rounded px-1 text-foreground/80 hover:text-foreground"
              onClick={undoMemoryNotice}
            >
              撤销
            </button>
          )}
          <button
            type="button"
            aria-label="关闭记忆提示"
            className="shrink-0 cursor-pointer rounded p-0.5 text-muted-foreground/70 hover:text-foreground"
            onClick={() => setMemoryNotice(null)}
          >
            <HugeiconsIcon icon={Cancel01Icon} className="size-3.5" />
          </button>
        </div>
      ),
    }
  }, [memoryNotice, viewedCharacterId, selectedId, undoMemoryNotice])

  if (loadError) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 bg-background p-8 text-foreground">
        <div className="text-sm text-destructive">聊天加载失败：{loadError}</div>
        <Button
          variant="outline"
          onClick={() => {
            setLoadError(null)
            void loadBootstrap()
          }}
        >
          重试
        </Button>
        <AppToaster />
      </div>
    )
  }

  if (!bootstrap) {
    return (
      <div className="flex h-full items-center justify-center bg-background text-sm text-muted-foreground">
        正在加载…
      </div>
    )
  }

  // 角色已到但首屏落点还在选定（或刚删掉正在看的角色）：先别闪出空对话
  if (bootstrap.characters.length > 0 && viewedId === null) {
    return (
      <div className="flex h-full items-center justify-center bg-background text-sm text-muted-foreground">
        正在准备会话…
      </div>
    )
  }

  const last = messages.at(-1)
  const lastAssistantId =
    last && last.role === "assistant" ? last.id : null
  const busy = activeRequestId !== null
  const deleteMessageCount = deleteMessageTarget
    ? messages.filter((message) => message.seq >= deleteMessageTarget.seq).length
    : 0

  return (
    <div className="flex h-full bg-background text-foreground">
      <SessionSidebar
        characters={bootstrap.characters}
        viewedId={viewedId}
        disabled={loadingMessages}
        onSelectCharacter={handleSelectCharacter}
        onNewSession={handleSelectNewSession}
        onSelectSession={handleSelectSession}
        onSearch={searchForSidebar}
        onOpenSettings={openSettings}
        onCallCharacter={handleCallCharacter}
      />

      <main
        id={CHAT_MAIN_ELEMENT_ID}
        className="chat-canvas relative flex min-w-0 flex-1 flex-col"
      >
        <header className="chat-header flex items-center justify-between gap-4 border-b border-border px-6 py-3">
          <div className="flex min-w-0 items-center gap-3">
            {themed && viewedCharacter && (
              <CharacterAvatar
                sheetUrl={viewedCharacter.petSheetUrl}
                petBody={viewedCharacter.petBody}
                name={viewedCharacter.name}
              />
            )}
            <div className="min-w-0">
              <div className="truncate text-sm font-medium">
                {selectedSession?.title ?? viewedCharacter?.name ?? "聊天"}
              </div>
              <div className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
                <span className="truncate">
                  {viewedCharacter ? `与 ${viewedCharacter.name} 对话` : "尚未选择角色"}
                </span>
                {selectedSession && emotion && (
                  <span className="chat-pill shrink-0 rounded-full bg-muted px-2 py-0.5 text-xs">
                    {EMOTION_TEXT[emotion.label]}
                  </span>
                )}
                {affinity && (
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <span className="chat-pill shrink-0 rounded-full bg-muted px-2 py-0.5 text-xs">
                          {AFFINITY_STAGE_META[affinity.stage].label}
                        </span>
                      }
                    />
                    <TooltipContent>
                      {affinity.nextThreshold === null
                        ? `亲密度 ${affinity.score} · 已达最高阶段`
                        : `亲密度 ${affinity.score} · 距下一阶段还差 ${affinity.toNext}`}
                    </TooltipContent>
                  </Tooltip>
                )}
              </div>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {busy && (
              <div className="mr-1 flex items-center gap-1.5 text-xs text-muted-foreground">
                <span className="size-1.5 animate-pulse rounded-full bg-muted-foreground" />
                正在生成
              </div>
            )}
            {viewedCharacter && (
              <CallButton
                characterName={viewedCharacter.name}
                disabled={call.state.status !== "idle"}
                onStart={() =>
                  void startCall(viewedCharacter, selectedSession)
                }
              />
            )}
            {viewedCharacter && (
              <button
                type="button"
                aria-label="历史会话"
                title="历史会话"
                disabled={loadingMessages}
                onClick={() => setHistoryOpen(true)}
                className="inline-flex size-8 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-50"
              >
                <HugeiconsIcon icon={HistoryIcon} className="size-4" />
              </button>
            )}
            {(selectedSession || viewedCharacter) && (
              <ChatMenu
                hasSession={selectedSession !== null}
                hasCharacter={viewedCharacter !== null}
                inspectorOpen={inspectorOpen}
                onInspectorChange={setInspectorOpen}
                onOpenSummary={() => setSummaryOpen(true)}
                onOpenMemory={() => setMemoryOpen(true)}
                onOpenStickers={() => setStickerOpen(true)}
                onOpenPersona={() => setPersonaOpen(true)}
                onOpenVoice={() => {
                  if (!viewedCharacter) return
                  setVoiceTarget({
                    characterId: viewedCharacter.id,
                    characterName: viewedCharacter.name,
                  })
                  setVoiceOpen(true)
                }}
              />
            )}
          </div>
        </header>

        {selectedId !== null ? (
          loadingMessages || selectedSession === null ? (
            <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground">
              正在加载消息…
            </div>
          ) : (
            <MessageList
              key={selectedSession.id}
              sessionId={selectedSession.id}
              messages={messages}
              characterName={viewedCharacter?.name ?? "角色"}
              lastAssistantId={lastAssistantId}
              busy={busy}
              revealingIds={revealingIds}
              onEdit={handleEdit}
              onDelete={setDeleteMessageTarget}
              onRegenerate={handleRegenerate}
              onInspect={handleInspect}
              notice={messageNotice}
              emotionChanges={emotionChanges}
            />
          )
        ) : (
          <EmptyConversation
            hasCharacters={bootstrap.characters.length > 0}
            characterName={viewedCharacter?.name ?? null}
            sheetUrl={viewedCharacter?.petSheetUrl ?? null}
            themed={themed}
            hasChatModel={bootstrap.hasChatModel}
            disabled={loadingMessages}
            onNewSession={() => {
              if (viewedCharacter) void handleNewSession(viewedCharacter.id)
            }}
            onOpenSettings={openSettings}
          />
        )}

        {selectedSession && (
          <Composer
            key={selectedSession.id}
            ref={composerRef}
            sessionId={selectedSession.id}
            loadDraft={loadDraft}
            onDraftChange={handleDraftChange}
            onSend={handleSendMessage}
            onStop={handleStopGeneration}
            streaming={busy}
            disabled={loadingMessages}
            hasModel={bootstrap.hasChatModel}
            models={bootstrap.models}
            currentModelId={bootstrap.chatModelId}
            thinking={bootstrap.thinking}
            thinkingCapability={
              bootstrap.models.find((m) => m.id === bootstrap.chatModelId)
                ?.thinking ?? null
            }
            contextUsage={contextUsage}
            onUseModel={useModel}
            onOpenSettings={openSettings}
            onThinkingChange={handleThinkingChange}
          />
        )}
      </main>

      {/* 通话界面挂在主区域上：侧边栏保持可点，切会话时通话继续（收成小条） */}
      {callCharacter &&
        call.state.status !== "idle" &&
        (() => {
          const host = document.getElementById(CHAT_MAIN_ELEMENT_ID)
          if (!host) return null
          return createPortal(
            call.state.mini ? (
              <CallMiniBar
                character={callCharacter}
                state={call.state}
                onExpand={call.toggleMini}
              />
            ) : (
              <CallOverlay
                character={callCharacter}
                state={call.state}
                onHangup={call.hangup}
                onToggleMute={call.toggleMute}
                onToggleSound={call.toggleSound}
                onSetVolume={call.setVolume}
                onToggleMini={call.toggleMini}
              />
            ),
            host,
          )
        })()}

      {selectedSession && inspectorOpen && (
        <PromptInspector
          message={inspectedMessage}
          prompt={inspectedPrompt}
          onClose={handleCloseInspector}
        />
      )}

      <SessionHistoryDialog
        open={historyOpen}
        onOpenChange={setHistoryOpen}
        character={viewedCharacter}
        currentSessionId={selectedId}
        onSelect={(session) => {
          setHistoryOpen(false)
          void openSession(session)
        }}
        onNewSession={() => {
          setHistoryOpen(false)
          if (viewedCharacter) void handleNewSession(viewedCharacter.id)
        }}
        onCall={(session) => {
          setHistoryOpen(false)
          if (viewedCharacter) void startCall(viewedCharacter, session)
        }}
        onRename={(session) => {
          setHistoryOpen(false)
          setRenameTarget(session)
          setRenameValue(session.title)
        }}
        onDelete={(session) => {
          setHistoryOpen(false)
          setDeleteSessionTarget(session)
        }}
      />

      <Dialog
        open={renameTarget !== null}
        onOpenChange={(open) => {
          if (!open) setRenameTarget(null)
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>重命名会话</DialogTitle>
            <DialogDescription>只影响列表里的标题，不改变消息内容。</DialogDescription>
          </DialogHeader>
          <Input
            value={renameValue}
            onChange={(e) => setRenameValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault()
                void confirmRename()
              }
            }}
            autoFocus
          />
          <DialogFooter>
            <Button variant="outline" onClick={() => setRenameTarget(null)}>
              取消
            </Button>
            <Button onClick={() => void confirmRename()}>保存</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={deleteSessionTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteSessionTarget(null)
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>删除会话</DialogTitle>
            <DialogDescription>
              「{deleteSessionTarget?.title}」及其全部消息会被删除，且无法恢复。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setDeleteSessionTarget(null)}
            >
              取消
            </Button>
            <Button
              variant="destructive"
              onClick={() => void confirmDeleteSession()}
            >
              删除
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={editConfirm !== null}
        onOpenChange={(open) => {
          if (open) return
          editConfirm?.reject(new Error("已取消编辑"))
          setEditConfirm(null)
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>修改这条消息？</DialogTitle>
            <DialogDescription>
              修改这条会删除后面的 {editConfirm?.removeCount ?? 0}{" "}
              条消息，并重新生成回复。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                editConfirm?.reject(new Error("已取消编辑"))
                setEditConfirm(null)
              }}
            >
              取消
            </Button>
            <Button
              onClick={() => {
                editConfirm?.resolve()
                setEditConfirm(null)
              }}
            >
              继续
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={deleteMessageTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteMessageTarget(null)
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>删除消息</DialogTitle>
            <DialogDescription>
              {deleteMessageCount > 1
                ? `删除这条会同时删除后面的 ${deleteMessageCount - 1} 条消息，且无法恢复。`
                : "这条消息会被删除，且无法恢复。"}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setDeleteMessageTarget(null)}
            >
              取消
            </Button>
            <Button
              variant="destructive"
              onClick={() => void confirmDeleteMessage()}
            >
              删除
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <SummaryPanel
        sessionId={selectedId}
        open={summaryOpen}
        onOpenChange={setSummaryOpen}
      />

      <MemoryPanel
        open={memoryOpen}
        onOpenChange={setMemoryOpen}
        characterId={viewedCharacter?.id ?? null}
        characterName={viewedCharacter?.name ?? "角色"}
        version={memoryVersion}
        onOpenSession={(id) => {
          setMemoryOpen(false)
          void openSession(id)
        }}
      />

      <StickerManager
        open={stickerOpen}
        onOpenChange={setStickerOpen}
        characterId={viewedCharacter?.id ?? null}
        characterName={viewedCharacter?.name ?? "角色"}
      />

      <PersonaDialog
        open={personaOpen}
        onOpenChange={setPersonaOpen}
        characterId={viewedCharacter?.id ?? null}
        characterName={viewedCharacter?.name ?? "角色"}
      />

      <CallSetupDialog
        open={call.state.status === "idle" && call.state.missing !== null}
        missing={call.state.missing ?? []}
        characterName={callCharacter?.name ?? "角色"}
        onDismiss={call.dismissMissing}
        onJump={jumpToCallSetting}
      />

      <VoiceDialog
        open={voiceOpen}
        onOpenChange={setVoiceOpen}
        characterId={voiceTarget?.characterId ?? null}
        characterName={voiceTarget?.characterName ?? "角色"}
      />

      <AppToaster />
    </div>
  )
}

function isSameHistoricalMessage(a: MessageView, b: MessageView): boolean {
  if (a.status === "streaming" || b.status === "streaming") return false
  if (
    a.status !== b.status ||
    a.seq !== b.seq ||
    a.content !== b.content ||
    a.createdAt !== b.createdAt ||
    a.summaryAnchor !== b.summaryAnchor ||
    a.call?.durationMs !== b.call?.durationMs ||
    a.generation?.finishedAt !== b.generation?.finishedAt ||
    a.segments.length !== b.segments.length
  ) {
    return false
  }
  for (let i = 0; i < a.segments.length; i += 1) {
    const sa = a.segments[i]
    const sb = b.segments[i]
    if (sa.id !== sb.id || sa.kind !== sb.kind) return false
    if (sa.kind === "sticker" && sb.kind === "sticker") {
      if (sa.sticker.id !== sb.sticker.id || sa.sticker.url !== sb.sticker.url) {
        return false
      }
    } else if (sa.kind === "text" && sb.kind === "text") {
      if (
        sa.text !== sb.text ||
        sa.voicePending !== sb.voicePending ||
        sa.voice?.url !== sb.voice?.url ||
        sa.voice?.durationMs !== sb.voice?.durationMs
      ) {
        return false
      }
    }
  }
  return true
}

function EmptyConversation({
  hasCharacters,
  characterName,
  sheetUrl,
  themed,
  hasChatModel,
  disabled,
  onNewSession,
  onOpenSettings,
}: {
  hasCharacters: boolean
  characterName: string | null
  sheetUrl: string | null
  themed: boolean
  hasChatModel: boolean
  disabled: boolean
  onNewSession: () => void
  onOpenSettings: () => void
}) {
  if (!hasCharacters) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
        <HugeiconsIcon
          icon={MessageAdd01Icon}
          className="size-8 text-muted-foreground"
        />
        <div className="text-sm font-medium">还没有角色</div>
        <div className="max-w-sm text-sm text-muted-foreground">
          先在管理窗口创建或导入一个角色，再回来和它聊天。
        </div>
      </div>
    )
  }

  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
      {themed ? (
        <EmptyHero sheetUrl={sheetUrl} name={characterName ?? "角色"} />
      ) : (
        <HugeiconsIcon
          icon={MessageAdd01Icon}
          className="size-8 text-muted-foreground"
        />
      )}
      <div className="text-sm font-medium">
        {characterName ? `开始和 ${characterName} 聊天` : "开始聊天"}
      </div>
      <div className="max-w-sm text-sm text-muted-foreground">
        {hasChatModel
          ? "新建一个会话，直接开始聊天。"
          : "先配置全局聊天模型，再新建会话。"}
      </div>
      <div className="flex gap-2">
        {!hasChatModel && (
          <Button variant="outline" onClick={onOpenSettings}>
            去设置模型
          </Button>
        )}
        <Button onClick={onNewSession} disabled={disabled || !hasChatModel}>
          新建会话
        </Button>
      </div>
    </div>
  )
}
