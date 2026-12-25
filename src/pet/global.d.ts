import type {
  PetBubbleAppearance,
  PetBubbleCommand,
  PetOutlineStyle,
  PetState,
  PetToolbarAction,
  PetToolbarSettings,
} from "../shared/pet"

/** 宠物窗口 preload（electron/src/pet-preload.ts）注入的桥 */
declare global {
  interface Window {
    tomoPet?: {
      onSetScale: (cb: (scale: number) => void) => void
      /** 主进程下发身体图集 URL（角色自己的；没有身体时主进程直接隐藏窗口，不下发） */
      onSetSource: (cb: (url: string) => void) => void
      /** 图集加载失败回报：宠物窗口自己弹不出提示，错误要回到管理界面 */
      bodyError: (message: string) => void
      actionError: (message: string) => void
      onSetState: (cb: (state: PetState) => void) => void
      /** 主进程下发台词气泡；text = null 立即清掉，sticky = 不启动自动淡出 */
      onSetBubble: (cb: (command: PetBubbleCommand) => void) => void
      onToolbarSettings: (cb: (settings: PetToolbarSettings) => void) => void
      /** 气泡外观（样式 / 字体 / 字号 / 当前角色名牌） */
      onBubbleSettings: (cb: (settings: PetBubbleAppearance) => void) => void
      /** 本体描边样式（白 / 黑 / 无） */
      onOutlineStyle: (cb: (style: PetOutlineStyle) => void) => void
      toolbarAction: (action: PetToolbarAction) => Promise<PetToolbarSettings>
      setInteractive: (interactive: boolean) => void
      /** mouseleave 时向主进程校验光标是否真的离开窗口（true = 已离开并恢复穿透） */
      leave: () => Promise<boolean>
      /** 主进程检测到光标离开窗口但未收到 mouseleave 时的兜底通知 */
      onForceLeave: (cb: () => void) => void
      dragStart: (x: number, y: number) => void
      dragMove: (x: number, y: number) => void
      dragEnd: () => void
      /** 原地按下松开（没越过拖拽阈值）：宠物播一个交互动作 */
      click: () => void
      /** 250ms 内的第二次点击：打开聊天窗口 */
      doubleClick: () => void
      /** 右键宠物本体：由主进程弹出原生菜单 */
      contextMenu: () => void
    }
  }
}

export {}
