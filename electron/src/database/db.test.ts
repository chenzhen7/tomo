import fs from "node:fs"
import os from "node:os"
import path from "node:path"

import Database from "better-sqlite3"
import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { openDatabase } from "./db"

/** 当前最新 schema 版本（= MIGRATIONS 最后一项；新增迁移后更新此值） */
const LATEST_VERSION = 17

/** 3.0.0 起的全部业务表 */
const ALL_TABLES = [
  "characters",
  "event_audio",
  "messages",
  "sessions",
  "settings",
  "character_stickers",
  "memories",
  "event_notices",
  "stat_events",
  "stat_pet_interactions",
  "character_affinity",
  "character_milestones",
  "message_prompts",
]

/**
 * 手写 3.0.0 的最终 schema（v6）；存量库从它升到最新。
 */
function makeV6Db(dbPath: string): Database.Database {
  const sqlite = new Database(dbPath)
  sqlite.exec(`
    CREATE TABLE characters (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      created_at TEXT NOT NULL,
      last_used_at TEXT,
      persona TEXT
    );
    CREATE TABLE event_audio (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      character_id INTEGER NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
      event TEXT NOT NULL,
      path TEXT NOT NULL,
      label TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      character_id INTEGER NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      meta TEXT NOT NULL DEFAULT '{}'
    );
    CREATE INDEX sessions_character_idx ON sessions(character_id, updated_at DESC);
    CREATE TABLE messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      seq INTEGER NOT NULL,
      role TEXT NOT NULL,
      status TEXT NOT NULL,
      data TEXT NOT NULL
    );
    CREATE UNIQUE INDEX messages_session_seq_idx ON messages(session_id, seq);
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
      ON memories(character_id, status, updated_at DESC);
    CREATE INDEX memories_source_session_idx ON memories(source_session_id);
    PRAGMA user_version = 6;
  `)
  return sqlite
}

/** 只读连库取全部行（迁移后断言用） */
function rows<T>(dbPath: string, sql: string): T[] {
  const sqlite = new Database(dbPath, { readonly: true })
  const out = sqlite.prepare(sql).all() as T[]
  sqlite.close()
  return out
}

function tableNames(dbPath: string): string[] {
  const sqlite = new Database(dbPath, { readonly: true })
  const rows = sqlite
    .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
    .all() as { name: string }[]
  sqlite.close()
  return rows.map((r) => r.name)
}

function userVersion(dbPath: string): number {
  const sqlite = new Database(dbPath, { readonly: true })
  const v = sqlite.pragma("user_version", { simple: true }) as number
  sqlite.close()
  return v
}

interface ColumnShape {
  name: string
  type: string
  notnull: number
  dflt: string | null
  pk: number
}

interface IndexShape {
  name: string
  unique: number
  origin: string
  columns: string[]
}

interface ForeignKeyShape {
  table: string
  from: string
  to: string
  onUpdate: string
  onDelete: string
}

interface TableShape {
  name: string
  columns: ColumnShape[]
  indexes: IndexShape[]
  foreignKeys: ForeignKeyShape[]
}

/** 库的结构指纹：列（顺序/类型/非空/默认值/主键）、索引、外键。不含原始 DDL 文本。 */
function schemaShape(dbPath: string): TableShape[] {
  const sqlite = new Database(dbPath, { readonly: true })
  const quote = (name: string) => `"${name.replace(/"/g, '""')}"`
  const tables = sqlite
    .prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .all() as { name: string }[]

  const shape = tables.map(({ name }) => {
    const columns = (
      sqlite.prepare(`PRAGMA table_info(${quote(name)})`).all() as Array<{
        name: string
        type: string
        notnull: number
        dflt_value: string | null
        pk: number
      }>
    ).map((c) => ({
      name: c.name,
      type: c.type,
      notnull: c.notnull,
      dflt: c.dflt_value,
      pk: c.pk,
    }))

    const indexes = (
      sqlite.prepare(`PRAGMA index_list(${quote(name)})`).all() as Array<{
        name: string
        unique: number
        origin: string
      }>
    )
      .map((idx) => ({
        name: idx.name,
        unique: idx.unique,
        origin: idx.origin,
        columns: (
          sqlite.prepare(`PRAGMA index_info(${quote(idx.name)})`).all() as Array<{
            name: string
          }>
        ).map((c) => c.name),
      }))
      .sort((a, b) => a.name.localeCompare(b.name))

    const foreignKeys = (
      sqlite.prepare(`PRAGMA foreign_key_list(${quote(name)})`).all() as Array<{
        id: number
        seq: number
        table: string
        from: string
        to: string
        on_update: string
        on_delete: string
      }>
    )
      .sort((a, b) => a.id - b.id || a.seq - b.seq)
      .map((fk) => ({
        table: fk.table,
        from: fk.from,
        to: fk.to,
        onUpdate: fk.on_update,
        onDelete: fk.on_delete,
      }))

    return { name, columns, indexes, foreignKeys }
  })

  sqlite.close()
  return shape
}

describe("openDatabase 迁移", () => {
  let dir: string
  let dbPath: string

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "tomo-db-"))
    dbPath = path.join(dir, "tomo.db")
  })
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it("全新库：建全表并落到最新版本", () => {
    const db = openDatabase(dbPath)
    db.$client.close()

    expect(userVersion(dbPath)).toBe(LATEST_VERSION)
    for (const t of ALL_TABLES) expect(tableNames(dbPath)).toContain(t)
    // 全新库直接初始化，没有备份可留
    expect(fs.existsSync(`${dbPath}.bak`)).toBe(false)
  })

  it("全新库的初始化 schema 与从 v6 顺次迁移的结果结构一致", () => {
    // 参照组：3.0.0 库（v6）升到最新，即真实 3.0 用户的升级路径
    makeV6Db(dbPath).close()
    openDatabase(dbPath).$client.close()
    const migrated = schemaShape(dbPath)

    const freshPath = path.join(dir, "fresh.db")
    openDatabase(freshPath).$client.close()
    expect(userVersion(freshPath)).toBe(LATEST_VERSION)

    // INIT_SQL 与迁移链必须产出同一结构；新增迁移却漏改 INIT_SQL 时在这里失败
    expect(schemaShape(freshPath)).toEqual(migrated)
  })

  it("重复打开：幂等，不产生备份", () => {
    openDatabase(dbPath).$client.close()
    openDatabase(dbPath).$client.close()

    expect(userVersion(dbPath)).toBe(LATEST_VERSION)
    expect(fs.existsSync(`${dbPath}.bak`)).toBe(false)
  })

  it("内存库：正常迁移且不碰文件系统", () => {
    const db = openDatabase(":memory:")
    expect(db.$client.pragma("user_version", { simple: true })).toBe(LATEST_VERSION)
    db.$client.close()
  })

  // ------------------------------------------------------------ v6 → v7 AI 模式

  it("v6 → v7：新增 event_notices 表，存量数据不动、角色删除级联", () => {
    // 先建到最新，再手工退回 v6（删掉 v7 的表），模拟一个真实的 3.0 老库
    openDatabase(dbPath).$client.close()
    const sqlite = new Database(dbPath)
    sqlite.exec(`
      INSERT INTO characters (name, created_at) VALUES ('角色A', '2026-10-01T00:00:00Z');
      DROP TABLE character_affinity;
      DROP TABLE character_milestones;
      DROP TABLE message_prompts;
      DROP TABLE event_notices;
      -- 同时退回 v8 的产物，否则重跑 v8 会撞上已存在的列
      DROP TABLE stat_events;
      DROP TABLE stat_pet_interactions;
      DROP INDEX messages_created_at_idx;
      ALTER TABLE messages DROP COLUMN created_at;
      PRAGMA user_version = 6;
    `)
    sqlite.close()

    openDatabase(dbPath).$client.close()

    expect(userVersion(dbPath)).toBe(LATEST_VERSION)
    expect(tableNames(dbPath)).toContain("event_notices")
    expect(rows(dbPath, "SELECT name FROM characters")).toEqual([
      { name: "角色A" },
    ])

    const db = new Database(dbPath)
    db.pragma("foreign_keys = ON")
    db.exec(`
      INSERT INTO event_notices
        (character_id, event, request_text, response_text, audio_file, created_at)
        VALUES (1, 'turn-complete', '事件', '通知', '1/a.mp3', '2026-10-01T00:00:00Z');
      DELETE FROM characters WHERE id = 1;
    `)
    expect(rows(dbPath, "SELECT id FROM event_notices")).toEqual([])
    db.close()
  })

  // ------------------------------------------------------------ v8 → v9 清孤儿设置

  it("v8 → v9：清掉已移除的台词气泡开关，其他设置不动", () => {
    openDatabase(dbPath).$client.close()
    const sqlite = new Database(dbPath)
    sqlite.exec(`
      DROP TABLE character_affinity;
      DROP TABLE character_milestones;
      DROP TABLE message_prompts;
      INSERT INTO settings (key, value) VALUES ('pet:bubble', 'false');
      INSERT INTO settings (key, value) VALUES ('pet:visible', 'true');
      PRAGMA user_version = 8;
    `)
    sqlite.close()

    openDatabase(dbPath).$client.close()

    expect(userVersion(dbPath)).toBe(LATEST_VERSION)
    expect(
      rows<{ key: string }>(dbPath, "SELECT key FROM settings WHERE key = 'pet:bubble'"),
    ).toEqual([])
    expect(
      rows<{ key: string }>(dbPath, "SELECT key FROM settings WHERE key = 'pet:visible'"),
    ).toEqual([{ key: "pet:visible" }])
  })

  // ------------------------------------------------------------ v9 → v10 清快速聊天标记

  it("v9 → v10：去掉会话 meta 里的 quickChat 标记，其余 meta 不动", () => {
    openDatabase(dbPath).$client.close()
    const sqlite = new Database(dbPath)
    sqlite.exec(`
      DROP TABLE character_affinity;
      DROP TABLE character_milestones;
      DROP TABLE message_prompts;
      INSERT INTO characters (name, created_at) VALUES ('角色A', '2026-10-01T00:00:00Z');
      INSERT INTO sessions (character_id, title, created_at, updated_at, meta)
        VALUES (1, '快速聊天', '2026-10-01T00:00:00Z', '2026-10-01T00:00:00Z', '{"quickChat":true}');
      INSERT INTO sessions (character_id, title, created_at, updated_at, meta)
        VALUES (1, '普通会话', '2026-10-01T00:00:00Z', '2026-10-01T00:00:00Z', '{"summary":{"text":"x"}}');
      PRAGMA user_version = 9;
    `)
    sqlite.close()

    openDatabase(dbPath).$client.close()

    expect(userVersion(dbPath)).toBe(LATEST_VERSION)
    expect(
      rows<{ title: string; meta: string }>(
        dbPath,
        "SELECT title, meta FROM sessions ORDER BY id",
      ),
    ).toEqual([
      { title: "快速聊天", meta: "{}" },
      // v12 把旧会话级摘要整段丢弃
      { title: "普通会话", meta: "{}" },
    ])
  })

  // ------------------------------------------------------------ v7 → v8 统计

  it("v7 → v8：加 messages.created_at 与统计表；旧消息 created_at 为 NULL", () => {
    // 先建到最新，再手工退回 v7：删统计表、去掉 created_at 列，模拟 3.1 的老库
    openDatabase(dbPath).$client.close()
    const sqlite = new Database(dbPath)
    sqlite.exec(`
      DROP TABLE character_affinity;
      DROP TABLE character_milestones;
      DROP TABLE message_prompts;
      INSERT INTO characters (name, created_at) VALUES ('角色A', '2026-10-01T00:00:00Z');
      INSERT INTO sessions (character_id, title, created_at, updated_at)
        VALUES (1, '旧会话', '2026-10-01T00:00:00Z', '2026-10-01T00:00:00Z');
      INSERT INTO messages (session_id, seq, role, status, data)
        VALUES (1, 1, 'user', 'complete',
          '{"activeVariantId":"v1","variants":[{"id":"v1","content":"旧消息","createdAt":"","status":"complete"}]}');
      DROP TABLE stat_events;
      DROP TABLE stat_pet_interactions;
      DROP INDEX messages_created_at_idx;
      ALTER TABLE messages DROP COLUMN created_at;
      PRAGMA user_version = 7;
    `)
    sqlite.close()

    openDatabase(dbPath).$client.close()

    expect(userVersion(dbPath)).toBe(LATEST_VERSION)
    expect(tableNames(dbPath)).toContain("stat_events")
    expect(tableNames(dbPath)).toContain("stat_pet_interactions")
    expect(
      rows<{ name: string }>(dbPath, "PRAGMA table_info(messages)").map((c) => c.name),
    ).toContain("created_at")
    expect(
      rows<{ name: string }>(dbPath, "PRAGMA index_list(messages)").map((i) => i.name),
    ).toContain("messages_created_at_idx")
    // 不回填：旧消息保留、created_at 为 NULL
    expect(rows(dbPath, "SELECT seq, created_at FROM messages")).toEqual([
      { seq: 1, created_at: null },
    ])
  })

  // ------------------------------------------------------------ v10 → v11 单分支 + v12 丢弃旧摘要

  it("v10 → v11：只保留 active 候选并迁移语音目录；v12 丢弃旧摘要", () => {
    openDatabase(dbPath).$client.close()
    const audioRoot = fs.mkdtempSync(path.join(os.tmpdir(), "tomo-db-audio-"))
    const messageDir = path.join(audioRoot, "1", "1", "1")
    fs.mkdirSync(path.join(messageDir, "v1"), { recursive: true })
    fs.mkdirSync(path.join(messageDir, "v2"), { recursive: true })
    fs.writeFileSync(path.join(messageDir, "v1", "old.mp3"), "old")
    fs.writeFileSync(path.join(messageDir, "v2", "active.mp3"), "active")
    fs.writeFileSync(path.join(messageDir, "v2", "voice.mp3"), "voice")

    const sqlite = new Database(dbPath)
    sqlite.exec(`
      DROP TABLE character_affinity;
      DROP TABLE character_milestones;
      DROP TABLE message_prompts;
      INSERT INTO characters (name, created_at) VALUES ('角色A', '2026-10-01T00:00:00Z');
      INSERT INTO sessions (id, character_id, title, created_at, updated_at, meta)
        VALUES (1, 1, '会话', '2026-10-01T00:00:00Z', '2026-10-01T00:00:00Z', '{"summary":{"text":"旧摘要"}}');
      INSERT INTO messages (id, session_id, seq, role, status, data, created_at)
        VALUES (1, 1, 1, 'assistant', 'complete',
          '{"activeVariantId":"v2","variants":[{"id":"v1","content":"旧版","createdAt":"2026-10-01T00:00:00Z","status":"complete"},{"id":"v2","content":"新版","createdAt":"2026-10-05T00:00:00Z","status":"complete","reasoning":{"text":"想了想"},"segments":[{"id":"s1","kind":"text","text":"新版","voice":{"file":"1/1/1/v2/voice.mp3","durationMs":900}}]}]}',
          '2026-10-01T00:00:00Z');
      PRAGMA user_version = 10;
    `)
    sqlite.close()

    openDatabase(dbPath, { chatAudioRoot: audioRoot }).$client.close()

    const message = rows<{ data: string; created_at: string }>(
      dbPath,
      "SELECT data, created_at FROM messages WHERE id = 1",
    )[0]
    expect(JSON.parse(message.data)).toEqual({
      content: "新版",
      reasoning: { text: "想了想" },
      segments: [
        {
          id: "s1",
          kind: "text",
          text: "新版",
          voice: { file: "1/1/1/voice.mp3", durationMs: 900 },
        },
      ],
    })
    expect(message.created_at).toBe("2026-10-05T00:00:00Z")

    expect(fs.existsSync(path.join(messageDir, "active.mp3"))).toBe(true)
    expect(fs.existsSync(path.join(messageDir, "voice.mp3"))).toBe(true)
    expect(fs.existsSync(path.join(messageDir, "v1"))).toBe(false)
    expect(fs.existsSync(path.join(messageDir, "v2"))).toBe(false)

    expect(rows(dbPath, "SELECT meta FROM sessions WHERE id = 1")).toEqual([
      { meta: "{}" },
    ])
  })

  it("v11 找不到 active 候选时中止迁移，保留 .bak", () => {
    openDatabase(dbPath).$client.close()
    const sqlite = new Database(dbPath)
    sqlite.exec(`
      DROP TABLE character_affinity;
      DROP TABLE character_milestones;
      DROP TABLE message_prompts;
      INSERT INTO characters (name, created_at) VALUES ('角色A', '2026-10-01T00:00:00Z');
      INSERT INTO sessions (id, character_id, title, created_at, updated_at, meta)
        VALUES (1, 1, '会话', '2026-10-01T00:00:00Z', '2026-10-01T00:00:00Z', '{}');
      INSERT INTO messages (id, session_id, seq, role, status, data)
        VALUES (1, 1, 1, 'user', 'complete',
          '{"activeVariantId":"v2","variants":[{"id":"v1","content":"旧版","createdAt":"","status":"complete"}]}');
      PRAGMA user_version = 10;
    `)
    sqlite.close()

    expect(() => openDatabase(dbPath)).toThrow("active 候选不存在")
    expect(userVersion(dbPath)).toBe(10)
    expect(fs.existsSync(`${dbPath}.bak`)).toBe(true)
  })

  // ------------------------------------------------------------ v13 → v14 Prompt 快照分表

  it("v13 → v14：generation.prompt 搬进 message_prompts 并从消息文档移除", () => {
    openDatabase(dbPath).$client.close()
    const sqlite = new Database(dbPath)
    sqlite.exec(`
      DROP TABLE message_prompts;
      INSERT INTO characters (name, created_at) VALUES ('角色A', '2026-10-01T00:00:00Z');
      INSERT INTO sessions (id, character_id, title, created_at, updated_at)
        VALUES (1, 1, '会话', '2026-10-01T00:00:00Z', '2026-10-01T00:00:00Z');
      INSERT INTO messages (id, session_id, seq, role, status, data)
        VALUES (1, 1, 1, 'assistant', 'complete',
          '{"content":"你好","generation":{"providerId":"p1","model":"m1","startedAt":"2026-10-01T00:00:00Z","prompt":[{"slot":1,"key":"main_prompt","placement":"system","role":"system","content":"人格","tokens":2}]}}');
      PRAGMA user_version = 13;
    `)
    sqlite.close()

    openDatabase(dbPath).$client.close()

    expect(userVersion(dbPath)).toBe(LATEST_VERSION)
    expect(
      rows(dbPath, "SELECT message_id, prompt FROM message_prompts"),
    ).toEqual([
      {
        message_id: 1,
        prompt:
          '[{"slot":1,"key":"main_prompt","placement":"system","role":"system","content":"人格","tokens":2}]',
      },
    ])
    const [message] = rows<{ data: string }>(
      dbPath,
      "SELECT data FROM messages WHERE id = 1",
    )
    expect(JSON.parse(message.data)).toEqual({
      content: "你好",
      generation: {
        providerId: "p1",
        model: "m1",
        startedAt: "2026-10-01T00:00:00Z",
      },
    })

    // 快照随消息删除级联消失
    const db = new Database(dbPath)
    db.pragma("foreign_keys = ON")
    db.prepare("DELETE FROM messages WHERE id = 1").run()
    db.close()
    expect(rows(dbPath, "SELECT message_id FROM message_prompts")).toEqual([])
  })

  // ------------------------------------------------------------ v14 → v15 覆盖索引

  it("v14 → v15：记忆索引扩展为覆盖索引（含 id/description）", () => {
    openDatabase(dbPath).$client.close()
    const sqlite = new Database(dbPath)
    sqlite.exec(`
      DROP INDEX memories_character_status_updated_idx;
      CREATE INDEX memories_character_status_updated_idx
        ON memories(character_id, status, updated_at DESC);
      PRAGMA user_version = 14;
    `)
    sqlite.close()

    openDatabase(dbPath).$client.close()

    expect(userVersion(dbPath)).toBe(LATEST_VERSION)
    expect(
      rows<{ name: string }>(
        dbPath,
        "PRAGMA index_info(memories_character_status_updated_idx)",
      ).map((column) => column.name),
    ).toEqual(["character_id", "status", "updated_at", "id", "description"])
  })

  // ------------------------------------------------------------ v15 → v16 当前会话指针

  it("v15 → v16：按每个角色最近更新的会话回填当前会话指针", () => {
    openDatabase(dbPath).$client.close()
    const sqlite = new Database(dbPath)
    sqlite.exec(`
      INSERT INTO characters (name, created_at) VALUES ('角色A', '2026-10-01T00:00:00Z');
      INSERT INTO characters (name, created_at) VALUES ('角色B', '2026-10-01T00:00:00Z');
      INSERT INTO sessions (character_id, title, created_at, updated_at)
        VALUES (1, '旧会话', '2026-10-01T00:00:00Z', '2026-10-01T00:00:00Z');
      INSERT INTO sessions (character_id, title, created_at, updated_at)
        VALUES (1, '新会话', '2026-10-02T00:00:00Z', '2026-10-02T00:00:00Z');
      PRAGMA user_version = 15;
    `)
    sqlite.close()

    openDatabase(dbPath).$client.close()

    expect(userVersion(dbPath)).toBe(LATEST_VERSION)
    expect(
      rows<{ current_session_id: number | null }>(
        dbPath,
        "SELECT current_session_id FROM characters ORDER BY id",
      ),
    ).toEqual([{ current_session_id: 2 }, { current_session_id: null }])
  })

  it("已迁移的库重开：不重跑迁移，用户设置保持原值", () => {
    openDatabase(dbPath).$client.close()
    const sqlite = new Database(dbPath)
    sqlite.prepare("INSERT INTO settings (key, value) VALUES ('currentAgent', '\"cursor\"')").run()
    sqlite.close()

    openDatabase(dbPath).$client.close()

    expect(rows(dbPath, "SELECT value FROM settings WHERE key = 'currentAgent'")).toEqual([
      { value: '"cursor"' },
    ])
  })

})
