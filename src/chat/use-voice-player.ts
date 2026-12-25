import * as React from "react"

import { toast } from "sonner"

import { voiceContinuationIndexes, type VoiceClip } from "@/shared/tts"

/**
 * 聊天语音的互斥播放器：同一时刻只播一条，使用系统音量。
 * 连播只在点播的那条消息内进行，且只接点播瞬间仍未播过的语音。
 * 不接事件语音的 AudioPlayer，也不受播放守卫音量影响。
 */
function releaseAudio(audio: HTMLAudioElement): void {
  audio.onended = null
  audio.onerror = null
  audio.pause()
  audio.removeAttribute("src")
  audio.load()
}

export function useVoicePlayer() {
  const audioRef = React.useRef<HTMLAudioElement | null>(null)
  const playingKeyRef = React.useRef<string | null>(null)
  const [playingKey, setPlayingKeyState] = React.useState<string | null>(null)

  const setPlayingKey = React.useCallback((key: string | null) => {
    playingKeyRef.current = key
    setPlayingKeyState(key)
  }, [])

  const stop = React.useCallback(() => {
    const audio = audioRef.current
    if (!audio) return
    audioRef.current = null
    releaseAudio(audio)
    setPlayingKey(null)
  }, [setPlayingKey])

  const toggle = React.useCallback(
    (
      key: string,
      queue: readonly VoiceClip[],
      isPlayed: (key: string) => boolean,
      onClipStarted?: (key: string) => void,
    ) => {
      if (audioRef.current && playingKeyRef.current === key) {
        stop()
        return
      }
      stop()

      const startIndex = queue.findIndex((clip) => clip.key === key)
      if (startIndex === -1) {
        // 队列与气泡由同一份段生成，正常不会缺 key
        console.warn("[chat] 语音不在连播队列里:", key)
        return
      }

      const continuation = voiceContinuationIndexes(
        queue,
        isPlayed,
        startIndex,
      )
      let cursor = 0

      const playAt = (index: number) => {
        const clip = queue[index]
        if (!clip) return

        const audio = new Audio(clip.url)
        audio.preload = "auto"
        audioRef.current = audio
        setPlayingKey(clip.key)

        const clear = () => {
          if (audioRef.current !== audio) return
          audioRef.current = null
          releaseAudio(audio)
          setPlayingKey(null)
        }

        const fail = (err: unknown) => {
          // error 事件与 play() rejection 会同时到达；第一次失败后 clear 会让第二次静默
          if (audioRef.current !== audio) return
          clear()
          console.error("[chat] 语音播放失败:", err)
          toast.error(
            `语音播放失败：${err instanceof Error ? err.message : String(err)}`,
          )
        }

        audio.onended = () => {
          if (audioRef.current !== audio) return
          clear()
          const nextIndex = continuation[cursor]
          cursor += 1
          if (nextIndex !== undefined) playAt(nextIndex)
        }
        audio.onerror = () => fail(new Error("音频加载失败"))
        void audio
          .play()
          .then(() => {
            if (audioRef.current === audio) onClipStarted?.(clip.key)
          })
          .catch(fail)
      }

      playAt(startIndex)
    },
    [setPlayingKey, stop],
  )

  // 卸载时只暂停，不在清理里 setState
  React.useEffect(
    () => () => {
      const audio = audioRef.current
      if (!audio) return
      audioRef.current = null
      releaseAudio(audio)
    },
    [],
  )

  return { playingKey, toggle, stop }
}
