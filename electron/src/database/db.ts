import fs from "node:fs"
import path from "node:path"

import Database from "better-sqlite3"
import { drizzle, type BetterSQLite3Database } from "drizzle-orm/better-sqlite3"

/**
 * 迁移列表：version 严格递增，启动时按 PRAGMA user_version 顺次补跑。
 * 建议（见 docs/更新机制.md）：优先增量——加表、加列（带默认值）；
 * DROP / RENAME / 改约束前先确认回滚路径已关闭（2.2.0 起由最低版本闸门封死）。
 * - **全新库不走迁移链**：直接执行 INIT_SQL（见下）一次建到最新
 * - **发布前可改写，发布后即冻结**：一个版本还没发出去时，它的迁移可以随便改甚至并回上一条；
 *   一旦发出去、有用户的库跑过它，version 与 SQL 立刻冻结——再改就会出现「user_version 已经
 *   越过这条的库永远等不到它」。
 */
export interface MigrationOptions {
  /** userData/chat-audio；不传（测试）则跳过 v11 的语音目录迁移 */
  chatAudioRoot?: string
}

interface Migration {
  version: number
  sql?: string
  /** 需要读写 JSON 或文件时的代码迁移；与 sql 二选一 */
  run?: (sqlite: Database.Database, options: MigrationOptions) => void
}

const MIGRATIONS: Migration[] = [
  {
    /**
     * 3.1 v7：AI 模式的事件会话。
     *
     * 与聊天隔离：只存「事件语义（user）」与「AI 语音（assistant）」的成功轮次，
     * 用于给下一次生成带最近 20 轮上下文。音频文件单独落在 userData/event-audio/，
     * 行被修剪或角色切换清空时由服务层同步删文件（DB 只存相对路径）。
     */
    version: 7,
    sql: `
CREATE TABLE event_notices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  character_id INTEGER NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  event TEXT NOT NULL,
  request_text TEXT NOT NULL,
  response_text TEXT NOT NULL,
  audio_file TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX event_notices_character_time_idx
  ON event_notices(character_id, created_at DESC);
`,
  },
  {
    /**
     * 3.2 v8：统计页。
     *
     * 1. `messages.created_at`：消息创建时间（ISO），写入后不随重答/切版本变化。
     *    **不回填**：用户确认无存量用户，本功能上线前的旧消息保持 NULL，统计直接忽略。
     * 2. `stat_events` / `stat_pet_interactions`：事件终态与桌宠互动的明细流水。
     *    只存本地日 + 小时，不存精确时间；不建外键——统计历史不该随角色/会话删除而消失。
     */
    version: 8,
    sql: `
ALTER TABLE messages ADD COLUMN created_at TEXT;
CREATE INDEX messages_created_at_idx ON messages(created_at);

CREATE TABLE stat_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  day TEXT NOT NULL,
  hour INTEGER NOT NULL,
  agent TEXT NOT NULL,
  event TEXT NOT NULL,
  kind TEXT NOT NULL,
  reason TEXT
);
CREATE INDEX stat_events_day_idx ON stat_events(day);
CREATE INDEX stat_events_day_event_idx ON stat_events(day, event);

CREATE TABLE stat_pet_interactions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  day TEXT NOT NULL,
  kind TEXT NOT NULL
);
CREATE INDEX stat_pet_interactions_day_idx ON stat_pet_interactions(day);
`,
  },
  {
    /**
     * 3.3 v9：「台词气泡」开关移除，气泡改与桌宠共生死。
     *
     * 只清孤儿设置行，不碰宠物窗口显隐（那是 `pet:visible`）。留着这条键不会有任何代码
     * 读取它，但导出的诊断/备份里会出现一个再也无法解释的开关。
     */
    version: 9,
    sql: `DELETE FROM settings WHERE key = 'pet:bubble';`,
  },
  {
    /**
     * 3.4 v10：「快速聊天」会话概念移除，消息改为并入最近一次会话。
     *
     * 会话本身与标题保留，只清已废弃的 meta 标记；不清的话这条键会永远留在导出数据里。
     */
    version: 10,
    sql: `UPDATE sessions SET meta = json_remove(meta, '$.quickChat') WHERE json_type(meta, '$.quickChat') IS NOT NULL;`,
  },
  {
    /**
     * 3.4 v11：消息多候选 → 单分支。
     *
     * 只保留 active 候选的正文/段/生成快照/思考块；`created_at` 改为该候选的创建时间。
     * 语音目录同步收窄：`<消息>/<候选>/` → `<消息>/`，其余候选目录删除。
     * 找不到 active 候选说明数据已损坏，直接抛出中止迁移（不猜一个候选留下）。
     */
    version: 11,
    run: migrateToSingleBranch,
  },
  {
    /**
     * 3.4 v12：旧摘要整段丢弃（产品尚无真实用户，不做书签回填）。
     * 迁移后所有会话从「没有摘要」开始，下一次达到阈值时重新总结。
     */
    version: 12,
    sql: `UPDATE sessions SET meta = json_remove(meta, '$.summary') WHERE json_type(meta, '$.summary') IS NOT NULL;`,
  },
  {
    /**
     * v13：亲密度。
     *
     * 每角色一行累计值 + 已达成里程碑。只存分值，阶段由 `src/shared/affinity.ts`
     * 的阈值纯函数派生；存量角色不回填，首次计分时由服务层惰性建行（0 分起步）。
     */
    version: 13,
    sql: `
CREATE TABLE character_affinity (
  character_id INTEGER PRIMARY KEY REFERENCES characters(id) ON DELETE CASCADE,
  score INTEGER NOT NULL DEFAULT 0,
  chat_rounds INTEGER NOT NULL DEFAULT 0,
  active_days INTEGER NOT NULL DEFAULT 0,
  last_active_day TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE character_milestones (
  character_id INTEGER NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  achieved_at TEXT NOT NULL,
  PRIMARY KEY (character_id, key)
);
`,
  },
  {
    /**
     * v14：Prompt 快照移出 `messages.data`，单独成表。
     *
     * 快照是不可变的大块数据，而 `data` 在流式生成时每 400ms 重写、每次列表读取都要
     * 整份解析。存量行把 `generation.prompt` 原样搬进新表后再从文档里删掉；
     * 只有确实搬走的行才删，搬不动的（形状非法）留在原地继续按坏数据报错。
     */
    version: 14,
    sql: `
CREATE TABLE message_prompts (
  message_id INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
  prompt TEXT NOT NULL
);

INSERT INTO message_prompts (message_id, prompt)
  SELECT id, json_extract(data, '$.generation.prompt')
  FROM messages
  WHERE json_valid(data) AND json_type(data, '$.generation.prompt') = 'array';

UPDATE messages SET data = json_remove(data, '$.generation.prompt')
  WHERE id IN (SELECT message_id FROM message_prompts);
`,
  },
  {
    /**
     * v15：记忆索引查询改走覆盖索引。
     *
     * `renderIndex` 每轮聊天都要取 active 记忆的 id/description，旧索引只到
     * `updated_at`，取 description 仍需回表，而表行里躺着最多 4000 字的正文。
     * 把 id/description 并进索引后，该查询和截断计数都不再读正文列。
     */
    version: 15,
    sql: `
DROP INDEX IF EXISTS memories_character_status_updated_idx;
CREATE INDEX memories_character_status_updated_idx
  ON memories(character_id, status, updated_at DESC, id DESC, description);
`,
  },
  {
    /**
     * v16：角色「当前进行的会话」指针。
     *
     * 聊天侧边栏改为按角色展示，点击角色直接打开它当前的会话；快速聊天也从
     * 「并入最近更新的一条」改为「并入当前会话」。存量角色按各自 `updated_at`
     * 最新的一条回填，升级后看到的就是升级前会打开的那条。
     */
    version: 16,
    run: (sqlite) => {
      // 列可能已经存在（迁移重放 / 手工修过的库）：跳过加列，只回填
      const columns = sqlite
        .prepare("PRAGMA table_info(characters)")
        .all() as Array<{ name: string }>
      if (!columns.some((column) => column.name === "current_session_id")) {
        sqlite.exec(`
ALTER TABLE characters ADD COLUMN current_session_id INTEGER
  REFERENCES sessions(id) ON DELETE SET NULL;
`)
      }
      sqlite.exec(`
UPDATE characters SET current_session_id = (
  SELECT sessions.id FROM sessions
  WHERE sessions.character_id = characters.id
  ORDER BY sessions.updated_at DESC, sessions.id DESC
  LIMIT 1
);
`)
    },
  },
  {
    /**
     * v17：搭话的未读标记。
     *
     * 每个会话最多一条未回复搭话（调度器规则），所以会话级布尔足够；
     * 打开会话或在该会话发送消息时由服务层清除。存量行默认 0。
     */
    version: 17,
    run: (sqlite) => {
      // 列可能已经存在（迁移重放 / 手工修过的库）：跳过加列
      const columns = sqlite
        .prepare("PRAGMA table_info(sessions)")
        .all() as Array<{ name: string }>
      if (columns.some((column) => column.name === "unread")) return
      sqlite.exec(
        "ALTER TABLE sessions ADD COLUMN unread INTEGER NOT NULL DEFAULT 0;",
      )
    },
  },
  {
    /**
     * v18：补齐热路径索引。
     *
     * - `event_audio(character_id, event)`：消除音频匹配、tomo-res:// 外链校验、绑定页与级联删全表扫。
     * - `messages(id) WHERE status = 'streaming'`：启动恢复中断消息的部分索引。
     */
    version: 18,
    sql: `
CREATE INDEX IF NOT EXISTS event_audio_character_event_idx
  ON event_audio(character_id, event);
CREATE INDEX IF NOT EXISTS messages_streaming_idx
  ON messages(id) WHERE status = 'streaming';
`,
  },
]

const LATEST_VERSION = MIGRATIONS[MIGRATIONS.length - 1].version

/**
 * 全新库的初始化 schema：当前最新版本的全部表与索引，一次建全，不跑迁移链。
 *
 * **必须与存量库升级后的结构一致**——加迁移时同步改这里，`db.test.ts`
 * 会逐表比对两者的列/索引/外键，漏改会红。
 */
const INIT_SQL = `
CREATE TABLE characters (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_used_at TEXT,
  persona TEXT,
  current_session_id INTEGER REFERENCES sessions(id) ON DELETE SET NULL
);

CREATE TABLE event_audio (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  character_id INTEGER NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  event TEXT NOT NULL,
  path TEXT NOT NULL,
  label TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX event_audio_character_event_idx ON event_audio(character_id, event);

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  character_id INTEGER NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  meta TEXT NOT NULL DEFAULT '{}',
  unread INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX sessions_character_idx ON sessions(character_id, updated_at DESC);

CREATE TABLE messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  role TEXT NOT NULL,
  status TEXT NOT NULL,
  data TEXT NOT NULL,
  created_at TEXT
);
CREATE UNIQUE INDEX messages_session_seq_idx ON messages(session_id, seq);
CREATE INDEX messages_created_at_idx ON messages(created_at);
CREATE INDEX messages_streaming_idx ON messages(id) WHERE status = 'streaming';

CREATE TABLE message_prompts (
  message_id INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
  prompt TEXT NOT NULL
);

CREATE TABLE character_stickers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  character_id INTEGER NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  sticker_id TEXT NOT NULL,
  file TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(character_id, sticker_id)
);
CREATE INDEX character_stickers_character_idx ON character_stickers(character_id);

CREATE TABLE memories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  character_id INTEGER NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  description TEXT NOT NULL,
  content TEXT NOT NULL,
  source_session_id INTEGER REFERENCES sessions(id) ON DELETE SET NULL,
  source_excerpt TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX memories_character_status_updated_idx
  ON memories(character_id, status, updated_at DESC, id DESC, description);
CREATE INDEX memories_source_session_idx ON memories(source_session_id);

CREATE TABLE event_notices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  character_id INTEGER NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  event TEXT NOT NULL,
  request_text TEXT NOT NULL,
  response_text TEXT NOT NULL,
  audio_file TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX event_notices_character_time_idx
  ON event_notices(character_id, created_at DESC);

CREATE TABLE stat_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  day TEXT NOT NULL,
  hour INTEGER NOT NULL,
  agent TEXT NOT NULL,
  event TEXT NOT NULL,
  kind TEXT NOT NULL,
  reason TEXT
);
CREATE INDEX stat_events_day_idx ON stat_events(day);
CREATE INDEX stat_events_day_event_idx ON stat_events(day, event);

CREATE TABLE stat_pet_interactions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  day TEXT NOT NULL,
  kind TEXT NOT NULL
);
CREATE INDEX stat_pet_interactions_day_idx ON stat_pet_interactions(day);

CREATE TABLE character_affinity (
  character_id INTEGER PRIMARY KEY REFERENCES characters(id) ON DELETE CASCADE,
  score INTEGER NOT NULL DEFAULT 0,
  chat_rounds INTEGER NOT NULL DEFAULT 0,
  active_days INTEGER NOT NULL DEFAULT 0,
  last_active_day TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE character_milestones (
  character_id INTEGER NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  achieved_at TEXT NOT NULL,
  PRIMARY KEY (character_id, key)
);
`

interface OldVariant {
  id?: unknown
  content?: unknown
  segments?: unknown
  generation?: unknown
  reasoning?: unknown
  createdAt?: unknown
}

interface OldMessageData {
  activeVariantId?: unknown
  variants?: unknown
}

/** v11：把每条消息压成单条正文，并迁移聊天语音目录 */
function migrateToSingleBranch(
  sqlite: Database.Database,
  options: MigrationOptions,
) {
  const rows = sqlite
    .prepare(
      `SELECT m.id, m.session_id, m.data, m.created_at, s.character_id
       FROM messages m JOIN sessions s ON s.id = m.session_id`,
    )
    .all() as Array<{
    id: number
    session_id: number
    data: string
    created_at: string | null
    character_id: number
  }>

  const update = sqlite.prepare(
    "UPDATE messages SET data = ?, created_at = ? WHERE id = ?",
  )

  for (const row of rows) {
    const old = parseOldMessageData(row.data, row.id)
    const active = (old.variants as OldVariant[]).find(
      (variant) => variant.id === old.activeVariantId,
    )
    if (!active) {
      throw new Error(`消息 ${row.id} 的 active 候选不存在，迁移中止`)
    }
    if (typeof active.content !== "string") {
      throw new Error(`消息 ${row.id} 的 active 候选缺少正文，迁移中止`)
    }

    const next: Record<string, unknown> = { content: active.content }
    if (active.segments !== undefined) {
      // 语音文件从 <消息>/<候选>/ 移到了 <消息>/，落库引用必须同步改写
      next.segments = rewriteVoiceFiles(
        active.segments,
        `${row.character_id}/${row.session_id}/${row.id}/${String(active.id)}/`,
        `${row.character_id}/${row.session_id}/${row.id}/`,
      )
    }
    if (active.generation !== undefined) next.generation = active.generation
    if (active.reasoning !== undefined) next.reasoning = active.reasoning
    const createdAt =
      typeof active.createdAt === "string" && active.createdAt.length > 0
        ? active.createdAt
        : row.created_at

    update.run(JSON.stringify(next), createdAt, row.id)

    if (options.chatAudioRoot) {
      migrateMessageAudio(
        options.chatAudioRoot,
        row.character_id,
        row.session_id,
        row.id,
        active.id,
      )
    }
  }
}

/** 把 active 候选段里的语音引用从旧目录改到消息目录；其余字段原样保留 */
function rewriteVoiceFiles(
  segments: unknown,
  oldPrefix: string,
  newPrefix: string,
): unknown {
  if (!Array.isArray(segments)) return segments
  return segments.map((segment) => {
    if (typeof segment !== "object" || segment === null) return segment
    const item = segment as { voice?: unknown }
    if (typeof item.voice !== "object" || item.voice === null) return segment
    const voice = item.voice as { file?: unknown }
    if (typeof voice.file !== "string" || !voice.file.startsWith(oldPrefix)) {
      return segment
    }
    return {
      ...item,
      voice: { ...voice, file: newPrefix + voice.file.slice(oldPrefix.length) },
    }
  })
}

function parseOldMessageData(raw: string, messageId: number): OldMessageData {
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch (e) {
    throw new Error(`消息 ${messageId} 的 data 不是合法 JSON，迁移中止`, {
      cause: e,
    })
  }
  if (typeof value !== "object" || value === null) {
    throw new Error(`消息 ${messageId} 的 data 形状非法，迁移中止`)
  }
  const data = value as OldMessageData
  if (
    typeof data.activeVariantId !== "string" ||
    !Array.isArray(data.variants)
  ) {
    throw new Error(
      `消息 ${messageId} 的 data 缺少 activeVariantId / variants，迁移中止`,
    )
  }
  return data
}

/**
 * 把 active 候选目录里的文件移到消息目录，删除其余候选目录。
 * 文件操作失败只 warn：语音是派生数据，丢了可以重新合成，不能因此阻断启动。
 */
function migrateMessageAudio(
  root: string,
  characterId: number,
  sessionId: number,
  messageId: number,
  activeVariantId: unknown,
) {
  if (
    typeof activeVariantId !== "string" ||
    !/^[A-Za-z0-9_-]+$/.test(activeVariantId)
  ) {
    console.warn(
      `[db] 消息 ${messageId} 的候选 id 非法，跳过语音目录迁移：${String(activeVariantId)}`,
    )
    return
  }
  const messageDir = path.join(root, String(characterId), String(sessionId), String(messageId))
  if (!fs.existsSync(messageDir)) return

  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(messageDir, { withFileTypes: true })
  } catch (e) {
    console.warn(`[db] 读取聊天语音目录失败，跳过：${messageDir}`, e)
    return
  }

  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const variantDir = path.join(messageDir, entry.name)
    if (entry.name === activeVariantId) {
      try {
        for (const file of fs.readdirSync(variantDir)) {
          const from = path.join(variantDir, file)
          const to = path.join(messageDir, file)
          if (fs.existsSync(to)) {
            console.warn(`[db] 语音文件已存在，跳过：${to}`)
            continue
          }
          fs.renameSync(from, to)
        }
        fs.rmSync(variantDir, { recursive: true, force: true })
      } catch (e) {
        console.warn(`[db] 迁移活跃候选语音目录失败：${variantDir}`, e)
      }
      continue
    }
    try {
      fs.rmSync(variantDir, { recursive: true, force: true })
    } catch (e) {
      console.warn(`[db] 删除旧候选语音目录失败：${variantDir}`, e)
    }
  }
}

export type Db = BetterSQLite3Database & { $client: Database.Database }

/** 打开（必要时创建）本地数据库并迁移到最新 schema；数据访问走 repository/ 层 */
export function openDatabase(
  dbPath: string,
  options: MigrationOptions = {},
): Db {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true })
  const sqlite = new Database(dbPath)
  sqlite.pragma("journal_mode = WAL")
  sqlite.pragma("synchronous = NORMAL")
  sqlite.pragma("temp_store = MEMORY")
  sqlite.pragma("cache_size = -16000")
  sqlite.pragma("busy_timeout = 5000")
  sqlite.pragma("foreign_keys = ON")
  try {
    migrate(sqlite, dbPath, options)
  } catch (e) {
    // 迁移失败时连接若留在打开状态，Windows 上会锁住目录/文件，调用方无法清理
    sqlite.close()
    throw e
  }
  return drizzle(sqlite)
}

/** 全新库判定：只有 SQLite 自身的内部表才算空（sqlite_sequence 等由 AUTOINCREMENT 产生） */
function isEmptyDatabase(sqlite: Database.Database): boolean {
  const row = sqlite
    .prepare(
      "SELECT count(*) AS n FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'",
    )
    .get() as { n: number }
  return row.n === 0
}

/** 把库从 user_version 迁到最新；迁移前留 .bak 备份（失败可人工回滚），失败抛出让错误可见 */
function migrate(
  sqlite: Database.Database,
  dbPath: string,
  options: MigrationOptions,
): void {
  const current = sqlite.pragma("user_version", { simple: true }) as number

  // 全新库：没有任何业务表，直接落最终 schema。
  if (current === 0 && isEmptyDatabase(sqlite)) {
    sqlite.transaction(() => {
      sqlite.exec(INIT_SQL)
      sqlite.pragma(`user_version = ${LATEST_VERSION}`)
    })()
    return
  }

  const pending = MIGRATIONS.filter((m) => m.version > current)
  if (pending.length === 0) return

  // 只给「有真实内容的老库」留备份：全新库（无任何表）没有可损失的数据，不制造 .bak 垃圾
  const hasData =
    dbPath !== ":memory:" &&
    fs.existsSync(dbPath) &&
    (sqlite
      .prepare("SELECT count(*) AS n FROM sqlite_master WHERE type='table'")
      .get() as { n: number }).n > 0
  if (hasData) {
    fs.copyFileSync(dbPath, `${dbPath}.bak`)
    console.warn(`[db] migrating ${dbPath} from v${current}, backup at ${dbPath}.bak`)
  }
  for (const m of pending) {
    sqlite.transaction(() => {
      if (m.sql !== undefined) sqlite.exec(m.sql)
      m.run?.(sqlite, options)
      sqlite.pragma(`user_version = ${m.version}`)
    })()
  }
}
