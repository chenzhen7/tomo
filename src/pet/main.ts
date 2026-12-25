/**
 * 宠物窗口渲染器：加载主进程下发的 spritesheet，Canvas rAF 逐帧播放状态动画。
 * 职责边界：只负责"怎么播"（帧序列/拖拽/悬停穿透/图集加载）；
 * "播哪个角色的图集、播什么状态"由主进程决定（身体来源 + 状态机经 IPC 下发）。
 *
 * 图集加载失败（文件缺失 / 尺寸不合规）**留空 + 回报主进程**：
 * 宠物窗口自己弹不出提示，错误必须回到管理界面才看得见（不做静默兜底）。
 */
import { acquirePetSheet } from "@/lib/pet-sheet"
import { bubbleAnchorHeight, detectHeadTopRow, drawBubbleShape } from "@/pet/bubble"
import { clearLowAlpha, isPetAlpha, outlineOffsets, outlineWidth, petOutlineColor } from "@/pet/outline"
import { bubbleDurationMs } from "@/shared/bubble-duration"
import { createPetToolbar } from "@/pet/toolbar"
import {
  PET_STATE_KIND,
  WEBM_STATE_KIND,
  isExtraActionKey,
  type PetActionTarget,
} from "@/shared/pet-action"
import {
  DEFAULT_PET_BUBBLE_FONT,
  DEFAULT_PET_BUBBLE_FONT_SIZE,
  DEFAULT_PET_BUBBLE_STYLE,
  DEFAULT_PET_OUTLINE_STYLE,
  PET_BUBBLE_WIDTH,
  petLayout,
  PET_BUBBLE_FONT_CSS,
  PET_BUBBLE_FONT_FACE,
  PET_BUBBLE_FONT_SIZE_MIN,
  PET_BUBBLE_FONT_WEIGHT,
  PET_BUBBLE_STYLES,
  PET_SHEET_COLUMNS,
  PET_STATE_ROWS,
  PET_TOOLBAR_LANE_HEIGHT,
  WEBM_ALL_STATES,
  nextFrameStep,
  resolveWebmState,
  type PetBodyDescriptor,
  type PetBubbleAppearance,
  type PetBubbleTone,
  type PetOutlineStyle,
  type PetState,
  type SheetGeometry,
  type WebmState,
} from "@/shared/pet"

const canvas = document.getElementById("pet") as HTMLCanvasElement
const ctx = canvas.getContext("2d")!

// 备份存储按「缩放后的 CSS 尺寸 × DPR」建（见 syncBackingStore），
// 图集的 N× 由 canvas 自己的 drawImage 降采样。不能把备份存储留在图集单帧尺寸上：
// 合成器对整张 canvas 的 CSS 缩小只有一次 2×2 双线性 blit（没有 mip 链），3× 图集缩到 1×
// 时细线会被漏采，边缘出现随动画游走的毛刺。
let layout = petLayout()
/** 当前身体渲染引擎模式 */
let bodyMode: "petdex" | "webm" | null = null
let measuredHeadRatio: number | null = null

function applyBubbleAnchor() {
  const anchor =
    bodyMode === "webm"
      ? bubbleAnchorHeight(
          measuredHeadRatio,
          layout.bodySize.height,
          layout.stageSize.height,
        )
      : layout.bodySize.height
  document.documentElement.style.setProperty(
    "--pet-bubble-anchor-height",
    `${anchor}px`,
  )
}

let cachedCanvasRect: DOMRect | null = null

function getCanvasRect(): DOMRect {
  if (!cachedCanvasRect) cachedCanvasRect = canvas.getBoundingClientRect()
  return cachedCanvasRect
}

function invalidateCanvasRect() {
  cachedCanvasRect = null
}

function applyLayout() {
  const { bodySize, bodyOffset, stageSize, stageOffset } = layout
  canvas.style.width = `${stageSize.width}px`
  canvas.style.height = `${stageSize.height}px`
  const style = document.documentElement.style
  style.setProperty("--pet-body-x", `${bodyOffset.x}px`)
  style.setProperty("--pet-body-y", `${bodyOffset.y}px`)
  style.setProperty("--pet-body-width", `${bodySize.width}px`)
  style.setProperty("--pet-body-height", `${bodySize.height}px`)
  style.setProperty("--pet-stage-x", `${stageOffset.x}px`)
  style.setProperty("--pet-stage-width", `${stageSize.width}px`)
  style.setProperty("--pet-stage-height", `${stageSize.height}px`)
  style.setProperty("--pet-bubble-width", `${PET_BUBBLE_WIDTH}px`)
  invalidateCanvasRect()
  applyBubbleAnchor()
}
applyLayout()
document.documentElement.style.setProperty(
  "--pet-toolbar-lane",
  `${PET_TOOLBAR_LANE_HEIGHT}px`
)
const bubble = document.getElementById("bubble") as HTMLDivElement
const bubbleCard = document.getElementById("bubble-card") as HTMLDivElement
const bubbleText = document.getElementById("bubble-text") as HTMLDivElement
const bubbleShape = document.querySelector("#bubble-shape") as SVGSVGElement
const bubbleName = document.getElementById("bubble-name") as HTMLDivElement
const bubbleMark = document.getElementById("bubble-mark") as HTMLDivElement
const bubbleStamp = document.getElementById("bubble-stamp") as HTMLDivElement
const debug = new URLSearchParams(location.search).has("debug")
if (debug) document.body.classList.add("debug")

let bubbleTimer: ReturnType<typeof setTimeout> | null = null
let typerTimer: ReturnType<typeof setInterval> | null = null
let currentTone: PetBubbleTone = "normal"
/** 最近一条台词：外观设置变化时用它原地重排，不必等下一条气泡 */
let currentText: string | null = null
let appearance: PetBubbleAppearance = {
  style: DEFAULT_PET_BUBBLE_STYLE,
  font: DEFAULT_PET_BUBBLE_FONT,
  fontSize: DEFAULT_PET_BUBBLE_FONT_SIZE,
  speaker: null,
}
const BUBBLE_TONES: readonly PetBubbleTone[] = [
  "normal",
  "error",
  "ask",
  "pending",
]

/** 气泡带上沿留 16px 给名字牌/爆炸尖刺/便签胶带，避免顶出窗口 */
const MAX_BUBBLE_CARD_HEIGHT = 112

function clearTyper() {
  if (typerTimer === null) return
  clearInterval(typerTimer)
  typerTimer = null
}

function dotsNode(): HTMLSpanElement {
  const dots = document.createElement("span")
  dots.className = "dots"
  for (let i = 0; i < 3; i++) dots.append(document.createElement("i"))
  return dots
}

/** 视觉小说的打字机：透明剩余文字占位，气泡尺寸从第一帧起就稳定 */
function renderNovelText(text: string) {
  const shown = document.createElement("span")
  const rest = document.createElement("span")
  rest.className = "bubble-rest"
  const caret = document.createElement("span")
  caret.className = "bubble-caret"
  caret.textContent = "▼"
  bubbleText.append(shown, rest, caret)

  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches
  if (reduced) {
    shown.textContent = text
    rest.textContent = ""
    return
  }
  const chars = Array.from(text)
  let index = 0
  caret.style.visibility = "hidden"
  shown.textContent = ""
  rest.textContent = text
  typerTimer = setInterval(() => {
    index++
    shown.textContent = chars.slice(0, index).join("")
    rest.textContent = chars.slice(index).join("")
    if (index >= chars.length) {
      clearTyper()
      caret.style.visibility = ""
    }
  }, 32)
}

/** 综艺花字逐字弹入；标点并到前一个字，避免折行后标点打头 */
function renderVarietyText(text: string) {
  const chunks = text.match(/.[，。！？、…～）」』]*/gu) ?? [text]
  chunks.forEach((chunk, index) => {
    const span = document.createElement("span")
    span.className = "char"
    span.style.animationDelay = `${Math.min(index * 22, 700)}ms`
    span.textContent = chunk
    bubbleText.append(span)
  })
}

/** 文字层：生成中固定是三个点；其余按当前样式决定排版方式 */
function renderBubbleText(text: string, tone: PetBubbleTone) {
  clearTyper()
  bubbleText.replaceChildren()
  if (tone === "pending") {
    bubbleText.append(dotsNode())
    return
  }
  if (appearance.style === "novel") {
    renderNovelText(text)
    return
  }
  if (appearance.style === "variety") {
    renderVarietyText(text)
    return
  }
  bubbleText.textContent = text
}

/** 角标内容随样式/语气变：漫画「?!」、花字「!!」、便签红章「糟」 */
function updateBubbleMarks(tone: PetBubbleTone) {
  bubbleMark.textContent =
    appearance.style === "comic" ? "?!" : tone === "error" ? "!!" : "?"
  bubbleStamp.textContent = tone === "error" ? "糟" : "?"
}

/**
 * 把排版控件的尺寸定下来再画轮廓：
 * 用户设的字号是**上限**——50 字长句放不进 128px 气泡带时逐级缩小，而不是 overflow 截断。
 * 漫画对白的 SVG 轮廓必须按最终字号重画，否则会看到形状和文字错位。
 */
function scheduleBubbleLayout() {
  requestAnimationFrame(() => {
    if (!bubble.classList.contains("visible")) return
    let low = PET_BUBBLE_FONT_SIZE_MIN
    let high = appearance.fontSize
    bubbleCard.style.fontSize = `${high}px`
    if (bubbleCard.offsetHeight > MAX_BUBBLE_CARD_HEIGHT) {
      let best = low
      high--
      while (low <= high) {
        const mid = (low + high) >> 1
        bubbleCard.style.fontSize = `${mid}px`
        if (bubbleCard.offsetHeight <= MAX_BUBBLE_CARD_HEIGHT) {
          best = mid
          low = mid + 1
        } else {
          high = mid - 1
        }
      }
      bubbleCard.style.fontSize = `${best}px`
    }
    if (appearance.style === "comic") {
      drawBubbleShape(
        bubbleShape,
        bubbleCard.offsetWidth,
        bubbleCard.offsetHeight,
        currentTone,
      )
    }
  })
}

/** 当前气泡按最新外观重排（样式 / 字体 / 字号变化时用） */
function rerenderBubble() {
  if (currentText === null) return
  bubbleCard.style.fontSize = `${appearance.fontSize}px`
  renderBubbleText(currentText, currentTone)
  updateBubbleMarks(currentTone)
  scheduleBubbleLayout()
}

const loadedBubbleFonts = new Set<string>()
const loadingBubbleFonts = new Map<string, Promise<unknown>>()

function ensureBubbleFontLoaded(font: PetBubbleAppearance["font"]): Promise<void> {
  if (loadedBubbleFonts.has(font)) return Promise.resolve()
  const existing = loadingBubbleFonts.get(font)
  if (existing) return existing.then(() => undefined)
  let task: Promise<unknown> | null = null
  if (font === "kuaile") {
    task = import("@/styles/zcool-kuaile.css")
  } else if (font === "wenkai") {
    task = import("lxgw-wenkai-screen-webfont/lxgwwenkaiscreenr.css")
  }
  if (!task) {
    loadedBubbleFonts.add(font)
    return Promise.resolve()
  }
  loadingBubbleFonts.set(font, task)
  return task
    .then(() => {
      loadedBubbleFonts.add(font)
      loadingBubbleFonts.delete(font)
    })
    .catch((err) => {
      loadingBubbleFonts.delete(font)
      console.error("[pet] 加载气泡字体失败:", font, err)
    })
}

function applyBubbleAppearance(next: PetBubbleAppearance) {
  appearance = next
  const root = document.documentElement
  root.style.setProperty("--bubble-font-family", PET_BUBBLE_FONT_CSS[next.font])
  root.style.setProperty(
    "--bubble-font-weight",
    String(PET_BUBBLE_FONT_WEIGHT[next.font]),
  )
  root.style.setProperty("--bubble-font-size", `${next.fontSize}px`)
  for (const style of PET_BUBBLE_STYLES) {
    bubble.classList.toggle(`style-${style}`, style === next.style)
  }
  bubbleName.textContent = next.speaker ?? ""
  rerenderBubble()
  // 按需拉取所选字体 CSS（未选中的大字库不进首屏）；加载完再量一次，漫画轮廓随之重画
  const fontSpec = `${PET_BUBBLE_FONT_WEIGHT[next.font]} ${next.fontSize}px ${PET_BUBBLE_FONT_FACE[next.font]}`
  void ensureBubbleFontLoaded(next.font).then(() => {
    if (document.fonts.check(fontSpec)) return
    return document.fonts.load(fontSpec).then(rerenderBubble)
  })
}

bubble.addEventListener("transitionend", (e) => {
  if (e.target !== bubble || e.propertyName !== "opacity") return
  if (bubble.classList.contains("visible")) return
  bubbleText.replaceChildren()
})

/**
 * 显示一条台词；`null` = 立即清掉。计时器只在渲染进程里——气泡是窗口内的瞬时展示，
 * 不参与状态机的迁移，也不需要主进程为它记时。
 * 普通气泡按 bubbleDurationMs 计算阅读时间；最新一条覆盖上一条，重新计时。
 * `sticky` = 不启动自动淡出：生成中的「…」和正在播放的语音台词用它——对话音频多长，
 * 气泡就挂多久，由主进程在播放结束时下发 `null` 收尾。
 * `tone` 决定形状与配色（见 shared/pet.ts 的 PET_BUBBLE_TONE）。
 */
function setBubble(
  text: string | null,
  sticky = false,
  tone: PetBubbleTone = "normal",
) {
  console.log(
    `[pet] 气泡 ${text ? `「${text}」${sticky ? "（粘性）" : ""}` : "(清)"} ${tone}`,
  )
  if (bubbleTimer !== null) {
    clearTimeout(bubbleTimer)
    bubbleTimer = null
  }
  if (!text) {
    currentText = null
    clearTyper()
    // 只收可见性：文字留到 120ms 淡出结束，否则会看见一个空壳白泡先消失
    if (!bubble.classList.contains("visible")) {
      bubbleText.replaceChildren()
    } else {
      bubble.classList.remove("visible")
    }
    return
  }
  currentText = text
  currentTone = tone
  bubbleCard.style.fontSize = `${appearance.fontSize}px`
  for (const t of BUBBLE_TONES) bubble.classList.toggle(`tone-${t}`, t === tone)
  renderBubbleText(text, tone)
  updateBubbleMarks(tone)
  bubble.classList.add("visible")
  scheduleBubbleLayout()
  if (sticky) return
  bubbleTimer = setTimeout(() => {
    currentText = null
    clearTyper()
    bubble.classList.remove("visible")
    bubbleTimer = null
  }, bubbleDurationMs(text))
}

// 先用默认外观上色，避免设置到达前第一条气泡是无样式的裸盒；后续由主进程推送覆盖
applyBubbleAppearance(appearance)

/** PetDex 图集与帧几何；未就绪时为 null */
let sheet: HTMLImageElement | ImageBitmap | null = null
let geo: SheetGeometry | null = null
let activeSheetRelease: (() => void) | null = null

function releaseActiveSheet() {
  if (activeSheetRelease) {
    activeSheetRelease()
    activeSheetRelease = null
  }
}

/** 按当前显示宽度 × DPR 向上取 96 倍数作为单帧解码宽，乘以列数得到整图限宽 */
function petSheetDecodeWidth(): number {
  const dpr = window.devicePixelRatio || 1
  const framePx = Math.max(96, Math.ceil((layout.bodySize.width * dpr) / 96) * 96)
  return framePx * PET_SHEET_COLUMNS
}

/** WebM 身体描述符、LRU 视频缓存池与当前播放中的视频元素 */
const WEBM_VIDEO_POOL_MAX = 4
let webmBody: Extract<PetBodyDescriptor, { kind: "webm" }> | null = null
const webmVideoPool = new Map<string, HTMLVideoElement>()
let webmIdleUrl: string | null = null
let activeVideo: HTMLVideoElement | null = null
let activeVideoRvfcId: number | null = null
let webmHitData: { width: number; height: number; data: Uint8ClampedArray } | null = null
let headMeasureVideo: HTMLVideoElement | null = null
let sourceGeneration = 0

let currentState: PetActionTarget = "idle"
let currentVariant = 0
let stateStartedAt = performance.now()
/** 鼠标已按下（还没松开）。**按下不等于拖拽**——越过阈值才算 */
let pressed = false
/** 本次按压是否已升级为拖拽（决定松手时发 `click` 还是 `dragEnd`） */
let dragging = false
/** 按下时的屏幕坐标，用来判位移有没有越过阈值 */
let pressX = 0
let pressY = 0
/** 上一次触发单击的时间戳（`performance.now()`），用于判定双击窗口 */
let lastClickAt = 0

/**
 * 双击判定窗口。单击动作立即发给主进程（不等待窗口结束，消除点击顿挫）；
 * 若 250ms 内发生第二次点击，则视为双击打开聊天窗。
 */
const DOUBLE_CLICK_MS = 250

function clearPendingClick() {
  lastClickAt = 0
}

/**
 * 拖拽阈值（CSS px）。低于它的一次按下松开算**点击**，而不是"把宠物挪了 0 像素"——
 * 拖拽要持久化位置、还会让主进程抑制事件下发，为一次误触付这些代价是错的。
 */
const DRAG_THRESHOLD_PX = 4

// 悬停命中检测用的离屏画布（alpha 判定：光标下是不是宠物本体）
const hitCanvas = document.createElement("canvas")
const hitCtx = hitCanvas.getContext("2d", { willReadFrequently: true })!

// 描边用的两张离屏层：art 存当前帧的精灵（四周已为描边内缩），sil 存由它染色的纯色剪影。
// 尺寸跟随主画布（见 syncBackingStore）
const artCanvas = document.createElement("canvas")
const artCtx = artCanvas.getContext("2d")!
const silhouetteCanvas = document.createElement("canvas")
const silhouetteCtx = silhouetteCanvas.getContext("2d")!

// WebM 切动作快照交叉淡入淡出：只保存旧帧快照，不并行解码两路视频
const WEBM_CROSSFADE_MS = 150
const prevFrameCanvas = document.createElement("canvas")
const prevFrameCtx = prevFrameCanvas.getContext("2d")!
const nextFrameCanvas = document.createElement("canvas")
const nextFrameCtx = nextFrameCanvas.getContext("2d")!
let crossfadePending = false
let crossfadeStartedAt: number | null = null
let crossfadeRafId: number | null = null
let hasPaintedWebmFrame = false
let hitPaintedKey: string | null = null

/**
 * 画布备份存储 = CSS 显示尺寸 × 设备像素比。
 *
 * 命中检测画布保持 1× CSS 分辨率（2× DPR 下像素少 4 倍），由 `alphaAt` 按画布比例采样。
 */
function syncBackingStore(): boolean {
  const dpr = window.devicePixelRatio || 1
  const width = Math.max(1, Math.round(layout.stageSize.width * dpr))
  const height = Math.max(1, Math.round(layout.stageSize.height * dpr))
  const hitW = Math.max(1, Math.round(layout.stageSize.width))
  const hitH = Math.max(1, Math.round(layout.stageSize.height))
  if (
    canvas.width === width &&
    canvas.height === height &&
    hitCanvas.width === hitW &&
    hitCanvas.height === hitH
  ) {
    return false
  }
  // 改尺寸会清空画布并重置上下文状态；调用方据此知道必须整帧重画
  canvas.width = width
  canvas.height = height
  hitCanvas.width = hitW
  hitCanvas.height = hitH
  artCanvas.width = width
  artCanvas.height = height
  silhouetteCanvas.width = width
  silhouetteCanvas.height = height
  prevFrameCanvas.width = width
  prevFrameCanvas.height = height
  nextFrameCanvas.width = width
  nextFrameCanvas.height = height
  cancelCrossfadeLoop()
  crossfadePending = false
  crossfadeStartedAt = null
  webmHitData = null
  hitPaintedKey = null
  invalidateCanvasRect()
  return true
}
syncBackingStore()

function rowOf(state: PetActionTarget): number {
  return PET_STATE_ROWS.indexOf(state as PetState)
}

function normalizeStateSignal(
  signal: PetActionTarget | { state: PetActionTarget; variant?: number },
): { state: PetActionTarget; variant: number } {
  if (typeof signal === "string") return { state: signal, variant: 0 }
  return { state: signal.state, variant: signal.variant ?? 0 }
}

function isWebmTransient(target: PetActionTarget, resolved: WebmState): boolean {
  if (isExtraActionKey(target)) return true
  return WEBM_STATE_KIND[resolved] === "transient"
}

function disposeVideo(video: HTMLVideoElement) {
  video.pause()
  video.onended = null
  video.removeAttribute("src")
  video.load()
}

function evictWebmVideoIfNeeded() {
  while (webmVideoPool.size >= WEBM_VIDEO_POOL_MAX) {
    let evicted = false
    for (const [entryUrl, entryVideo] of webmVideoPool) {
      if (entryVideo === activeVideo || entryUrl === webmIdleUrl) continue
      webmVideoPool.delete(entryUrl)
      disposeVideo(entryVideo)
      evicted = true
      break
    }
    if (!evicted) break
  }
}

function getOrCreateVideo(url: string): HTMLVideoElement {
  const existing = webmVideoPool.get(url)
  if (existing) {
    // 刷新 LRU 顺序（Map 末尾为最近使用）
    webmVideoPool.delete(url)
    webmVideoPool.set(url, existing)
    return existing
  }
  evictWebmVideoIfNeeded()
  const video = document.createElement("video")
  video.muted = true
  video.playsInline = true
  video.preload = "auto"
  video.crossOrigin = "anonymous"
  video.src = url
  webmVideoPool.set(url, video)
  return video
}

function cancelCrossfadeLoop() {
  if (crossfadeRafId !== null) {
    cancelAnimationFrame(crossfadeRafId)
    crossfadeRafId = null
  }
}

function cancelActiveRvfc() {
  if (activeVideo && activeVideoRvfcId !== null && "cancelVideoFrameCallback" in activeVideo) {
    activeVideo.cancelVideoFrameCallback(activeVideoRvfcId)
  }
  activeVideoRvfcId = null
}

function clearWebmEngine() {
  cancelActiveRvfc()
  cancelCrossfadeLoop()
  if (activeVideo) {
    activeVideo.pause()
    activeVideo.onended = null
  }
  activeVideo = null
  webmBody = null
  webmIdleUrl = null
  webmHitData = null
  headMeasureVideo = null
  measuredHeadRatio = null
  crossfadePending = false
  crossfadeStartedAt = null
  hasPaintedWebmFrame = false
  prevFrameCtx.clearRect(0, 0, prevFrameCanvas.width, prevFrameCanvas.height)
  nextFrameCtx.clearRect(0, 0, nextFrameCanvas.width, nextFrameCanvas.height)
  for (const video of webmVideoPool.values()) {
    disposeVideo(video)
  }
  webmVideoPool.clear()
}

function scheduleVideoFrame(video: HTMLVideoElement) {
  if (video !== activeVideo) return
  if ("requestVideoFrameCallback" in video) {
    activeVideoRvfcId = video.requestVideoFrameCallback(() => {
      if (video !== activeVideo) return
      paintWebmFrame(video)
      if (!video.paused && !video.ended) scheduleVideoFrame(video)
    })
  }
}

/**
 * 短边对齐 `1:1` 站姿基准框 + 脚底居中绘制 WebM 帧：
 * 3:4 向上溢出、4:3 左右对称溢出，切动作人物大小恒定。
 * 公式见 docs/contracts/WebM宠物包格式.md §3。
 */
function drawAlignedWebmVideo(
  target: CanvasRenderingContext2D,
  video: HTMLVideoElement,
  inset: number,
) {
  const vw = video.videoWidth
  const vh = video.videoHeight
  if (!vw || !vh) return
  const dpr = window.devicePixelRatio || 1
  const { width, height } = target.canvas
  const baseSizeDev = Math.max(1, layout.bodySize.height * dpr - inset * 2)
  const drawScale = baseSizeDev / Math.min(vw, vh)
  const dw = vw * drawScale
  const dh = vh * drawScale
  const dx = (width - dw) / 2
  const dy = height - inset - dh
  target.clearRect(0, 0, width, height)
  target.imageSmoothingEnabled = true
  target.imageSmoothingQuality = "high"
  target.drawImage(video, 0, 0, vw, vh, dx, dy, dw, dh)
}

function applyWebmState(target: PetActionTarget, variant: number, forceRestart: boolean) {
  if (!webmBody) return
  let clipUrl: string
  let clips: { url: string; durationMs: number }[]
  let transient: boolean

  if (isExtraActionKey(target)) {
    const idx = Number(target.slice(6))
    const clip = webmBody.extras[idx]
    if (!clip) return
    clipUrl = clip.url
    clips = [clip]
    transient = true
  } else {
    const resolved = resolveWebmState(target as PetState | WebmState, webmBody.states)
    if (!resolved) return
    clips = webmBody.states[resolved] ?? []
    if (clips.length === 0) return
    const vIdx = variant % clips.length
    clipUrl = clips[vIdx].url
    transient = isWebmTransient(target, resolved)
  }

  const nextVideo = getOrCreateVideo(clipUrl)
  const sameVideo = nextVideo === activeVideo

  if (!sameVideo) {
    const prevVideo = activeVideo
    if (hasPaintedWebmFrame && canvas.width > 0 && canvas.height > 0) {
      prevFrameCtx.clearRect(0, 0, prevFrameCanvas.width, prevFrameCanvas.height)
      prevFrameCtx.drawImage(canvas, 0, 0)
      crossfadePending = true
      crossfadeStartedAt = null
    }
    cancelActiveRvfc()
    cancelCrossfadeLoop()
    if (prevVideo) {
      prevVideo.pause()
      prevVideo.onended = null
    }
    activeVideo = nextVideo
  }

  nextVideo.onended = null
  if (transient) {
    nextVideo.loop = false
    if ((!sameVideo || forceRestart) && nextVideo.currentTime !== 0) {
      nextVideo.currentTime = 0
    }
  } else if (clips.length > 1) {
    nextVideo.loop = false
    nextVideo.onended = () => {
      if (nextVideo !== activeVideo) return
      const nextVar = (variant + 1) % clips.length
      currentVariant = nextVar
      applyWebmState(target, nextVar, true)
    }
    if ((!sameVideo || forceRestart) && nextVideo.currentTime !== 0) {
      nextVideo.currentTime = 0
    }
  } else {
    nextVideo.loop = true
  }

  if (nextVideo.readyState >= 2) {
    paintWebmFrame(nextVideo)
  }
  scheduleVideoFrame(nextVideo)
  void nextVideo.play().catch((err) => {
    console.warn("[pet] WebM 视频播放失败:", err)
  })
}

/**
 * 主进程下发状态。**基础态与拖拽态去重、瞬时态一律从头重播。**
 */
function setState(signal: PetActionTarget | { state: PetActionTarget; variant?: number }) {
  const { state, variant } = normalizeStateSignal(signal)
  if (bodyMode === "webm") {
    const transient =
      isExtraActionKey(state) ||
      WEBM_STATE_KIND[(resolveWebmState(state as PetState | WebmState, webmBody?.states ?? {}) ?? "idle")] === "transient"
    if (!transient && state === currentState && activeVideo) return
    console.log(`[pet] setState(webm) ${currentState} → ${state}`)
    currentState = state
    currentVariant = variant
    stateStartedAt = performance.now()
    applyWebmState(state, variant, transient)
    return
  }

  const petState = state as PetState
  if (petState === currentState && PET_STATE_KIND[petState] !== "transient") return
  console.log(`[pet] setState ${currentState} → ${petState}`)
  currentState = petState
  stateStartedAt = performance.now()
  if (bodyMode === "petdex") schedulePetTick()
}

/**
 * 当前应显示的帧下标；**null = 图集尚未就绪**，此时不画。
 */
function currentFrame(now: number): number | null {
  if (!sheet || !geo) return null
  const petState = currentState as PetState
  return nextFrameStep(
    petState,
    now - stateStartedAt,
    // 瞬时态分类的唯一事实源（别在这里另立名单）
    PET_STATE_KIND[petState] === "transient",
  ).frame
}

/**
 * 把某状态的某帧画到目标画布（源矩形恒为整数帧网格）。
 * 目标画布按设备像素建，N× 图集在这里由 `drawImage` 降采样——Chromium 对 drawImage
 * 的缩小走 mipmap + 高质量过滤，明显好于合成器对整张 canvas 的那次双线性 blit。
 *
 * `inset` = 四周留出的设备像素（给描边让位）。**命中检测必须与主画布用同一个内缩量**，
 * 否则可点击区域会与看到的宠物错开。
 */
function drawSprite(
  target: CanvasRenderingContext2D,
  frame: number,
  row: number,
  inset: number,
  scale = window.devicePixelRatio || 1,
) {
  if (!sheet || !geo) return
  const { width, height } = target.canvas
  const dw = Math.max(1, layout.bodySize.width * scale - inset * 2)
  const dh = Math.max(1, layout.bodySize.height * scale - inset * 2)
  const dx = (width - dw) / 2
  const dy = height - inset - dh
  target.clearRect(0, 0, width, height)
  target.imageSmoothingEnabled = true
  target.imageSmoothingQuality = "high"
  target.drawImage(
    sheet,
    frame * geo.frameW,
    row * geo.frameH,
    geo.frameW,
    geo.frameH,
    dx,
    dy,
    dw,
    dh,
  )
}

/** 本体描边样式（全局设置）；先按默认值上色，主进程下发后覆盖 */
let outlineStyle: PetOutlineStyle = DEFAULT_PET_OUTLINE_STYLE

/**
 * 精灵四周要给描边让出的设备像素。`none` 时为 0——不画描边就不该缩，
 * 否则关掉描边宠物会莫名小一圈。主画布与命中检测必须用同一个值。
 */
function outlineInset(scale = window.devicePixelRatio || 1): number {
  return petOutlineColor(outlineStyle) === null ? 0 : outlineWidth(scale)
}

/**
 * 命中检测只认**精灵本体**，不含描边：描边那一圈不是宠物像素，不该被当成可拖拽区域。
 * 命中画布固定 1× CSS 分辨率，并按 `(state, row, frame, size, outlineStyle)` 去重重绘。
 */
function drawHitFrame(frame: number, row: number) {
  const key = `${currentState}|${row}|${frame}|${hitCanvas.width}x${hitCanvas.height}|${outlineStyle}`
  if (key === hitPaintedKey) return
  drawSprite(hitCtx, frame, row, outlineInset(1), 1)
  hitPaintedKey = key
}

/**
 * 上一帧实际画的 `state|row|frame`（null = 还没画过，必须先画一次）。
 * 精灵帧 110–320 ms 才换一张，按显示器刷新率整帧重画是纯浪费——
 * 空闲 CPU 会从接近基线涨到 3% 量级（见 docs/performance/）。
 */
let paintedKey: string | null = null

/**
 * 把当前帧画到目标画布（含描边）；剪影用 `source-in` 给 art 层整层染色得到：
 * 保留源图的抗锯齿边缘，硬阈值会把细线啃掉。
 */
function drawCompositeWithOutline(
  inset: number,
  target: CanvasRenderingContext2D = ctx,
) {
  const color = petOutlineColor(outlineStyle)
  target.clearRect(0, 0, target.canvas.width, target.canvas.height)
  if (color !== null) {
    silhouetteCtx.clearRect(0, 0, silhouetteCanvas.width, silhouetteCanvas.height)
    silhouetteCtx.drawImage(artCanvas, 0, 0)
    silhouetteCtx.globalCompositeOperation = "source-in"
    silhouetteCtx.fillStyle = color
    silhouetteCtx.fillRect(0, 0, silhouetteCanvas.width, silhouetteCanvas.height)
    silhouetteCtx.globalCompositeOperation = "source-over"
    for (const [dx, dy] of outlineOffsets(inset)) {
      target.drawImage(silhouetteCanvas, dx, dy)
    }
  }
  target.drawImage(artCanvas, 0, 0)
}

function stripLowAlpha(target: CanvasRenderingContext2D): Uint8ClampedArray {
  const image = target.getImageData(0, 0, target.canvas.width, target.canvas.height)
  clearLowAlpha(image.data)
  target.putImageData(image, 0, 0)
  return image.data
}

/**
 * 仅合成缓存好的 prevFrameCanvas 与 nextFrameCanvas（不重跑视频回读与描边）。
 * 返回是否仍在淡入期内。
 */
function compositeWebmCrossfade(now: number): boolean {
  if (crossfadeStartedAt === null) return false
  const t = Math.min(1, Math.max(0, (now - crossfadeStartedAt) / WEBM_CROSSFADE_MS))
  if (t >= 1) {
    crossfadeStartedAt = null
    ctx.globalCompositeOperation = "source-over"
    ctx.globalAlpha = 1
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(nextFrameCanvas, 0, 0)
    return false
  }
  // 用 lighter 按 (1-e, e) 线性混合：重叠区 alpha 恒为 1，不会让白色描边从半透明身体后面透出闪白
  const eased = 1 - (1 - t) * (1 - t)
  ctx.clearRect(0, 0, canvas.width, canvas.height)
  ctx.globalCompositeOperation = "source-over"
  ctx.globalAlpha = 1 - eased
  ctx.drawImage(prevFrameCanvas, 0, 0)
  ctx.globalCompositeOperation = "lighter"
  ctx.globalAlpha = eased
  ctx.drawImage(nextFrameCanvas, 0, 0)
  ctx.globalCompositeOperation = "source-over"
  ctx.globalAlpha = 1
  return true
}

function ensureCrossfadeLoop() {
  if (crossfadeRafId !== null) return
  const tick = (now: number) => {
    crossfadeRafId = null
    if (bodyMode !== "webm" || crossfadeStartedAt === null) return
    if (compositeWebmCrossfade(now)) {
      crossfadeRafId = requestAnimationFrame(tick)
    }
  }
  crossfadeRafId = requestAnimationFrame(tick)
}

function paintWebmFrame(video: HTMLVideoElement) {
  if (video.readyState < 2) return
  syncBackingStore()
  const inset = outlineInset()
  if (crossfadePending) {
    crossfadePending = false
    crossfadeStartedAt = performance.now()
  }
  const now = performance.now()
  const fading =
    crossfadeStartedAt !== null &&
    now - crossfadeStartedAt < WEBM_CROSSFADE_MS
  drawAlignedWebmVideo(artCtx, video, inset)
  const pixels = stripLowAlpha(artCtx)
  // 直接复用 stripLowAlpha 回读的像素缓冲用于悬停命中检测，免掉 hitCanvas 重复缩放与第二次全画布回读
  webmHitData = { width: artCanvas.width, height: artCanvas.height, data: pixels }
  if (measuredHeadRatio === null && video === headMeasureVideo && artCanvas.height > 0) {
    const topRow = detectHeadTopRow(pixels, artCanvas.width, artCanvas.height)
    if (topRow !== null) {
      measuredHeadRatio = (artCanvas.height - topRow) / artCanvas.height
      applyBubbleAnchor()
    }
  }
  if (fading) {
    drawCompositeWithOutline(inset, nextFrameCtx)
    if (compositeWebmCrossfade(now)) ensureCrossfadeLoop()
  } else {
    cancelCrossfadeLoop()
    crossfadeStartedAt = null
    drawCompositeWithOutline(inset, ctx)
  }
  hasPaintedWebmFrame = true
}

function paint(frame: number | null) {
  if (bodyMode === "webm") {
    if (activeVideo) paintWebmFrame(activeVideo)
    return
  }
  if (!geo) return
  if (frame === null) {
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    paintedKey = "none"
    return
  }
  const row = rowOf(currentState)
  const inset = outlineInset()
  drawSprite(artCtx, frame, row, inset)
  drawCompositeWithOutline(inset)
  paintedKey = `${currentState}|${row}|${frame}`
}

let petTimer: ReturnType<typeof setTimeout> | null = null

function stopPetTimer() {
  if (petTimer !== null) {
    clearTimeout(petTimer)
    petTimer = null
  }
}

/** PetDex 按下一帧剩余毫秒调度 setTimeout，替代 permanent rAF 空转 */
function schedulePetTick() {
  stopPetTimer()
  if (bodyMode !== "petdex" || dragging || !sheet || !geo) return
  const resized = syncBackingStore()
  const petState = currentState as PetState
  const { frame, delayMs } = nextFrameStep(
    petState,
    performance.now() - stateStartedAt,
    PET_STATE_KIND[petState] === "transient",
  )
  const key = `${currentState}|${rowOf(currentState)}|${frame}`
  if (resized || key !== paintedKey) paint(frame)
  if (delayMs !== null) {
    petTimer = setTimeout(schedulePetTick, delayMs)
  }
}

let dprMediaQuery: MediaQueryList | null = null
function handleDprChange() {
  watchDevicePixelRatio()
  if (syncBackingStore()) {
    paint(currentFrame(performance.now()))
    if (bodyMode === "petdex") schedulePetTick()
  }
}
function watchDevicePixelRatio() {
  if (dprMediaQuery) {
    dprMediaQuery.removeEventListener("change", handleDprChange)
  }
  const dpr = window.devicePixelRatio || 1
  dprMediaQuery = matchMedia(`(resolution: ${dpr}dppx)`)
  dprMediaQuery.addEventListener("change", handleDprChange, { once: true })
}
watchDevicePixelRatio()
window.addEventListener("resize", invalidateCanvasRect)

// ---------------------------------------------------------------- 身体来源（主进程下发）

async function setSource(source: string | PetBodyDescriptor) {
  const gen = ++sourceGeneration
  // 换身体/重建窗口时旧台词不再属于当前这只，先清掉
  setBubble(null)

  if (typeof source !== "string" && source.kind === "webm") {
    stopPetTimer()
    releaseActiveSheet()
    sheet = null
    geo = null
    hitPaintedKey = null
    clearWebmEngine()
    bodyMode = "webm"
    webmBody = source
    syncBackingStore()

    // 仅预加载 idle 首变体（其余动作按需加载进 LRU 池，避免常驻 9–16 个解码器）
    const idleUrl = source.states.idle?.[0]?.url ?? null
    webmIdleUrl = idleUrl
    const firstUrl =
      idleUrl ??
      WEBM_ALL_STATES.map((s) => source.states[s]?.[0]?.url).find(Boolean) ??
      source.extras[0]?.url
    if (!firstUrl) {
      const message = "WebM 身体缺少可播放的视频"
      console.error(`[pet] ${message}`)
      window.tomoPet?.bodyError(message)
      return
    }
    const firstVideo = getOrCreateVideo(firstUrl)
    headMeasureVideo = firstVideo
    applyBubbleAnchor()
    try {
      await new Promise<void>((resolve, reject) => {
        if (firstVideo.readyState >= 2) {
          resolve()
          return
        }
        const onReady = () => {
          cleanup()
          resolve()
        }
        const onError = () => {
          cleanup()
          reject(new Error(`WebM 视频解码失败（${firstUrl}）`))
        }
        const cleanup = () => {
          firstVideo.removeEventListener("loadeddata", onReady)
          firstVideo.removeEventListener("error", onError)
        }
        firstVideo.addEventListener("loadeddata", onReady)
        firstVideo.addEventListener("error", onError)
      })
      if (gen !== sourceGeneration) return
      stateStartedAt = performance.now()
      applyWebmState(currentState, currentVariant, true)
      console.log(
        `[pet] WebM 身体就绪（${source.meta.width}×${source.meta.height}，${source.meta.codec}）`,
      )
    } catch (e) {
      if (gen !== sourceGeneration) return
      clearWebmEngine()
      bodyMode = null
      ctx.clearRect(0, 0, canvas.width, canvas.height)
      const message = e instanceof Error ? e.message : String(e)
      console.error(`[pet] WebM 身体加载失败：${message}`)
      window.tomoPet?.bodyError(message)
    }
    return
  }

  const url = typeof source === "string" ? source : source.sheetUrl
  clearWebmEngine()
  bodyMode = "petdex"
  applyBubbleAnchor()
  try {
    const handle = acquirePetSheet(url, "sheet", {
      pixelAccess: true,
      decodeWidth: petSheetDecodeWidth(),
    })
    const loaded = await handle.promise
    if (gen !== sourceGeneration) {
      handle.release()
      return
    }
    releaseActiveSheet()
    activeSheetRelease = handle.release
    sheet = loaded.image
    geo = loaded.geo
    // 备份存储只跟显示尺寸与 DPR 有关，与图集几何无关；这里对齐一次，命中检测画布同步
    syncBackingStore()
    // 换图集后即使 state/frame 数字没变，画出来的也是另一只，必须重画一次
    paintedKey = null
    hitPaintedKey = null
    stateStartedAt = performance.now()
    schedulePetTick()
    console.log(
      `[pet] 图集就绪 ${url}（${loaded.geo.frameW}×${loaded.geo.frameH}，${loaded.geo.rows} 行）`,
    )
  } catch (e) {
    if (gen !== sourceGeneration) return
    stopPetTimer()
    releaseActiveSheet()
    // 留空：不画任何东西（不保留上一只的图，也不退回任何兜底形象）
    sheet = null
    geo = null
    hitPaintedKey = null
    bodyMode = null
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    const message = `${e instanceof Error ? e.message : String(e)}（${url}）`
    console.error(`[pet] 身体图集加载失败：${message}`)
    window.tomoPet?.bodyError(message)
  }
}

window.tomoPet?.onSetSource((source) => void setSource(source))

// ---------------------------------------------------------------- 悬停穿透切换
// 窗口默认 ignoreMouseEvents(forward)：事件穿透给下方窗口，但 mousemove 仍转发进来；
// 光标落在宠物本体（alpha>0）时切回可交互以接收拖拽，离开即恢复穿透。

let interactive = false
let hitTestQueued = false
let pointerSeq = 0
let lastMouse: { x: number; y: number } | null = null
let debugPanel: HTMLElement | null = null

const toolbar = createPetToolbar({
  getBodyRect: () =>
    new DOMRect(
      layout.bodyOffset.x,
      layout.bodyOffset.y,
      layout.bodySize.width,
      layout.bodySize.height,
    ),
  onVisibilityChange: () => {
    if (pressed || dragging) return
    setInteractive(
      lastMouse !== null &&
        (toolbar.hitTest(lastMouse.x, lastMouse.y) ||
          isPetAlpha(alphaAt(lastMouse.x, lastMouse.y)))
    )
  },
  onError: (message) => {
    setBubble(message, false, "error")
    window.tomoPet?.actionError(message)
  },
})
window.tomoPet?.onToolbarSettings(toolbar.updateSettings)
window.tomoPet?.onBubbleSettings(applyBubbleAppearance)
window.tomoPet?.onOutlineStyle((style) => {
  outlineStyle = style
  hitPaintedKey = null
  paintedKey = null
  // 设置页改完立即生效：不等下一次状态切换
  paint(currentFrame(performance.now()))
  if (bodyMode === "petdex") schedulePetTick()
})
window.tomoPet?.onSetScale((scale) => {
  layout = petLayout(scale)
  applyLayout()
  syncBackingStore()
  paint(currentFrame(performance.now()))
  if (bodyMode === "petdex") schedulePetTick()
  scheduleBubbleLayout()
  // 窗口重排后旧 client 坐标不再指向原来的屏幕像素，等下一次鼠标移动重新命中。
  lastMouse = null
  toolbar.hide()
  if (!pressed && !dragging) setInteractive(false)
})

/** 窗口内坐标 → 画布坐标（画布贴底，上方是气泡带） */
function alphaAt(clientX: number, clientY: number): number {
  const rect = getCanvasRect()
  if (rect.width <= 0 || rect.height <= 0) return 0
  const nx = (clientX - rect.left) / rect.width
  const ny = (clientY - rect.top) / rect.height
  if (nx < 0 || ny < 0 || nx >= 1 || ny >= 1) return 0

  if (bodyMode === "webm") {
    if (!webmHitData) return 0
    const x = Math.floor(nx * webmHitData.width)
    const y = Math.floor(ny * webmHitData.height)
    const idx = (y * webmHitData.width + x) * 4 + 3
    return webmHitData.data[idx] ?? 0
  }

  const frame = currentFrame(performance.now())
  if (!geo || frame === null) return 0 // 图集未就绪：没有本体可命中，一律按穿透处理
  const x = Math.floor(nx * hitCanvas.width)
  const y = Math.floor(ny * hitCanvas.height)
  drawHitFrame(frame, rowOf(currentState))
  return hitCtx.getImageData(x, y, 1, 1).data[3]
}

function setInteractive(next: boolean) {
  if (next === interactive) return
  interactive = next
  window.tomoPet?.setInteractive(next)
}

window.addEventListener("mousemove", (e) => {
  pointerSeq++
  lastMouse = { x: e.clientX, y: e.clientY }
  if (hitTestQueued) return
  hitTestQueued = true
  requestAnimationFrame(() => {
    hitTestQueued = false
    // `pressed` 也必须挡住：按下到越过阈值之间 `dragging` 还是 false，此时若把窗口切回穿透，
    // 渲染进程就再也收不到 mouseup —— 那一次按压会**彻底失灵**（既没拖成也没点成），
    // 而时灵时不灵是桌宠最致命的体验
    if (!lastMouse || pressed || dragging) return
    // 调试面板是 DOM、不参与精灵 alpha 判定，命中检测要把面板矩形并进可交互区
    const overPanel =
      debugPanel !== null &&
      (() => {
        const r = debugPanel.getBoundingClientRect()
        return (
          lastMouse!.x >= r.left &&
          lastMouse!.x <= r.right &&
          lastMouse!.y >= r.top &&
          lastMouse!.y <= r.bottom
        )
      })()
    const overPet = isPetAlpha(alphaAt(lastMouse.x, lastMouse.y))
    const overToolbar = toolbar.updatePointer(overPet, lastMouse.x, lastMouse.y)
    setInteractive(overPanel || overPet || overToolbar)
  })
})

document.documentElement.addEventListener("mouseleave", () => {
  if (pressed || dragging) return
  if (!interactive) {
    lastMouse = null
    toolbar.leave()
    return
  }
  const bridge = window.tomoPet
  if (!bridge) {
    lastMouse = null
    toolbar.leave()
    setInteractive(false)
    return
  }
  const seq = pointerSeq
  void bridge
    .leave()
    .then((actuallyLeft) => {
      if (!actuallyLeft || pressed || dragging) return
      if (seq !== pointerSeq) {
        // 校验期间鼠标又回到窗口内：主进程已切回穿透，若渲染层仍处于可交互则补发同步
        if (interactive) bridge.setInteractive(true)
        return
      }
      lastMouse = null
      toolbar.leave()
      interactive = false
    })
    .catch((err) => {
      console.error("[pet] 校验鼠标离开窗口失败：", err)
    })
})

window.tomoPet?.onForceLeave(() => {
  if (pressed || dragging) return
  lastMouse = null
  toolbar.leave()
  interactive = false
})

// ---------------------------------------------------------------- 拖拽

let lastDragX = 0
let dragMoveRafId: number | null = null
let pendingDragPoint: { x: number; y: number } | null = null

function flushPendingDragMove() {
  if (dragMoveRafId !== null) {
    cancelAnimationFrame(dragMoveRafId)
    dragMoveRafId = null
  }
  if (!pendingDragPoint) return
  const p = pendingDragPoint
  pendingDragPoint = null
  window.tomoPet?.dragMove(p.x, p.y)
}

function cancelStalePress() {
  if (!pressed) return
  pressed = false
  if (!dragging) return
  dragging = false
  flushPendingDragMove()
  if (bodyMode === "petdex") schedulePetTick()
  window.tomoPet?.dragEnd()
}

canvas.addEventListener("mousedown", (e) => {
  if (e.button !== 0) return
  if (!sheet && !activeVideo) return // 没有可碰的东西（留空态）
  // 只记起点，**不立即 dragStart**：要等位移越过阈值，才知道这是一次拖拽还是一次点击。
  // 顺带修掉一个旧毛病——原地按下松开本来会白走一趟 dragEnd，让主进程写一次没变化的位置
  pressed = true
  dragging = false
  pressX = e.screenX
  pressY = e.screenY
  lastDragX = e.screenX
})

window.addEventListener("mousemove", (e) => {
  if (!pressed) return
  // 若窗口外松手导致 mouseup 丢失，凭左键位及时复位，避免 pressed 永久卡死命中检测
  if ((e.buttons & 1) === 0) {
    cancelStalePress()
    return
  }
  if (!dragging) {
    if (Math.hypot(e.screenX - pressX, e.screenY - pressY) < DRAG_THRESHOLD_PX) return
    // 越过阈值这一刻才真的开始拖。主进程按「当前光标 − 窗口位置」算偏移，
    // 所以紧接着那次 dragMove 会把窗口放回原处，不会跳一下
    dragging = true
    stopPetTimer()
    toolbar.hide()
    // 拖拽时收起气泡：跑步动画跟一块文字一起甩会显得很乱，松手也不恢复
    setBubble(null)
    // 上一次点击若还在判定窗口里，这次按压已升级为拖拽，不再是单击
    clearPendingClick()
    window.tomoPet?.dragStart(e.screenX, e.screenY)
  }
  // 拖拽动画（WebM 播统一 dragging；PetDex 按方向播 running-left/right）
  if (bodyMode === "webm") {
    setState("dragging")
  } else {
    const dx = e.screenX - lastDragX
    if (dx !== 0) {
      lastDragX = e.screenX
      // 换方向要重头播（走 setState 而非直接赋值，否则新方向从上一段的半截帧开始）
      setState(dx > 0 ? "running-right" : "running-left")
      const frame = currentFrame(performance.now())
      const key = frame === null ? "none" : `${currentState}|${rowOf(currentState)}|${frame}`
      if (key !== paintedKey) paint(frame)
    }
  }
  pendingDragPoint = { x: e.screenX, y: e.screenY }
  if (dragMoveRafId === null) {
    dragMoveRafId = requestAnimationFrame(() => {
      dragMoveRafId = null
      if (!pendingDragPoint) return
      const p = pendingDragPoint
      pendingDragPoint = null
      window.tomoPet?.dragMove(p.x, p.y)
    })
  }
})

window.addEventListener("mouseup", (e) => {
  // 右键松开不应被当成一次左键点击
  if (e.button !== 0) return
  if (!pressed) return
  pressed = false
  if (!dragging) {
    // 单击立即下发播动画，消除 250ms 等待感；若 250ms 内再次点击则触发双击开聊天。
    const now = performance.now()
    if (lastClickAt > 0 && now - lastClickAt <= DOUBLE_CLICK_MS) {
      lastClickAt = 0
      window.tomoPet?.doubleClick()
      return
    }
    lastClickAt = now
    window.tomoPet?.click()
    return
  }
  dragging = false
  flushPendingDragMove()
  if (bodyMode === "petdex") schedulePetTick()
  // 松手后播什么不在这里猜：拖拽期间可能已有事件改了状态机的状态，本地拍一个 idle
  // 就是第二份事实源（且会闪一下）。主进程收到 dragEnd 会按状态机当时的真相下发。
  window.tomoPet?.dragEnd()
})

window.addEventListener("blur", cancelStalePress)

window.addEventListener("contextmenu", (e) => {
  e.preventDefault()
  if (pressed && !dragging) pressed = false
  toolbar.hide()
  window.tomoPet?.contextMenu()
})

// ---------------------------------------------------------------- 主进程状态下发 / 调试面板

window.tomoPet?.onSetState((state) => setState(state))
window.tomoPet?.onSetBubble((command) =>
  setBubble(command.text, command.sticky, command.tone),
)

if (debug) {
  debugPanel = document.getElementById("debug")!
  for (const state of PET_STATE_ROWS) {
    const btn = document.createElement("button")
    btn.textContent = state
    btn.onclick = () => setState(state)
    debugPanel.appendChild(btn)
  }
}
