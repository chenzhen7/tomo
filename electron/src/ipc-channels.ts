/**
 * IPC 通道名唯一来源。主进程（ipc.ts / AudioPlayer）与两个 preload 共用，
 * 改通道名只动这里，防止字符串漂移导致桥接静默失联。
 */
export const IPC = {
  // 页面视图拉取
  getBindingsView: "tomo:getBindingsView",
  getCharactersView: "tomo:getCharactersView",
  getSettingsView: "tomo:getSettingsView",
  getRuntimeView: "tomo:getRuntimeView",
  /** 统计页视图（range = 7d | 30d | all） */
  getStatsView: "tomo:getStatsView",
  // 音频绑定
  addAudio: "tomo:addAudio",
  removeAudio: "tomo:removeAudio",
  updateAudioLabel: "tomo:updateAudioLabel",
  preview: "tomo:preview",
  /** AI 模式总开关（每角色） */
  setCharacterEventAi: "tomo:setCharacterEventAi",
  // 设置与文件夹
  setGuard: "tomo:setGuard",
  setCurrentAgent: "tomo:setCurrentAgent",
  /** 手动移除当前 Agent 的 hook（临时；下次启动/切 Agent 会重装） */
  removeCurrentAgentHooks: "tomo:removeCurrentAgentHooks",
  openConfigFolder: "tomo:openConfigFolder",
  openCharacterFolder: "tomo:openCharacterFolder",
  // 角色生命周期
  createCharacter: "tomo:createCharacter",
  renameCharacter: "tomo:renameCharacter",
  deleteCharacter: "tomo:deleteCharacter",
  copyCharacter: "tomo:copyCharacter",
  activateCharacter: "tomo:activateCharacter",
  /** 管理窗口「打开聊天」：定位查看角色并打开聊天窗口，不改激活指针 */
  openChat: "tomo:openChat",
  /** 侧边栏「聊天」：只打开聊天窗口，不改激活角色 */
  openChatWindow: "tomo:openChatWindow",
  /** AI 模式缺音色：打开聊天窗口并直接弹出该角色的语音设置 */
  openChatVoiceSettings: "tomo:openChatVoiceSettings",
  /** 整份替换角色人格（null = 清除） */
  setCharacterPersona: "tomo:setCharacterPersona",
  /** 导入 CCv2/V3 角色卡（JSON / PNG）替换人格 */
  importCharacterCard: "tomo:importCharacterCard",
  setCharacterBody: "tomo:setCharacterBody",
  /** 本机已安装的 PetDex 宠物（只读扫描） */
  listInstalledPets: "tomo:listInstalledPets",
  /** 用某只已安装宠物覆盖角色身体（渲染进程只传来源 + slug，不传路径） */
  setCharacterBodyFromPet: "tomo:setCharacterBodyFromPet",
  /** 各 Agent 的角色制作工具（两个 skill）安装状态 */
  listMakerTools: "tomo:listMakerTools",
  /** 把内置的两个 skill 整目录覆盖安装到指定 Agent 的用户级 skill 目录（渲染进程只传 agent，不传路径） */
  installMakerTools: "tomo:installMakerTools",
  exportCharacter: "tomo:exportCharacter",
  importCharacters: "tomo:importCharacters",
  importCharacterPackage: "tomo:importCharacterPackage",
  // 外部链接（URL 主进程写死，渲染进程不可传参）
  openUploadPage: "tomo:openUploadPage",
  openPetdexGallery: "tomo:openPetdexGallery",
  // 桌面宠物总开关（设置页入口）
  setPetVisible: "tomo:setPetVisible",
  setPetScale: "tomo:setPetScale",
  setPetToolbarPosition: "tomo:setPetToolbarPosition",
  setPetBubbleStyle: "tomo:setPetBubbleStyle",
  setPetBubbleFont: "tomo:setPetBubbleFont",
  setPetBubbleFontSize: "tomo:setPetBubbleFontSize",
  setPetOutlineStyle: "tomo:setPetOutlineStyle",
  /** 开机自启（设置页独有入口；真正写系统登录项） */
  setAutostart: "tomo:setAutostart",
  /** 忘掉宠物上次的停靠位置，搬回默认右下角（被拖到屏幕外时的回头路） */
  resetPetPosition: "tomo:resetPetPosition",
  // 3.0 模型配置（API Key 只写入，任何读取都只回 hasKey）
  getModelSettings: "tomo:getModelSettings",
  saveModel: "tomo:saveModel",
  deleteModel: "tomo:deleteModel",
  testModel: "tomo:testModel",
  useModel: "tomo:useModel",
  /** 语音模型条目（全局共用；Key 只回 hasKey） */
  getTtsSettings: "tomo:getTtsSettings",
  saveTtsEntry: "tomo:saveTtsEntry",
  deleteTtsEntry: "tomo:deleteTtsEntry",
  testTtsEntry: "tomo:testTtsEntry",
  // 角色通话：拨号检查/开始 + 麦克风音频与播放进度（主 → 渲染事件单独一条通道）
  chatCallPreflight: "tomo:chat:callPreflight",
  chatCallStart: "tomo:chat:callStart",
  chatCallSpeechStart: "tomo:chat:callSpeechStart",
  chatCallAudio: "tomo:chat:callAudio",
  chatCallSpeechEnd: "tomo:chat:callSpeechEnd",
  chatCallInterrupt: "tomo:chat:callInterrupt",
  chatCallHangup: "tomo:chat:callHangup",
  chatCallEvent: "tomo:chat:callEvent",
  // 角色通话的语音识别（ASR）：两家厂商配置 + 默认供应商（Key 只回 hasKey）
  getAsrSettings: "tomo:getAsrSettings",
  saveAsrVendor: "tomo:saveAsrVendor",
  deleteAsrVendor: "tomo:deleteAsrVendor",
  testAsrVendor: "tomo:testAsrVendor",
  setAsrDefaultVendor: "tomo:setAsrDefaultVendor",
  setSummaryModel: "tomo:setSummaryModel",
  /** 情绪分类模型（空 = 跟随聊天模型） */
  setEmotionModel: "tomo:setEmotionModel",
  /** 事件语音模型（空 = 跟随聊天模型） */
  setEventModel: "tomo:setEventModel",
  /** 是否把当前工作快照注入聊天（关闭 = 整段不注入） */
  setWorkSnapshot: "tomo:setWorkSnapshot",
  /** 多气泡回复开关（全局；只影响新生成） */
  setMultiBubble: "tomo:setMultiBubble",
  /** 角色主动搭话开关（全局；关闭后不再发起新的搭话） */
  setNudgeEnabled: "tomo:setNudgeEnabled",
  /** 聊天页主题是否跟随角色形象取色 */
  setCharacterTheme: "tomo:setCharacterTheme",
  /** 摘要触发阈值与保留条数（全局） */
  setSummaryTriggerPercent: "tomo:setSummaryTriggerPercent",
  setSummaryKeepMessages: "tomo:setSummaryKeepMessages",
  // 3.0 聊天窗口
  getChatBootstrap: "tomo:chat:getBootstrap",
  chatListSessions: "tomo:chat:listSessions",
  chatSearchSessions: "tomo:chat:searchSessions",
  chatCreateSession: "tomo:chat:createSession",
  chatRenameSession: "tomo:chat:renameSession",
  chatDeleteSession: "tomo:chat:deleteSession",
  chatOpenSession: "tomo:chat:openSession",
  /** 用户正看着该会话时清除未读 */
  chatMarkSessionRead: "tomo:chat:markSessionRead",
  chatGetPrompt: "tomo:chat:getPrompt",
  /** 输入框旁的上下文占用（下一轮估算 / 模型窗口） */
  chatGetContextUsage: "tomo:chat:getContextUsage",
  chatSend: "tomo:chat:send",
  /** 贴纸库：当前激活角色 */
  chatListStickers: "tomo:chat:listStickers",
  /** 角色发贴纸频率（每角色独立） */
  chatGetStickerFrequency: "tomo:chat:getStickerFrequency",
  chatSetStickerFrequency: "tomo:chat:setStickerFrequency",
  chatImportCharacterStickers: "tomo:chat:importCharacterStickers",
  chatDeleteCharacterSticker: "tomo:chat:deleteCharacterSticker",
  chatRenameCharacterSticker: "tomo:chat:renameCharacterSticker",
  chatRegenerate: "tomo:chat:regenerate",
  chatCancel: "tomo:chat:cancel",
  chatEditMessage: "tomo:chat:editMessage",
  chatDeleteMessage: "tomo:chat:deleteMessage",
  chatOpenSettings: "tomo:chat:openSettings",
  /** 聊天语音：每角色音色 + 全局频率 + 服务商音色列表 */
  chatGetVoiceSetup: "tomo:chat:getVoiceSetup",
  chatSetCharacterVoice: "tomo:chat:setCharacterVoice",
  chatSetVoiceFrequency: "tomo:chat:setVoiceFrequency",
  chatListTtsVoices: "tomo:chat:listTtsVoices",
  /** 聊天页「人格」：读 / 整份保存 / 导入角色卡（与角色详情页同一份数据） */
  /** 角色详情页「关系」栏：累计值 + 全部里程碑 */
  chatGetAffinity: "tomo:chat:getAffinity",
  chatGetCharacterPersona: "tomo:chat:getCharacterPersona",
  chatSetCharacterPersona: "tomo:chat:setCharacterPersona",
  chatImportCharacterCard: "tomo:chat:importCharacterCard",
  /** 聊天窗口切换当前模型（只接受条目 id，不涉及 Key） */
  chatUseModel: "tomo:chat:useModel",
  /** 修改全局思考状态（所有会话共用） */
  chatSetThinking: "tomo:chat:setThinking",
  /** 摘要面板：状态 / 立即摘要 / 重建 / 编辑正文 */
  chatGetSummary: "tomo:chat:getSummary",
  chatAbsorbSummary: "tomo:chat:absorbSummary",
  chatRebuildSummary: "tomo:chat:rebuildSummary",
  chatEditSummary: "tomo:chat:editSummary",
  /** 长期记忆：当前激活角色的 CRUD + 全局暂停 + 模型写入撤销 */
  chatListMemories: "tomo:chat:listMemories",
  chatCreateMemory: "tomo:chat:createMemory",
  chatUpdateMemory: "tomo:chat:updateMemory",
  chatSetMemoryStatus: "tomo:chat:setMemoryStatus",
  chatDeleteMemory: "tomo:chat:deleteMemory",
  chatClearMemories: "tomo:chat:clearMemories",
  chatSetMemoryPaused: "tomo:chat:setMemoryPaused",
  chatUndoMemory: "tomo:chat:undoMemory",
  /** 主进程 → 聊天窗口：流式生成事件（delta/segment/reasoning 增量；done/error 终态） */
  chatDelta: "tomo:chat:delta",
  /** 多气泡模式：完成或更新一段后推送 */
  chatSegment: "tomo:chat:segment",
  chatReasoning: "tomo:chat:reasoning",
  chatReasoningDone: "tomo:chat:reasoning-done",
  chatDone: "tomo:chat:done",
  chatError: "tomo:chat:error",
  /** 后台摘要成功 / 失败 */
  chatSummaryUpdated: "tomo:chat:summary-updated",
  chatSummaryError: "tomo:chat:summary-error",
  /** 主进程 → 聊天窗口：后台情绪分类完成 */
  chatEmotion: "tomo:chat:emotion",
  /** 主进程 → 聊天窗口：亲密度变化（角色级；徽章刷新与升阶提示） */
  chatAffinity: "tomo:chat:affinity",
  /** 主进程 → 聊天窗口：模型改动了当前角色的记忆（面板刷新 + 撤销） */
  chatMemoryChanged: "tomo:chat:memory-changed",
  /** 主进程 → 聊天窗口：某段语音合成完成（携带更新后的完整 segment） */
  chatVoice: "tomo:chat:voice",
  /** 主进程 → 聊天窗口：本轮第一次语音失败（渲染层只 toast 一次） */
  chatVoiceError: "tomo:chat:voice-error",
  /** 主进程 → 聊天窗口：主动搭话开始，渲染层插入流式占位 */
  chatMessageStart: "tomo:chat:message-start",
  /** 主进程 → 聊天窗口：搭话失败/中断，渲染层移除占位 */
  chatMessageRemoved: "tomo:chat:message-removed",
  /** 主进程 → 聊天窗口：启动数据变了（激活角色 / 模型配置等），聊天页重拉 bootstrap */
  chatBootstrapChanged: "tomo:chat:bootstrap-changed",
  /** 聊天窗口 → 主进程：取走并清空管理页留下的「定位角色」请求 */
  chatTakeFocusCharacter: "tomo:chat:take-focus-character",
  /** 主进程 → 聊天窗口：直接打开指定角色的语音设置 */
  chatOpenVoiceSettings: "tomo:chat:open-voice-settings",
  /** 管理窗口内部跳转（聊天页「去设置」用） */
  navigate: "tomo:navigate",
  // 自绘窗口 chrome（管理窗口 / 聊天窗口共用；pet / player 不接这些通道）
  windowMinimize: "tomo:window:minimize",
  windowToggleMaximize: "tomo:window:toggle-maximize",
  windowClose: "tomo:window:close",
  windowIsMaximized: "tomo:window:is-maximized",
  windowMaximizedChanged: "tomo:window:maximized-changed",
  // 运行时推送（主进程 → 渲染进程）
  runtimeChanged: "tomo:runtime-changed",
  petError: "tomo:pet-error",
  /** 设置项变更推送（托盘改了静音，管理界面要跟着走） */
  settingsChanged: "tomo:settings-changed",
  /** 角色列表推送（托盘/桌宠的「停用桌宠」发生在管理界面之外，激活徽章要跟着走） */
  charactersChanged: "tomo:characters-changed",
  // 软件更新
  getUpdateView: "tomo:getUpdateView",
  getChangelog: "tomo:getChangelog",
  checkUpdate: "tomo:checkUpdate",
  downloadUpdate: "tomo:downloadUpdate",
  quitAndInstallUpdate: "tomo:quitAndInstallUpdate",
  updateStatus: "tomo:update-status",
  // 播放窗口
  play: "tomo:play",
  stop: "tomo:stop",
  ended: "tomo:ended",
  playerReady: "tomo:player-ready",
  playerError: "tomo:player-error",
  // 宠物窗口（主进程 → 宠物：图集来源 + 状态下发；宠物 → 主进程：交互回报 + 身体加载失败）
  petSetSource: "tomo:pet-set-source",
  petSetScale: "tomo:pet-set-scale",
  petBodyError: "tomo:pet-body-error",
  petSetState: "tomo:pet-set-state",
  /** 台词气泡文本（null = 立即清掉） */
  petSetBubble: "tomo:pet-set-bubble",
  petToolbarSettings: "tomo:pet-toolbar-settings",
  /** 气泡外观（样式 / 字体 / 字号 / 当前角色名牌） */
  petBubbleSettings: "tomo:pet-bubble-settings",
  /** 本体描边样式（白色 / 黑色 / 无） */
  petOutlineStyle: "tomo:pet-outline-style",
  petToolbarAction: "tomo:pet-toolbar-action",
  petContextMenu: "tomo:pet-context-menu",
  petActionError: "tomo:pet-action-error",
  petSetInteractive: "tomo:pet-set-interactive",
  /** 渲染进程收到 mouseleave 时向主进程校验光标是否真的离开窗口（过滤 Windows 误发事件） */
  petLeave: "tomo:pet-leave",
  /** 主进程悬停看门狗发现光标已离开窗口，通知渲染进程收起操作栏并同步穿透态 */
  petForceLeave: "tomo:pet-force-leave",
  petDragStart: "tomo:pet-drag-start",
  petDragMove: "tomo:pet-drag-move",
  petDragEnd: "tomo:pet-drag-end",
  /** 原地按下松开（没越过拖拽阈值）= 一次点击，不是一次位置变更 */
  petClick: "tomo:pet-click",
  /** 250ms 内的第二次点击：打开快速聊天窗口 */
  petDoubleClick: "tomo:pet-double-click",
  // 快速聊天窗口（双击桌宠弹出的输入小窗）
  /** 主进程 → 窗口：定位完成后下发角色名/草稿/只读状态 */
  quickChatOpenState: "tomo:quick-chat:open-state",
  /** 主进程 → 窗口：生成状态变化（只读/恢复） */
  quickChatState: "tomo:quick-chat:state",
  quickChatSend: "tomo:quick-chat:send",
  quickChatSetDraft: "tomo:quick-chat:set-draft",
  quickChatClose: "tomo:quick-chat:close",
  quickChatResize: "tomo:quick-chat:resize",
} as const
