/**
 * 事件通知音频的落盘与生命周期清理。
 *
 * 根目录是 userData/event-audio，独立于角色目录与 chat-audio：
 * 生成的事件通知是运行期派生数据，不随角色包/角色复制走。
 * 文件生命周期跟随 `event_notices` 行——行被 3 小时/20 轮修剪或切角色清空时同步删除。
 */

import fs from "node:fs"
import path from "node:path"
import { randomUUID } from "node:crypto"

import {
  eventAudioResUrl,
  isSafeEventAudioFile,
} from "../../../../src/shared/tomo-res-url"

export interface WrittenEventAudio {
  /** event-audio 根下的相对路径 `<角色id>/<uuid>.mp3`；落库只存这个 */
  file: string
}

export class EventAudioStore {
  private readonly root: string
  private readonly newId: () => string

  constructor(root: string, newId: () => string = randomUUID) {
    this.root = path.resolve(root)
    this.newId = newId
    fs.mkdirSync(this.root, { recursive: true })
  }

  async write(characterId: number, bytes: Uint8Array): Promise<WrittenEventAudio> {
    if (!Number.isInteger(characterId) || characterId <= 0) {
      throw new Error("非法的事件音频角色 id")
    }
    const file = `${characterId}/${this.newId()}.mp3`
    if (!isSafeEventAudioFile(file)) {
      throw new Error(`非法的事件音频文件名：${file}`)
    }
    const absolutePath = this.absolutePathOf(file)
    await fs.promises.mkdir(path.dirname(absolutePath), { recursive: true })
    const tmp = `${absolutePath}.tmp`
    try {
      await fs.promises.writeFile(tmp, bytes)
      await fs.promises.rename(tmp, absolutePath)
    } catch (err) {
      await fs.promises.rm(tmp, { force: true }).catch((cleanupErr) => {
        console.warn(`[event-ai] 清理临时音频失败：${tmp}`, cleanupErr)
      })
      throw err
    }
    return { file }
  }

  exists(file: string): boolean {
    if (!isSafeEventAudioFile(file)) return false
    return fs.existsSync(this.absolutePathOf(file))
  }

  url(file: string): string {
    return eventAudioResUrl(file)
  }

  removeFile(file: string): void {
    if (!isSafeEventAudioFile(file)) return
    this.removeRecursive(this.absolutePathOf(file), file)
  }

  removeCharacter(characterId: number): void {
    if (!Number.isInteger(characterId) || characterId <= 0) {
      console.warn(`[event-ai] 角色 id 非法，跳过事件音频清理：${String(characterId)}`)
      return
    }
    this.removeRecursive(
      this.absolutePathOf(`${characterId}`),
      `角色 ${characterId} 的事件音频`,
    )
  }

  private absolutePathOf(file: string): string {
    const resolved = path.resolve(this.root, file)
    if (resolved !== this.root && !resolved.startsWith(this.root + path.sep)) {
      throw new Error(`事件音频路径越界：${file}`)
    }
    return resolved
  }

  /** 清理失败只 warn：音频是派生数据，不能阻断记录修剪/角色删除 */
  private removeRecursive(target: string, label: string): void {
    try {
      fs.rmSync(target, { recursive: true, force: true })
    } catch (err) {
      console.warn(`[event-ai] 删除${label}失败（可能正在播放）：${target}`, err)
      return
    }
    this.pruneEmptyParents(target)
  }

  /** 删完后收掉空祖先目录（最多到根），避免迟到任务留下空目录树 */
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
        console.warn(`[event-ai] 读取音频目录失败：${current}`, err)
        return
      }
      if (entries.length > 0) return
      try {
        fs.rmdirSync(current)
      } catch (err) {
        console.warn(`[event-ai] 删除空音频目录失败：${current}`, err)
        return
      }
      current = path.dirname(current)
    }
  }
}
