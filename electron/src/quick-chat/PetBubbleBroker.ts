import type { PetBubbleTone } from "../../../src/shared/pet"

/**
 * 气泡归属仲裁：事件通道与快速聊天通道共用桌宠头顶唯一一个气泡。
 *
 * 快速聊天呈现期间（生成中 + 逐段展示 + 段间空隙）它的气泡不能被事件通道清掉或覆盖；
 * 事件通道的粘性气泡（「…」、正在播放的台词）则照旧按播放结束清除。
 * 非粘性事件气泡展示后立即释放归属——它自己会按字数淡出，不需要谁再清。
 */
export type BubbleOwner = "event" | "quick"

export class PetBubbleBroker {
  private owner: BubbleOwner | null = null
  private readonly push: (
    text: string | null,
    sticky: boolean,
    tone: PetBubbleTone
  ) => void

  constructor(
    push: (text: string | null, sticky: boolean, tone: PetBubbleTone) => void
  ) {
    this.push = push
  }

  show(owner: BubbleOwner, text: string, sticky: boolean, tone: PetBubbleTone) {
    // 快速聊天在场时，事件台词让路（包括生成中的「…」和播放中的台词）
    if (this.owner === "quick" && owner === "event") return
    this.owner = sticky ? owner : null
    this.push(text, sticky, tone)
  }

  clear(owner: BubbleOwner) {
    if (this.owner !== owner) return
    this.owner = null
    this.push(null, false, "normal")
  }

  /** 角色切换 / 退出：无论现在是谁的气泡都收掉 */
  forceClear() {
    this.owner = null
    this.push(null, false, "normal")
  }
}
