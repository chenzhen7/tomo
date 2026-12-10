import {
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
  type AnySQLiteColumn,
} from "drizzle-orm/sqlite-core"

/**
 * 角色：全局命名容器，不再挂在某个 Agent 下（3.0 起 `characters.agent` 已删除）。
 *
 * persona：人格提示词；NULL = 未设置，聊天时用内置内核提示词。
 *
 * lastUsedAt：列表排序的唯一依据——「最近一次露面」的时间（ISO 字符串，字典序即时间序）。
 * 新建/导入/复制的角色在诞生时就写上它（决策：新角色浮到活跃角色下方第一位，便于发现）；
 * 之后每次成为激活角色由 `CharacterRepository.touch()` 刷新。**NULL 只有一种来源**：
 * 2.0 迁移之前就存在、且此后从未被激活过的存量行——它们按创建时间升序垫在列表末尾，
 * 因此老用户升级后看到的顺序与升级前完全一致。
 *
 * currentSessionId：角色「当前进行的会话」指针。聊天侧边栏点击角色、打开历史会话、
 * 新建会话、发送消息与快速聊天都会改写它；删除当前会话时回退到最近更新的剩余会话。
 * 与激活指针无关——聊天窗口浏览角色不会激活它（见 `ChatService`）。
 */
export const characters = sqliteTable("characters", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  createdAt: text("created_at").notNull(),
  lastUsedAt: text("last_used_at"),
  persona: text("persona"),
  // 显式返回类型打破 characters ↔ sessions 的循环推断
  currentSessionId: integer("current_session_id").references(
    (): AnySQLiteColumn => sessions.id,
    { onDelete: "set null" },
  ),
})

// event_configs（角色事件集）已在 schema v2 删除：hook 集固定（events.ts 的 HOOK_EVENTS），
// 角色能播什么 = 它有哪些音频绑定。「事件集」这个中间概念不再存在。

/**
 * 角色事件的一条音频绑定。
 * 定位（path）与台词（label）解耦：
 * - path：文件定位符——内嵌=角色目录内相对路径（audio/<uuid>.<ext>），外链=绝对路径；拼接 tomo-res:// URL 用
 * - label：这条音频的原台词（v3 起；桌宠气泡直接显示它）。手动添加时默认取文件名去扩展名，
 *   导入 v2 包时取旧 `name` 字段——两种来源都可能不是一句真正的话，用户可在绑定页改
 * - event：抽象事件名（16 词表之一）；角色全局化后绑定与 Agent 无关
 */
export const eventAudio = sqliteTable("event_audio", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  characterId: integer("character_id")
    .notNull()
    .references(() => characters.id, { onDelete: "cascade" }),
  event: text("event").notNull(),
  path: text("path").notNull(),
  label: text("label").notNull(),
  createdAt: text("created_at").notNull(),
})

/**
 * 聊天会话索引。正文与摘要书签都在 `messages.data`，会话级只留 `summaryError`。
 * 删除角色会级联删除会话（消息再级联），与角色私有目录一起消失。
 */
export const sessions = sqliteTable("sessions", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  characterId: integer("character_id")
    .notNull()
    .references(() => characters.id, { onDelete: "cascade" }),
  title: text("title").notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  /** 未读的主动搭话（0/1）；打开会话或发送消息时清除 */
  unread: integer("unread").notNull().default(0),
  /** `SessionMeta` JSON；缺省 `{}` */
  meta: text("meta").notNull().default("{}"),
})

/**
 * 一条聊天消息 = 一份 `MessageData` JSON（正文、段、生成快照、摘要书签都在里面）。
 * `status` 便于启动时扫描遗留 streaming，不必解析每份文档。
 *
 * `createdAt`：当前正文的生成时间（ISO）。重答/编辑改写正文时刷新；
 * v8 之前的旧行为 NULL，统计直接忽略。
 */
export const messages = sqliteTable("messages", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  sessionId: integer("session_id")
    .notNull()
    .references(() => sessions.id, { onDelete: "cascade" }),
  /** 会话内单调递增序号，唯一的展示顺序 */
  seq: integer("seq").notNull(),
  role: text("role").notNull(),
  status: text("status").notNull(),
  data: text("data").notNull(),
  createdAt: text("created_at"),
})

/**
 * 一条消息的 Prompt 槽位快照（`PromptSlotSnapshot[]` JSON）：创建占位时写入，
 * 重答复用同一条消息时随新一次生成替换。
 *
 * 单独成表而不是塞进 `messages.data`：它是不可变的大块数据，而 `data` 在流式生成时
 * 每 400ms 重写一次、每次列表读取都要整份解析。分开后两边各自只碰自己需要的字节。
 */
export const messagePrompts = sqliteTable("message_prompts", {
  messageId: integer("message_id")
    .primaryKey()
    .references(() => messages.id, { onDelete: "cascade" }),
  prompt: text("prompt").notNull(),
})

/**
 * 角色自带贴纸（只存本机，不进角色包）。角色内 `sticker_id` 唯一，
 * `file` 是角色目录内相对路径（stickers/<uuid>.<ext>）。删除即删行 + 删文件。
 */
export const characterStickers = sqliteTable(
  "character_stickers",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    characterId: integer("character_id")
      .notNull()
      .references(() => characters.id, { onDelete: "cascade" }),
    stickerId: text("sticker_id").notNull(),
    file: text("file").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (table) => [uniqueIndex("character_stickers_unique").on(table.characterId, table.stickerId)],
)

/**
 * 长期记忆（P1）：按角色隔离，只存模型/用户主动写入的条目。
 * `sourceSessionId` 在来源会话删除后置 NULL；`status` 为 active/archived。
 */
export const memories = sqliteTable("memories", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  characterId: integer("character_id")
    .notNull()
    .references(() => characters.id, { onDelete: "cascade" }),
  description: text("description").notNull(),
  content: text("content").notNull(),
  sourceSessionId: integer("source_session_id").references(() => sessions.id, {
    onDelete: "set null",
  }),
  sourceExcerpt: text("source_excerpt"),
  status: text("status").notNull().default("active"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
})

/**
 * AI 模式的事件会话（与聊天完全隔离）。
 *
 * 只记录**成功播放**的一轮：`requestText` 是发给模型的事件语义（含清洗后的 raw），
 * `responseText` 是实际说出口的句子，`audioFile` 是 `event-audio/<角色id>/<uuid>.mp3`。
 * 失败轮次不进线——否则模型会以为一句没说出的话已经说过了。
 */
export const eventNotices = sqliteTable("event_notices", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  characterId: integer("character_id")
    .notNull()
    .references(() => characters.id, { onDelete: "cascade" }),
  event: text("event").notNull(),
  requestText: text("request_text").notNull(),
  responseText: text("response_text").notNull(),
  audioFile: text("audio_file").notNull(),
  createdAt: text("created_at").notNull(),
})

/**
 * 事件终态流水（统计页用，与内存里的 RecentEvent 环形缓冲无关）。
 * 只存本地日与小时：统计按日/时段聚合，不需要精确时间。
 * 不建外键：统计历史不随角色删除而消失。
 */
export const statEvents = sqliteTable("stat_events", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  /** 本地 YYYY-MM-DD */
  day: text("day").notNull(),
  /** 本地 0-23 */
  hour: integer("hour").notNull(),
  agent: text("agent").notNull(),
  /** 抽象事件名 */
  event: text("event").notNull(),
  /** played | ai-played | ai-error | skipped */
  kind: text("kind").notNull(),
  /** skipped 时的原因 */
  reason: text("reason"),
})

/** 桌宠互动流水：click | drag | double-click | bubble */
export const statPetInteractions = sqliteTable("stat_pet_interactions", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  /** 本地 YYYY-MM-DD */
  day: text("day").notNull(),
  kind: text("kind").notNull(),
})

/**
 * 亲密度：每角色一行累计值。**只存分值，阶段不落库**（由 `src/shared/affinity.ts`
 * 的阈值纯函数派生），避免两个事实源。
 *
 * 计数器（轮次 / 活跃日）在同一事务里随计分推进，阶段与进度面板直接读它们，
 * 不扫消息表。`last_active_day` 是本地 `YYYY-MM-DD`，只有跨天才把 `active_days + 1`。
 */
export const characterAffinity = sqliteTable("character_affinity", {
  characterId: integer("character_id")
    .primaryKey()
    .references(() => characters.id, { onDelete: "cascade" }),
  score: integer("score").notNull().default(0),
  chatRounds: integer("chat_rounds").notNull().default(0),
  activeDays: integer("active_days").notNull().default(0),
  lastActiveDay: text("last_active_day"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
})

/**
 * 已达成里程碑：每角色最多 14 行。`key` 是 `src/shared/affinity.ts` 里的稳定标识，
 * 只在新解锁时插入，重复插入被主键拦掉（幂等）。
 */
export const characterMilestones = sqliteTable(
  "character_milestones",
  {
    characterId: integer("character_id")
      .notNull()
      .references(() => characters.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    achievedAt: text("achieved_at").notNull(),
  },
  (table) => [primaryKey({ columns: [table.characterId, table.key] })],
)

/** 守卫参数、激活角色指针等散配置（key/value JSON） */
export const settings = sqliteTable("settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
})
