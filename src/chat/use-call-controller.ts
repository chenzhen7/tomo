/**
 * 通话控制器：把「前置检查 → 麦克风/VAD → 主进程事件 → 播放/打断」收成一个 React hook。
 *
 * 通话状态挂在这里（App 级），所以切到别的会话时通话继续、只把界面收成小条；
 * 所有音频停播都在渲染层本地完成，主进程只负责按「已听到的进度」裁剪消息。
 */

import * as React from "react"
import { toast } from "sonner"

import { chatBackend } from "@/lib/chat-backend"
import { errorText } from "@/lib/errors"
import { CALL_SILENCE_HINT_MS, type CallEvent, type CallMissing } from "@/shared/call"
import type { ChatCharacter } from "@/shared/chat"

import {
  CallPlayback,
  MicCapture,
  VoiceActivityDetector,
  type VadDecision,
} from "./call-audio"

export interface CallViewState {
  status: "idle" | "connecting" | "active"
  characterId: number | null
  sessionId: number | null
  startedAt: string | null
  muted: boolean
  soundOn: boolean
  /** 角色音量，0–100 的整数百分比 */
  volume: number
  userText: string
  /** 已上屏的角色台词：跟着音频播放进度上屏，与声音同步 */
  characterText: string
  thinking: boolean
  /** 本轮角色回复还没结束（含已说完、音频还在播）：决定插话是否要打断 */
  responding: boolean
  /** 角色语音正在播放（播放队列非空） */
  speaking: boolean
  /** 沉默足够久：界面提示「对方在等你」 */
  silenceHint: boolean
  /** 任何声音/文字活动都会自增，用来重排沉默提示计时器 */
  activitySeq: number
  error: string | null
  /** 拨号前置检查缺的配置；非 null 时界面弹「去设置」提醒 */
  missing: CallMissing[] | null
  /** 通话中切到别的会话：界面收成小条，声音与识别继续 */
  mini: boolean
  /** 消息被裁剪/删除后自增，页面据此重拉当前会话 */
  revision: number
}

const INITIAL: CallViewState = {
  status: "idle",
  characterId: null,
  sessionId: null,
  startedAt: null,
  muted: false,
  soundOn: true,
  volume: 100,
  userText: "",
  characterText: "",
  thinking: false,
  responding: false,
  speaking: false,
  silenceHint: false,
  activitySeq: 0,
  error: null,
  missing: null,
  mini: false,
  revision: 0,
}

/** 开口前保留的音频块数：VAD 需要持续出声才确认，头几个字不能丢 */const PREROLL_CHUNKS = 3

export interface CallController {
  state: CallViewState
  start: (character: ChatCharacter, sessionId: number) => Promise<void>
  hangup: () => void
  toggleMute: () => void
  toggleSound: () => void
  /** 调角色音量；同一 App 会话内跨通话保留 */
  setVolume: (volume: number) => void
  toggleMini: () => void
  /** 关掉「缺配置」提醒，不影响已记住的角色/会话 */
  dismissMissing: () => void
}

export function useCallController(): CallController {
  const [state, setState] = React.useState<CallViewState>(INITIAL)
  const stateRef = React.useRef(state)
  React.useEffect(() => {
    stateRef.current = state
  }, [state])

  /** 本轮各段的展示文本（段 id → 最新文本，按到达顺序）：等对应音频开始播才放进字幕 */
  const turnTextsRef = React.useRef(new Map<string, string>())
  /** 已上屏的段：同段被合并后重新推送时不重复追加 */
  const shownIdsRef = React.useRef(new Set<string>())

  const showSegment = React.useCallback((segmentId: string) => {
    if (shownIdsRef.current.has(segmentId)) return
    const text = turnTextsRef.current.get(segmentId)
    if (!text) return
    shownIdsRef.current.add(segmentId)
    setState((prev) => ({
      ...prev,
      characterText: prev.characterText
        ? `${prev.characterText}\n${text}`
        : text,
    }))
  }, [])

  /** 刚开口的那一段：由下面这个 effect 取文本上屏（渲染期间不读 ref） */
  const [startedSegmentId, setStartedSegmentId] = React.useState<string | null>(
    null,
  )

  const micRef = React.useRef<MicCapture | null>(null)
  const [playback] = React.useState(
    () =>
      new CallPlayback({
        onActiveChange: (active, segmentId) => {
          setStartedSegmentId(segmentId)
          setState((prev) => ({
            ...prev,
            speaking: active,
            activitySeq: prev.activitySeq + 1,
            silenceHint: false,
          }))
        },
        onError: (message) => toast.error(`语音播放失败：${message}`),
      }),
  )

  React.useEffect(() => {
    if (startedSegmentId) showSegment(startedSegmentId)
  }, [startedSegmentId, showSegment])

  const vadRef = React.useRef(new VoiceActivityDetector())
  const prerollRef = React.useRef<ArrayBuffer[]>([])
  /** 拨号流程的代际：接通中挂断后，迟到的权限/开始结果必须丢弃 */
  const startSeqRef = React.useRef(0)
  /** stateRef 要等渲染后才更新，点击连发时靠它拦住第二通 */
  const startingRef = React.useRef(false)

  const cleanup = React.useCallback(() => {
    micRef.current?.stop()
    micRef.current = null
    playback.reset()
    vadRef.current.reset()
    prerollRef.current = []
    turnTextsRef.current.clear()
    shownIdsRef.current.clear()
  }, [playback])

  const handleChunk = React.useCallback((rms: number, pcm: ArrayBuffer) => {
    const current = stateRef.current
    if (current.status !== "active" || current.muted) return
    const api = chatBackend()
    const vad = vadRef.current
    const decision: VadDecision = vad.feed(rms)

    if (decision.speakStarted) {
      // 角色还在想或还在说：先停播/取消生成，再开始收你这轮
      if (playback.isActive() || current.responding) {
        const progress = playback.stop()
        api.callInterrupt(progress)
        setState((prev) => ({ ...prev, thinking: false, responding: false }))
      }
      api.callSpeechStart()
      for (const chunk of prerollRef.current) api.callAudio(chunk)
      api.callAudio(pcm)
      setState((prev) => ({
        ...prev,
        activitySeq: prev.activitySeq + 1,
        silenceHint: false,
      }))
    } else if (vad.isSpeaking) {
      api.callAudio(pcm)
    }

    if (decision.speakEnded) api.callSpeechEnd()

    if (!vad.isSpeaking) {
      prerollRef.current.push(pcm)
      if (prerollRef.current.length > PREROLL_CHUNKS) {
        prerollRef.current.shift()
      }
    } else {
      prerollRef.current = []
    }
  }, [playback])

  const start = React.useCallback(
    async (character: ChatCharacter, sessionId: number) => {
      if (stateRef.current.status !== "idle" || startingRef.current) return
      startingRef.current = true
      const seq = startSeqRef.current + 1
      startSeqRef.current = seq
      const api = chatBackend()
      try {
        // 先跑前置检查：缺配置时只弹设置提醒，不闪一下空白的通话界面
        const preflight = await api.callPreflight(character.id)
        if (seq !== startSeqRef.current) return
        if (!preflight.ok) {
          setState((prev) => ({
            ...prev,
            status: "idle",
            characterId: character.id,
            sessionId,
            missing: preflight.missing,
          }))
          return
        }

        setState({
          ...INITIAL,
          status: "connecting",
          characterId: character.id,
          sessionId,
          volume: stateRef.current.volume,
        })
        const mic = new MicCapture()
        await mic.start(handleChunk)
        if (seq !== startSeqRef.current) {
          mic.stop()
          return
        }
        micRef.current = mic

        const view = await api.callStart(character.id, sessionId)
        if (seq !== startSeqRef.current) {
          api.callHangup({ playedSegments: [] })
          mic.stop()
          micRef.current = null
          return
        }
        playback.reset()
        vadRef.current.reset()
        prerollRef.current = []
        turnTextsRef.current.clear()
        shownIdsRef.current.clear()
        setState((prev) => ({
          ...prev,
          status: "active",
          startedAt: view.startedAt,
          mini: false,
        }))
      } catch (err) {
        if (seq !== startSeqRef.current) {
          micRef.current?.stop()
          micRef.current = null
          return
        }
        micRef.current?.stop()
        micRef.current = null
        toast.error(`无法开始通话：${errorText(err)}`)
        setState((prev) => ({ ...prev, status: "idle" }))
      } finally {
        // 挂断后已经允许开下一通：别把新一通的闸门关掉
        if (seq === startSeqRef.current) startingRef.current = false
      }
    },
    [handleChunk, playback],
  )

  const dismissMissing = React.useCallback(() => {
    setState((prev) => ({ ...prev, missing: null }))
  }, [])

  const hangup = React.useCallback(() => {
    if (stateRef.current.status === "idle") return
    startSeqRef.current += 1
    startingRef.current = false
    const progress = playback.stop()
    chatBackend().callHangup(progress)
    cleanup()
    setState((prev) => ({
      ...INITIAL,
      characterId: prev.characterId,
      sessionId: prev.sessionId,
      volume: prev.volume,
      revision: prev.revision + 1,
    }))
  }, [cleanup, playback])

  const toggleMute = React.useCallback(() => {
    setState((prev) => {
      if (prev.status !== "active") return prev
      const muted = !prev.muted
      if (muted) {
        // 静音时把当前这轮收掉，别留下一个永远「在说」的 VAD
        if (vadRef.current.isSpeaking) chatBackend().callSpeechEnd()
        vadRef.current.reset()
        prerollRef.current = []
      }
      return { ...prev, muted }
    })
  }, [])

  const toggleSound = React.useCallback(() => {
    setState((prev) => {
      if (prev.status !== "active") return prev
      const soundOn = !prev.soundOn
      playback.setOutputEnabled(soundOn)
      if (soundOn) return { ...prev, soundOn }
      // 关掉声音：排队还没播到的段也一起上屏，字幕就是「听到」的内容
      const texts = [...turnTextsRef.current.entries()]
      for (const [id] of texts) shownIdsRef.current.add(id)
      return {
        ...prev,
        soundOn,
        characterText: texts.map(([, text]) => text).join("\n"),
      }
    })
  }, [playback])

  const setVolume = React.useCallback(
    (volume: number) => {
      playback.setVolume(volume / 100)
      setState((prev) => ({ ...prev, volume }))
    },
    [playback],
  )

  const toggleMini = React.useCallback(() => {
    setState((prev) => ({ ...prev, mini: !prev.mini }))
  }, [])

  React.useEffect(() => {
    const api = chatBackend()
    const unsubscribe = api.onCallEvent((event: CallEvent) => {
      switch (event.type) {
        case "partial":
          setState((prev) => ({
            ...prev,
            userText: event.text,
            activitySeq: prev.activitySeq + 1,
            silenceHint: false,
          }))
          return
        case "userFinal":
          turnTextsRef.current.clear()
          shownIdsRef.current.clear()
          setState((prev) => ({
            ...prev,
            userText: event.text,
            characterText: "",
            thinking: true,
            responding: true,
          }))
          return
        case "assistantText": {
          // 分句切分把原文的换行留在了上一段（content 需要保持原样），这里再拼一次换行
          // 就会变成空行；字幕只要句与句各占一行，段两端空白一律去掉。
          const piece = event.text.trim()
          if (!piece) return
          turnTextsRef.current.set(event.segmentId, piece)
          setState((prev) => {
            const next = {
              ...prev,
              thinking: false,
              activitySeq: prev.activitySeq + 1,
              silenceHint: false,
            }
            if (prev.soundOn) {
              // 有声音可播：等这段音频真正开始（onActiveChange 带回段 id）再上屏，字幕不跑在声音前面
              return next
            }
            // 关掉声音时没有播放事件可对齐，字幕就是「听到」的内容：整轮文本按到达顺序重排
            const texts = [...turnTextsRef.current.entries()]
            for (const [id] of texts) shownIdsRef.current.add(id)
            return {
              ...next,
              characterText: texts.map(([, text]) => text).join("\n"),
            }
          })
          return
        }
        case "assistantAudio":
          playback.enqueue(event.segmentId, event.audio)
          return
        case "assistantAudioError":
          toast.error(`这一段没能合成语音：${event.message}`)
          // 没有声音可等：字幕直接补上，否则这句永远不出现
          showSegment(event.segmentId)
          return
        case "assistantDone":
          setState((prev) => ({
            ...prev,
            thinking: false,
            responding: false,
          }))
          return
        case "callRecorded":
          // 记录可能在挂断之后才写好：让聊天页再重拉一次，把「通话时长」显示出来
          setState((prev) => ({ ...prev, revision: prev.revision + 1 }))
          return
        case "interrupted":
          // 这一轮被打断：没播到的段不会再有播放事件，留着也不能上屏
          turnTextsRef.current.clear()
          shownIdsRef.current.clear()
          setState((prev) => ({
            ...prev,
            thinking: false,
            responding: false,
          }))
          return
        case "error":
          toast.error(
            `${event.stage === "asr" ? "听不清" : event.stage === "tts" ? "说不出" : "生成失败"}：${event.message}`,
          )
          setState((prev) => ({ ...prev, error: event.message }))
          return
        case "ended": {
          cleanup()
          setState((prev) => ({
            ...INITIAL,
            characterId: prev.characterId,
            sessionId: prev.sessionId,
            volume: prev.volume,
            revision: prev.revision + 1,
          }))
          if (event.reason === "error") {
            toast.error(event.message ?? "通话意外结束")
          }
          return
        }
        default:
          return
      }
    })
    return unsubscribe
  }, [cleanup, playback, showSegment])

  // 沉默提示只负责「显示」：到点没有新活动、也不在等/说，就亮一句提示
  React.useEffect(() => {
    if (state.status !== "active") return
    const timer = setTimeout(() => {
      const current = stateRef.current
      if (
        current.status === "active" &&
        !current.thinking &&
        !current.responding &&
        !current.speaking
      ) {
        setState((prev) => ({ ...prev, silenceHint: true }))
      }
    }, CALL_SILENCE_HINT_MS)
    return () => clearTimeout(timer)
  }, [state.status, state.activitySeq])

  return {
    state,
    start,
    hangup,
    toggleMute,
    toggleSound,
    setVolume,
    toggleMini,
    dismissMissing,
  }
}
