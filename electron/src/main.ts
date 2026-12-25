import fs from "node:fs"
import path from "node:path"

import { app, BrowserWindow, dialog, Menu, session, shell } from "electron"
import { autoUpdater } from "electron-updater"

import { applyAutostart, hasHiddenArg, isStartedHidden } from "./autostart"
import type { ChatStreamPush } from "../../src/shared/chat"
import { eventMeta, isBindable } from "../../src/shared/events"

import { AntigravityAdapter } from "./agent/AntigravityAdapter"
import { ClaudeCodeAdapter } from "./agent/ClaudeCodeAdapter"
import { CodeBuddyAdapter } from "./agent/CodeBuddyAdapter"
import type { AgentAdapter, AgentRegistry } from "./agent/AgentAdapter"
import type {
  AgentId,
  NavigateTarget,
  UpdateView,
} from "../../src/shared/types"
import { CodexAdapter } from "./agent/CodexAdapter"
import { CopilotAdapter } from "./agent/CopilotAdapter"
import { CursorAdapter } from "./agent/CursorAdapter"
import { DshAdapter } from "./agent/DshAdapter"
import { GeminiAdapter } from "./agent/GeminiAdapter"
import { GrokAdapter } from "./agent/GrokAdapter"
import { KimiCodeAdapter } from "./agent/KimiCodeAdapter"
import { KiroAdapter } from "./agent/KiroAdapter"
import { MinimaxAdapter } from "./agent/MinimaxAdapter"
import { OpencodeAdapter } from "./agent/OpencodeAdapter"
import { PiAdapter } from "./agent/PiAdapter"
import { QoderAdapter } from "./agent/QoderAdapter"
import { QwenCodeAdapter } from "./agent/QwenCodeAdapter"
import { TraeAdapter } from "./agent/TraeAdapter"
import { WindsurfAdapter } from "./agent/WindsurfAdapter"
import { ZcodeAdapter } from "./agent/ZcodeAdapter"
import { AffinityService } from "./affinity/AffinityService"
import { AudioPlayer } from "./audio/AudioPlayer"
import { createChatService } from "./chat/ChatService"
import { MemoryService } from "./chat/MemoryService"
import { ChatWindow } from "./chat/ChatWindow"
import { registerChatIpc } from "./chat/chat-ipc"
import { NudgeScheduler } from "./chat/NudgeScheduler"
import { EmotionService } from "./chat/EmotionService"
import { ModelSettingsService } from "./chat/ModelSettingsService"
import { openExternalHttpUrl } from "./external-url"
import { AnthropicProvider, createAnthropicClientFactory } from "./chat/provider/AnthropicProvider"
import { OllamaProvider } from "./chat/provider/OllamaProvider"
import { OpenAICompatibleProvider, createOpenAIClientFactory } from "./chat/provider/OpenAICompatibleProvider"
import { OpenAIResponsesProvider } from "./chat/provider/OpenAIResponsesProvider"
import { ProviderRegistry } from "./chat/provider/ProviderRegistry"
import { ChatAudioStore } from "./chat/tts/ChatAudioStore"
import { TtsRegistry } from "./chat/tts/TtsRegistry"
import { TtsService } from "./chat/tts/TtsService"
import { TtsSettingsService } from "./chat/tts/TtsSettingsService"
import { AsrSettingsService } from "./chat/asr/AsrSettingsService"
import { AsrRegistry } from "./chat/asr/AsrRegistry"
import { CallService } from "./chat/call/CallService"
import { SummaryService } from "./chat/SummaryService"
import { TokenEstimator } from "./chat/TokenEstimator"
import { systemFetch } from "./system-fetch"
import { CharacterFileProtocol } from "./CharacterFileProtocol"
import { openDatabase } from "./database/db"
import { AffinityRepository } from "./database/repository/AffinityRepository"
import { CharacterRepository } from "./database/repository/CharacterRepository"
import { EventNoticeRepository } from "./database/repository/EventNoticeRepository"
import { EventRepository } from "./database/repository/EventRepository"
import { MessageRepository } from "./database/repository/MessageRepository"
import { SessionRepository } from "./database/repository/SessionRepository"
import { MemoryRepository } from "./database/repository/MemoryRepository"
import { SettingsRepository } from "./database/repository/SettingsRepository"
import { StatsRepository } from "./database/repository/StatsRepository"
import { StickerRepository } from "./database/repository/StickerRepository"
import { EventAudioStore } from "./event/ai/EventAudioStore"
import { EventNoticeService } from "./event/ai/EventNoticeService"
import { AudioMatcher } from "./event/AudioMatcher"
import { EventBus } from "./event/EventBus"
import { EventProcessor } from "./event/EventProcessor"
import { WorkSnapshotService } from "./event/WorkSnapshotService"
import { registerIpc } from "./ipc"
import { IPC } from "./ipc-channels"
import { HookServer } from "./server"
import { StatsService } from "./stats/StatsService"
import type { PetActionTarget } from "../../src/shared/pet-action"
import { PetStateMachine } from "./pet/PetStateMachine"
import { PetWindow } from "./pet/PetWindow"
import { PetBubbleBroker } from "./quick-chat/PetBubbleBroker"
import { QuickChatController } from "./quick-chat/QuickChatController"
import { QuickChatPresenter } from "./quick-chat/QuickChatPresenter"
import { QuickChatWindow } from "./quick-chat/QuickChatWindow"
import { registerQuickChatIpc } from "./quick-chat/quick-chat-ipc"
import {
  DEFAULT_PET_SCALE,
  PET_OUTLINE_STYLES,
  PET_OUTLINE_STYLE_LABEL,
  PET_TOOLBAR_POSITIONS,
  petBubbleTone,
  type PetBubbleTone,
  type PetToolbarPosition,
} from "../../src/shared/pet"
import { IDLE_TICK_MS } from "../../src/shared/pet-action"
import { UPDATE_BASE_URL } from "../../src/shared/urls"
import { AudioLibraryService } from "./service/AudioLibraryService"
import { CharacterArchiveService } from "./service/CharacterArchiveService"
import { CharacterBodyService } from "./service/CharacterBodyService"
import { CharacterService } from "./service/CharacterService"
import { PetdexLibraryService } from "./service/PetdexLibraryService"
import { MakerToolsService } from "./service/MakerToolsService"
import { StickerService } from "./service/StickerService"
import { TomoTray } from "./tray"
import {
  ChangelogService,
  changelogUrlForUpdateSource,
} from "./changelog/ChangelogService"
import { GateService } from "./updater/GateService"
import { MacUpdateService } from "./updater/MacUpdateService"
import { UpdateService } from "./updater/UpdateService"
import type { NativePrompt, UpdaterService } from "./updater/UpdaterService"
import { attachWindowChrome, registerWindowChromeIpc } from "./window-chrome"

const DEV_SERVER_URL = process.env.VITE_DEV_SERVER_URL || "http://localhost:8666"
// Windows 走 electron-updater 自动下载安装；macOS 走「检查清单 + 浏览器下载手动安装」
// （ad-hoc 签名无法通过 Squirrel.Mac 自更新）。平台限制见 docs/更新机制.md「已知限制」。
const UPDATES_ENABLED =
  app.isPackaged &&
  UPDATE_BASE_URL !== "" &&
  (process.platform === "win32" || process.platform === "darwin")

/** 登录自启拉起：只起托盘 + 宠物，不弹管理窗口 */
let START_HIDDEN = false

CharacterFileProtocol.registerScheme()

let mainWindow: BrowserWindow | null = null
let mainWindowReady = false
let mainWindowLoadPromise: Promise<void> | null = null
let ensureMainWindowImpl: (() => void) | null = null
/** 闸门拦截后置为 true：UpdateService 进入强制更新模式 */
let updateForced = false
/** true 时窗口的 close 不再被拦成 hide——退出流程必须能真的关窗（决策 35） */
let isQuitting = false
/** 托盘可用时应用应常驻后台：--hidden 尚未创建管理窗时销毁空闲小窗不能触发退出 */
let hasTray = false

/** 把管理界面叫回来：托盘、Dock、第二次启动都走它；--hidden 启动时按需懒创建 */
function showMainWindow() {
  if (!mainWindow) ensureMainWindowImpl?.()
  if (!mainWindow) return
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
}

async function waitForDevServer(url: string, retries = 30): Promise<boolean> {
  let lastError: unknown = null
  for (let i = 0; i < retries; i++) {
    try {
      const res = await fetch(url, { method: "HEAD" })
      if (res.ok) return true
    } catch (e) {
      lastError = e
    }
    await new Promise((r) => setTimeout(r, 500))
  }
  console.error(`[tomo] 等待 dev server 超时，最后一次错误：`, lastError)
  return false
}

async function boot(gatePromise: Promise<boolean>) {
  // 自绘窗口控制（缩放/最大化/最小化）全局只注册一次；窗口创建后再 attach
  registerWindowChromeIpc()

  const userData = app.getPath("userData")
  // 每个角色一个私有目录 userData/characters/<id>/，内嵌音频按 uuid 条目名存放
  const charactersRoot = path.join(userData, "characters")
  fs.mkdirSync(charactersRoot, { recursive: true })
  // 聊天语音单独一个根：按消息生命周期清理，不随角色包/角色复制走
  const chatAudioRoot = path.join(userData, "chat-audio")
  fs.mkdirSync(chatAudioRoot, { recursive: true })
  // 事件通知语音单独一个根：生命周期跟随事件会话（3 小时/20 轮、切角色清空）
  const eventAudioRoot = path.join(userData, "event-audio")
  fs.mkdirSync(eventAudioRoot, { recursive: true })

  const db = openDatabase(path.join(userData, "tomo.db"), { chatAudioRoot })
  app.once("will-quit", () => {
    try {
      db.$client.pragma("optimize")
      db.$client.close()
    } catch (err) {
      console.warn("[tomo] 关闭数据库失败：", err)
    }
  })
  const characters = new CharacterRepository(db)
  const events = new EventRepository(db)
  const sessions = new SessionRepository(db)
  const messages = new MessageRepository(db)
  const settings = new SettingsRepository(db)
  const stickerRepository = new StickerRepository(db)
  const memoryRepository = new MemoryRepository(db)
  // 亲密度：只存累计分值，阶段由共享阈值派生。计分完成推聊天窗口更新徽章；
  // 窗口在下方创建，先用占位把环解开（与 broadcastRuntime 同一手法）
  let emitChatStream: (event: ChatStreamPush) => void = () => {}
  const affinity = new AffinityService({
    affinity: new AffinityRepository(db),
    characters,
    onChange: (change) => {
      emitChatStream({
        type: "affinity",
        characterId: change.view.characterId,
        view: change.view,
        previousStage: change.previousStage,
        unlocked: change.unlocked,
      })
    },
  })
  settings.seedDefaults()
  // 统计：明细写入 + 页面视图；启动时顺手清理保留窗口之外的流水
  const stats = new StatsService({
    repo: new StatsRepository(db),
    currentAgent: () => settings.getCurrentAgent(),
  })
  // 3.0 模型配置：Provider 注册表负责网络/密钥/重试，服务层只做校验与持久化。
  // 四个适配器全部注入 systemFetch（Chromium 网络栈），聊天/摘要/情绪/连接测试
  // 都会跟随系统代理；本地 Ollama 由 Chromium 隐式绕过。
  const providerRegistry = new ProviderRegistry(settings, {
    anthropic: new AnthropicProvider(createAnthropicClientFactory(systemFetch)),
    "openai-compatible": new OpenAICompatibleProvider(
      createOpenAIClientFactory(systemFetch),
    ),
    "openai-responses": new OpenAIResponsesProvider(systemFetch),
    ollama: new OllamaProvider(systemFetch),
  })
  const modelSettings = new ModelSettingsService(settings, providerRegistry)
  // 语音模型（全局共用）+ 每角色音色；两家适配器只依赖注入的 fetch
  const ttsRegistry = new TtsRegistry(systemFetch)
  const ttsSettings = new TtsSettingsService(settings, characters, ttsRegistry)
  // 通话的语音识别配置：两家厂商 + 默认供应商；Key 与模型/TTS 同一套存储规则
  const asrRegistry = new AsrRegistry()
  const asrSettings = new AsrSettingsService(settings, asrRegistry)
  // 通话编排在 chatService 之后构造；流事件先过这里再决定是否喂给通话
  let callService: CallService | null = null
  const chatAudio = new ChatAudioStore(chatAudioRoot)
  const ttsService = new TtsService({
    settings: ttsSettings,
    registry: ttsRegistry,
    audio: chatAudio,
    // 搭话轮次的语音不推进亲密度（与 observeGeneration 的跳过保持一致）
    onVoice: (characterId, proactive) => {
      if (!proactive) affinity.observeVoice(characterId)
    },
  })
  // AI 模式：与聊天完全隔离的生成链路；事件线窗口与派生音频都跟随角色生命周期
  const eventNotices = new EventNoticeService({
    notices: new EventNoticeRepository(db),
    audio: new EventAudioStore(eventAudioRoot),
    characters,
    settings,
    models: modelSettings,
    providers: providerRegistry,
    voices: ttsSettings,
    tts: ttsRegistry,
    affinityStage: (characterId) => affinity.stage(characterId),
    onVoice: (characterId) => affinity.observeVoice(characterId),
    // 本地开发（未打包）把完整提示词打到主进程控制台：排查「AI 说得不对」时
    // 直接看模型实际收到了什么；正式包不输出，避免人格文本进用户日志
    logPrompt: app.isPackaged
      ? undefined
      : (prompt) => {
          console.log(
            [
              "[event-ai] 完整提示词",
              "",
              "[system]",
              prompt.system,
              "",
              prompt.messages
                .map((message) => `[${message.role}]\n${message.content}`)
                .join("\n\n"),
            ].join("\n"),
          )
        },
  })
  // 身体段（PetDex 的 pet.json + spritesheet）读写：磁盘约定、不进 DB（见 CharacterBodyService）
  const body = new CharacterBodyService(charactersRoot, characters)
  // 角色贴纸库；图片文件是事实，DB 只存元数据（见 StickerService）
  const stickers = new StickerService({
    repository: stickerRepository,
    charactersRoot,
  })
  // 聊天窗口先建（按需创建 BrowserWindow）；ChatService 的流事件全部推给它，
  // 窗口不存在时 ChatWindow.send 自动丢弃，生成内容仍由生成流水线落库
  let isChatBusy = () => false
  const chatWindow = new ChatWindow({
    settings,
    isQuitting: () => isQuitting,
    isBusy: () => isChatBusy(),
  })
  emitChatStream = (event) => chatWindow.send(event)
  // 工作快照：内存态，只由事件总线在「当前 Agent」门控之后喂入（切换 Agent 时 reset）
  const workSnapshot = new WorkSnapshotService()
  // 情绪分类：每轮回复完成后的后台调用，只推聊天窗口的小标签，不驱动桌宠
  const emotionService = new EmotionService({
    models: modelSettings,
    providers: providerRegistry,
    emit: (event) => chatWindow.send(event),
  })
  // 聊天与摘要共用同一个估算器（真实 usage 校准只写一份）
  const estimator = new TokenEstimator(settings)
  const summaryService = new SummaryService({
    sessions,
    messages,
    settings,
    models: modelSettings,
    providers: providerRegistry,
    estimator,
    emit: (event) => chatWindow.send(event),
  })
  const memoryService = new MemoryService({
    memories: memoryRepository,
    sessions,
    settings,
    emit: (event) => chatWindow.send(event),
  })
  const chatService = createChatService({
    sessions,
    messages,
    characters,
    settings,
    models: modelSettings,
    providers: providerRegistry,
    summaries: summaryService,
    // 设置关闭时整段不注入工作快照
    workContext: () =>
      settings.getWorkSnapshotEnabled() ? workSnapshot.formatForPrompt() : null,
    emotions: emotionService,
    characterSheetUrl: (id) => body.sheetUrl(id),
    characterBody: (id) => body.bodyDescriptor(id),
    stickers,
    audio: chatAudio,
    voices: ttsService,
    memories: memoryService,
    affinity,
    emit: (event) => {
      chatWindow.send(event)
      // 快速聊天窗口只关心自己那一轮的流事件（Presenter 按 requestId 过滤）
      forwardChatEvent(event)
      // 通话轮次：字幕/逐段合成都挂在同一条生成流上
      callService?.handleChatEvent(event)
    },
    // 搭话成功后让侧边栏重拉：未读圆点与预览都要跟上
    onNudgeSent: () => chatWindow.notifyBootstrapChanged(),
  })
  callService = new CallService({
    chat: chatService,
    messages,
    sessions,
    characters,
    models: modelSettings,
    asrSettings,
    asr: asrRegistry,
    ttsSettings,
    tts: ttsRegistry,
    emit: (event) => chatWindow.sendCall(event),
  })
  const calls = callService
  isChatBusy = () => chatService.hasActiveRuns() || calls.isActive()
  const interrupted = chatService.recoverInterrupted()
  if (interrupted > 0) {
    console.warn(`[chat] 已把 ${interrupted} 条遗留 streaming 消息标记为 failed`)
  }
  // 搭话调度：10 分钟轮询 + 到期后 0–15 分钟随机定时器；静默期不查库
  const nudgeScheduler = new NudgeScheduler({
    characters,
    sessions,
    messages,
    settings,
    affinity: { stage: (characterId) => affinity.stage(characterId) },
    chat: chatService,
  })
  nudgeScheduler.start()
  app.on("before-quit", () => nudgeScheduler.stop())
  app.on("before-quit", () => chatService.shutdown())
  app.on("before-quit", () => calls.shutdown())
  // 开机自启：设置是唯一权威（缺省 true，含从旧版本升级的用户）。
  // 登录后默认只启动后台功能，避免弹出管理界面（见 autostart.ts）。
  applyAutostart(settings.getAutostart())
  const claudeInstaller = new ClaudeCodeAdapter(userData)
  const codexInstaller = new CodexAdapter(userData)
  const opencodeInstaller = new OpencodeAdapter(userData)
  const cursorInstaller = new CursorAdapter(userData)
  const kimiCodeInstaller = new KimiCodeAdapter(userData)
  const copilotInstaller = new CopilotAdapter(userData)
  const grokInstaller = new GrokAdapter(userData)
  const geminiInstaller = new GeminiAdapter(userData)
  const antigravityInstaller = new AntigravityAdapter(userData)
  const windsurfInstaller = new WindsurfAdapter(userData)
  const codebuddyInstaller = new CodeBuddyAdapter(userData)
  const traeInstaller = new TraeAdapter(userData)
  const qwenCodeInstaller = new QwenCodeAdapter(userData)
  const qoderInstaller = new QoderAdapter(userData)
  const kiroInstaller = new KiroAdapter(userData)
  const zcodeInstaller = new ZcodeAdapter(userData)
  const piInstaller = new PiAdapter(userData)
  const minimaxInstaller = new MinimaxAdapter(userData)
  const dshInstaller = new DshAdapter(userData)
  // 真实可用的适配器注册表；新增 Agent 时在此注册（hook 集由 src/shared/events.ts 推导，无需在此配置）
  const adapters: AgentRegistry = new Map<AgentId, AgentAdapter>([
    [claudeInstaller.id, claudeInstaller],
    [codexInstaller.id, codexInstaller],
    [opencodeInstaller.id, opencodeInstaller],
    [cursorInstaller.id, cursorInstaller],
    [kimiCodeInstaller.id, kimiCodeInstaller],
    [copilotInstaller.id, copilotInstaller],
    [grokInstaller.id, grokInstaller],
    [geminiInstaller.id, geminiInstaller],
    [antigravityInstaller.id, antigravityInstaller],
    [windsurfInstaller.id, windsurfInstaller],
    [codebuddyInstaller.id, codebuddyInstaller],
    [traeInstaller.id, traeInstaller],
    [qwenCodeInstaller.id, qwenCodeInstaller],
    [qoderInstaller.id, qoderInstaller],
    [kiroInstaller.id, kiroInstaller],
    [zcodeInstaller.id, zcodeInstaller],
    [piInstaller.id, piInstaller],
    [minimaxInstaller.id, minimaxInstaller],
    [dshInstaller.id, dshInstaller],
  ])
  // 宠物窗口在下方创建；气泡下发先占位，等窗口就绪后接管（与 pushPetState 同一手法）
  let pushPetBubble: (
    text: string | null,
    sticky?: boolean,
    tone?: PetBubbleTone,
  ) => void = () => {}
  // 事件台词与快速聊天回复共用一个气泡，归属仲裁集中在 Broker
  const bubbleBroker = new PetBubbleBroker((text, sticky, tone) =>
    pushPetBubble(text, sticky, tone),
  )
  // 快速聊天在下方装配（依赖 ChatService / 播放器）；先留占位把环解开
  let isQuickPresenting = () => false
  let openQuickChat: () => void = () => {}
  let onQuickChatCharacterChanged: () => void = () => {}
  let forwardChatEvent: (event: ChatStreamPush) => void = () => {}
  const characterService = new CharacterService(
    characters,
    settings,
    adapters,
    charactersRoot,
    // 切角色/删角色 → 事件线作废：旧人格下的通知不能喂给新角色；粘性「…」一并清掉
    (id) => {
      eventNotices.clear(id)
      bubbleBroker.forceClear()
      onQuickChatCharacterChanged()
    },
  )
  // 各 Agent 有激活角色则重装 hook（幂等）：让升级后残留的旧转发器收敛到当前实现（含烘焙的映射表）
  characterService.syncHooks()
  // 本机已安装的 PetDex 宠物（只读扫描）：用户自己去 petdex.dev 挑、自己跑 CLI，
  // tomo 不联网、不代下，只把装好的找出来（决策 33）
  const petdex = new PetdexLibraryService({
    home: app.getPath("home"),
    codexHome: process.env.CODEX_HOME,
  })
  // 角色制作工具（make-character + tomo-hatch-pet 一对 skill）的分发。
  // 内置资源根双态：打包态在 resources/skills（extraResources，asar 外——.py 要被子进程
  // Python spawn）；开发态 main.cjs 在 <repo>/electron/ 下，直接读仓库根的 skills/
  const appVersion = app.getVersion()
  const makerTools = new MakerToolsService({
    bundledSkillsRoot: app.isPackaged
      ? path.join(process.resourcesPath, "skills")
      : path.join(__dirname, "../skills"),
    bundledVersion: appVersion,
  })
  // 仅在 tomo 自身版本更新时自动覆盖已装且与内置不一致的副本；常规重启不打扰用户本地副本。
  // 没装过的不主动装（安装入口在制作页），单个 Agent 失败不拖累其余且保留版本号待下次启动重试
  const lastSyncedSkillsVersion = settings.getMakerToolsSyncedVersion()
  if (
    lastSyncedSkillsVersion !== appVersion &&
    makerTools.syncOnAppUpdate(adapters, lastSyncedSkillsVersion)
  ) {
    settings.setMakerToolsSyncedVersion(appVersion)
  }
  const archive = new CharacterArchiveService(
    charactersRoot,
    characters,
    events,
    characterService,
    body,
  )
  // registerIpc 需要它们；而它们的实现在 registerIpc 之后才拿到（先给空实现占位）
  let broadcastRuntime = () => {}
  let broadcastPetError: (message: string) => void = () => {}
  let broadcastSettings = () => {}
  let broadcastCharacters = () => {}

  const player = new AudioPlayer(() => broadcastRuntime())

  // tomo-res:// 协议：角色目录内资产（音频 / 图集 / 头像）的统一文件通道。
  // 外链白名单：仅放行该角色已引用的绝对路径（防渲染进程借协议读任意本地文件）
  new CharacterFileProtocol(
    charactersRoot,
    (characterId, absPath) => {
      const norm = path.resolve(absPath)
      return events
        .listBindingsForCharacter(characterId)
        .some((b) => path.isAbsolute(b.path) && path.resolve(b.path) === norm)
    },
    // petdex 那一支的目录解析只有一份（在服务里），协议不自己拼路径
    (source, slug) => petdex.dirOf(source, slug),
    chatAudioRoot,
    eventAudioRoot,
  ).register()

  const matcher = new AudioMatcher(events)
  const processor = new EventProcessor(
    settings,
    matcher,
    player,
    () => broadcastRuntime(),
    {
      isBusy: () => eventNotices.isBusy(),
      generate: (env) => eventNotices.generate(env),
    },
    (text, sticky, tone) => {
      if (text === null) bubbleBroker.clear("event")
      else bubbleBroker.show("event", text, sticky ?? false, tone ?? "normal")
    },
    // 事件终态统计（queued 由 EventProcessor 过滤，续播在 onEnded 补记）
    (entry) => stats.recordEvent(entry),
    () => isQuickPresenting(),
  )
  // 状态机到点要推窗口、窗口要回来问状态机该播什么，两者互相引用：
  // 先用空实现占位把环解开（同上面 broadcastRuntime 的手法）。占位期只有构造过程，
  // 瞬时态的闹钟最早也要等事件总线接上之后才会响，推不到空实现上
  let pushPetState: (state: PetActionTarget, variant?: number) => void = () => {}
  const petStates = new PetStateMachine({
    // 瞬时态闹钟到点：按此刻的基础态归位（播放期间可能已被别的事件带走过）
    onTransientEnd: (state) => pushPetState(state),
  })
  const petWindow = new PetWindow(settings, {
    // 窗口不持有状态的镜像：每次要补发（拖拽结束 / 页面就绪）都回来问状态机当时的真相，
    // 并让它在播的瞬时态重新计时（窗口是从头播的）
    resumeState: () => petStates.resume(),
    // 用户点击：播什么由状态机说了算（它会挡住不该被打断的 failed），窗口只转发
    clickPet: () => petStates.handleClick(),
    // 双击桌面宠物弹出快速聊天输入窗（渲染进程做 250ms 单/双击判定）
    onDoubleClick: () => openQuickChat(),
    activeCharacterName: () => {
      const id = settings.getActiveCharacter()
      return id === null ? null : (characters.get(id)?.name ?? null)
    },
    onToolbarAction: (action) => {
      if (action === "chat") {
        chatWindow.show()
        return
      }
      if (action === "hide-pet") {
        settings.setPetVisible(false)
        notifySettingsChanged()
        return
      }
      if (action === "close-pet") {
        deactivateCharacter()
        return
      }
      if (action === "toggle-sound") {
        settings.setGuard({ muted: !settings.getGuard().muted })
      }
      notifySettingsChanged()
    },
    onContextMenu: (win) => showPetContextMenu(win),
    // 宠物窗口自己弹不出提示：把加载失败转给管理界面，错误必须可见
    onBodyError: (message) => broadcastPetError(message),
    onActionError: (message) => broadcastPetError(message),
    // 统计：点击 / 拖拽 / 双击 / 台词气泡上屏
    recordInteraction: (kind) => stats.recordPetInteraction(kind),
    debug: process.env.TOMO_PET_DEBUG === "1",
  })
  pushPetState = (state, variant) => petWindow.setState(state, variant)
  pushPetBubble = (text, sticky, tone) =>
    petWindow.setBubble(text, sticky, tone)

  // ---------------------------------------------------------------- 快速聊天
  // 双击桌宠 → 输入小窗 → 消息并入该角色最近一次会话；回复与语音呈现在桌宠上
  const quickChatWindow = new QuickChatWindow({ isQuitting: () => isQuitting })
  let quickPresentationEnded: () => void = () => {}
  const quickPresenter = new QuickChatPresenter({
    bubble: bubbleBroker,
    audio: player,
    guard: () => settings.getGuard(),
    onPresentationEnded: () => quickPresentationEnded(),
  })
  isQuickPresenting = () => quickPresenter.isPresenting()
  const quickChat = new QuickChatController({
    chat: chatService,
    window: quickChatWindow,
    presenter: quickPresenter,
    bubble: bubbleBroker,
    // 快速呈现期间事件语音已排队，呈现排空后按冷却设置续播/丢弃
    onPresentationEnded: () =>
      processor.onQuickPresentationEnded(settings.getGuard()),
    onChatBootstrapChanged: () => chatWindow.notifyBootstrapChanged(),
  })
  quickPresentationEnded = () => quickChat.onPresentationEnded()
  openQuickChat = () => quickChat.open()
  onQuickChatCharacterChanged = () => quickChat.onCharacterChanged()
  forwardChatEvent = (event) => quickChat.onChatEvent(event)
  registerQuickChatIpc(quickChat)
  app.on("before-quit", () => quickPresenter.interrupt())

  /**
   * 空闲小动作的**时钟**（契约 §4）：策略在 `src/shared/pet-action.ts`，记账在状态机，
   * 这里只负责"多久问一次"。状态机刻意不自持这个定时器——它唯一的 `setTimeout` 是瞬时态
   * 归位闹钟（契约规则 6），而空闲是轮询式判断，交给装配层驱动才测得住。
   */
  let idlePulse: ReturnType<typeof setInterval> | null = null
  const setIdlePulse = (on: boolean) => {
    if (!on) {
      if (idlePulse !== null) {
        clearInterval(idlePulse)
        idlePulse = null
      }
      return
    }
    if (idlePulse !== null) return
    idlePulse = setInterval(() => {
      // 拖拽期间状态机并不知情：让它照常开播，会播出一个被 setState 抑制掉的瞬时态
      // （用户什么都看不见），而轮换游标已经推进了一格
      if (petWindow.isDragging) return
      const state = petStates.pollIdle()
      if (state) petWindow.setState(state, petStates.getTransientVariant())
    }, IDLE_TICK_MS)
  }

  /**
   * 宠物窗口该显示什么——**三道独立的门**（决策 7/19/37），任一不成立就没有宠物：
   * ① 用户在设置页允许显示 ② 当前 Agent 有激活角色 ③ 该角色有身体。
   *
   * 三道分开是刻意的：混成一句布尔就答不出"我明明有宠物，为什么没有"。
   * 角色/激活状态/身体/总开关任一变化都要重算，所有改这些状态的地方都调它。
   */
  const refreshPet = () => {
    const activeId = settings.getActiveCharacter()
    const source =
      settings.getPetVisible() && activeId !== null ? body.bodyDescriptor(activeId) : null
    petStates.setBody(source)
    petWindow.applySource(source)
    // 激活角色或气泡设置任一变都可能改名牌/样式：窗口在就重发一次
    petWindow.refreshBubbleSettings()
    // 描边样式同理：设置页改完经 notifySettingsChanged 走到这里
    petWindow.refreshOutlineStyle()
    // 没有宠物窗口就没有可自娱的对象：脉冲随窗口存在与否起停，不留空转定时器
    setIdlePulse(source !== null)
  }

  /**
   * 角色集合/激活指针变化后的统一出口：宠物窗口重算 + 托盘菜单重建。
   * 托盘那一项在「停用桌宠 / 开启「XX」」之间切换，激活/停用都可能发生在别的窗口，
   * 不重建它就会一直停在旧文案上。
   */
  const refreshCharacters = () => {
    refreshPet()
    tray?.refresh()
  }

  /**
   * 停用当前角色（托盘与桌宠右键的「停用桌宠」）。与角色管理页的「停用」走同一条
   * `CharacterService.deactivate`：只清激活指针，不卸载 hook、不动静音/显隐设置。
   *
   * 管理页由自己发起时拿的是 IPC 返回值；这里发生在 IPC 之外，所以要主动把新的
   * 角色列表推过去——否则窗口开着时徽章会一直停在「使用中」。
   */
  const deactivateCharacter = () => {
    if (settings.getActiveCharacter() === null) return
    characterService.deactivate()
    refreshCharacters()
    broadcastCharacters()
    chatWindow.notifyBootstrapChanged()
  }

  /**
   * 启用角色（托盘里的「开启「XX」」）。与角色管理页的「启用」同一条 `CharacterService.activate`：
   * 先装 hook 再动指针，失败整体不生效。托盘里没有 toast，失败退回系统错误框——
   * hook 写不进去时用户必须知道，不能点完像什么都没发生。
   */
  const activateCharacter = (id: number) => {
    try {
      characterService.activate(id)
    } catch (e) {
      console.error("[tomo] 从托盘开启角色失败：", e)
      dialog.showErrorBox(
        "无法开启桌宠",
        e instanceof Error ? e.message : String(e),
      )
      return
    }
    // 「开启」要真的看得见：全局显隐关着时一并打开。这是用户的显式动作，
    // 不是决策 37 说的那种「切角色时隐式重置开关」
    if (!settings.getPetVisible()) settings.setPetVisible(true)
    refreshCharacters()
    broadcastSettings()
    broadcastCharacters()
    chatWindow.notifyBootstrapChanged()
  }

  // 托盘句柄：设置项一变就要重建菜单，让文案跟上状态。建成之前为 null，
  // 所以下面所有用到它的地方都是 `tray?.`
  let tray: TomoTray | null = null
  let trayNoticeShown = false

  /**
   * 设置项变更的统一出口。托盘、桌宠与管理界面共用持久设置，
   * 谁改的都得让另外两处跟上：宠物窗口重算、托盘菜单重建、管理界面收推送。
   */
  const notifySettingsChanged = () => {
    refreshPet()
    petWindow.refreshToolbar()
    tray?.refresh()
    broadcastSettings()
  }

  const PET_SCALE_PRESETS = [50, 75, 100, 125, 150] as const
  const PET_TOOLBAR_POSITION_LABEL: Record<PetToolbarPosition, string> = {
    bottom: "底部",
    left: "左侧",
    right: "右侧",
  }

  const showPetContextMenu = (win: BrowserWindow) => {
    const activeId = settings.getActiveCharacter()
    const list = characters.list(activeId)
    const muted = settings.getGuard().muted
    const scale = settings.getPetScale()
    const outline = settings.getPetOutlineStyle()
    const toolbarPosition = settings.getPetToolbarPosition()

    const menu = Menu.buildFromTemplate([
      { label: "打开聊天", click: () => chatWindow.show() },
      {
        label: "切换角色",
        enabled: list.length > 0,
        submenu: list.map((c) => ({
          label: c.name,
          type: "radio" as const,
          checked: c.id === activeId,
          click: () => {
            if (c.id !== activeId) activateCharacter(c.id)
          },
        })),
      },
      { type: "separator" },
      {
        label: muted ? "开启声音" : "关闭声音",
        click: () => {
          settings.setGuard({ muted: !settings.getGuard().muted })
          notifySettingsChanged()
        },
      },
      {
        label: "设置",
        submenu: [
          {
            label: "宠物大小",
            submenu: PET_SCALE_PRESETS.map((preset) => ({
              label:
                preset === DEFAULT_PET_SCALE ? `${preset}%（默认）` : `${preset}%`,
              type: "radio" as const,
              checked: scale === preset,
              click: () => {
                settings.setPetScale(preset)
                petWindow.refreshScale()
                broadcastSettings()
              },
            })),
          },
          {
            label: "宠物描边",
            submenu: PET_OUTLINE_STYLES.map((style) => ({
              label: PET_OUTLINE_STYLE_LABEL[style],
              type: "radio" as const,
              checked: outline === style,
              click: () => {
                settings.setPetOutlineStyle(style)
                notifySettingsChanged()
              },
            })),
          },
          {
            label: "操作栏位置",
            submenu: PET_TOOLBAR_POSITIONS.map((position) => ({
              label: PET_TOOLBAR_POSITION_LABEL[position],
              type: "radio" as const,
              checked: toolbarPosition === position,
              click: () => {
                settings.setPetToolbarPosition(position)
                notifySettingsChanged()
              },
            })),
          },
          { type: "separator" },
          {
            label: "重置位置",
            click: () => {
              settings.clearPetPosition()
              petWindow.resetPosition()
            },
          },
        ],
      },
      {
        label: "隐藏桌宠",
        click: () => {
          settings.setPetVisible(false)
          notifySettingsChanged()
        },
      },
      { type: "separator" },
      {
        label: "停用当前角色",
        enabled: activeId !== null,
        click: () => deactivateCharacter(),
      },
    ])
    menu.popup({ window: win })
  }

  /** 聊天页跳转：叫回管理窗口并发送目标（管理窗口尚未加载时等 did-finish-load 再发） */
  const navigateMain = (target: NavigateTarget) => {
    showMainWindow()
    if (!mainWindow) return
    if (mainWindow.webContents.isLoading()) {
      mainWindow.webContents.once("did-finish-load", () => {
        mainWindow?.webContents.send(IPC.navigate, target)
      })
      return
    }
    mainWindow.webContents.send(IPC.navigate, target)
  }

  registerChatIpc({
    chat: chatService,
    characters,
    characterService,
    stickers,
    memories: memoryService,
    affinity,
    settings,
    ttsSettings,
    call: calls,
    // 聊天页的「添加模型 / 管理模型…」落到聊天模型分区；语音弹窗落到「TTS模型」分区
    openSettings: (section) =>
      navigateMain({ page: "settings", section: section ?? "chat" }),
    takeFocusCharacter: () => chatWindow.takeFocusCharacter(),
    useModel: (modelId) => {
      modelSettings.useModel(modelId)
      chatWindow.notifyBootstrapChanged()
    },
  })

  const bus = new EventBus()
  bus.onHookEvent((env) => {
    // 事件门的最后一关：只服务侧边栏选定的当前 Agent（契约 docs/agent接入机制.md §6）。
    // 两条通道共用这一道门——非当前 Agent 的事件在这里就断掉：不记流水、不进状态机、不匹配音频。
    if (env.agent !== settings.getCurrentAgent()) return
    // 工作快照与语音/宠物无关：过了 Agent 门就记录，零激活角色时也照常积累
    workSnapshot.handle(env)
    console.log(`[tomo] 事件 ${env.event} cwd=${env.cwd ?? "?"}`)
    // 两通道共用同一次抽取：气泡里的台词与实际播放的音频永远是同一条。
    // 抽取放在守卫之前——静音/防抖/播放间隔只压声音，不压字幕
    // 全局激活指针：3.0 起与 Agent 无关；零激活态下不出声、不动桌宠
    const characterId = settings.getActiveCharacter()
    if (characterId === null) {
      // 仍记流水（no-character），运行状态页能看出事件到达但没有角色在用
      processor.handle(env, settings.getGuard())
      return
    }
    // 亲密度：陪伴语义事件在门控之后、播放之前计分（是否被防抖/冷却跳过不影响陪伴事实）
    try {
      affinity.observeEvent(characterId, env.event)
    } catch (err) {
      console.error("[affinity] 事件计分失败：", err)
    }
    // AI 模式不抽固定绑定、不显示事件名：气泡由 EventProcessor 下发
    // 「…」（生成中，粘性）→ 生成句子 / 清空
    const isVoice = isBindable(env.event)
    const eventAiEnabled = isVoice && settings.getCharacterEventAi(characterId)
    // 非语音事件没有绑定可言，不必查询音频表（post-tool-use 频率很高）
    const clip =
      isVoice && !eventAiEnabled ? matcher.pick(characterId, env.event) : null
    // 视觉通道：无条件镜像所有事件（不受守卫约束，见事件状态映射契约 §3）。
    // 气泡只对 8 个可绑语音事件出现；没绑音频时退回事件中文名
    if (isVoice && !eventAiEnabled) {
      bubbleBroker.show(
        "event",
        clip?.label ?? eventMeta(env.event).label,
        false,
        petBubbleTone(env.event),
      )
    }
    const nextPetState = petStates.handleEvent(env.event)
    if (nextPetState) petWindow.setState(nextPetState, petStates.getTransientVariant())
    // 听觉通道：原有守卫 + 绑定匹配 / AI 生成
    processor.handle(env, settings.getGuard(), eventAiEnabled ? undefined : clip)
  })

  const server = new HookServer(path.join(userData, "runtime.json"), (env) =>
    bus.emitHookEvent(env),
  )
  await server.start()
  console.log(`[tomo] hook 服务已监听 127.0.0.1:${server.port}`)

  const library = new AudioLibraryService(events)
  let rawUpdater: UpdateService | MacUpdateService | null = null
  const updater: UpdaterService | null = (() => {
    if (!UPDATES_ENABLED) return null
    const prompt: NativePrompt = (opts) =>
      dialog
        .showMessageBox({
          type: "warning",
          title: opts.title,
          message: opts.message,
          buttons: opts.buttons,
          defaultId: 0,
          cancelId: opts.buttons.length - 1,
          noLink: true,
        })
        .then((r) => r.response)
    const hooks = {
      emit: (view: UpdateView) =>
        mainWindow?.webContents.send(IPC.updateStatus, view),
      prompt,
      quit: () => app.quit(),
    }
    if (process.platform === "darwin") {
      rawUpdater = new MacUpdateService(
        app.getVersion(),
        `${UPDATE_BASE_URL.replace(/\/+$/, "")}/mac-latest.json`,
        updateForced,
        { ...hooks, openUrl: (url) => shell.openExternal(url) },
      )
      return rawUpdater
    }
    // 以构建期地址为准，不依赖打包时是否写了 app-update.yml
    autoUpdater.setFeedURL({ provider: "generic", url: UPDATE_BASE_URL })
    rawUpdater = new UpdateService(autoUpdater, app.getVersion(), updateForced, hooks)
    return rawUpdater
  })()
  const changelog = UPDATES_ENABLED
    ? new ChangelogService(changelogUrlForUpdateSource(UPDATE_BASE_URL), {
        fetchImpl: systemFetch,
      })
    : null
  const ipc = registerIpc({
    characters,
    characterService,
    archive,
    body,
    petdex,
    makerTools,
    events,
    sessions,
    settings,
    library,
    player,
    processor,
    server,
    adapters,
    charactersRoot,
    updater,
    changelog,
    modelSettings,
    ttsSettings,
    asrSettings,
    voiceService: ttsService,
    stats,
    openChatWindow: (characterId) => chatWindow.showCharacter(characterId),
    openChatVoiceSettings: (target) => chatWindow.openVoiceSettings(target),
    getMainWindow: () => mainWindow,
    // 切到新 Agent：旧 Agent 的状态镜像、排队语音与工作快照都作废，宠物归位 idle
    onCurrentAgentChanged: () => {
      workSnapshot.reset()
      processor.resetForAgentSwitch()
      petWindow.setState(petStates.reset())
      bubbleBroker.forceClear()
      refreshPet()
    },
    // 角色集合或激活指针变了 → 重算宠物该显示谁（所有改这些状态的 IPC 都调它）
    onCharactersChanged: refreshCharacters,
    // 设置项变了 → 宠物显隐、托盘勾选态、管理界面三处一起跟上
    onSettingsChanged: notifySettingsChanged,
    // 启动数据变了（激活角色 / 模型配置）→ 聊天窗口重拉 bootstrap
    onChatBootstrapChanged: () => chatWindow.notifyBootstrapChanged(),
    // 「重置位置」：库那边已经清了，这里只需要把**当前这个**窗口搬回去
    onPetPositionReset: () => petWindow.resetPosition(),
    onPetScaleChanged: () => {
      petWindow.refreshScale()
      broadcastSettings()
    },
    quickChat,
  })
  broadcastRuntime = ipc.broadcastRuntime
  broadcastPetError = ipc.broadcastPetError
  broadcastSettings = ipc.broadcastSettings
  broadcastCharacters = ipc.broadcastCharacters

  // 无边框不透明窗口：标题栏自绘（见 window-chrome.ts）。
  // Windows 的 DWM 阴影由 WS_THICKFRAME 提供，所以 thickFrame 与 resizable
  // 都必须为 true——关闭任意一个阴影都会消失，边缘缩放也一并交给系统。
  // backgroundColor 只在首帧绘制前露一下，取暗色主题的底色，避免启动闪白。
  // 登录自启（--hidden）时延迟到用户首次打开管理窗才创建，避免后台白占 80–150 MB。
  const createMainWindow = (showOnCreate: boolean) => {
    if (mainWindow && !mainWindow.isDestroyed()) return mainWindow
    const win = new BrowserWindow({
      width: 1120,
      height: 760,
      minWidth: 800,
      minHeight: 560,
      title: "tomo",
      show: showOnCreate,
      frame: false,
      transparent: false,
      backgroundColor: "#1c1c1c",
      thickFrame: true,
      resizable: true,
      maximizable: false,
      fullscreenable: false,
      // 窗口/任务栏图标：build/ 同时是 electron-builder 的 buildResources，打包时把 icon.ico 收进 files 供运行时加载
      icon: path.join(__dirname, "../build/icon.ico"),
      autoHideMenuBar: true,
      webPreferences: {
        preload: path.join(__dirname, "preload.cjs"),
        contextIsolation: true,
        nodeIntegration: false,
      },
    })
    mainWindow = win
    mainWindowReady = false
    attachWindowChrome(win)
    // 管理页里的外链（如厂商控制台）交给系统浏览器；应用内不允许新开窗口
    win.webContents.setWindowOpenHandler(({ url }) => {
      openExternalHttpUrl(url)
      return { action: "deny" }
    })
    win.webContents.once("did-finish-load", () => {
      if (mainWindow !== win) return
      mainWindowReady = true
    })
    // 隐藏期间跳过了广播，恢复显示时补刷最新快照
    win.on("show", () => {
      if (!mainWindowReady || mainWindow !== win) return
      broadcastRuntime()
      broadcastSettings()
      broadcastCharacters()
    })
    win.on("closed", () => {
      if (mainWindow === win) {
        mainWindow = null
        mainWindowReady = false
        mainWindowLoadPromise = null
      }
    })
    // 「关窗口 = 收进托盘」而不是退出（决策 35）：2.0 的定位是宠物常驻，配置窗口关掉
    // 不该把宠物一起带走。真退出只走托盘菜单的「退出」（或托盘建不起来时的降落伞）
    win.on("close", (e) => {
      if (isQuitting || !tray || mainWindow !== win) return
      e.preventDefault()
      win.hide()
      if (!trayNoticeShown) {
        trayNoticeShown = true
        tray.notifyBackgrounded()
      }
    })
    mainWindowLoadPromise = (async () => {
      if (!app.isPackaged) {
        const ready = await waitForDevServer(DEV_SERVER_URL)
        if (!ready) {
          console.error(`[tomo] dev server 未就绪: ${DEV_SERVER_URL}`)
          app.quit()
          return
        }
        if (win.isDestroyed()) return
        await win.loadURL(DEV_SERVER_URL)
        // 开发环境默认打开控制台（detach 模式避免挤占窗口布局）
        if (showOnCreate && !win.isDestroyed()) {
          win.webContents.openDevTools({ mode: "detach" })
        }
      } else {
        await win.loadFile(path.join(__dirname, "../dist/index.html"))
      }
    })().catch((err: unknown) => {
      console.error("[tomo] 管理窗口加载失败：", err)
    })
    return win
  }
  ensureMainWindowImpl = () => {
    createMainWindow(true)
  }

  // 系统托盘：关窗口的回头路，也是「收进托盘」这个语义的落点。
  // 建不起来（图标缺失等）就**不能**再让窗口"收起"——那会造出一个既看不见又退不掉的
  // 后台进程（关掉窗口后既没有托盘可点，也没有窗口可关）。此时上面的 close 处理器
  // 直接放行，由 window-all-closed 正常退出
  try {
    tray = new TomoTray({
      openMainWindow: showMainWindow,
      openChatWindow: () => chatWindow.show(),
      isMuted: () => settings.getGuard().muted,
      setMuted: (muted) => {
        settings.setGuard({ muted })
        notifySettingsChanged()
      },
      activeCharacterName: () => {
        const id = settings.getActiveCharacter()
        return id === null ? null : (characters.get(id)?.name ?? null)
      },
      recentCharacter: () => {
        // 不传 activeId：纯最近使用序，第一行就是停用前用过的那只
        const first = characters.list()[0]
        return first ? { id: first.id, name: first.name } : null
      },
      deactivateCharacter,
      activateCharacter,
      quit: () => {
        isQuitting = true
        app.quit()
      },
    })
  } catch (e) {
    console.error("[tomo] 托盘创建失败，关闭窗口将直接退出应用：", e)
    tray = null
  }
  hasTray = tray !== null

  // 桌面宠物窗口（2.0）：置顶、穿透，三道门全过才显示（决策 7/19/37）
  refreshPet()

  // 正常启动或托盘创建失败（无入口唤回窗口）时才立即建管理窗；--hidden 跳过渲染进程创建
  if (!START_HIDDEN || !tray) {
    createMainWindow(true)
    await mainWindowLoadPromise
  }

  // 闸门检查与本地 boot 并行：完成后再决定退出或启动更新检查（不阻塞首屏最多 5s）
  void gatePromise.then((allowed) => {
    if (!allowed) {
      app.quit()
      return
    }
    if (updateForced) rawUpdater?.setForced(true)
    if (updater) void updater.start()
  })
}

/**
 * 启动最早期与 boot() 并行的最低版本闸门（走系统代理）：
 * 读取失败 fail-open（GateService 内部处理）；拦截时弹系统对话框——
 * 立即更新 = 继续启动并进入强制更新模式；退出应用 = 直接退出。
 */
async function checkUpdateGate(): Promise<boolean> {
  const manifestUrl = `${UPDATE_BASE_URL.replace(/\/+$/, "")}/update-manifest.json`
  const gate = new GateService(app.getVersion(), manifestUrl, systemFetch)
  const result = await gate.check()
  if (!result.blocked) return true
  const choice = await dialog.showMessageBox({
    type: "warning",
    title: "版本过低",
    message: `当前版本 v${app.getVersion()} 已停止支持（最低要求 v${result.minVersion}），请更新后再使用。`,
    buttons: ["立即更新", "退出应用"],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
  })
  if (choice.response !== 0) return false
  updateForced = true
  return true
}

/**
 * 单实例锁（决策 35 的一部分）。托盘让"应用常驻"成为默认状态，于是
 * 「我以为退出了 → 再去开始菜单点一次 tomo」变成最常见的路径；没有锁的结果是
 * **两个进程、两个 hook 服务、两只宠物，共用同一个 SQLite 文件**。
 *
 * 第二个实例直接退出，并把已有实例的管理界面叫到前台——这正是用户双击图标时想要的。
 */
const gotTheLock = app.requestSingleInstanceLock()
if (!gotTheLock) {
  app.quit()
} else {
  // 登录自启的第二次启动（比如已有实例在跑）只应叫醒代码，不该把管理界面弹出来
  app.on("second-instance", (_event, argv) => {
    if (!hasHiddenArg(argv)) showMainWindow()
  })

  /**
   * 任何来源的退出都必须先解除「关闭 = 收进托盘」。
   *
   * 只在自己那两处（托盘退出、托盘建不起来）设 `isQuitting` 是不够的：
   * **electron-updater 的 `quitAndInstall()` 也走 `app.quit()`**，而它不经过我们任何代码——
   * 那样关闭处理器会把退出拦成 hide，自动更新就永远装不上（且表现为"点了重启没反应"）。
   * `before-quit` 在 `app.quit()` 关窗口**之前**触发，是唯一能兜住全部来源的钩子
   */
  app.on("before-quit", () => {
    isQuitting = true
  })

  app.whenReady().then(async () => {
    // 先启用系统代理，确保后续 GateService / 模型 / TTS 请求一致走 Clash / V2RayN 等系统代理
    await session.defaultSession.setProxy({ mode: "system" })
    const gatePromise = UPDATES_ENABLED ? checkUpdateGate() : Promise.resolve(true)
    START_HIDDEN = isStartedHidden()
    void boot(gatePromise)
    app.on("activate", () => {
      // macOS 点 Dock 图标时窗口可能只是 hide/最小化：先叫回来再考虑重建
      if (mainWindow) {
        showMainWindow()
        return
      }
      if (BrowserWindow.getAllWindows().length === 0) void boot(Promise.resolve(true))
    })
  })

  /**
   * 正常路径下这个处理器**永远不会触发**：管理界面是 hide 不是 close，宠物窗口按需建，
   * 所以任何时刻都至少有一个窗口存在（哪怕不可见）。留着它是托盘创建失败时的降落伞——
   * 那时 close 不被拦截，窗口真的关得掉，这里负责把进程也带走。
   */
  app.on("window-all-closed", () => {
    if (process.platform !== "darwin" && !hasTray) app.quit()
  })
}
