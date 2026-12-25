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

const audio = new Audio()
let currentPlayId: number | null = null

function stopCurrent() {
  audio.onended = null
  audio.onerror = null
  audio.pause()
  audio.removeAttribute("src")
  audio.load()
  currentPlayId = null
}

function play(req: PlayRequest) {
  stopCurrent()
  const playId = req.playId
  currentPlayId = playId
  audio.volume = Math.max(0, Math.min(1, req.volume))

  audio.onended = () => {
    if (currentPlayId === playId) currentPlayId = null
    window.tomoPlayer.sendEnded(playId)
  }
  audio.onerror = () => {
    const message = audio.error
      ? `code=${audio.error.code} ${audio.error.message}`
      : "unknown"
    window.tomoPlayer.sendError(playId, message)
    if (currentPlayId === playId) currentPlayId = null
    // 出错也要收尾，否则主进程会一直认为在播放
    window.tomoPlayer.sendEnded(playId)
  }
  audio.src = req.url
  void audio.play().catch((e: unknown) => {
    window.tomoPlayer.sendError(
      playId,
      e instanceof Error ? e.message : String(e),
    )
    if (currentPlayId === playId) currentPlayId = null
    window.tomoPlayer.sendEnded(playId)
  })
}

window.tomoPlayer.onPlay(play)
window.tomoPlayer.onStop(() => {
  const playId = currentPlayId
  stopCurrent()
  if (playId !== null) window.tomoPlayer.sendEnded(playId)
})
window.tomoPlayer.sendReady()
