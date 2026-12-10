/**
 * 隐藏播放窗口页面：接收 tomo:play → 用 <audio> 播放调用方拼好的完整 tomo-res:// URL，
 * 结束/出错时回报主进程。错误也补发 ended，保证主进程播放状态能收尾。
 */

interface PlayRequest {
  url: string
  volume: number
  playId: number
}

interface TomoPlayerBridge {
  onPlay: (cb: (req: PlayRequest) => void) => void
  onStop: (cb: () => void) => void
  sendEnded: (playId: number) => void
  sendError: (playId: number, message: string) => void
  sendReady: () => void
}

declare global {
  interface Window {
    tomoPlayer: TomoPlayerBridge
  }
}

let current: { audio: HTMLAudioElement; playId: number } | null = null

function stopCurrent() {
  if (!current) return
  current.audio.pause()
  current.audio.src = ""
  current = null
}

function play(req: PlayRequest) {
  stopCurrent()
  const audio = new Audio(req.url)
  audio.volume = Math.max(0, Math.min(1, req.volume))
  current = { audio, playId: req.playId }

  audio.onended = () => {
    if (current?.playId === req.playId) current = null
    window.tomoPlayer.sendEnded(req.playId)
  }
  audio.onerror = () => {
    const message = audio.error
      ? `code=${audio.error.code} ${audio.error.message}`
      : "unknown"
    window.tomoPlayer.sendError(req.playId, message)
    if (current?.playId === req.playId) current = null
    // 出错也要收尾，否则主进程会一直认为在播放
    window.tomoPlayer.sendEnded(req.playId)
  }
  void audio.play().catch((e: unknown) => {
    window.tomoPlayer.sendError(
      req.playId,
      e instanceof Error ? e.message : String(e),
    )
    if (current?.playId === req.playId) current = null
    window.tomoPlayer.sendEnded(req.playId)
  })
}

window.tomoPlayer.onPlay(play)
window.tomoPlayer.onStop(() => {
  const c = current
  stopCurrent()
  if (c) window.tomoPlayer.sendEnded(c.playId)
})
window.tomoPlayer.sendReady()
