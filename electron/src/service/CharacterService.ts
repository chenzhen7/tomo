import fs from "node:fs"

import type { AgentId } from "../../../src/shared/types"
import type { AgentRegistry } from "../agent/AgentAdapter"
import type { CharacterRepository } from "../database/repository/CharacterRepository"
import type { SettingsRepository } from "../database/repository/SettingsRepository"
import { characterDir } from "./characterDir"

/**
 * 角色生命周期编排 + hook 写入编排。
 *
 * 3.0 起角色是**全局**的，不再挂在某个 Agent 下；激活状态也是全局唯一指针。
 * 硬语义仍是：**hook 集与角色无关**（每个 Agent 固定一份，见 events.ts 的 HOOK_EVENTS），
 * 角色只决定「这些事件里哪些有音频」。因此激活角色只是给**当前 Agent** 装固定 hook 集，
 * 改绑定永不重写 Agent 配置。
 *
 * Hook 生命周期（决策 9）：停用/删除角色**不剥离** hook；只有设置页的手动移除会卸，
 * 且移除不持久化——下次启动/切 Agent 会重装。启动只保证当前 Agent，切到谁装谁。
 */
export class CharacterService {
  private characters: CharacterRepository
  private settings: SettingsRepository
  private adapters: AgentRegistry
  private charactersRoot: string
  /** 切到某角色 / 删除角色时清空该角色的事件通知线（main 装配 EventNoticeService） */
  private onCharacterLineReset: (characterId: number) => void

  constructor(
    characters: CharacterRepository,
    settings: SettingsRepository,
    adapters: AgentRegistry,
    charactersRoot: string,
    onCharacterLineReset: (characterId: number) => void = () => {},
  ) {
    this.characters = characters
    this.settings = settings
    this.adapters = adapters
    this.charactersRoot = charactersRoot
    this.onCharacterLineReset = onCharacterLineReset
  }

  private adapterFor(agent: AgentId) {
    return this.adapters.get(agent)
  }

  /** 角色私有目录：userData/characters/<id> */
  characterDir(id: number): string {
    return characterDir(this.charactersRoot, id)
  }

  /** 创建角色；全局首个角色自动激活（hook 写失败：角色保留、不激活、抛错） */
  create(name: string): number {
    const id = this.characters.create(this.characters.uniqueName(name))
    fs.mkdirSync(this.characterDir(id), { recursive: true })
    if (this.settings.getActiveCharacter() === null) {
      // 先写 hook 后动指针：install 抛错则指针不动
      this.installHooks(this.settings.getCurrentAgent())
      this.settings.setActiveCharacter(id)
      this.onCharacterLineReset(id)
      // 不调 touch()：characters.create 刚写下同一时刻的使用时间，这就是它的首次露面
    }
    return id
  }

  rename(id: number, name: string) {
    this.mustGet(id)
    this.characters.rename(id, this.characters.uniqueName(name))
  }

  /** 读人格文本；角色不存在抛错 */
  persona(id: number): string | null {
    return this.characters.getPersona(this.mustGet(id).id)
  }

  /** 整段替换人格；null/空白 = 清除（Prompt 回退内核提示词）。人格不改变角色名与激活状态 */
  setPersona(id: number, persona: string | null) {
    this.mustGet(id)
    this.characters.setPersona(id, persona)
  }

  /**
   * 删除角色：连同其私有音频文件夹一并删除。
   *
   * 删的是使用中的角色时**指针置空、不自动顺延**（删掉正在用的那只就回到「没有角色在用」）。
   * **不卸载 hook**：hook 集与角色无关，留着只会多收事件；零激活态下事件不会进宠物/语音。
   *
   * 列表顺序不受影响：删完之后没有任何行被置顶，纯按最近使用排——上一个用过的那只自然浮到第一行，
   * 用户点一下「激活」即可接手，不必由一个隐式顺延替他决定。
   */
  remove(id: number) {
    this.mustGet(id)
    // 先清事件线：角色行删掉后级联已清，再想按 id 找音频就只能靠目录约定
    this.onCharacterLineReset(id)
    const wasActive = this.settings.getActiveCharacter() === id
    this.characters.remove(id)
    fs.rmSync(this.characterDir(id), { recursive: true, force: true })
    // 音色、发语音概率、发贴纸频率都是纯本机配置，不随包走；删角色时一并清掉，避免留下指向不存在角色的 key
    this.settings.setCharacterVoice(id, null)
    this.settings.setCharacterVoiceFrequency(id, null)
    this.settings.setCharacterStickerFrequency(id, null)
    this.settings.setCharacterEventAi(id, false)
    if (!wasActive) return

    this.deactivate()
  }

  /** 复制角色：DB 行各复制一份，音频文件整体拷到新角色目录；不抢激活、不写 hook */
  copy(id: number): number {
    this.mustGet(id)
    const newId = this.characters.copy(id)
    fs.cpSync(this.characterDir(id), this.characterDir(newId), {
      recursive: true,
    })
    // 复制是本机行为：音色、发语音概率、发贴纸频率跟着角色走；聊天音频在 chat-audio 根，不会跟着复制
    const voice = this.settings.getCharacterVoice(id)
    if (voice) this.settings.setCharacterVoice(newId, voice)
    this.settings.setCharacterVoiceFrequency(
      newId,
      this.settings.getCharacterVoiceFrequency(id),
    )
    this.settings.setCharacterStickerFrequency(
      newId,
      this.settings.getCharacterStickerFrequency(id),
    )
    return newId
  }

  /**
   * 激活角色：先给**当前 Agent** 装 hook，成功才动指针（失败整体不生效并抛错）。
   * 指针落地后刷新使用时间——这是列表排序的唯一写入点（新建/导入/复制的首次露面时间由
   * `CharacterRepository.create` 写入，见那里的注释）。
   */
  activate(id: number) {
    this.mustGet(id)
    const previous = this.settings.getActiveCharacter()
    this.installHooks(this.settings.getCurrentAgent())
    this.settings.setActiveCharacter(id)
    this.characters.touch(id)
    // 真正换了角色才清：重复点「使用中」的那一只不该抹掉刚积累的事件线
    if (previous !== id) this.onCharacterLineReset(id)
  }

  /** 不使用角色：只清指针，**不卸载 hook**（下一次启动/切 Agent 仍会保证 hook 在位） */
  deactivate() {
    this.settings.setActiveCharacter(null)
  }

  /**
   * 保证指定 Agent 的 tomo hook 在位（幂等）。失败抛出，由调用方决定是阻断（激活）还是告警（切换）；
   * 返回非阻断警告（宿主未安装、用户关了 hooks 总开关），由调用方决定怎么展示。
   * 未注册适配器的 Agent 直接跳过（防御：调用方已按 isAgentId 校验）。
   */
  ensureHooks(agent: AgentId): string[] {
    const result = this.adapterFor(agent)?.install()
    return result?.warnings ?? []
  }

  /** 激活/创建没有回传警告的通道：把警告记进日志，不让它静默消失 */
  private installHooks(agent: AgentId) {
    for (const warning of this.ensureHooks(agent)) {
      console.warn(`[tomo] ${agent} hook 安装警告：${warning}`)
    }
  }

  /**
   * 手动移除当前 Agent 的 hook（设置页入口）。
   * **不写持久化标记**：下次启动 / 切 Agent 都会重新装上；指针不受影响。
   */
  uninstallHooksForCurrentAgent() {
    this.adapterFor(this.settings.getCurrentAgent())?.uninstall()
  }

  /**
   * 启动时保证当前 Agent 的 hook 配置在位（幂等）。
   *
   * 必要性：转发器源码里**烘焙着 native→abstract 映射表**（见 forwarder.ts / OpencodeAdapter.ts）。
   * 升级到 2.0 后，用户机器上残留的旧转发器投递的是原生事件名，会被 server 按抽象名拒绝；
   * 重装让 hook 配置在任何版本切换后都收敛到当前实现。只处理当前 Agent（懒安装），
   * 失败只告警不阻断启动（用户仍可在角色管理页重新激活来重试）。
   */
  syncHooks() {
    const agent = this.settings.getCurrentAgent()
    try {
      this.installHooks(agent)
    } catch (e) {
      console.warn(`[tomo] 启动重装 hook 失败（${agent}），可在角色管理页重新激活`, e)
    }
  }

  private mustGet(id: number) {
    const c = this.characters.get(id)
    if (!c) throw new Error(`角色不存在：${id}`)
    return c
  }
}
