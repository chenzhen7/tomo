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
  frameStep,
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
    let size = appearance.fontSize
    bubbleCard.style.fontSize = `${size}px`
    while (
      size > PET_BUBBLE_FONT_SIZE_MIN &&
      bubbleCard.offsetHeight > MAX_BUBBLE_CARD_HEIGHT
    ) {
      size--
      bubbleCard.style.fontSize = `${size}px`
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
  void ensureBubbleFontLoaded(next.font).then(() =>
    document.fonts
      .load(
        `${PET_BUBBLE_FONT_WEIGHT[next.font]} ${next.fontSize}px ${PET_BUBBLE_FONT_FACE[next.font]}`,
      )
      .then(rerenderBubble)
  )
}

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
    bubble.classList.remove("visible")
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

/** WebM 身体描述符、视频缓存池与当前播放中的视频元素 */
let webmBody: Extract<PetBodyDescriptor, { kind: "webm" }> | null = null
const webmVideoPool = new Map<string, HTMLVideoElement>()
let activeVideo: HTMLVideoElement | null = null
let activeVideoRvfcId: number | null = null
let webmHitData: ImageData | null = null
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
let hasPaintedWebmFrame = false

/**
 * 画布备份存储 = CSS 显示尺寸 × 设备像素比。
 *
 * 每帧检查一次：窗口被拖到缩放比例不同的显示器上时 DPR 会变，不重设就会退回到
 * 「备份存储 ≠ 设备像素」的状态，合成器又会重采样一次。命中检测画布与两张描边层同步同尺寸，
 * `alphaAt` 才能按同一套坐标读像素。
 */
function syncBackingStore(): boolean {
  const dpr = window.devicePixelRatio || 1
  const width = Math.max(1, Math.round(layout.stageSize.width * dpr))
  const height = Math.max(1, Math.round(layout.stageSize.height * dpr))
  if (canvas.width === width && canvas.height === height) return false
  // 改尺寸会清空画布并重置上下文状态；主循环据此知道必须整帧重画
  canvas.width = width
  canvas.height = height
  hitCanvas.width = width
  hitCanvas.height = height
  artCanvas.width = width
  artCanvas.height = height
  silhouetteCanvas.width = width
  silhouetteCanvas.height = height
  prevFrameCanvas.width = width
  prevFrameCanvas.height = height
  nextFrameCanvas.width = width
  nextFrameCanvas.height = height
  crossfadePending = false
  crossfadeStartedAt = null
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

function getOrCreateVideo(url: string): HTMLVideoElement {
  const existing = webmVideoPool.get(url)
  if (existing) return existing
  const video = document.createElement("video")
  video.muted = true
  video.playsInline = true
  video.preload = "auto"
  video.crossOrigin = "anonymous"
  video.src = url
  webmVideoPool.set(url, video)
  return video
}

function cancelActiveRvfc() {
  if (activeVideo && activeVideoRvfcId !== null && "cancelVideoFrameCallback" in activeVideo) {
    activeVideo.cancelVideoFrameCallback(activeVideoRvfcId)
  }
  activeVideoRvfcId = null
}

function clearWebmEngine() {
  cancelActiveRvfc()
  if (activeVideo) {
    activeVideo.pause()
    activeVideo.onended = null
  }
  activeVideo = null
  webmBody = null
  webmHitData = null
  headMeasureVideo = null
  measuredHeadRatio = null
  crossfadePending = false
  crossfadeStartedAt = null
  hasPaintedWebmFrame = false
  prevFrameCtx.clearRect(0, 0, prevFrameCanvas.width, prevFrameCanvas.height)
  nextFrameCtx.clearRect(0, 0, nextFrameCanvas.width, nextFrameCanvas.height)
  for (const video of webmVideoPool.values()) {
    video.pause()
    video.onended = null
    video.removeAttribute("src")
    video.load()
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
    if (prevVideo) {
      prevVideo.pause()
      prevVideo.onended = null
      // 后台把切走的瞬时视频复位到首帧，避免下次点击时临时等 VP9 seek
      if (!prevVideo.loop && prevVideo.readyState >= 1 && prevVideo.currentTime > 0) {
        prevVideo.currentTime = 0
      }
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
}

/**
 * 当前应显示的帧下标；**null = 图集尚未就绪**，此时不画。
 */
function currentFrame(now: number): number | null {
  if (!sheet || !geo) return null
  const petState = currentState as PetState
  return frameStep(
    petState,
    now - stateStartedAt,
    // 瞬时态分类的唯一事实源（别在这里另立名单）
    PET_STATE_KIND[petState] === "transient",
  )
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
) {
  if (!sheet || !geo) return
  const dpr = window.devicePixelRatio || 1
  const { width, height } = target.canvas
  const dw = Math.max(1, layout.bodySize.width * dpr - inset * 2)
  const dh = Math.max(1, layout.bodySize.height * dpr - inset * 2)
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
function outlineInset(): number {
  return petOutlineColor(outlineStyle) === null
    ? 0
    : outlineWidth(window.devicePixelRatio || 1)
}

/**
 * 命中检测只认**精灵本体**，不含描边：描边那一圈不是宠物像素，不该被当成可拖拽区域。
 * 内缩量仍与主画布一致，保证判定坐标和看到的本体对得上。
 */
function drawHitFrame(frame: number, row: number) {
  drawSprite(hitCtx, frame, row, outlineInset())
}

/**
 * 上一帧实际画的 `state|row|frame`（null = 还没画过，必须先画一次）。
 * 精灵帧 110–320 ms 才换一张，按显示器刷新率整帧重画是纯浪费——
 * 空闲 CPU 会从接近基线涨到 3% 量级（见 docs/performance/）。
 */
let paintedKey: string | null = null

/**
 * 把当前帧画到主画布（含描边）；`frame` 为 null（图集未就绪 / 加载失败）时只清空。
 * 直接 return 会留下上一帧/上一行的残影，那比空白更像「卡住了」。
 *
 * 描边 = 当前帧剪影按 8 方向平移后取并集，最后盖上原帧。剪影用 `source-in` 给 art 层
 * 整层染色得到：保留源图的抗锯齿边缘，硬阈值会把细线啃掉。
 */
function drawCompositeWithOutline(inset: number) {
  const color = petOutlineColor(outlineStyle)
  ctx.clearRect(0, 0, canvas.width, canvas.height)
  if (color !== null) {
    silhouetteCtx.clearRect(0, 0, silhouetteCanvas.width, silhouetteCanvas.height)
    silhouetteCtx.drawImage(artCanvas, 0, 0)
    silhouetteCtx.globalCompositeOperation = "source-in"
    silhouetteCtx.fillStyle = color
    silhouetteCtx.fillRect(0, 0, silhouetteCanvas.width, silhouetteCanvas.height)
    silhouetteCtx.globalCompositeOperation = "source-over"
    for (const [dx, dy] of outlineOffsets(inset)) {
      ctx.drawImage(silhouetteCanvas, dx, dy)
    }
  }
  ctx.drawImage(artCanvas, 0, 0)
}

function stripLowAlpha(target: CanvasRenderingContext2D): Uint8ClampedArray {
  const image = target.getImageData(0, 0, target.canvas.width, target.canvas.height)
  clearLowAlpha(image.data)
  target.putImageData(image, 0, 0)
  return image.data
}

function paintWebmFrame(video: HTMLVideoElement) {
  if (video.readyState < 2) return
  syncBackingStore()
  const inset = outlineInset()
  if (crossfadePending) {
    crossfadePending = false
    crossfadeStartedAt = performance.now()
  }
  const t =
    crossfadeStartedAt === null
      ? 1
      : Math.min(1, Math.max(0, (performance.now() - crossfadeStartedAt) / WEBM_CROSSFADE_MS))
  drawAlignedWebmVideo(artCtx, video, inset)
  const pixels = stripLowAlpha(artCtx)
  if (measuredHeadRatio === null && video === headMeasureVideo && artCanvas.height > 0) {
    const topRow = detectHeadTopRow(pixels, artCanvas.width, artCanvas.height)
    if (topRow !== null) {
      measuredHeadRatio = (artCanvas.height - topRow) / artCanvas.height
      applyBubbleAnchor()
    }
  }
  if (t < 1) {
    // 先把新帧（含描边）画到 nextFrameCanvas，再用 lighter 按 (1-e, e) 线性混合：
    // 重叠区 alpha 恒为 1，不会让白色描边从半透明身体后面透出闪白，也不会给残影肢体叠白底。
    const eased = 1 - (1 - t) * (1 - t)
    drawCompositeWithOutline(inset)
    nextFrameCtx.clearRect(0, 0, nextFrameCanvas.width, nextFrameCanvas.height)
    nextFrameCtx.drawImage(canvas, 0, 0)
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    ctx.globalAlpha = 1 - eased
    ctx.drawImage(prevFrameCanvas, 0, 0)
    ctx.globalCompositeOperation = "lighter"
    ctx.globalAlpha = eased
    ctx.drawImage(nextFrameCanvas, 0, 0)
    ctx.globalCompositeOperation = "source-over"
    ctx.globalAlpha = 1
  } else {
    crossfadeStartedAt = null
    drawCompositeWithOutline(inset)
  }
  hasPaintedWebmFrame = true
  drawAlignedWebmVideo(hitCtx, video, inset)
  webmHitData = null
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

function loop(now: number) {
  // 跨显示器拖动时 DPR 会变，先对齐备份存储；尺寸变了就必须重画
  const resized = syncBackingStore()
  if (bodyMode === "petdex" && !dragging && sheet) {
    const frame = currentFrame(now)
    const key =
      frame === null
        ? "none"
        : `${currentState}|${rowOf(currentState)}|${frame}`
    if (resized || key !== paintedKey) paint(frame)
  } else if (bodyMode === "webm" && activeVideo && (resized || crossfadeStartedAt !== null)) {
    paintWebmFrame(activeVideo)
  }
  requestAnimationFrame(loop)
}
requestAnimationFrame(loop)

// ---------------------------------------------------------------- 身体来源（主进程下发）

async function setSource(source: string | PetBodyDescriptor) {
  const gen = ++sourceGeneration
  // 换身体/重建窗口时旧台词不再属于当前这只，先清掉
  setBubble(null)

  if (typeof source !== "string" && source.kind === "webm") {
    releaseActiveSheet()
    sheet = null
    geo = null
    clearWebmEngine()
    bodyMode = "webm"
    webmBody = source
    syncBackingStore()

    // 预加载所有核心态首变体；其余变体与 extras 在 total <= 16 时一并预加载，否则按需加载
    const coreUrls: string[] = []
    for (const s of WEBM_ALL_STATES) {
      const clips = source.states[s]
      if (clips?.[0]) coreUrls.push(clips[0].url)
    }
    const allUrls = [
      ...Object.values(source.states).flatMap((arr) => (arr ?? []).map((c) => c.url)),
      ...source.extras.map((c) => c.url),
    ]
    const preloadUrls = allUrls.length <= 16 ? allUrls : coreUrls
    for (const url of preloadUrls) {
      getOrCreateVideo(url)
    }

    const firstUrl = source.states.idle?.[0]?.url ?? preloadUrls[0]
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
    stateStartedAt = performance.now()
    console.log(
      `[pet] 图集就绪 ${url}（${loaded.geo.frameW}×${loaded.geo.frameH}，${loaded.geo.rows} 行）`,
    )
  } catch (e) {
    if (gen !== sourceGeneration) return
    releaseActiveSheet()
    // 留空：不画任何东西（不保留上一只的图，也不退回任何兜底形象）
    sheet = null
    geo = null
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
  // 设置页改完立即生效：不等下一次状态切换
  paint(currentFrame(performance.now()))
})
window.tomoPet?.onSetScale((scale) => {
  layout = petLayout(scale)
  applyLayout()
  syncBackingStore()
  paint(currentFrame(performance.now()))
  scheduleBubbleLayout()
  // 窗口重排后旧 client 坐标不再指向原来的屏幕像素，等下一次鼠标移动重新命中。
  lastMouse = null
  toolbar.hide()
  if (!pressed && !dragging) setInteractive(false)
})

/** 窗口内坐标 → 画布坐标（画布贴底，上方是气泡带；画布可能是 N× 备份存储） */
function alphaAt(clientX: number, clientY: number): number {
  const rect = canvas.getBoundingClientRect()
  const x = Math.floor(((clientX - rect.left) / rect.width) * canvas.width)
  const y = Math.floor(((clientY - rect.top) / rect.height) * canvas.height)
  if (x < 0 || y < 0 || x >= canvas.width || y >= canvas.height) return 0

  if (bodyMode === "webm") {
    if (!activeVideo || activeVideo.readyState < 2) return 0
    if (!webmHitData) {
      webmHitData = hitCtx.getImageData(0, 0, hitCanvas.width, hitCanvas.height)
    }
    const idx = (y * hitCanvas.width + x) * 4 + 3
    return webmHitData.data[idx] ?? 0
  }

  const frame = currentFrame(performance.now())
  if (!geo || frame === null) return 0 // 图集未就绪：没有本体可命中，一律按穿透处理
  drawHitFrame(frame, rowOf(currentState))
  return hitCtx.getImageData(x, y, 1, 1).data[3]
}

function setInteractive(next: boolean) {
  if (next === interactive) return
  interactive = next
  window.tomoPet?.setInteractive(next)
}

window.addEventListener("mousemove", (e) => {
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
    toolbar.updatePointer(overPet, lastMouse.x, lastMouse.y)
    setInteractive(
      overPanel || overPet || toolbar.hitTest(lastMouse.x, lastMouse.y)
    )
  })
})

document.documentElement.addEventListener("mouseleave", () => {
  lastMouse = null
  toolbar.leave()
  if (!pressed && !dragging) setInteractive(false)
})

// ---------------------------------------------------------------- 拖拽

let lastDragX = 0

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
  if (!dragging) {
    if (Math.hypot(e.screenX - pressX, e.screenY - pressY) < DRAG_THRESHOLD_PX) return
    // 越过阈值这一刻才真的开始拖。主进程按「当前光标 − 窗口位置」算偏移，
    // 所以紧接着那次 dragMove 会把窗口放回原处，不会跳一下
    dragging = true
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
      paint(currentFrame(performance.now()))
    }
  }
  window.tomoPet?.dragMove(e.screenX, e.screenY)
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
  // 松手后播什么不在这里猜：拖拽期间可能已有事件改了状态机的状态，本地拍一个 idle
  // 就是第二份事实源（且会闪一下）。主进程收到 dragEnd 会按状态机当时的真相下发。
  window.tomoPet?.dragEnd()
})

window.addEventListener("contextmenu", (e) => {
  e.preventDefault()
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
