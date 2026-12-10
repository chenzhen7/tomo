import type { AbstractEvent } from "../../../src/shared/events"
import type { BindingRow, EventRepository } from "../database/repository/EventRepository"

/**
 * 音频匹配：从激活角色该事件的绑定池内随机抽取一条。
 * 只含匹配规则，查询能力由 repository 提供。
 */
export class AudioMatcher {
  private events: EventRepository

  constructor(events: EventRepository) {
    this.events = events
  }

  pick(characterId: number, event: AbstractEvent): BindingRow | null {
    const pool = this.events.listBindingsForEvent(characterId, event)
    if (pool.length === 0) return null
    return pool[Math.floor(Math.random() * pool.length)]
  }
}
