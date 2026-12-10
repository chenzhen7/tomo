import {
  PET_SHEET_COLUMNS,
  derivePreviewGeometry,
  deriveSheetGeometry,
  previewGeometryError,
  sheetGeometryError,
  type SheetGeometry,
} from "@/shared/pet"

/**
 * 解码好的图集：源图 + 源图像素尺寸 + 帧几何（每行几帧是规范表的事，见 `PET_STATE_FRAME_MS`）。
 * 限宽解码（见 `LoadPetSheetOptions.decodeWidth`）给的是 `ImageBitmap`，尺寸也是缩放后的。
 */
export interface LoadedSheet {
  image: HTMLImageElement | ImageBitmap
  /** 源图像素尺寸。别读 `image.naturalWidth`——`ImageBitmap` 没有这个属性 */
  width: number
  height: number
  geo: SheetGeometry
}

/**
 * 图集的两种形状：
 * - `sheet`：完整图集（8 列）——宠物窗口、角色卡片、详情页大预览
 * - `preview`：服务端从整图裁下的**第一行（idle 行）**预览条（8 格一行）——市场列表
 *
 * 必须由调用方声明，不能靠猜：`coverUrl` 与图集 `spritesheetUrl` 在类型上都是 string，
 * 两条推导规则各自把对方的输入挡在门外（见 `derivePreviewGeometry` 的说明），
 * 但混用编译器发现不了，只会在运行时炸。
 */
export type SheetKind = "sheet" | "preview"

/**
 * 图集解码缓存：同一 URL 只加载/解码一次。
 * 同一只宠物在一屏里会出现多次（角色卡片 + 详情页宠物栏），没有缓存就是重复解码。
 */
const cache = new Map<string, Promise<LoadedSheet>>()

/**
 * 缓存键：形状、像素访问模式与解码宽度**都得进键**，三者都会改变解出来的东西。
 * - `kind`：同一条 URL 按两种形状解出来的几何不同，混在一个桶里会互相污染
 * - `pixelAccess`：要求与不要求 CORS 拿到的是同一张图，但只有前者不污染画布——
 *   混在一个桶里，先加载的那一次就决定了后面还能不能读像素
 * - `decodeWidth`：限宽解码后帧尺寸也变小了，与整图解出来的几何不是一份东西
 */
export function sheetCacheKey(
  url: string,
  kind: SheetKind,
  pixelAccess: boolean,
  decodeWidth?: number,
): string {
  return `${pixelAccess ? "cors" : "plain"}\n${kind}\n${decodeWidth ?? "full"}\n${url}`
}

export interface LoadPetSheetOptions {
  /**
   * 这张图的画布**要不要读像素**（`getImageData`）。桌面宠物要——它靠 alpha 判光标是否落在
   * 宠物本体上（决定窗口穿透还是可拖拽），而**非 CORS 请求**拿到的图会把画布标记为污染，
   * 那一步必抛 `SecurityError`，命中检测整个失效、宠物拖不动。
   *
   * **默认 false**。读像素的只有两处——桌面宠物（alpha 命中检测）与角色卡片的主题色采样，
   * 它们加载的永远是 `tomo-res://`（协议处理器已经回 `Access-Control-Allow-Origin: *`
   * 并注册了 `corsEnabled`，与这条缺一不可）。
   * 对市场那种远程图要求 CORS 是**白要求的**：它不保护任何东西，却让整个角色库的显示取决于
   * CDN 有没有配跨域——配不好是**整个拒载**（图根本没下来），不是画不出来。
   * 同一张图如果既有读像素的调用方又有纯显示的调用方，**两边必须用同一个模式**，
   * 否则缓存键不同，同一份文件会被下载、解码两次（角色卡片曾因此把整页图集解两遍）。
   */
  pixelAccess?: boolean
  /**
   * 解码宽度上限（px）：按显示尺寸截断，不必为了一百多像素的预览解 26MP 的整图。
   * 走 `fetch` + `createImageBitmap`，因此**只适用于本地 `tomo-res://` 图集**——
   * 远程图不保证 CORS，而这条路径一定带 CORS 请求（原因见 `pixelAccess`）。
   */
  decodeWidth?: number
}

/**
 * 加载并校验图集。几何不合规（列数 / 帧比 192:208 / 行数）直接抛错——
 * 管理界面里这个错误由调用方渲染成可见的坏图状态，不做静默兜底。
 */
export function loadPetSheet(
  url: string,
  kind: SheetKind = "sheet",
  opts: LoadPetSheetOptions = {},
): Promise<LoadedSheet> {
  const pixelAccess = opts.pixelAccess === true
  const key = sheetCacheKey(url, kind, pixelAccess, opts.decodeWidth)
  const cached = cache.get(key)
  if (cached) return cached
  // 纯显示可以复用 CORS 版本（同一份图，只是请求模式更严）——否则角色列表页先解码过的
  // 图集，进详情页又要按非 CORS 再解一遍。反向不行：CORS 调用方拿到被污染的位图会炸。
  if (!pixelAccess) {
    const corsCached = cache.get(
      sheetCacheKey(url, kind, true, opts.decodeWidth),
    )
    if (corsCached) return corsCached
  }
  const task = decode(url, kind, opts).catch((err: unknown) => {
    // 失败不进缓存：用户换掉坏图集后同一个 URL 还要能重新加载
    cache.delete(key)
    throw err
  })
  cache.set(key, task)
  return task
}

async function decode(
  url: string,
  kind: SheetKind,
  opts: LoadPetSheetOptions,
): Promise<LoadedSheet> {
  const source =
    opts.decodeWidth === undefined
      ? await decodeFull(url, opts.pixelAccess === true)
      : await decodeScaled(url, opts.decodeWidth)
  const { image, width, height } = source
  const geo =
    kind === "preview"
      ? derivePreviewGeometry(width, height)
      : deriveSheetGeometry(width, height)
  if (!geo) {
    throw new Error(
      kind === "preview"
        ? previewGeometryError(width, height)
        : sheetGeometryError(width, height),
    )
  }
  return { image, width, height, geo }
}

interface SheetSource {
  image: HTMLImageElement | ImageBitmap
  width: number
  height: number
}

async function decodeFull(
  url: string,
  pixelAccess: boolean,
): Promise<SheetSource> {
  const image = new Image()
  // 只在真要读像素时才要求 CORS。必须在赋 src **之前**设，之后设无效。
  // 注意 `crossOrigin` 一旦设上，服务端不回 `Access-Control-Allow-Origin` 就是整个拒载——
  // 所以这个开关不能默认打开（见 `LoadPetSheetOptions.pixelAccess`）
  if (pixelAccess) image.crossOrigin = "anonymous"
  image.src = url
  await decodeOrThrow(() => image.decode())
  return { image, width: image.naturalWidth, height: image.naturalHeight }
}

async function decodeScaled(
  url: string,
  width: number,
): Promise<SheetSource> {
  const response = await fetch(url)
  if (!response.ok) {
    throw new Error(`宠物图集加载失败（HTTP ${response.status}）：${url}`)
  }
  const blob = await response.blob()
  // 只给 resizeWidth：高度按原比例算出来，几何比不变，缩完仍过得了几何校验
  const image = await decodeOrThrow(() =>
    createImageBitmap(blob, { resizeWidth: width, resizeQuality: "high" }),
  )
  return { image, width: image.width, height: image.height }
}

/** 解码失败的工程话翻成可行动的说法，同时保留原始信息便于定位 */
async function decodeOrThrow<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err)
    throw new Error(
      `宠物图集无法解码（文件损坏、不是图片，或文件已不存在）：${detail}`,
      { cause: err },
    )
  }
}

// ---------------------------------------------------------------- 头像缩略图

/** 头像位图的帧宽（px）：侧边栏最大显示 32 CSS px，留到 3x DPR 仍有余量 */
const AVATAR_FRAME_PX = 96

/**
 * 头像缩略图缓存：整张图集可能 25.9MP（解码后约 100MB），侧边栏一屏十几行同时解码
 * 会让首次进入聊天卡住好几秒。这里按「一帧 96px」缩放解码，只留 idle 首帧的小位图；
 * 缓存后滚动、搜索、重开侧边栏都不再碰整图。
 */
const avatarCache = new Map<string, Promise<ImageBitmap>>()

/**
 * 同时解码的头像数。即使浏览器在解码阶段就按目标尺寸出图，十几张一起上也会把
 * 解码线程和内存占满；排队后首屏保持可交互，头像按先后补上。
 */
const AVATAR_DECODE_LIMIT = 2
let avatarActive = 0
const avatarWaiting: Array<() => void> = []

async function withAvatarSlot<T>(task: () => Promise<T>): Promise<T> {
  if (avatarActive >= AVATAR_DECODE_LIMIT) {
    await new Promise<void>((resolve) => avatarWaiting.push(resolve))
  }
  avatarActive += 1
  try {
    return await task()
  } finally {
    avatarActive -= 1
    avatarWaiting.shift()?.()
  }
}

export function loadPetAvatar(url: string): Promise<ImageBitmap> {
  const cached = avatarCache.get(url)
  if (cached) return cached
  const task = withAvatarSlot(() => decodeAvatar(url)).catch((err: unknown) => {
    // 失败不进缓存：换掉坏图集后同一个 URL 还要能重新加载
    avatarCache.delete(url)
    throw err
  })
  avatarCache.set(url, task)
  return task
}

async function decodeAvatar(url: string): Promise<ImageBitmap> {
  const response = await fetch(url)
  if (!response.ok) {
    throw new Error(`宠物图集加载失败（HTTP ${response.status}）：${url}`)
  }
  const blob = await response.blob()
  // 只给 resizeWidth：高度按原比例算出来，整张图缩到「一帧 96px 宽」，浏览器在解码阶段就能出小图
  const sheet = await createImageBitmap(blob, {
    resizeWidth: AVATAR_FRAME_PX * PET_SHEET_COLUMNS,
    resizeQuality: "high",
  })
  // 缩放保持比例，合法图集缩完仍过得了几何校验；不合规的图集在这里报错而不是画出半张图。
  // 报出的尺寸是缩略图的尺寸（合法尺寸之一，见 sheetGeometryError），不是原图的。
  const geo = deriveSheetGeometry(sheet.width, sheet.height)
  if (!geo) {
    sheet.close()
    throw new Error(sheetGeometryError(sheet.width, sheet.height))
  }
  const frame = await createImageBitmap(
    sheet,
    0,
    0,
    geo.frameW,
    geo.frameH,
  )
  sheet.close()
  return frame
}

// ---------------------------------------------------------------- 四态判定

/**
 * 一张图集的四种处境。
 *
 * `loading` 与 `missing` 必须分开：前者是"还没到"，后者是"本来就没有"。把它们合成一句
 * "还没有宠物"，每个页面打开时都会先闪一下不存在的东西。
 */
export type SheetStatus = "missing" | "loading" | "broken" | "ready"

/**
 * 从 `usePetSheet` 的三样输入判出四态。UI 侧只该从这里取判断，不各写一遍——
 * 「加载中算哪一种」是唯一容易搞错的地方，各写一遍就会各处闪得不一样。
 *
 * `sheetUrl === null` **优先于 `error`**：没有身体不是"加载失败"，是"没有可加载的东西"，
 * 上一个 URL 的报错不该粘到当前这个头上（hook 那边也是这么处理的：url 为 null 时根本不发请求）。
 */
export function sheetStateOf(
  sheetUrl: string | null,
  sheet: LoadedSheet | null,
  error: string | null,
): SheetStatus {
  if (sheetUrl === null) return "missing"
  if (error !== null) return "broken"
  return sheet === null ? "loading" : "ready"
}
