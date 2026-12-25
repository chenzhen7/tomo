import fs from "node:fs"
import path from "node:path"
import { Readable } from "node:stream"

import { protocol } from "electron"

import { parseTomoResUrl, type PetdexSource } from "../../src/shared/tomo-res-url"
import { characterDir } from "./service/characterDir"

/**
 * tomo-res:// 响应的 MIME 表（按扩展名）。**不是音频专属**：角色目录里的一切资产共用这一条通道。
 * 范围请求与时长探测依赖 seek，音频 MIME 必须正确；图片的 MIME 也照实给，不让浏览器去猜。
 */
const MIME_BY_EXT: Record<string, string> = {
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".oga": "audio/ogg",
  ".opus": "audio/ogg",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
  ".flac": "audio/flac",
  ".webm": "audio/webm",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
}

/**
 * tomo-res:// → 本地文件。两个资源根（见 tomo-res-url.ts）：
 *
 * - `char/<角色id>/<相对路径>`：音频、宠物图集、角色贴纸等一切**角色目录内**的资产。
 *   隐藏播放窗口（音频）、宠物窗口（图集）、聊天窗口（贴纸）共用同一条通道，
 *   因此它独立于 AudioPlayer 存在：任何一方都不该"拥有"这条公共通道。
 * - `petdex/<来源>/<slug>/<相对路径>`：本机已安装的 PetDex 宠物的图集，
 *   供「添加宠物」弹窗显示缩略图——**那一步离"成为某个角色的身体"还差一次选择**，
 *   所以这些文件不属于任何角色目录，只能另立一个根。
 * - `chat-audio/<角色id>/<会话id>/<消息id>/<uuid>.mp3`：聊天语音，
 *   按消息生命周期清理，不随角色包/角色复制走。
 * - `event-audio/<角色id>/<uuid>.mp3`：AI 模式生成的语音，
 *   生命周期跟随事件会话记录（3 小时/20 轮修剪、切角色清空）。
 *
 * 安全模型（各根**共用一句**：resolve 之后的路径必须落在那个根之内）：
 * - char 内嵌：落在角色目录内（防 `..` 穿越）
 * - char 外链（绝对路径）：只放行该角色已引用的路径（白名单，防借协议读任意本地文件）
 * - petdex：只允许相对路径，且 slug 必须是单段安全目录名（解析层已判，这里是第二道）
 * - chat-audio / event-audio：只允许相对路径，形状由 parseTomoResUrl 判
 */
export class CharacterFileProtocol {
  private charactersRoot: string
  private isAllowedExternal: (characterId: number, absPath: string) => boolean
  private petdexDir: (source: PetdexSource, slug: string) => string | null
  private chatAudioRoot: string
  private eventAudioRoot: string

  constructor(
    charactersRoot: string,
    isAllowedExternal: (characterId: number, absPath: string) => boolean = () =>
      false,
    /** 某个已安装宠物所在的绝对目录；slug 不安全时给 null（由 PetdexLibraryService 提供，两根的解析只有一份） */
    petdexDir: (source: PetdexSource, slug: string) => string | null = () => null,
    /** 聊天语音根：userData/chat-audio */
    chatAudioRoot: string = "",
    /** 事件通知语音根：userData/event-audio */
    eventAudioRoot: string = "",
  ) {
    this.charactersRoot = charactersRoot
    this.isAllowedExternal = isAllowedExternal
    this.petdexDir = petdexDir
    this.chatAudioRoot = chatAudioRoot
    this.eventAudioRoot = eventAudioRoot
  }

  /** 必须在 app ready 之前调用 */
  static registerScheme() {
    protocol.registerSchemesAsPrivileged([
      {
        scheme: "tomo-res",
        privileges: {
          standard: true,
          secure: true,
          supportFetchAPI: true,
          stream: true,
          // 渲染端要**读回像素**：桌面宠物靠 alpha 命中检测判光标是否落在宠物本体上（决定
          // 窗口穿透还是可拖拽），而那个像素正是从 tomo-res:// 画到 canvas 上再 getImageData 读的。
          // 缺这一条时，`crossOrigin="anonymous"` 的图片请求会被整个拒掉（图加载失败），
          // 而非 CORS 请求的图会把画布标记为污染——两条路都走不通，getImageData 必抛 SecurityError。
          // 放开面有限：本协议只被 tomo 自己的两个窗口引用，响应本就带 `Access-Control-Allow-Origin: *`，
          // 且路径穿越与外链白名单校验都在下面照旧执行。
          corsEnabled: true,
        },
      },
    ])
  }

  /** app ready 之后调用 */
  register() {
    protocol.handle("tomo-res", async (req) => {
      // URL 形如 tomo-res://char/<角色id>/<相对路径>（如 audio/0.wav、spritesheet.webp）；
      // id 必须放 path（host 固定字母），纯数字 host 会被标准 URL 解析器 IPv4 规范化导致 400
      const parsed = parseTomoResUrl(req.url)
      if (!parsed) return new Response("bad url", { status: 400 })

      const { rel } = parsed
      let filePath: string
      if (parsed.kind === "petdex") {
        const { source, slug } = parsed
        // 那些目录是用户的下载目录，绝不允许绝对路径——否则协议就成了读任意文件的跳板
        if (path.isAbsolute(rel)) return new Response("forbidden", { status: 403 })
        const dir = this.petdexDir(source, slug)
        if (dir === null) return new Response("forbidden", { status: 403 })
        const base = path.resolve(dir)
        filePath = path.resolve(base, rel)
        if (!filePath.startsWith(base + path.sep)) {
          return new Response("forbidden", { status: 403 })
        }
      } else if (parsed.kind === "chat-audio" || parsed.kind === "event-audio") {
        // 两个派生音频根都只接受相对路径；形状已由 parseTomoResUrl 判过，这里保证不越出根
        const root =
          parsed.kind === "chat-audio" ? this.chatAudioRoot : this.eventAudioRoot
        if (path.isAbsolute(rel) || !root) {
          return new Response("forbidden", { status: 403 })
        }
        const base = path.resolve(root)
        filePath = path.resolve(base, rel)
        if (!filePath.startsWith(base + path.sep)) {
          return new Response("forbidden", { status: 403 })
        }
      } else {
        const { characterId } = parsed
        if (path.isAbsolute(rel)) {
          // 外链：仅放行该角色已引用的绝对路径（白名单），防止借协议读任意本地文件
          if (!this.isAllowedExternal(characterId, rel)) {
            return new Response("forbidden", { status: 403 })
          }
          filePath = path.resolve(rel)
        } else {
          // 内嵌：resolve 后必须在角色目录内（防 ".." / 绝对路径穿越）
          const base = path.resolve(characterDir(this.charactersRoot, characterId))
          filePath = path.resolve(base, rel)
          if (!filePath.startsWith(base + path.sep)) {
            return new Response("forbidden", { status: 403 })
          }
        }
      }

      let size: number
      try {
        size = (await fs.promises.stat(filePath)).size
      } catch {
        return new Response("not found", { status: 404 })
      }

      const ext = path.extname(rel).toLowerCase()
      let mime = MIME_BY_EXT[ext] ?? "application/octet-stream"
      // .webm 按目录用途区分：audio/、chat-audio、event-audio、外链音频返回 audio/webm；
      // 身体目录（如 states/*.webm）返回 video/webm，否则 <video> 解码路径可能拒播。
      if (ext === ".webm") {
        const isAudio =
          parsed.kind === "chat-audio" ||
          parsed.kind === "event-audio" ||
          path.isAbsolute(rel) ||
          rel.replace(/\\/g, "/").startsWith("audio/")
        mime = isAudio ? "audio/webm" : "video/webm"
      }
      // 带 ?v=<mtime>-<size> 指纹的资源内容不可变，允许 Chromium 长期缓存避免重复走协议读盘
      const cacheControl = /[?&]v=/.test(req.url)
        ? "public, max-age=31536000, immutable"
        : undefined
      const baseHeaders: Record<string, string> = {
        "Content-Type": mime,
        "Accept-Ranges": "bytes",
        "Access-Control-Allow-Origin": "*",
        ...(cacheControl ? { "Cache-Control": cacheControl } : {}),
      }

      // Range 支持是 seek 的前提：不实现的话 Chromium 把源当不可 seek，
      // 无法从元数据推断时长的格式（VBR MP3 无 Xing 头、OGG/Opus 等）时长恒为 Infinity
      const range = req.headers.get("range")
      if (range) {
        const m = /bytes=(\d*)-(\d*)/.exec(range)
        const start = m && m[1] !== "" ? parseInt(m[1], 10) : 0
        const end = m && m[2] !== "" ? parseInt(m[2], 10) : size - 1
        if (start >= size || start > end) {
          return new Response(null, {
            status: 416,
            headers: { "Content-Range": `bytes */${size}` },
          })
        }
        const stream = fs.createReadStream(filePath, { start, end })
        return new Response(Readable.toWeb(stream) as unknown as ReadableStream, {
          status: 206,
          headers: {
            ...baseHeaders,
            "Content-Length": String(end - start + 1),
            "Content-Range": `bytes ${start}-${end}/${size}`,
          },
        })
      }

      const stream = fs.createReadStream(filePath)
      return new Response(Readable.toWeb(stream) as unknown as ReadableStream, {
        status: 200,
        headers: {
          ...baseHeaders,
          "Content-Length": String(size),
        },
      })
    })
  }
}
