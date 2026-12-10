import fs from "node:fs"
import path from "node:path"

import type { BindableEvent } from "../../../src/shared/events"
import { audioDisplayName } from "../../../src/shared/audio-ext"
import type { EventRepository } from "../database/repository/EventRepository"

/**
 * 音频库业务层：手动添加音频 = 外链绝对路径引用（不复制文件进角色目录）。
 * 内嵌音频只来自角色包导入（CharacterArchiveService 落盘 uuid 文件）。
 * 外链源文件缺失由视图层 stat 检测标红；此处不兜底、不静默。
 */
export class AudioLibraryService {
  private events: EventRepository

  constructor(events: EventRepository) {
    this.events = events
  }

  /** 手动添加音频：校验文件存在，按外链引用登记（path=绝对路径，label 默认=源文件名去音频扩展名） */
  importAndBind(files: string[], characterId: number, event: BindableEvent) {
    for (const file of files) {
      const abs = path.resolve(file)
      if (!fs.existsSync(abs)) {
        throw new Error(`文件不存在：${abs}`)
      }
      this.events.addBinding(characterId, event, abs, audioDisplayName(path.basename(abs)))
    }
  }

  /**
   * 删除绑定：只删 DB 行，文件一概不动（内嵌/外链统一）。
   * 解绑是纯元数据操作，无毁灭性；孤儿文件随角色删除整目录清理。
   */
  removeBinding(bindingId: number) {
    this.events.removeBinding(bindingId)
  }
}
