import path from "node:path"

import { Menu, nativeImage, Notification, Tray, type MenuItemConstructorOptions } from "electron"

export interface TrayDeps {
  /** 打开（并聚焦）管理界面窗口——关窗口只是收起来，它是唯一的回头路 */
  openMainWindow: () => void
  /** 打开聊天窗口（桌宠双击之外的第二个入口） */
  openChatWindow: () => void
  /** 读取当前状态；菜单每次重建都现问，不缓存（缓存就会与管理界面里改的那次不同步） */
  isMuted: () => boolean
  setMuted: (muted: boolean) => void
  /** 当前启用的角色名；null = 没有启用（菜单项换成「开启」） */
  activeCharacterName: () => string | null
  /** 最近使用的角色（列表第一行，按 `lastUsedAt`）；null = 一个角色都没有 */
  recentCharacter: () => { id: number; name: string } | null
  /** 停用当前角色：与角色管理页的「停用」同一条路径（只清激活指针，不动声音/显隐设置） */
  deactivateCharacter: () => void
  /** 启用指定角色：与角色管理页的「启用」同一条路径 */
  activateCharacter: (characterId: number) => void
  /** 真退出（绕过"关闭窗口 = 收进托盘"那条路） */
  quit: () => void
}

/**
 * 系统托盘。
 *
 * 它存在的第一个理由**不是**便利，是修补一个洞：`window-all-closed → app.quit()`
 * 只在"一个窗口都不剩"时触发，而桌上有宠物时宠物窗口一直活着——于是关掉管理界面
 * 进程不退，而当时没有任何入口能把它叫回来（决策 35）。托盘把这个入口补上，
 * 关窗口也从"退不掉"变成明确的"收起来"。
 *
 * 菜单**每次变更即重建**（`refresh()`），不做增量更新：菜单只有几项，
 * 重建的成本远低于维护"哪一项的状态该在哪里被同步"的心智负担。
 *
 * 与桌宠右键菜单同一套表达：**不用勾选项**，文案直接写"点击后会发生什么"
 * （关闭/开启）。勾选态要先让用户猜"勾上=开还是关"，两个入口还容易长得不一样。
 */
export class TomoTray {
  private tray: Tray
  private deps: TrayDeps

  constructor(deps: TrayDeps) {
    this.deps = deps
    const isMac = process.platform === "darwin"
    const iconPath = path.join(__dirname, "../build", isMac ? "trayTemplate.png" : "icon.ico")
    const icon = nativeImage.createFromPath(iconPath)
    if (icon.isEmpty()) throw new Error(`无法加载托盘图标：${iconPath}`)
    // 让 macOS 按菜单栏明暗主题着色。
    if (isMac) icon.setTemplateImage(true)
    this.tray = new Tray(icon)
    this.tray.on("click", () => this.deps.openMainWindow())
    this.refresh()
  }

  /** 设置项变更后重建菜单：文案跟着状态走，不重建就停在旧值上 */
  refresh() {
    const muted = this.deps.isMuted()
    // 启用 ⇄ 停用同一个位置：有角色在用就停用，没有就开启最近使用的那只——
    // 停用后管理窗口可能是关着的，托盘必须留一条回来的路
    const activeName = this.deps.activeCharacterName()
    const recent = this.deps.recentCharacter()
    const characterItem: MenuItemConstructorOptions =
      activeName !== null
        ? {
            // 与角色管理页的「停用」同义：清掉激活指针，宠物与语音一起停下；
            // 不碰静音与「显示桌宠」总开关——那两个是持久配置，停用只是一次动作
            label: "⏸️ 停用桌宠",
            click: () => this.deps.deactivateCharacter(),
          }
        : {
            // 带上角色名：停用之后用户未必记得回来的是哪一只
            label: recent ? `▶️ 开启「${recent.name}」` : "▶️ 开启桌宠",
            enabled: recent !== null,
            click: () => {
              if (recent) this.deps.activateCharacter(recent.id)
            },
          }
    this.tray.setToolTip(`tomo${muted ? "（已静音）" : ""}`)
    this.tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: "打开 tomo", click: () => this.deps.openMainWindow() },
        { label: "打开聊天", click: () => this.deps.openChatWindow() },
        { type: "separator" },
        {
          // 与设置页的音量滑块是两个独立的量：静音时音量值原样保留，取消静音即恢复
          label: muted ? "🔊 开启声音" : "🔇 关闭声音",
          // 点击时重新读，避免菜单开着期间状态被别处改过之后写回旧值
          click: () => this.deps.setMuted(!this.deps.isMuted()),
        },
        characterItem,
        { type: "separator" },
        { label: "退出 tomo", click: () => this.deps.quit() },
      ]),
    )
  }

  /**
   * 首次把窗口收进托盘时提示一次。用户点的是右上角的 ×，他以为退出了——
   * 而进程还在跑（宠物还在动、语音还会响）。不说一次，这就成了"tomo 怎么偷偷占着资源"。
   * 每个进程生命周期只说一次（`trayNoticeShown` 由调用方记），不落库。
   */
  notifyBackgrounded() {
    const title = "tomo 仍在后台运行"
    // Tray.displayBalloon 只在 Windows 可用。
    if (process.platform === "darwin") {
      if (!Notification.isSupported()) {
        console.warn("[tomo] 系统不支持后台运行通知")
        return
      }
      const notification = new Notification({
        title,
        body: "桌宠与语音没有停。点击菜单栏图标可以打开管理界面，或彻底退出。",
      })
      notification.once("failed", (_event, error) => {
        console.warn("[tomo] 后台运行通知发送失败：", error)
      })
      notification.show()
      return
    }
    this.tray.displayBalloon({
      title,
      content: "桌宠与语音没有停。右键托盘图标可以打开管理界面，或彻底退出。",
    })
  }

  destroy() {
    this.tray.destroy()
  }
}
