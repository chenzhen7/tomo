/**
 * 聊天语音文件的落盘与生命周期清理。
 *
 * 根目录是 userData/chat-audio，独立于角色目录：角色包导出/复制天然不携带，
 * 删除按 <角色>/<会话>/<消息> 的目录层级走，最后用 chat-audio 协议读。
 */

import fs from "node:fs"
import path from "node:path"
import { randomUUID } from "node:crypto"

import {
  chatAudioResUrl,
  isSafeChatAudioFile,
} from "../../../../src/shared/tomo-res-url"

export interface ChatAudioLocation {
  characterId: number
  sessionId: number
  messageId: number
}

export interface WrittenChatAudio {
  /** chat-audio 根下的相对路径；落库只存这个，URL 由 url() 按需拼 */
  file: string
}

export class ChatAudioStore {
  private readonly root: string
  private readonly newId: () => string

  constructor(root: string, newId: () => string = randomUUID) {
    this.root = path.resolve(root)
    this.newId = newId
    fs.mkdirSync(this.root, { recursive: true })
  }

  async write(
    location: ChatAudioLocation,
    bytes: Uint8Array,
  ): Promise<WrittenChatAudio> {
    const file = this.relativePath(location, `${this.newId()}.mp3`)
    const absolutePath = this.absolutePathOf(file)
    const dir = path.dirname(absolutePath)
    await fs.promises.mkdir(dir, { recursive: true })
    const tmp = `${absolutePath}.tmp`
    try {
      await fs.promises.writeFile(tmp, bytes)
      await fs.promises.rename(tmp, absolutePath)
    } catch (err) {
      await fs.promises.rm(tmp, { force: true }).catch((cleanupErr) => {
        console.warn(`[chat-tts] 清理临时音频失败：${tmp}`, cleanupErr)
      })
      throw err
    }
    return { file }
  }

  exists(file: string): boolean {
    if (!isSafeChatAudioFile(file)) return false
    return fs.existsSync(this.absolutePathOf(file))
  }

  /** 按消息目录缓存 readdir 结果：同一消息多条语音只读一次目录 */
  createExistsChecker(): (file: string) => boolean {
    const dirCache = new Map<string, Set<string> | null>()
    return (file: string) => {
      if (!isSafeChatAudioFile(file)) return false
      const slash = file.lastIndexOf("/")
      const dirKey = slash >= 0 ? file.slice(0, slash) : ""
      const base = slash >= 0 ? file.slice(slash + 1) : file
      let entries = dirCache.get(dirKey)
      if (entries === undefined) {
        try {
          const absDir = this.absolutePathOf(dirKey)
          entries = new Set(fs.readdirSync(absDir))
        } catch {
          // 目录不存在或不可读：按缺失缓存，避免同一批重复碰磁盘
          entries = null
        }
        dirCache.set(dirKey, entries)
      }
      return entries !== null && entries.has(base)
    }
  }

  url(file: string): string {
    return chatAudioResUrl(file)
  }

  removeFile(file: string): void {
    if (!isSafeChatAudioFile(file)) return
    this.removeRecursive(this.absolutePathOf(file), file)
  }

  removeMessage(characterId: number, sessionId: number, messageId: number): void {
    this.removeRecursive(
      this.absolutePathOf(`${characterId}/${sessionId}/${messageId}`),
      "消息目录",
    )
  }

  removeSession(characterId: number, sessionId: number): void {
    this.removeRecursive(
      this.absolutePathOf(`${characterId}/${sessionId}`),
      "会话目录",
    )
  }

  removeCharacter(characterId: number): void {
    this.removeRecursive(this.absolutePathOf(String(characterId)), "角色目录")
  }

  /** 合法消息目录；形状不对返回 null（写入必须 throw） */
  private messageDirOf(location: ChatAudioLocation): string | null {
    if (
      !Number.isInteger(location.characterId) ||
      location.characterId <= 0 ||
      !Number.isInteger(location.sessionId) ||
      location.sessionId <= 0 ||
      !Number.isInteger(location.messageId) ||
      location.messageId <= 0
    ) {
      return null
    }
    return `${location.characterId}/${location.sessionId}/${location.messageId}`
  }

  private relativePath(location: ChatAudioLocation, name: string): string {
    const dir = this.messageDirOf(location)
    if (dir === null) throw new Error("非法的聊天语音路径参数")
    const file = `${dir}/${name}`
    if (!isSafeChatAudioFile(file)) throw new Error(`非法的聊天语音文件名：${file}`)
    return file
  }

  private absolutePathOf(file: string): string {
    const resolved = path.resolve(this.root, file)
    if (resolved !== this.root && !resolved.startsWith(this.root + path.sep)) {
      throw new Error(`聊天语音路径越界：${file}`)
    }
    return resolved
  }

  /** 清理失败只 warn：音频是派生数据，不能阻断消息/会话/角色删除 */
  private removeRecursive(target: string, label: string): void {
    try {
      fs.rmSync(target, { recursive: true, force: true })
    } catch (err) {
      console.warn(`[chat-tts] 删除${label}失败（可能正在播放）：${target}`, err)
      return
    }
    // 删完后把空的祖先目录收掉，避免迟到任务重建空目录树
    this.pruneEmptyParents(target)
  }

  private pruneEmptyParents(start: string): void {
    let current = start
    while (current !== this.root && current.startsWith(this.root + path.sep)) {
      if (!fs.existsSync(current)) {
        current = path.dirname(current)
        continue
      }
      let entries: string[]
      try {
        entries = fs.readdirSync(current)
      } catch (err) {
        console.warn(`[chat-tts] 读取音频目录失败：${current}`, err)
        return
      }
      // 目录非空/被占用就停：继续向上只会删到别人的目录
      if (entries.length > 0) return
      try {
        fs.rmdirSync(current)
      } catch (err) {
        console.warn(`[chat-tts] 删除空音频目录失败：${current}`, err)
        return
      }
      current = path.dirname(current)
    }
  }
}
