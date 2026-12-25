/**
 * 宠物视觉层共享契约（主进程 PetWindow ↔ 宠物窗口渲染器共用）。
 * 格式依据：docs/contracts/PetDex宠物包格式.md；状态机语义：docs/contracts/事件状态映射契约.md
 */

import type { AbstractEvent } from "./events"

/**
 * PetDex 标准 9 状态行（spritesheet 行序固定，渲染器按此数组取行）。
 *
 * v2 图集（8×11）多出的 2 行是 Codex/ChatGPT 侧的 16 个朝向帧（22.5° 一档，`000` 指正上方），
 * 不归消费端使用。tomo 不驱动朝向，只取前 9 行；将来做鼠标跟随须按朝向语义读那两行，
 * 不能往里面写别的东西。
 */
export const PET_STATE_ROWS = [
  "idle",
  "running-right",
  "running-left",
  "waving",
  "jumping",
  "failed",
  "waiting",
  "running",
  "review",
] as const

export type PetState = (typeof PET_STATE_ROWS)[number]

/** 各状态展示名（PetDex 官方标签的中文对应）。`Record<PetState, …>` 收窄：漏配即编译报错 */
export const PET_STATE_LABEL: Record<PetState, string> = {
  idle: "待机",
  "running-right": "向右跑",
  "running-left": "向左跑",
  waving: "打招呼",
  jumping: "跳跃",
  failed: "失败",
  waiting: "等待",
  running: "工作中",
  review: "检查中",
}

// ---------------------------------------------------------------- WebM 宠物包契约（tomo-webm）

/** WebM 身体格式标识与版本（契约：docs/contracts/WebM宠物包格式.md） */
export const WEBM_BODY_FORMAT = "tomo-webm"
export const WEBM_BODY_VERSION = 1
export const WEBM_COVER_NAMES = ["cover.webp", "cover.png"] as const
export const WEBM_MAX_VARIANTS_PER_STATE = 8
export const WEBM_MAX_EXTRAS = 16

/** `7 + 1` 必选状态：7 个核心态 + 1 个统一拖拽态（`success` 承接事件正向反馈，`poke` 承接点击/空闲互动） */
export const WEBM_CORE_STATES = [
  "idle",
  "running",
  "poke",
  "success",
  "waving",
  "waiting",
  "failed",
  "dragging",
] as const
export type WebmCoreState = (typeof WEBM_CORE_STATES)[number]

/** WebM 身体支持的所有状态键（含可选的 `review`） */
export const WEBM_ALL_STATES = [...WEBM_CORE_STATES, "review"] as const
export type WebmState = (typeof WEBM_ALL_STATES)[number]

export const WEBM_STATE_LABEL: Record<WebmState, string> = {
  idle: "待机",
  running: "工作中",
  poke: "戳一戳",
  success: "成功",
  waving: "打招呼",
  waiting: "等待",
  failed: "失败",
  dragging: "拖拽中",
  review: "检查中",
}

/** WebM 瞬时态成因：事件源与点击/空闲源在 `jumping` 上分叉，落到不同动作键 */
export type WebmStateOrigin = "event" | "interaction" | "idle"

/** 语义态（PetState）→ WebM 包内状态键：事件源 `jumping` → `success`，点击/空闲源 `jumping` → `poke`，方向态 → `dragging` */
export function webmStateKeyFor(
  target: PetState | WebmState,
  origin: WebmStateOrigin = "event",
): WebmState {
  if (target === "jumping") return origin === "event" ? "success" : "poke"
  if (target === "running-left" || target === "running-right") return "dragging"
  return target
}

/** WebM 状态键 → 语义态（用于复用事件驱动说明；`poke`/`dragging` 无事件语义态） */
export function webmSemanticPetState(state: WebmState): PetState | null {
  if (state === "dragging" || state === "poke") return null
  return state === "success" ? "jumping" : (state as PetState)
}

export type PetBodyKind = "petdex" | "webm"

export interface WebmClipDescriptor {
  url: string
  durationMs: number
  width?: number
  height?: number
}

/**
 * 角色身体统一描述符（主进程 ↔ 渲染进程 / 宠物窗口共用）。
 * PetDex 保留 `sheetUrl`；WebM 提供静态 `coverUrl`、各态变体清单、`extras` 与视频元信息。
 */
export type PetBodyDescriptor =
  | {
      kind: "petdex"
      sheetUrl: string
      /** 原始图集像素宽高（由主进程读取文件头得出，供详情页规格栏展示，避免限宽解码失真） */
      meta?: {
        width: number
        height: number
      }
    }
  | {
      kind: "webm"
      coverUrl: string
      states: Partial<Record<WebmState, WebmClipDescriptor[]>>
      extras: WebmClipDescriptor[]
      meta: {
        width: number
        height: number
        codec: string
      }
    }

export interface WebmPetJson {
  format: typeof WEBM_BODY_FORMAT
  version: typeof WEBM_BODY_VERSION
  name?: string
  cover: string
  states: Partial<Record<WebmState, string | string[]>>
  extras?: string[]
}

export interface ParsedWebmPetJson {
  format: typeof WEBM_BODY_FORMAT
  version: typeof WEBM_BODY_VERSION
  name?: string
  cover: string
  states: Partial<Record<WebmState, string[]>>
  extras: string[]
}

/** 校验包内相对路径：禁止空串、绝对路径、盘符、反斜杠、`..` 穿越与控制字符 */
export function isSafeRelPath(rel: unknown): rel is string {
  if (typeof rel !== "string" || rel.length === 0) return false
  if (rel.includes("\0") || rel.includes("\\") || rel.startsWith("/") || /^[a-zA-Z]:/.test(rel)) {
    return false
  }
  const parts = rel.split("/")
  return parts.every((seg) => seg.length > 0 && seg !== "." && seg !== "..")
}

function isWebmRelPath(rel: unknown): rel is string {
  return isSafeRelPath(rel) && rel.toLowerCase().endsWith(".webm")
}

function isCoverRelPath(rel: unknown): rel is string {
  if (!isSafeRelPath(rel)) return false
  const lower = rel.toLowerCase()
  return lower.endsWith(".webp") || lower.endsWith(".png")
}

/** 判别原始 `pet.json` 对象是否声明为 `tomo-webm` 格式 */
export function isWebmPetJsonObject(raw: unknown): raw is Record<string, unknown> {
  return (
    typeof raw === "object" &&
    raw !== null &&
    !Array.isArray(raw) &&
    (raw as Record<string, unknown>).format === WEBM_BODY_FORMAT
  )
}

/**
 * 解析并校验 `tomo-webm` 格式的 `pet.json`（规范化为数组形式，去重并校验路径安全与上限）。
 */
export function parseWebmPetJson(raw: unknown): ParsedWebmPetJson {
  if (!isWebmPetJsonObject(raw)) {
    throw new Error(`pet.json 缺少 "format": "${WEBM_BODY_FORMAT}"`)
  }
  if (raw.version !== WEBM_BODY_VERSION) {
    throw new Error(`pet.json version 不支持（要求 ${WEBM_BODY_VERSION}）`)
  }
  if (!isCoverRelPath(raw.cover)) {
    throw new Error("pet.json cover 必须是安全的 .webp 或 .png 相对路径")
  }
  let name: string | undefined
  if (raw.name !== undefined) {
    if (typeof raw.name !== "string" || raw.name.trim().length === 0) {
      throw new Error("pet.json name 若提供则必须是非空字符串")
    }
    name = raw.name.trim()
  }
  if (typeof raw.states !== "object" || raw.states === null || Array.isArray(raw.states)) {
    throw new Error("pet.json states 必须是对象")
  }

  const states: Partial<Record<WebmState, string[]>> = {}
  const allowedStates = new Set<string>(WEBM_ALL_STATES)
  for (const [key, val] of Object.entries(raw.states as Record<string, unknown>)) {
    if (!allowedStates.has(key)) {
      throw new Error(`pet.json states 包含未知状态：${key}`)
    }
    const list = typeof val === "string" ? [val] : Array.isArray(val) ? val : null
    if (!list || list.length === 0) {
      throw new Error(`pet.json states.${key} 必须是非空路径或路径数组`)
    }
    const deduped: string[] = []
    const seen = new Set<string>()
    for (const item of list) {
      if (!isWebmRelPath(item)) {
        throw new Error(`pet.json states.${key} 包含非法 .webm 路径：${String(item)}`)
      }
      if (!seen.has(item)) {
        seen.add(item)
        deduped.push(item)
      }
    }
    if (deduped.length > WEBM_MAX_VARIANTS_PER_STATE) {
      throw new Error(`pet.json states.${key} 变体数量超过上限（${WEBM_MAX_VARIANTS_PER_STATE}）`)
    }
    states[key as WebmState] = deduped
  }

  const extras: string[] = []
  if (raw.extras !== undefined) {
    if (!Array.isArray(raw.extras)) {
      throw new Error("pet.json extras 必须是字符串数组")
    }
    const seen = new Set<string>()
    for (const item of raw.extras) {
      if (!isWebmRelPath(item)) {
        throw new Error(`pet.json extras 包含非法 .webm 路径：${String(item)}`)
      }
      if (!seen.has(item)) {
        seen.add(item)
        extras.push(item)
      }
    }
    if (extras.length > WEBM_MAX_EXTRAS) {
      throw new Error(`pet.json extras 数量超过上限（${WEBM_MAX_EXTRAS}）`)
    }
  }

  return {
    format: WEBM_BODY_FORMAT,
    version: WEBM_BODY_VERSION,
    ...(name ? { name } : {}),
    cover: raw.cover,
    states,
    extras,
  }
}

/** 返回缺失的 `7 + 1` 必选状态列表 */
export function missingWebmCoreStates(
  states: Partial<Record<WebmState, readonly unknown[]>>,
): WebmCoreState[] {
  return WEBM_CORE_STATES.filter((s) => {
    const arr = states[s]
    return !arr || arr.length === 0
  })
}

const WEBM_FALLBACK_CHAIN: Record<WebmState, readonly WebmState[]> = {
  idle: ["idle"],
  running: ["running", "idle"],
  waiting: ["waiting", "idle"],
  review: ["review", "running", "idle"],
  dragging: ["dragging", "running", "idle"],
  success: ["success"],
  poke: ["poke", "waving"],
  waving: ["waving", "poke"],
  failed: ["failed"],
}

/**
 * WebM 缺失状态回退解析（契约：docs/contracts/WebM宠物包格式.md §4.2）。
 * PetDex 专属的 `running-left`/`running-right` 映射为 `dragging`；`jumping` 按成因映射
 * （事件源 → `success`，点击/空闲源 → `poke`）；缺 `success` 时不借用其他动作。
 */
export function resolveWebmState(
  target: PetState | WebmState,
  available: Partial<Record<WebmState, readonly unknown[]>>,
  origin: WebmStateOrigin = "event",
): WebmState | null {
  const normalized = webmStateKeyFor(target, origin)
  for (const candidate of WEBM_FALLBACK_CHAIN[normalized]) {
    const list = available[candidate]
    if (list && list.length > 0) return candidate
  }
  return null
}

/** 图集网格宽度（8）——**不是每行的帧数**（行内不填满是常态）；帧数见 `PET_STATE_FRAME_MS` */
export const PET_SHEET_COLUMNS = 8

/** 预览条列数（8）：服务端裁下的整图第一行（idle 行），格子数同图集网格宽度 */
export const PREVIEW_COLUMNS = 8

// ---------------------------------------------------------------- 身体段（PetDex 两文件）

/** 身体段两文件：角色目录根级与包内同名同位置（PetDex 钉死），扫目录即事实，不进 DB */
export const PET_BODY_JSON = "pet.json"
export const PET_SPRITESHEET_NAMES = ["spritesheet.webp", "spritesheet.png"] as const

/** 注：`assets/pets/default/` 是离线资产，代码不引用（内置默认宠物机制已删除），供美术取用 */

/** 标准帧宽高比 192:208（PetDex 规格），用于从整图尺寸推导行数 */
const FRAME_ASPECT = 208 / 192

export interface SheetGeometry {
  /** 单帧宽（px，图集坐标系） */
  frameW: number
  /** 单帧高（px） */
  frameH: number
  /** 图集总行数（v1=9，v2=11；预览条恒为 1） */
  rows: number
}

/**
 * 帧宽 = 图宽/列数、帧高 = 帧宽 × 208/192。**两者都必须是整数**：放宽会放进 256×312 这类
 * 「帧高 34.67」的尺寸，drawImage 的源矩形成了分数，像素画会采样到相邻行的边缘。
 * 整图与预览条共用这一条判据。
 */
function frameOf(width: number, columns: number) {
  const frameW = width / columns
  const frameH = frameW * FRAME_ASPECT
  if (!Number.isInteger(frameW) || !Number.isInteger(frameH)) return null
  return { frameW, frameH }
}

/**
 * 从整图尺寸推导帧几何。`columns` 是网格宽度，`minRows` 是行数下限。
 * 推导失败（尺寸不成比例 / 行数不足）返回 null，由调用方报错——不做静默兜底。
 */
function deriveGeometry(
  width: number,
  height: number,
  columns: number,
  minRows: number,
): SheetGeometry | null {
  const frame = frameOf(width, columns)
  if (!frame) return null
  const rows = height / frame.frameH
  if (!Number.isInteger(rows) || rows < minRows) return null
  return { ...frame, rows }
}

/**
 * 整图集的帧几何（宠物窗口、角色卡片、详情页大预览都用它）：
 * 规格 8 列，整图是 1536×1872 / 1536×2288 的整数缩放（1x–Nx 均可；
 * 例如 N=5 → 7680×9360、单帧 960×1040）。帧尺寸由整图尺寸唯一推导，不写死。
 */
export function deriveSheetGeometry(
  width: number,
  height: number,
): SheetGeometry | null {
  return deriveGeometry(width, height, PET_SHEET_COLUMNS, PET_STATE_ROWS.length)
}

/**
 * 预览条（市场列表 `coverUrl`）的帧几何：要求帧高恰好等于整条高度，即只有一行。
 * 与整图分开推导（整图要求行数 ≥ 9），但**调用方仍须显式声明形状**——`coverUrl` 与图集 URL
 * 在类型上都是 string，混用编译器发现不了。
 */
export function derivePreviewGeometry(
  width: number,
  height: number,
): SheetGeometry | null {
  const frame = frameOf(width, PREVIEW_COLUMNS)
  if (!frame || frame.frameH !== height) return null
  return { ...frame, rows: 1 }
}

/** 图集不合规时给用户看的话（宠物窗口与管理界面共用同一句，避免两处提示漂移） */
export function sheetGeometryError(width: number, height: number): string {
  return (
    `宠物图集尺寸不合规：${width}×${height}。` +
    `要求 8 列、单帧 192×208 或其整数倍（如 1536×1872、1536×2288、768×936、7680×9360）`
  )
}

/** 预览条不合规时的话（与整图分开：错的地方不一样，提示也得不一样） */
export function previewGeometryError(width: number, height: number): string {
  return (
    `宠物预览图尺寸不合规：${width}×${height}。` +
    `要求 8 格一行、单帧 192×208 或其整数倍、条高恰为一帧（如 1536×208、768×104）`
  )
}

// ---------------------------------------------------------------- 帧数与节拍（PetDex 规范表）

/** `count` 帧，前 `count-1` 帧各 `dur` ms，末帧 `last` ms。与官方 `sprite.zig` 的 `uniform` 同构造 */
function uniform(count: number, dur: number, last: number): number[] {
  return [...Array<number>(count - 1).fill(dur), last]
}

/**
 * 各状态行的逐帧时长（ms），下标即帧序号——**帧数就是数组长度**，不另立计数表。
 * 这是 PetDex 规范表（非从图集量出）：官方 `sprite.zig` 的 `uniform` 与 PawPause 的
 * `PETDEX_STATES.frames` 逐行一致，三家实现都是查表、不扫像素。
 *
 * `idle` 不是均匀节拍：呼吸之间夹着不规则的眨眼；其余行末帧更长（动作收尾的停顿）。
 */
export const PET_STATE_FRAME_MS: Record<PetState, readonly number[]> = {
  idle: [280, 110, 110, 140, 140, 320],
  "running-right": uniform(8, 120, 220),
  "running-left": uniform(8, 120, 220),
  waving: uniform(4, 140, 280),
  jumping: uniform(5, 140, 280),
  failed: uniform(8, 140, 240),
  waiting: uniform(6, 150, 260),
  running: uniform(6, 120, 220),
  review: uniform(6, 150, 280),
}

/** 预计算的各状态一轮总时长（ms），避免调度热路径反复 `.reduce()` */
export const PET_STATE_DURATION_MS: Record<PetState, number> = Object.fromEntries(
  Object.entries(PET_STATE_FRAME_MS).map(([state, frames]) => [
    state,
    frames.reduce((sum, ms) => sum + ms, 0),
  ]),
) as Record<PetState, number>

/**
 * 该状态一轮播完的总时长（ms）。**瞬时态的归位时刻由它决定**：主进程按这个数定闹钟、
 * 到点自己归位，不等渲染进程回报——渲染进程随时会被抢占，一停就把状态机永久卡住。
 */
export function stateDurationMs(state: PetState): number {
  return PET_STATE_DURATION_MS[state]
}

/**
 * 帧调度：给定已播放时长与该行的逐帧时长表，返回此刻应显示的帧下标（循环播放）。
 * 纯函数便于单测；空表或总时长非正视为非法参数抛错（调用方保证表来自 `PET_STATE_FRAME_MS`）。
 */
export function frameAtMs(elapsedMs: number, frameMs: readonly number[]): number {
  const total = frameMs.reduce((sum, ms) => sum + ms, 0)
  if (frameMs.length === 0 || total <= 0) {
    throw new Error(`frameAtMs: 非法逐帧时长表 [${frameMs.join(",")}]`)
  }
  let remaining = elapsedMs % total
  // 末帧不必判：前 n-1 帧都没命中时它必然命中（remaining 初值恒 < total）
  for (let i = 0; i < frameMs.length - 1; i++) {
    if (remaining < frameMs[i]) return i
    remaining -= frameMs[i]
  }
  return frameMs.length - 1
}

// ---------------------------------------------------------------- 帧步进（含瞬时态语义）

/**
 * 帧调度（纯函数）：循环态按节拍循环；瞬时态播完**一整轮**停在末帧——主进程的闹钟到点会
 * 下发归位，停住是为了不吞掉加长的末帧；回卷则会让画面闪一下。
 *
 * `transient` 由调用方从 `PET_STATE_KIND` 取：分类的唯一事实源在 `pet-action.ts`，
 * 本文件是它的下层（不能反向 import），故收布尔量而**不另立一份名单**。
 */
export function frameStep(
  state: PetState,
  elapsedMs: number,
  transient: boolean,
): number {
  return nextFrameStep(state, elapsedMs, transient).frame
}

/**
 * 返回当前应显示的帧下标，以及距下一帧切换的剩余毫秒数（`delayMs === null` 表示
 * 瞬时态已停在末帧，无需再排定时器）。供渲染器用 `setTimeout` 按需唤醒，替代空转 rAF。
 */
export function nextFrameStep(
  state: PetState,
  elapsedMs: number,
  transient: boolean,
): { frame: number; delayMs: number | null } {
  const frameMs = PET_STATE_FRAME_MS[state]
  const total = PET_STATE_DURATION_MS[state]
  if (transient && elapsedMs >= total) {
    return { frame: frameMs.length - 1, delayMs: null }
  }
  const safeElapsed = Math.max(0, elapsedMs)
  let remaining = safeElapsed % total
  for (let i = 0; i < frameMs.length - 1; i++) {
    if (remaining < frameMs[i]) {
      return { frame: i, delayMs: Math.max(1, Math.ceil(frameMs[i] - remaining)) }
    }
    remaining -= frameMs[i]
  }
  const last = frameMs[frameMs.length - 1]
  return { frame: frameMs.length - 1, delayMs: Math.max(1, Math.ceil(last - remaining)) }
}

/**
 * 气泡语气：决定气泡的形状与配色（漫画对白层的三个变体 + 生成中）。
 * 是视觉契约，不是事件分类——映射见下方 `PET_BUBBLE_TONE`。
 */
export type PetBubbleTone = "normal" | "error" | "ask" | "pending"

/**
 * 统计用：用户与宠物的直接交互。
 * `bubble` = 一句台词真正上屏（生成中的「…」占位与清空不算）。
 */
export type PetInteractionKind = "click" | "drag" | "double-click" | "bubble"

/** 抽象事件 → 气泡语气。键以 `AbstractEvent` 收窄：加事件漏配 → 编译报错 */
export const PET_BUBBLE_TONE: Record<AbstractEvent, PetBubbleTone> = {
  "session-start": "normal",
  "session-end": "normal",
  "prompt-submit": "normal",
  "post-tool-use": "normal",
  "post-tool-use-failure": "error",
  "permission-request": "ask",
  "turn-complete": "normal",
  "turn-failure": "error",
  "subagent-start": "normal",
  "subagent-stop": "normal",
  "pre-compact": "normal",
  "post-compact": "normal",
  "file-edited": "normal",
  "task-created": "normal",
  "task-completed": "normal",
  "session-error": "error",
}

/** 未知事件按普通气泡展示（hook 传来的名字不保证在目录表里） */
export function petBubbleTone(event: string): PetBubbleTone {
  return PET_BUBBLE_TONE[event as AbstractEvent] ?? "normal"
}

/**
 * 主进程 → 宠物窗口的台词气泡指令。
 * `sticky` = 不启动自动淡出：事件通知生成期间显示「…」，成功后由语音台词替换。
 * `tone` 缺省为 normal——只有清空气泡（text=null）时才省略。
 */
export interface PetBubbleCommand {
  text: string | null
  tone?: PetBubbleTone
  sticky?: boolean
}

// ---------------------------------------------------------------- 气泡外观（用户可配置）

/**
 * 气泡视觉预设。**顺序即设置页卡片顺序**；`comic` 是 1.0 起的原有样式，作为默认值。
 * 原型里的「成就通知」因信息分层依赖事件名、与 50 字单句契约不合，未入选。
 */
export const PET_BUBBLE_STYLES = [
  "comic",
  "novel",
  "note",
  "variety",
  "soft",
] as const
export type PetBubbleStyle = (typeof PET_BUBBLE_STYLES)[number]

export const PET_BUBBLE_STYLE_LABEL: Record<PetBubbleStyle, string> = {
  comic: "漫画对白",
  novel: "视觉小说",
  note: "手写便签",
  variety: "综艺花字",
  soft: "柔和气泡",
}

/** 设置页卡片上的一句话说明；宠物窗口不读它，避免同一句提示两处维护 */
export const PET_BUBBLE_STYLE_HINT: Record<PetBubbleStyle, string> = {
  comic: "手绘描边随语气变形，最贴合桌宠",
  novel: "对话框 + 角色名牌，左对齐最耐读",
  note: "胶带贴纸便签，随语气换纸色",
  variety: "无框白描边花字，轻也最吵",
  soft: "白底软阴影小尾巴，最百搭",
}

export const DEFAULT_PET_BUBBLE_STYLE: PetBubbleStyle = "comic"

export function isPetBubbleStyle(value: unknown): value is PetBubbleStyle {
  return PET_BUBBLE_STYLES.some((style) => style === value)
}

/**
 * 可选字体。前两个是随包分发的开源字体（站酷快乐体、霞鹜文楷），其余是系统字体：
 * 系统字体不占安装包，但换机器/换系统可能没有，字体栈里都带了后备。
 */
export const PET_BUBBLE_FONTS = [
  "kuaile",
  "wenkai",
  "yahei",
  "youyuan",
  "kaiti",
  "dengxian",
] as const
export type PetBubbleFont = (typeof PET_BUBBLE_FONTS)[number]

export const PET_BUBBLE_FONT_LABEL: Record<PetBubbleFont, string> = {
  kuaile: "站酷快乐体",
  wenkai: "霞鹜文楷",
  yahei: "微软雅黑",
  youyuan: "幼圆",
  kaiti: "楷体",
  dengxian: "等线",
}

/**
 * 首字体名。`document.fonts.load()` 只接受单个 family，不能直接喂整条 CSS 栈；
 * 与 `PET_BUBBLE_FONT_CSS` 的第一项必须一致（单测校验）。
 */
export const PET_BUBBLE_FONT_FACE: Record<PetBubbleFont, string> = {
  kuaile: '"ZCOOL KuaiLe"',
  wenkai: '"LXGW WenKai Screen R"',
  yahei: '"Microsoft YaHei"',
  youyuan: '"YouYuan"',
  kaiti: '"KaiTi"',
  dengxian: '"DengXian"',
}

/** CSS 字体栈。渲染器只负责把它写进 CSS 变量，不在别处再拼字体名 */
export const PET_BUBBLE_FONT_CSS: Record<PetBubbleFont, string> = {
  kuaile: '"ZCOOL KuaiLe", "YouYuan", "Microsoft YaHei", sans-serif',
  wenkai: '"LXGW WenKai Screen R", "KaiTi", "Microsoft YaHei", serif',
  yahei: '"Microsoft YaHei", "PingFang SC", sans-serif',
  youyuan: '"YouYuan", "Microsoft YaHei", sans-serif',
  kaiti: '"KaiTi", "STKaiti", "Microsoft YaHei", serif',
  dengxian: '"DengXian", "Microsoft YaHei", sans-serif',
}

/** 字重跟随字体本身：雅黑/等线偏细，加粗一档；其余原生就够重 */
export const PET_BUBBLE_FONT_WEIGHT: Record<PetBubbleFont, number> = {
  kuaile: 400,
  wenkai: 400,
  yahei: 700,
  youyuan: 400,
  kaiti: 400,
  dengxian: 700,
}

export const DEFAULT_PET_BUBBLE_FONT: PetBubbleFont = "kuaile"

export function isPetBubbleFont(value: unknown): value is PetBubbleFont {
  return PET_BUBBLE_FONTS.some((font) => font === value)
}

/**
 * 字号上限 24px：再大时 176px 宽的气泡一行只放得下五六个字，长句会被自动缩到下限，
 * 用户调了也看不出变化。设置值只是上限，渲染器对放不下的长句自动缩小。
 */
export const PET_BUBBLE_FONT_SIZE_MIN = 10
export const PET_BUBBLE_FONT_SIZE_MAX = 24
export const DEFAULT_PET_BUBBLE_FONT_SIZE = 14

export function isPetBubbleFontSize(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= PET_BUBBLE_FONT_SIZE_MIN &&
    value <= PET_BUBBLE_FONT_SIZE_MAX
  )
}

/** 持久化的气泡偏好（全局共用） */
export interface PetBubbleSettings {
  style: PetBubbleStyle
  font: PetBubbleFont
  fontSize: number
}

/** 主进程 → 宠物窗口的完整外观：偏好 + 当前角色名（视觉小说样式的名牌） */
export interface PetBubbleAppearance extends PetBubbleSettings {
  speaker: string | null
}

// ---------------------------------------------------------------- 本体描边（用户可配置）

/**
 * 本体描边样式（全局共用）。宽度固定 1 CSS px（实现在 `src/pet/outline.ts`），
 * 用户只选颜色：白描边在深色壁纸上把轮廓拉出来，黑描边在浅色壁纸上更自然，
 * `none` = 保持原画（不内缩、不画描边）。
 */
export const PET_OUTLINE_STYLES = ["none", "white", "black"] as const
export type PetOutlineStyle = (typeof PET_OUTLINE_STYLES)[number]

export const PET_OUTLINE_STYLE_LABEL: Record<PetOutlineStyle, string> = {
  none: "无",
  white: "白色",
  black: "黑色",
}

export const DEFAULT_PET_OUTLINE_STYLE: PetOutlineStyle = "white"

export function isPetOutlineStyle(value: unknown): value is PetOutlineStyle {
  return PET_OUTLINE_STYLES.some((style) => style === value)
}

/**
 * 宠物本体在 100% 时的尺寸（CSS px，= 标准帧 192×208 的 1x 显示）。
 * **不是图集单帧尺寸**：图集可以是 N×（见 `deriveSheetGeometry`），
 * 渲染尺寸由 petLayout 计算；画布备份存储还要乘 DPR。
 */
export const PET_BODY_SIZE = { width: 192, height: 208 } as const

export const DEFAULT_PET_SCALE = 100
export const PET_SCALE_MIN = 50
export const PET_SCALE_MAX = 150
export const PET_SCALE_STEP = 5

export function isPetScale(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= PET_SCALE_MIN &&
    value <= PET_SCALE_MAX &&
    (value - PET_SCALE_MIN) % PET_SCALE_STEP === 0
  )
}

/**
 * 本体上方的气泡带高度（CSS px）：留足失败气泡（爆炸框 + 最多 50 字）的高度，
 * 外加形状外扩与气泡底边距。透明区域不参与命中检测。
 */
export const PET_BUBBLE_BAND_HEIGHT = 128

/**
 * 悬停操作栏位置。**没有「顶部」**：那里正是头顶台词气泡带，悬停时展开会盖住气泡，
 * 只剩底部与左右两侧。
 */
export const PET_TOOLBAR_POSITIONS = ["bottom", "left", "right"] as const
export type PetToolbarPosition = (typeof PET_TOOLBAR_POSITIONS)[number]
export const DEFAULT_PET_TOOLBAR_POSITION: PetToolbarPosition = "bottom"

/**
 * 本体下方给操作栏留出的高度（CSS px）= 操作栏 40 + 与本体 6 的间距。
 * 窗口固定预留这条带：本体照旧可以贴住工作区底边，这条带则越出工作区、压在任务栏上
 * （平时透明且点击穿透，悬停时才出现）。
 */
export const PET_TOOLBAR_LANE_HEIGHT = 46

export function isPetToolbarPosition(
  value: unknown
): value is PetToolbarPosition {
  return PET_TOOLBAR_POSITIONS.some((position) => position === value)
}

export const PET_TOOLBAR_ACTIONS = [
  "chat",
  "toggle-sound",
  "hide-pet",
  "close-pet",
] as const
export type PetToolbarAction = (typeof PET_TOOLBAR_ACTIONS)[number]

export function isPetToolbarAction(value: unknown): value is PetToolbarAction {
  return PET_TOOLBAR_ACTIONS.some((action) => action === value)
}

export interface PetToolbarSettings {
  position: PetToolbarPosition
  muted: boolean
}

/** WebM `1:1` 站姿基准框边长（CSS px，与 PetDex 高度 `208px` 齐平） */
export const WEBM_BODY_BASE_SIZE = 208

const PET_WINDOW_SIDE_PADDING = 56
export const PET_BUBBLE_WIDTH = PET_BODY_SIZE.width - 16

/**
 * 窗口统一覆盖 WebM 最大多画幅舞台（3:4 向上溢出 + 4:3 左右对称溢出），
 * 避免切换角色/身体或动作时窗口跳变。PetDex 仍在逻辑 `bodySize` 居中绘制。
 * 几何公式见 docs/contracts/WebM宠物包格式.md §3。
 */
export function petLayout(scale = DEFAULT_PET_SCALE) {
  if (!isPetScale(scale)) throw new Error("非法的宠物大小")
  const bodySize = {
    width: Math.round(PET_BODY_SIZE.width * scale / 100),
    height: Math.round(PET_BODY_SIZE.height * scale / 100),
  }
  const baseSize = Math.round(WEBM_BODY_BASE_SIZE * scale / 100)
  const tallOverflow = Math.ceil(baseSize / 3)
  const wideOverflow = Math.ceil(baseSize / 6)
  const stageSize = {
    width: baseSize + wideOverflow * 2,
    height: baseSize + tallOverflow,
  }
  const topBand = Math.max(PET_BUBBLE_BAND_HEIGHT, tallOverflow)
  const contentWidth = Math.max(PET_BODY_SIZE.width, bodySize.width)
  const windowWidth = Math.max(contentWidth + PET_WINDOW_SIDE_PADDING * 2, stageSize.width)
  const windowHeight = bodySize.height + topBand + PET_TOOLBAR_LANE_HEIGHT
  return {
    bodySize,
    bodyOffset: {
      x: Math.round((windowWidth - bodySize.width) / 2),
      y: topBand,
    },
    stageSize,
    stageOffset: {
      x: Math.round((windowWidth - stageSize.width) / 2),
      y: topBand + bodySize.height - stageSize.height,
    },
    windowSize: {
      width: windowWidth,
      height: windowHeight,
    },
  }
}

/** 保持脚底中点；中点先取整，避免反复缩放时累计半像素位移。 */
export function resizedPetBodyPosition(
  body: { x: number; y: number },
  previousScale: number,
  nextScale: number,
) {
  const previous = petLayout(previousScale).bodySize
  const next = petLayout(nextScale).bodySize
  return {
    x: body.x + Math.floor(previous.width / 2) - Math.floor(next.width / 2),
    y: body.y + previous.height - next.height,
  }
}

/** 缩小到低于气泡宽度时，贴边需要为气泡保留水平余量。 */
function bodyEdgeInset(bodyWidth: number): number {
  return Math.max(0, Math.round((Math.max(PET_BODY_SIZE.width, bodyWidth) - bodyWidth) / 2))
}

export function petToolbarPosition(
  bodyX: number,
  workArea: { x: number; width: number },
  preferred: PetToolbarPosition,
  scale = DEFAULT_PET_SCALE,
): PetToolbarPosition {
  const { bodySize } = petLayout(scale)
  const inset = bodyEdgeInset(bodySize.width)
  if (preferred === "left" && bodyX <= workArea.x + inset) return "right"
  if (
    preferred === "right" &&
    bodyX + bodySize.width + inset >= workArea.x + workArea.width
  ) return "left"
  return preferred
}

/**
 * 本体左上角 → 窗口左上角。
 *
 * 纵向下限按「本体 + 顶透明带」算，不是整窗：本体底边可以贴住工作区底边（站在任务栏上），
 * 底部操作栏带允许越出工作区、压在任务栏上——它平时是透明的（点击穿透），只在悬停时出现。
 * 整窗纵向仍不得越出显示器，否则底部操作栏会被屏幕边缘裁掉；横向保留本体与气泡所需宽度，
 * 贴边时外侧透明溢出带可以越界，侧栏由 petToolbarPosition 根据用户设置避让。
 */
export function petWindowPosition(
  body: { x: number; y: number },
  workArea: { x: number; y: number; width: number; height: number },
  displayBounds: { x: number; y: number; width: number; height: number },
  scale = DEFAULT_PET_SCALE,
): { x: number; y: number } {
  const { bodySize, bodyOffset, windowSize } = petLayout(scale)
  const sideOverflow = bodyOffset.x - bodyEdgeInset(bodySize.width)
  const maxY = Math.min(
    workArea.y + workArea.height - (bodySize.height + bodyOffset.y),
    displayBounds.y + displayBounds.height - windowSize.height
  )
  return {
    x: Math.round(
      Math.max(
        workArea.x - sideOverflow,
        Math.min(
          body.x - bodyOffset.x,
          workArea.x + workArea.width - windowSize.width + sideOverflow
        )
      )
    ),
    y: Math.round(
      Math.max(workArea.y, Math.min(body.y - bodyOffset.y, maxY))
    ),
  }
}
