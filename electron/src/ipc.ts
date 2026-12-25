import fs from "node:fs"
import path from "node:path"

import {
  app,
  dialog,
  ipcMain,
  shell,
  type BrowserWindow,
} from "electron"

import { AUDIO_EXT } from "../../src/shared/audio-ext"
import type { ChatVoiceTarget } from "../../src/shared/chat"
import { isBindable } from "../../src/shared/events"
import {
  EVENT_AI_MISSING_LABEL,
  type EventAiMissing,
  type EventAiSettingsView,
} from "../../src/shared/event-ai"
import { isStatsRange } from "../../src/shared/stats"
import { isPetdexSource } from "../../src/shared/tomo-res-url"
import {
  isPetBubbleFont,
  isPetBubbleFontSize,
  isPetBubbleStyle,
  isPetOutlineStyle,
  isPetToolbarPosition,
  isPetScale,
} from "../../src/shared/pet"
import { PETDEX_GALLERY_URL, UPLOAD_PAGE_URL } from "../../src/shared/urls"
import { applyAutostart } from "./autostart"
import { IPC } from "./ipc-channels"
import {
  isAgentId,
  type AudioBinding,
  type BindingsView,
  type CharacterInfo,
  type CharactersView,
  type GuardSettings,
  type RuntimeInfo,
  type SetCurrentAgentResult,
  type SettingsView,
  type UpdateView,
} from "../../src/shared/types"
import type {
  ModelTestInput,
  SaveModelInput,
} from "../../src/shared/providers"
import type { ModelSettingsService } from "./chat/ModelSettingsService"
import type { TtsService } from "./chat/tts/TtsService"
import type { TtsSettingsService } from "./chat/tts/TtsSettingsService"
import { isSaveTtsEntryInput } from "../../src/shared/tts"
import type { AsrSettingsService } from "./chat/asr/AsrSettingsService"
import { isAsrVendorId, isSaveAsrVendorInput } from "../../src/shared/call"
import type { AgentRegistry } from "./agent/AgentAdapter"
import type { AudioPlayer } from "./audio/AudioPlayer"
import { pickCharacterCard } from "./chat/character-card"
import type {
  BindingRow,
  EventRepository,
} from "./database/repository/EventRepository"
import type { CharacterRepository } from "./database/repository/CharacterRepository"
import type { SessionRepository } from "./database/repository/SessionRepository"
import type {
  DialogKind,
  SettingsRepository,
} from "./database/repository/SettingsRepository"
import type { EventProcessor } from "./event/EventProcessor"
import type { HookServer } from "./server"
import type { AudioLibraryService } from "./service/AudioLibraryService"
import type { CharacterArchiveService } from "./service/CharacterArchiveService"
import type { CharacterBodyService } from "./service/CharacterBodyService"
import type { CharacterRow } from "./database/repository/CharacterRepository"
import type { CharacterService } from "./service/CharacterService"
import { characterDir } from "./service/characterDir"
import type { PetdexLibraryService } from "./service/PetdexLibraryService"
import type { MakerToolsService } from "./service/MakerToolsService"
import type { ChangelogService } from "./changelog/ChangelogService"
import type { UpdaterService } from "./updater/UpdaterService"
import type { StatsService } from "./stats/StatsService"

const clamp = (v: number, min: number, max: number) =>
  Math.min(max, Math.max(min, v))

/** 秒级窗口类设置（同事件防抖/播放间隔）的钳制范围 */
const WINDOW_SEC_MIN = 0
const WINDOW_SEC_MAX = 60

/** 某用途文件对话框的初始目录：上次成功选择所在目录；目录已不存在则回退系统默认 */
const lastDirDefault = (
  settings: SettingsRepository,
  kind: DialogKind,
): string | undefined => {
  const dir = settings.getLastDir(kind)
  return dir && fs.existsSync(dir) ? dir : undefined
}

/**
 * 快速聊天与共享播放器的窄接口（装配层传入；测试/旧入口为 null）。
 * `ended` 必须按播放归属路由，否则快速回复的结束会让事件队列提前续播。
 */
export interface QuickChatAudioRouter {
  isPresenting: () => boolean
  onAudioEnded: (playId: number) => void
}

export interface IpcDeps {
  characters: CharacterRepository
  characterService: CharacterService
  archive: CharacterArchiveService
  /** 身体段（PetDex pet.json + spritesheet）读写与来源解析 */
  body: CharacterBodyService
  /** 本机已安装的 PetDex 宠物（只读扫描，见 PetdexLibraryService） */
  petdex: PetdexLibraryService
  /** 角色制作工具（两个 skill）的分发与安装状态（见 MakerToolsService） */
  makerTools: MakerToolsService
  events: EventRepository
  /** 会话索引（角色卡片的会话数） */
  sessions: SessionRepository
  settings: SettingsRepository
  library: AudioLibraryService
  player: AudioPlayer
  processor: EventProcessor
  server: HookServer
  /** Agent 适配器注册表（「打开配置目录」取配置文件路径） */
  adapters: AgentRegistry
  /** userData/characters：每个角色一个私有目录 */
  charactersRoot: string
  /** 未启用更新时，getUpdateView 仍返回用于展示当前版本的只读视图。 */
  updater: UpdaterService | null
  changelog: ChangelogService | null
  /** Provider / 全局模型配置（Key 只在这里落库，视图只回 hasKey） */
  modelSettings: ModelSettingsService
  /** 语音模型 / 每角色音色 / 频率（Key 同样只回 hasKey） */
  ttsSettings: TtsSettingsService
  /** 角色通话的语音识别配置（Key 同样只回 hasKey） */
  asrSettings: AsrSettingsService
  /** 语音合成队列 + 音频目录：删角色时取消任务并清掉 chat-audio/<id> */
  voiceService: TtsService
  /** 统计视图（只读；明细写入在主进程各采集点完成） */
  stats: StatsService
  /**
   * 打开聊天窗口。`characterId` 非 null 时把查看角色定位到它（不改激活指针）；
   * 传 null = 只显示窗口，保持用户当前查看的角色。
   */
  openChatWindow: (characterId: number | null) => void
  /** 打开聊天窗口并直接弹出指定角色的语音设置（管理窗口缺失项跳转） */
  openChatVoiceSettings: (target: ChatVoiceTarget) => void
  getMainWindow: () => BrowserWindow | null
  /** 当前 Agent 变更后的运行时重置（丢弃旧 Agent 的排队语音 + 宠物状态归位 idle） */
  onCurrentAgentChanged: () => void
  /**
   * 角色集合或激活指针变更后重算宠物窗口（显隐 + 身体来源）。
   * 改这些状态的每个 IPC handler 都要调它——漏一个，宠物就会停在上一只身上。
   */
  onCharactersChanged: () => void
  /**
   * 设置项变更（静音 / 桌面宠物总开关）后：重算宠物显隐、重建托盘菜单勾选态、
   * 推给管理界面。**托盘与管理界面改的是同一个键**，不推就会出现
   * 「托盘里静了音，设置页还显示没静音」的状态分裂（决策 37）。
   */
  onSettingsChanged: () => void
  /**
   * 影响聊天页启动数据的变更（激活角色、模型配置……）之后，通知聊天窗口重拉 bootstrap。
   * `hasChatModel`、角色列表只活在聊天页内存里：不推的话，聊天窗口（只是隐藏、进程没重启）
   * 会一直显示旧状态，比如配完模型还是「未配置模型」。
   */
  onChatBootstrapChanged: () => void
  /**
   * 宠物位置被重置（设置页「重置位置」）：把**已经建好的**那个窗口搬回默认位置。
   * 不走 `onSettingsChanged`——位置不在 SettingsView 里，那条路会顺带重建托盘菜单、白推一次视图。
   */
  onPetPositionReset: () => void
  /** 连续缩放只更新宠物与设置视图，避免每一格都重建托盘菜单。 */
  onPetScaleChanged: () => void
  /** 快速聊天通道；尚未装配时为 null */
  quickChat: QuickChatAudioRouter | null
}

// ---------------------------------------------------------------- 视图组装
// 状态同步 = 页面自治拉取 + 仅运行时推送，见 src/shared/types.ts 的视图说明

/** 源文件是否缺失：内嵌=角色目录内文件，外链=绝对路径；统一 stat 检测 */
function isFileMissing(charactersRoot: string, b: BindingRow): boolean {
  const abs = path.isAbsolute(b.path)
    ? b.path
    : path.join(characterDir(charactersRoot, b.characterId), b.path)
  try {
    return !fs.statSync(abs).isFile()
  } catch {
    return true
  }
}

const toAudioBinding = (d: IpcDeps, b: BindingRow): AudioBinding => ({
  id: b.bindingId,
  characterId: b.characterId,
  event: b.event,
  path: b.path,
  label: b.label,
  missing: isFileMissing(d.charactersRoot, b),
  durationSec: null,
})

/** 角色的展示数据：单次读取 bodyDescriptor 并派生 petSheetUrl / hasBody，避免重复读 pet.json */
const toCharacterInfo = (d: IpcDeps, c: CharacterRow): CharacterInfo => {
  const petBody = d.body.bodyDescriptor(c.id)
  return {
    id: c.id,
    name: c.name,
    createdAt: c.createdAt,
    // 没有身体 → petSheetUrl / petBody 为 null：界面据此显示「还没有宠物」，桌面上也不会出现它
    petSheetUrl: petBody?.kind === "petdex" ? petBody.sheetUrl : null,
    petBody,
    hasBody: petBody !== null,
  }
}

/** 角色详情视图：该角色的全部音频绑定；角色不存在返回 null */
/**
 * AI 模式的配置状态。缺失项按「音色 → Key → 模型」的真实依赖顺序算：
 * 没有音色时谈 Key 没有意义，所以两者只报一个。
 */
const buildEventAiView = (d: IpcDeps, characterId: number): EventAiSettingsView => {
  const missing: EventAiMissing[] = []
  const voice = d.ttsSettings.resolveVoice(characterId)
  if (!voice) missing.push("voice")
  else if (!voice.apiKey) missing.push("tts")
  const model = d.modelSettings.resolveEventModel()
  if (!model) missing.push("model")
  return {
    enabled: d.settings.getCharacterEventAi(characterId),
    missing,
    voiceLabel: voice
      ? (voice.voice.voiceLabel ?? voice.voice.voiceId)
      : null,
    modelLabel: model?.label ?? null,
  }
}

function buildBindingsView(
  d: IpcDeps,
  characterId: number
): BindingsView | null {
  const character = d.characters.get(characterId)
  if (!character) return null
  return {
    character: toCharacterInfo(d, character),
    active: d.settings.getActiveCharacter() === character.id,
    bindings: d.events
      .listBindingsForCharacter(character.id)
      .map((b) => toAudioBinding(d, b)),
    persona: d.characters.getPersona(character.id),
    eventAi: buildEventAiView(d, character.id),
  }
}

/**
 * 卡片上的一句人设：人格文本的第一个非空行，超过 60 字截断。
 * CCv3 人格动辄整页，卡片只取「一眼可辨」的那一句；空文本 = 没写人设。
 */
function personaExcerpt(persona: string | null): string | null {
  const line = (persona ?? "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l.length > 0)
  if (!line) return null
  const chars = Array.from(line)
  return chars.length > 60 ? `${chars.slice(0, 60).join("")}…` : line
}

/**
 * 列表顺序由 `CharacterRepository.list` 单独定（最近使用倒序、使用中置顶），渲染进程原样渲染。
 * 这里是唯一同时掌握「角色连接」与「激活指针」的地方，所以由它把 activeId 递给排序。
 *
 * 两个统计用分组查询一次取全量再查表，不按角色 N+1。
 */
const buildCharactersView = (d: IpcDeps): CharactersView => {
  const activeId = d.settings.getActiveCharacter()
  const voiceBound = d.events.countVoiceEventsByCharacter()
  const chatSessions = d.sessions.countByCharacter()
  return {
    characters: d.characters.list(activeId).map((c) => ({
      ...toCharacterInfo(d, c),
      lastUsedAt: c.lastUsedAt,
      voiceBound: voiceBound.get(c.id) ?? 0,
      chatSessions: chatSessions.get(c.id) ?? 0,
      personaExcerpt: personaExcerpt(c.persona),
    })),
    activeId,
  }
}

/**
 * 改角色集合或激活指针的 handler 统一从这里返回：**先重算宠物窗口，再构建视图**。
 * 纯读路径（getCharactersView）不走这里——读不该有副作用。
 * 漏调这个函数的表现是"宠物停在上一只身上"，所以它有个名字，便于 grep 审计。
 */
const afterCharacterChange = (d: IpcDeps): CharactersView => {
  d.onCharactersChanged()
  // 角色集合/激活指针与聊天页同源：推送让它刷新列表与徽章，但**不改**它正在看的角色
  d.onChatBootstrapChanged()
  const view = buildCharactersView(d)
  // 返回值给发起方；推送覆盖的是「发起方之外的窗口状态」，与托盘/桌宠的「停用」同一份数据
  sendCharactersView(d, view)
  return view
}

/** 把一份角色列表推给管理窗口（只在窗口存在时发；启动早期无人接收也无妨） */
function isVisibleWindow(win: BrowserWindow | null): win is BrowserWindow {
  return win !== null && !win.isDestroyed() && win.isVisible()
}

function sendCharactersView(d: IpcDeps, view: CharactersView) {
  const win = d.getMainWindow()
  if (!isVisibleWindow(win)) return
  win.webContents.send(IPC.charactersChanged, view)
}

function buildRuntime(d: IpcDeps): RuntimeInfo {
  const recentEvents = d.processor.getRecentEvents()
  const last = recentEvents[0]
  return {
    port: d.server.port,
    playedToday: d.processor.getPlayedToday(),
    lastEvent: last
      ? { at: last.at, agent: last.agent, event: last.event }
      : null,
    recentEvents,
  }
}

const buildSettingsView = (d: IpcDeps): SettingsView => {
  const guard = d.settings.getGuard()
  return {
    guard: {
      debounceSec: guard.dedupWindowSec,
      cooldownSec: guard.cooldownSec,
      volume: guard.volume,
      muted: guard.muted,
    },
    currentAgent: d.settings.getCurrentAgent(),
    petVisible: d.settings.getPetVisible(),
    petScale: d.settings.getPetScale(),
    petToolbarPosition: d.settings.getPetToolbarPosition(),
    petBubble: d.settings.getPetBubbleSettings(),
    petOutline: d.settings.getPetOutlineStyle(),
    autostart: d.settings.getAutostart(),
    autostartAvailable: app.isPackaged,
    workSnapshot: d.settings.getWorkSnapshotEnabled(),
    multiBubble: d.settings.getMultiBubbleEnabled(),
    nudgeEnabled: d.settings.getNudgeEnabled(),
    characterTheme: d.settings.getCharacterThemeEnabled(),
    summaryTriggerPercent: d.settings.getSummaryTriggerPercent(),
    summaryKeepMessages: d.settings.getSummaryKeepMessages(),
  }
}

export function registerIpc(d: IpcDeps) {
  /** 运行时数据推送：事件到达 / 播放开始结束时调用（管理窗隐藏时跳过，show 时补刷） */
  const broadcastRuntime = () => {
    const win = d.getMainWindow()
    if (!isVisibleWindow(win)) return
    win.webContents.send(IPC.runtimeChanged, buildRuntime(d))
  }

  // ---- 页面视图拉取 ----
  ipcMain.handle(IPC.getBindingsView, (_e, characterId) =>
    typeof characterId === "number" ? buildBindingsView(d, characterId) : null
  )
  ipcMain.handle(IPC.getCharactersView, () => buildCharactersView(d))
  ipcMain.handle(IPC.getSettingsView, () => buildSettingsView(d))
  ipcMain.handle(IPC.getRuntimeView, () => buildRuntime(d))
  // 统计是回溯数据，不做推送：页面打开/切范围/聚焦时拉取
  ipcMain.handle(IPC.getStatsView, (_e, range) => {
    if (!isStatsRange(range)) throw new Error(`非法的统计范围：${String(range)}`)
    return d.stats.getView(range)
  })

  // ---- 角色详情页（显式按 characterId 作用，与激活解耦） ----
  ipcMain.handle(IPC.addAudio, async (_e, characterId, event) => {
    if (typeof characterId !== "number") return []
    const c = d.characters.get(characterId)
    const win = d.getMainWindow()
    // 只有 8 个可绑事件能建绑定；越界的（高频工具事件 / 压缩 / 子代理 …）一律不接
    if (win && c && isBindable(event)) {
      const picked = await dialog.showOpenDialog(win, {
        title: "选择音频文件",
        defaultPath: lastDirDefault(d.settings, "audio"),
        properties: ["openFile", "multiSelections"],
        filters: [{ name: "音频", extensions: AUDIO_EXT }],
      })
      if (!picked.canceled && picked.filePaths.length > 0) {
        d.settings.setLastDir("audio", path.dirname(picked.filePaths[0]))
        d.library.importAndBind(picked.filePaths, characterId, event)
      }
    }
    return buildBindingsView(d, characterId)?.bindings ?? []
  })

  ipcMain.handle(IPC.removeAudio, (_e, bindingId) => {
    if (typeof bindingId !== "number") return []
    const binding = d.events.getBinding(bindingId)
    if (binding) d.library.removeBinding(bindingId)
    return binding
      ? (buildBindingsView(d, binding.characterId)?.bindings ?? [])
      : []
  })

  ipcMain.handle(IPC.updateAudioLabel, (_e, bindingId, label) => {
    if (typeof bindingId !== "number" || typeof label !== "string") {
      throw new Error("非法参数")
    }
    const binding = d.events.getBinding(bindingId)
    if (!binding) throw new Error(`绑定不存在：${bindingId}`)
    d.events.updateLabel(bindingId, label.trim())
    return buildBindingsView(d, binding.characterId)?.bindings ?? []
  })

  ipcMain.handle(IPC.preview, (_e, bindingId) => {
    const clip = d.events.getBinding(bindingId)
    if (clip)
      d.processor.preview(clip.characterId, clip.path, d.settings.getGuard())
  })

  ipcMain.handle(IPC.setCharacterEventAi, (_e, characterId, enabled) => {
    if (typeof characterId !== "number" || typeof enabled !== "boolean") {
      throw new Error("非法参数")
    }
    const view = buildBindingsView(d, characterId)
    if (!view) throw new Error("角色不存在")
    // 只在「开启」时拦：配置被事后删掉的角色允许关掉开关
    if (enabled && view.eventAi.missing.length > 0) {
      const labels = view.eventAi.missing.map((m) => EVENT_AI_MISSING_LABEL[m])
      throw new Error(`开启前请先配置${labels.join("、")}`)
    }
    d.settings.setCharacterEventAi(characterId, enabled)
    return buildBindingsView(d, characterId)
  })

  // ---- 设置页 ----
  // 切换当前 Agent：改门控指针，并幂等安装目标 Agent 的 hook。
  // 安装失败不阻断切换（用户仍能配置界面/角色），以 hookWarning 交渲染进程 toast。
  ipcMain.handle(IPC.setCurrentAgent, (_e, agent): SetCurrentAgentResult => {
    if (!isAgentId(agent)) throw new Error("未知的 Agent")
    d.settings.setCurrentAgent(agent)
    d.onCurrentAgentChanged()
    let hookWarning: string | null = null
    try {
      const warnings = d.characterService.ensureHooks(agent)
      if (warnings.length > 0) hookWarning = `已切换到 ${agent}：${warnings.join("；")}`
    } catch (e) {
      console.warn(`[tomo] 切换 Agent 时安装 hook 失败（${agent}）`, e)
      hookWarning = `已切换到 ${agent}，但 hook 写入失败：${
        e instanceof Error ? e.message : String(e)
      }`
    }
    return { settings: buildSettingsView(d), hookWarning }
  })

  // 手动移除当前 Agent 的 hook：临时操作，不持久化；下次启动/切 Agent 会重装
  ipcMain.handle(IPC.removeCurrentAgentHooks, () => {
    d.characterService.uninstallHooksForCurrentAgent()
  })

  ipcMain.handle(IPC.setGuard, (_e, patch) => {
    if (patch && typeof patch === "object") {
      const p = patch as Partial<GuardSettings>
      if (typeof p.debounceSec === "number") {
        d.settings.setGuard({
          dedupWindowSec: clamp(Math.round(p.debounceSec), WINDOW_SEC_MIN, WINDOW_SEC_MAX),
        })
      }
      if (typeof p.cooldownSec === "number") {
        d.settings.setGuard({
          cooldownSec: clamp(Math.round(p.cooldownSec), WINDOW_SEC_MIN, WINDOW_SEC_MAX),
        })
      }
      if (typeof p.volume === "number") {
        d.settings.setGuard({ volume: clamp(p.volume, 0, 1) })
      }
      // 静音与三个滑块不同：它不进滑块那一路的连续回调，而是勾选时一次——所以只在这里
      // 通知一次托盘与其它窗口。滑块每拖一格都通知，等于拖着鼠标重建几十遍托盘菜单
      if (typeof p.muted === "boolean") {
        d.settings.setGuard({ muted: p.muted })
        d.onSettingsChanged()
      }
    }
    return buildSettingsView(d).guard
  })

  // 桌面宠物总开关（设置页入口）。它只改"宠物窗口该不该在"，
  // 与角色/身体无关——所以走 onSettingsChanged（重算显隐 + 刷新托盘勾选态），
  // 而不是 onCharactersChanged（那个的前提是角色集合变了）
  ipcMain.handle(IPC.setPetVisible, (_e, visible) => {
    if (typeof visible !== "boolean") throw new Error("非法的宠物显示开关")
    d.settings.setPetVisible(visible)
    d.onSettingsChanged()
    return buildSettingsView(d)
  })

  ipcMain.handle(IPC.setPetToolbarPosition, (_e, position) => {
    if (!isPetToolbarPosition(position)) throw new Error("非法的悬停操作栏位置")
    d.settings.setPetToolbarPosition(position)
    d.onSettingsChanged()
    return buildSettingsView(d)
  })

  ipcMain.handle(IPC.setPetScale, (_e, scale) => {
    if (!isPetScale(scale)) throw new Error("非法的宠物大小")
    d.settings.setPetScale(scale)
    d.onPetScaleChanged()
    return buildSettingsView(d)
  })

  ipcMain.handle(IPC.setPetBubbleStyle, (_e, style) => {
    if (!isPetBubbleStyle(style)) throw new Error("非法的气泡样式")
    d.settings.setPetBubbleStyle(style)
    d.onSettingsChanged()
    return buildSettingsView(d)
  })

  ipcMain.handle(IPC.setPetBubbleFont, (_e, font) => {
    if (!isPetBubbleFont(font)) throw new Error("非法的气泡字体")
    d.settings.setPetBubbleFont(font)
    d.onSettingsChanged()
    return buildSettingsView(d)
  })

  ipcMain.handle(IPC.setPetBubbleFontSize, (_e, fontSize) => {
    if (!isPetBubbleFontSize(fontSize)) throw new Error("非法的气泡字号")
    d.settings.setPetBubbleFontSize(fontSize)
    d.onSettingsChanged()
    return buildSettingsView(d)
  })

  ipcMain.handle(IPC.setPetOutlineStyle, (_e, style) => {
    if (!isPetOutlineStyle(style)) throw new Error("非法的描边样式")
    d.settings.setPetOutlineStyle(style)
    d.onSettingsChanged()
    return buildSettingsView(d)
  })

  // 开机自启：设置是唯一权威，写库的同时重写系统登录项。
  // 登录启动必须带 --hidden，否则每次开机都会把管理界面弹到用户面前
  ipcMain.handle(IPC.setAutostart, (_e, enabled) => {
    if (typeof enabled !== "boolean") throw new Error("非法的开机自启开关")
    if (!app.isPackaged) throw new Error("开发模式不支持开机自启")
    d.settings.setAutostart(enabled)
    applyAutostart(enabled)
    d.onSettingsChanged()
    return buildSettingsView(d)
  })

  // 忘掉宠物上次的停靠位置并把它搬回来。**两件事都要做**：只清库要等重启才生效，
  // 只搬窗口则下次启动又回到屏幕外——库和窗口是同一份状态的两处投影
  ipcMain.handle(IPC.resetPetPosition, () => {
    d.settings.clearPetPosition()
    d.onPetPositionReset()
  })

  // ---- 3.0 模型配置 ----
  // 所有 handler 只回 ModelSettingsView（model.hasKey），没有任何回传 Key 的通道
  ipcMain.handle(IPC.getModelSettings, () => d.modelSettings.view())

  ipcMain.handle(IPC.saveModel, (_e, input) => {
    if (!input || typeof input !== "object") throw new Error("非法参数")
    const view = d.modelSettings.saveModel(input as SaveModelInput)
    d.onChatBootstrapChanged()
    return view
  })

  ipcMain.handle(IPC.deleteModel, (_e, id) => {
    if (typeof id !== "string" || !id) throw new Error("非法参数")
    const view = d.modelSettings.deleteModel(id)
    d.onChatBootstrapChanged()
    return view
  })

  ipcMain.handle(IPC.testModel, (_e, input) => {
    if (!input || typeof input !== "object") {
      throw new Error("非法参数")
    }
    // test 不落库；注册表自己校验模型形状并归一错误
    return d.modelSettings.testModel(input as ModelTestInput)
  })

  // ---- P1 语音模型（全局共用；Key 只回 hasKey） ----
  ipcMain.handle(IPC.getTtsSettings, () => d.ttsSettings.view())

  ipcMain.handle(IPC.saveTtsEntry, (_e, input) => {
    if (!isSaveTtsEntryInput(input)) throw new Error("非法参数")
    return d.ttsSettings.saveEntry(input)
  })

  ipcMain.handle(IPC.deleteTtsEntry, (_e, id) => {
    if (typeof id !== "string" || !id) throw new Error("非法参数")
    return d.ttsSettings.deleteEntry(id)
  })

  ipcMain.handle(IPC.testTtsEntry, (_e, input) => {
    if (!isSaveTtsEntryInput(input)) throw new Error("非法参数")
    return d.ttsSettings.testEntry(input)
  })

  // ---- 角色通话的语音识别（ASR） ----
  ipcMain.handle(IPC.getAsrSettings, () => d.asrSettings.view())

  ipcMain.handle(IPC.saveAsrVendor, (_e, input) => {
    if (!isSaveAsrVendorInput(input)) throw new Error("非法参数")
    return d.asrSettings.saveVendor(input)
  })

  ipcMain.handle(IPC.deleteAsrVendor, (_e, vendor) => {
    if (!isAsrVendorId(vendor)) throw new Error("非法参数")
    return d.asrSettings.deleteVendor(vendor)
  })

  ipcMain.handle(IPC.testAsrVendor, (_e, input) => {
    if (!isSaveAsrVendorInput(input)) throw new Error("非法参数")
    return d.asrSettings.testVendor(input)
  })

  ipcMain.handle(IPC.setAsrDefaultVendor, (_e, vendor) => {
    if (vendor !== null && !isAsrVendorId(vendor)) throw new Error("非法参数")
    return d.asrSettings.setDefaultVendor(vendor)
  })

  ipcMain.handle(IPC.useModel, (_e, id) => {
    if (typeof id !== "string" || !id) throw new Error("非法参数")
    const view = d.modelSettings.useModel(id)
    d.onChatBootstrapChanged()
    return view
  })

  ipcMain.handle(IPC.setSummaryModel, (_e, id) => {
    if (id !== null && (typeof id !== "string" || !id)) {
      throw new Error("非法参数")
    }
    const view = d.modelSettings.setSummaryModel(id)
    d.onChatBootstrapChanged()
    return view
  })

  ipcMain.handle(IPC.setEmotionModel, (_e, id) => {
    if (id !== null && (typeof id !== "string" || !id)) {
      throw new Error("非法参数")
    }
    return d.modelSettings.setEmotionModel(id)
  })

  ipcMain.handle(IPC.setEventModel, (_e, id) => {
    if (id !== null && (typeof id !== "string" || !id)) {
      throw new Error("非法参数")
    }
    return d.modelSettings.setEventModel(id)
  })

  // 工作快照注入开关：只影响下一轮 Prompt；调用方拿返回值刷新自己即可
  ipcMain.handle(IPC.setWorkSnapshot, (_e, enabled) => {
    if (typeof enabled !== "boolean") throw new Error("非法的工作快照开关")
    d.settings.setWorkSnapshotEnabled(enabled)
    return buildSettingsView(d)
  })

  // 多气泡回复：只影响新生成，历史消息按已存的段显示
  ipcMain.handle(IPC.setMultiBubble, (_e, enabled) => {
    if (typeof enabled !== "boolean") throw new Error("非法的多气泡开关")
    d.settings.setMultiBubbleEnabled(enabled)
    return buildSettingsView(d)
  })

  // 搭话开关：调度器每次轮询/定时器触发时都会读它；关闭后不再发起新的搭话
  ipcMain.handle(IPC.setNudgeEnabled, (_e, enabled) => {
    if (typeof enabled !== "boolean") throw new Error("非法的搭话开关")
    d.settings.setNudgeEnabled(enabled)
    return buildSettingsView(d)
  })

  // 主题跟随：聊天窗口从启动数据里读这个开关，改完必须让它重拉，否则要等下次切换角色才生效
  ipcMain.handle(IPC.setCharacterTheme, (_e, enabled) => {
    if (typeof enabled !== "boolean") throw new Error("非法的主题跟随开关")
    d.settings.setCharacterThemeEnabled(enabled)
    d.onChatBootstrapChanged()
    return buildSettingsView(d)
  })

  // 摘要触发阈值：只影响下一轮生成后的判断，不需要通知聊天窗口
  ipcMain.handle(IPC.setSummaryTriggerPercent, (_e, percent) => {
    d.settings.setSummaryTriggerPercent(percent)
    return buildSettingsView(d)
  })

  ipcMain.handle(IPC.setSummaryKeepMessages, (_e, count) => {
    d.settings.setSummaryKeepMessages(count)
    return buildSettingsView(d)
  })

  // 打开当前 Agent 的 hook 配置文件所在目录并选中该文件（文件尚不存在时只打开目录）
  ipcMain.handle(IPC.openConfigFolder, async (_e, agent) => {
    if (!isAgentId(agent)) throw new Error("未知的 Agent")
    const adapter = d.adapters.get(agent)
    if (!adapter) throw new Error(`Agent 未接入：${agent}`)
    shell.showItemInFolder(adapter.configFile)
  })

  // 打开指定角色的私有目录（userData/characters/<id>）；不存在则先创建
  ipcMain.handle(IPC.openCharacterFolder, async (_e, characterId) => {
    if (
      typeof characterId !== "number" ||
      !Number.isInteger(characterId) ||
      characterId <= 0
    ) {
      throw new Error("非法的角色 id")
    }
    const dir = characterDir(d.charactersRoot, characterId)
    fs.mkdirSync(dir, { recursive: true })
    const err = await shell.openPath(dir)
    if (err) throw new Error(`打开角色文件夹失败：${err}`)
  })

  // ---- 角色管理 ----
  ipcMain.handle(IPC.createCharacter, (_e, name) => {
    if (typeof name !== "string" || !name.trim()) {
      throw new Error("角色名不能为空")
    }
    d.characterService.create(name.trim())
    return afterCharacterChange(d)
  })

  ipcMain.handle(IPC.renameCharacter, (_e, characterId, name) => {
    if (
      typeof characterId !== "number" ||
      typeof name !== "string" ||
      !name.trim()
    ) {
      throw new Error("角色名不能为空")
    }
    d.characterService.rename(characterId, name.trim())
    return buildCharactersView(d)
  })

  ipcMain.handle(IPC.deleteCharacter, (_e, characterId) => {
    if (typeof characterId !== "number") throw new Error("非法的角色 id")
    if (!d.characters.get(characterId)) throw new Error(`角色不存在：${characterId}`)
    d.characterService.remove(characterId)
    // 语音是派生数据：DB/角色目录删成功后再清 chat-audio，失败只 warn
    d.voiceService.removeCharacter(characterId)
    return afterCharacterChange(d)
  })

  ipcMain.handle(IPC.copyCharacter, (_e, characterId) => {
    if (typeof characterId !== "number") throw new Error("非法的角色 id")
    if (!d.characters.get(characterId)) throw new Error(`角色不存在：${characterId}`)
    d.characterService.copy(characterId)
    return afterCharacterChange(d)
  })

  ipcMain.handle(IPC.activateCharacter, (_e, characterId) => {
    if (characterId === null) d.characterService.deactivate()
    else if (typeof characterId === "number") d.characterService.activate(characterId)
    else throw new Error("非法参数")
    return afterCharacterChange(d)
  })

  // 角色卡「打开聊天」：只把聊天窗口定位到该角色，不改激活指针（激活走启用/停用）
  ipcMain.handle(IPC.openChat, (_e, characterId) => {
    if (typeof characterId !== "number" || !Number.isInteger(characterId)) {
      throw new Error("非法的角色 id")
    }
    if (!d.characters.get(characterId)) {
      throw new Error(`角色不存在：${characterId}`)
    }
    d.openChatWindow(characterId)
    return buildCharactersView(d)
  })

  // 侧边栏「聊天」：只负责把聊天窗口叫出来，不改查看/激活（null = 保持当前查看角色）
  ipcMain.handle(IPC.openChatWindow, () => {
    d.openChatWindow(null)
  })

  // AI 模式缺音色：语音是每角色配置，不需要先把该角色激活
  ipcMain.handle(IPC.openChatVoiceSettings, (_e, characterId) => {
    if (typeof characterId !== "number" || !Number.isInteger(characterId)) {
      throw new Error("非法的角色 id")
    }
    const character = d.characters.get(characterId)
    if (!character) throw new Error(`角色不存在：${characterId}`)
    d.openChatVoiceSettings({
      characterId,
      characterName: character.name,
    })
  })

  // 人格整段替换：渲染进程传纯文本；null/空白 = 清除并回退内核提示词。
  // 类型在主进程再验一次——IPC 边界不信任调用方。
  ipcMain.handle(IPC.setCharacterPersona, (_e, characterId, persona) => {
    if (typeof characterId !== "number") throw new Error("非法的角色 id")
    if (!d.characters.get(characterId)) throw new Error(`角色不存在：${characterId}`)
    if (persona !== null && typeof persona !== "string") {
      throw new Error("人格必须是文本或 null")
    }
    d.characterService.setPersona(characterId, persona)
    return buildBindingsView(d, characterId)
  })

  // 导入 CCv2/V3 角色卡（JSON / PNG 的 chara、ccv3 tEXt）：整段替换人格，不建角色。
  // 覆盖确认在渲染进程做（它知道当前有没有人格/未保存草稿）；这里只管解析与落库。
  ipcMain.handle(IPC.importCharacterCard, async (_e, characterId) => {
    if (typeof characterId !== "number") throw new Error("非法的角色 id")
    if (!d.characters.get(characterId)) throw new Error(`角色不存在：${characterId}`)
    const persona = await pickCharacterCard(d.settings, d.getMainWindow())
    if (persona === null) return null
    d.characterService.setPersona(characterId, persona)
    return buildBindingsView(d, characterId)
  })

  // 更换身体：从宠物包（.zip / 1.0 存量 .tomochar / PetDex zip）里取身体段覆盖角色目录。
  // 只有包文件一条路——散开的 PetDex 目录请先压成 zip。
  // 音频绑定与激活状态一概不动——换的是外观，不是这只角色的身份。
  ipcMain.handle(IPC.setCharacterBody, async (_e, characterId) => {
    if (typeof characterId !== "number") throw new Error("非法的角色 id")
    if (!d.characters.get(characterId)) throw new Error(`角色不存在：${characterId}`)
    const win = d.getMainWindow()
    if (!win) return null

    const picked = await dialog.showOpenDialog(win, {
      title: "选择宠物包",
      defaultPath: lastDirDefault(d.settings, "package"),
      properties: ["openFile"],
      // tomochar 是 1.0 存量后缀，导入侧继续认；判定从来看内容，不看后缀
      filters: [{ name: "宠物包", extensions: ["tomochar", "zip"] }],
    })
    // 取消选择返回 null，渲染进程据此不弹成功提示
    if (picked.canceled || picked.filePaths.length === 0) return null
    const pickedPath = picked.filePaths[0]
    d.settings.setLastDir("package", path.dirname(pickedPath))

    d.body.write(characterId, d.archive.extractBodyFromPackage(pickedPath))
    return afterCharacterChange(d)
  })

  // 本机已安装的 PetDex 宠物；每次调用重扫（用户是在 tomo 之外跑 install 的）
  ipcMain.handle(IPC.listInstalledPets, () => d.petdex.list())

  // 各 Agent 的制作工具安装状态；每次调用重扫（用户可能在 tomo 之外手改/手删 skill 目录）
  ipcMain.handle(IPC.listMakerTools, () => d.makerTools.list(d.adapters))

  // 渲染进程只传 agent，永不传路径；非法 id 直接拒
  ipcMain.handle(IPC.installMakerTools, (_e, agent: unknown) => {
    if (!isAgentId(agent)) throw new Error(`未知 Agent: ${String(agent)}`)
    return d.makerTools.install(d.adapters, agent)
  })

  /**
   * 用某只已安装宠物覆盖角色身体。
   *
   * **渲染进程只给 (来源, slug)，不给路径**——路径由主进程自己拼（`dirOf` 判 slug 是否安全）。
   * 让渲染进程传路径就等于把「读哪个目录」的决定权交出去，而这个协议（tomo-res://petdex）
   * 本来就只该放行那两个根本身。
   *
   * 校验必须在写之前：`extractBodyFromDir` 会在这里抛错，`body.write` 根本没被执行到。
   */
  ipcMain.handle(IPC.setCharacterBodyFromPet, (_e, characterId, source, slug) => {
    if (typeof characterId !== "number") throw new Error("非法的角色 id")
    if (!d.characters.get(characterId)) throw new Error(`角色不存在：${characterId}`)
    if (!isPetdexSource(source)) throw new Error("未知的宠物来源")
    const dir = d.petdex.dirOf(source, slug)
    if (dir === null) throw new Error(`非法的宠物目录名：${slug}`)

    d.body.write(characterId, d.archive.extractBodyFromDir(dir))
    return afterCharacterChange(d)
  })

  ipcMain.handle(IPC.openPetdexGallery, () => shell.openExternal(PETDEX_GALLERY_URL))

  ipcMain.handle(IPC.exportCharacter, async (_e, characterId) => {
    if (typeof characterId !== "number") throw new Error("非法的角色 id")
    const c = d.characters.get(characterId)
    const win = d.getMainWindow()
    if (!c) throw new Error(`角色不存在：${characterId}`)
    if (!win) return false
    const picked = await dialog.showSaveDialog(win, {
      title: "导出角色",
      defaultPath: path.join(
        lastDirDefault(d.settings, "package") ?? "",
        `${c.name}.zip`,
      ),
      filters: [{ name: "tomo 角色包", extensions: ["zip"] }],
    })
    if (picked.canceled || !picked.filePath) return false
    d.settings.setLastDir("package", path.dirname(picked.filePath))
    d.archive.exportCharacter(characterId, picked.filePath)
    return true
  })

  ipcMain.handle(IPC.importCharacters, async () => {
    const win = d.getMainWindow()
    if (!win) return null
    const picked = await dialog.showOpenDialog(win, {
      title: "导入角色包",
      defaultPath: lastDirDefault(d.settings, "package"),
      properties: ["openFile", "multiSelections"],
      // tomochar 同上：1.0 存量包必须还能选得中，别当残留清理掉
      filters: [{ name: "角色包 / 宠物包", extensions: ["tomochar", "zip"] }],
    })
    // 取消选择返回 null，让渲染进程与「导入成功」区分开（不弹成功 toast）
    if (picked.canceled || picked.filePaths.length === 0) return null
    d.settings.setLastDir("package", path.dirname(picked.filePaths[0]))
    const failures: string[] = []
    for (const file of picked.filePaths) {
      try {
        d.archive.importCharacter(file)
      } catch (err) {
        console.error(`[tomo] 导入角色失败：${file}`, err)
        failures.push(
          `${path.basename(file)}：${err instanceof Error ? err.message : String(err)}`
        )
      }
    }
    if (failures.length > 0) throw new Error(failures.join("\n"))
    return afterCharacterChange(d)
  })

  // ---- 角色库（市场）：下载的包文件以内存数据导入，不经文件对话框 ----
  // 直链后缀（服务端目前仍是 .tomochar）不参与任何判定，见 CharacterArchiveService 的按内容分派
  ipcMain.handle(IPC.importCharacterPackage, (_e, data) => {
    if (!(data instanceof Uint8Array)) throw new Error("非法参数")
    d.archive.importCharacterFromBuffer(data)
    return afterCharacterChange(d)
  })

  // 上传角色包：跳转市场落地页（系统浏览器打开；URL 主进程写死，失败抛错由渲染进程 toast）
  ipcMain.handle(IPC.openUploadPage, () => shell.openExternal(UPLOAD_PAGE_URL))

  // ---- 播放窗口回报 ----
  ipcMain.on(IPC.playerReady, () => d.player.markReady())
  ipcMain.on(IPC.playerError, (_e, playId, message) =>
    d.player.reportError(playId, message)
  )
  ipcMain.on(IPC.ended, (_e, playId) => {
    const owner = d.player.notifyEnded(playId)
    if (owner === null) return
    if (owner === "quick") {
      d.quickChat?.onAudioEnded(playId)
      return
    }
    // 事件语音结束，但快速呈现已接管：续播与清气泡都归它管
    if (d.quickChat?.isPresenting()) return
    d.processor.onEnded(d.settings.getGuard())
  })

  // ---- 软件更新（未配置更新源时 updater 为 null：返回 supported=false 的只读视图） ----
  ipcMain.handle(
    IPC.getUpdateView,
    (): UpdateView =>
      d.updater?.view() ?? {
        currentVersion: app.getVersion(),
        supported: false,
        forced: false,
        installMode: "auto",
        status: { state: "idle" },
      },
  )
  // 手动检查：失败抛错由渲染进程 toast（启动自动检查的失败在 UpdateService.start 内消化）
  ipcMain.handle(IPC.checkUpdate, () => d.updater?.check() ?? null)
  ipcMain.handle(IPC.getChangelog, () => d.changelog?.get() ?? null)
  ipcMain.handle(IPC.downloadUpdate, (_e, source?: unknown) => {
    if (source !== undefined && source !== "website" && source !== "github") {
      throw new Error(`非法的下载来源：${String(source)}`)
    }
    return d.updater?.download(source)
  })
  ipcMain.handle(IPC.quitAndInstallUpdate, () => d.updater?.quitAndInstall())

  /**
   * 宠物身体渲染失败推送：宠物窗口已留空（决策 19），窗口自己弹不出提示，
   * 原因必须送到管理界面——用户看到的是"宠物凭空消失"，不报出来就无从归因。
   */
  const broadcastPetError = (message: string) => {
    d.getMainWindow()?.webContents.send(IPC.petError, message)
  }

  /**
   * 设置项推送：托盘能在管理界面开着的时候改静音，不推的话设置页会停在旧值上。
   * 推的是**整份视图**而不是某个字段——消费方只需替换，不必自己拼差异。
   * 窗口隐藏时跳过，恢复显示时由主进程补刷。
   */
  const broadcastSettings = () => {
    const win = d.getMainWindow()
    if (!isVisibleWindow(win)) return
    win.webContents.send(IPC.settingsChanged, buildSettingsView(d))
  }

  app.on("before-quit", () => d.server.stop())
  /**
   * 角色列表推送。给**IPC 之外**改激活指针的地方用（托盘的「停用桌宠 / 开启「XX」」、
   * 桌宠右键的「停用桌宠」），它们拿不到 handler 的返回值，只能推。
   */
  const broadcastCharacters = () => {
    sendCharactersView(d, buildCharactersView(d))
  }

  return {
    broadcastRuntime,
    broadcastPetError,
    broadcastSettings,
    broadcastCharacters,
  }
}
