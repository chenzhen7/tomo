/**
 * 快速聊天入口编排：打开/发送/草稿/只读状态，把生成流交给 QuickChatPresenter。
 * 消息并入激活角色的「当前会话」（没有才新建），生成仍走 ChatService。
 */

import { bubbleDurationMs } from "../../../src/shared/bubble-duration"
import type { ChatStreamPush } from "../../../src/shared/chat"
import type { ChatService } from "../chat/ChatService"
import type { PetBubbleBroker } from "./PetBubbleBroker"
import type { QuickChatPresenter } from "./QuickChatPresenter"
import type { QuickChatWindow } from "./QuickChatWindow"

export interface QuickChatControllerDeps {
  chat: ChatService
  window: QuickChatWindow
  presenter: QuickChatPresenter
  bubble: PetBubbleBroker
  /** 呈现结束：装配层续播事件队列（cooldown=0 的用户） */
  onPresentationEnded: () => void
  /** 会话列表变了（完整聊天窗口的侧栏要刷新） */
  onChatBootstrapChanged: () => void
}

export class QuickChatController {
  /** 主进程内存里唯一的草稿：关窗保留、发送成功才清空、退出即丢 */
  private draft = ""
  /** 正在生成的 requestId：打开窗口时据此判定只读 */
  private activeRequestId: string | null = null
  private errorTimer: ReturnType<typeof setTimeout> | null = null
  private readonly deps: QuickChatControllerDeps

  constructor(deps: QuickChatControllerDeps) {
    this.deps = deps
  }

  open() {
    const bootstrap = this.deps.chat.bootstrap()
    const characterId = bootstrap.activeId
    if (characterId === null) {
      this.showError("还没有选中的角色")
      return
    }
    const session = this.deps.chat.currentSession(characterId)
    this.activeRequestId = session
      ? this.deps.chat.activeRequestFor(session.id)
      : null
    this.deps.window.showAtCursor({
      characterName:
        bootstrap.characters.find((c) => c.id === characterId)?.name ?? "角色",
      draft: this.draft,
      readOnly: this.activeRequestId !== null,
    })
  }

  send(text: string) {
    const content = text.trim()
    if (!content) return
    // Enter 乐观关窗：发送失败时草稿仍在，下次打开可以重试
    this.deps.window.hide()
    const characterId = this.deps.chat.bootstrap().activeId
    if (characterId === null) {
      this.showError("还没有选中的角色")
      return
    }

    let sessionId: number
    let requestId: string
    try {
      const session = this.deps.chat.ensureCurrentSession(characterId)
      sessionId = session.id
      requestId = this.deps.chat.send(session.id, content).requestId
    } catch (err) {
      console.error("[quick-chat] 发送失败：", err)
      this.showError(err instanceof Error ? err.message : String(err))
      return
    }

    this.clearErrorTimer()
    this.draft = ""
    this.activeRequestId = requestId
    this.deps.onChatBootstrapChanged()
    this.deps.presenter.start({ requestId, sessionId })
  }

  onChatEvent(event: ChatStreamPush) {
    this.deps.presenter.handle(event)
    if (!("requestId" in event) || event.requestId !== this.activeRequestId) {
      return
    }
    // 生成结束（不是呈现结束）就恢复输入：用户可以接着问下一句
    if (event.type === "done" || event.type === "error") {
      this.activeRequestId = null
      this.deps.window.sendState({ readOnly: false })
    }
  }

  setDraft(text: string) {
    this.draft = text
  }

  close() {
    this.deps.window.hide()
  }

  resize(height: number) {
    this.deps.window.setHeight(height)
  }

  /** 切角色 / 删角色：收起窗口、停掉旧呈现 */
  onCharacterChanged() {
    this.activeRequestId = null
    this.clearErrorTimer()
    this.deps.window.hide()
    this.deps.presenter.interrupt()
    this.deps.bubble.forceClear()
  }

  /** Presenter 正常排空或失败后回调 */
  onPresentationEnded() {
    this.deps.onPresentationEnded()
  }

  isPresenting(): boolean {
    return this.deps.presenter.isPresenting()
  }

  onAudioEnded(playId: number) {
    this.deps.presenter.onAudioEnded(playId)
  }

  private showError(message: string) {
    const text = message.trim() || "发送失败"
    this.deps.bubble.show("quick", text, true, "error")
    this.clearErrorTimer()
    this.errorTimer = setTimeout(() => {
      this.errorTimer = null
      this.deps.bubble.clear("quick")
    }, bubbleDurationMs(text))
  }

  private clearErrorTimer() {
    if (this.errorTimer === null) return
    clearTimeout(this.errorTimer)
    this.errorTimer = null
  }
}
