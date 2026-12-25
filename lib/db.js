/**
 * 数据库管理模块
 * 使用 Node.js 内置 node:sqlite (DatabaseSync API)
 */

import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync } from 'fs';
import { join, dirname } from 'path';

// ─── 默认路径（由项目决定：从 cwd 上溯找 .hui/，不写死绝对路径） ──
const DEFAULT_DB_PATH = process.env.HUI_DB_PATH || '.hui/hui.db';

// ─── DDL ────────────────────────────────────────────────────
export const DDL = `
-- 单元表：记忆真值层
CREATE TABLE IF NOT EXISTS units (
  id           TEXT PRIMARY KEY,
  space_id     TEXT NOT NULL DEFAULT 'default',
  claim        TEXT NOT NULL,
  body         TEXT NOT NULL,
  body_sha     TEXT NOT NULL UNIQUE,
  strength     REAL NOT NULL DEFAULT 0.3,
  emotion      INTEGER NOT NULL DEFAULT 0,
  anchored     INTEGER NOT NULL DEFAULT 0,
  confidence   REAL NOT NULL DEFAULT 1.0,
  status       TEXT NOT NULL DEFAULT 'live',
  valid_until  INTEGER,
  temporal     TEXT,
  encoded_at   INTEGER NOT NULL,
  last_seen_at INTEGER,
  source       TEXT,
  created_at   INTEGER NOT NULL,
  superseded_by TEXT,
  occurred_at   INTEGER,
  replied_at    INTEGER,
  fixed_layer   INTEGER NOT NULL DEFAULT 0
);

-- 连接表
CREATE TABLE IF NOT EXISTS links (
  src TEXT NOT NULL,
  dst TEXT NOT NULL,
  w REAL NOT NULL DEFAULT 0.1,
  kind TEXT NOT NULL DEFAULT 'cooccur',
  updated_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (src, dst)
);

-- 观测表：环形表，最多 5000 行
CREATE TABLE IF NOT EXISTS observations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  unit_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  at INTEGER NOT NULL,
  session TEXT,
  conf REAL,
  weight REAL NOT NULL DEFAULT 1.0,
  consumed_at INTEGER
);

-- Receipts 表
CREATE TABLE IF NOT EXISTS receipts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  op TEXT NOT NULL,
  target TEXT NOT NULL,
  before_json TEXT,
  after_json TEXT,
  reason TEXT,
  dry_run INTEGER NOT NULL DEFAULT 1,
  batch INTEGER,
  space_id TEXT DEFAULT 'unknown',
  kind TEXT DEFAULT 'replay'
);

-- Tombstones 表
CREATE TABLE IF NOT EXISTS tombstones (
  id TEXT PRIMARY KEY,
  claim_sha TEXT NOT NULL,
  at INTEGER NOT NULL,
  why TEXT,
  space_id TEXT DEFAULT 'unknown',
  batch INTEGER,
  reason TEXT
);

-- Meta 表
CREATE TABLE IF NOT EXISTS meta (
  k TEXT PRIMARY KEY,
  v TEXT NOT NULL
);

-- 冲突表（v3）：独立表，相似单元标记，不合并不覆盖（规格 §9）
CREATE TABLE IF NOT EXISTS conflicts (
  a_unit     TEXT NOT NULL REFERENCES units(id),
  b_unit     TEXT NOT NULL REFERENCES units(id),
  similarity REAL NOT NULL,
  resolved   INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (a_unit, b_unit)
);

-- 嵌入模型元信息表（v3）：每个模型的向量维度与变更时间（规格 §1.5）
CREATE TABLE IF NOT EXISTS embeddings_meta (
  model_id   TEXT PRIMARY KEY,
  dim        INTEGER NOT NULL,
  changed_at INTEGER NOT NULL
);

-- 记忆空间：一个空间 = 一套独立的记忆库视图 + 自己的嵌入模型 + 自己的 Soul
CREATE TABLE IF NOT EXISTS spaces (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  description TEXT,
  provider_id TEXT,
  embed_model TEXT,
  embed_dim   INTEGER,
  chat_model  TEXT,
  soul        TEXT,
  color       TEXT,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);

-- 记忆来源（Provider）：Ollama 本地 / 任何 OpenAI 兼容端点（官方 key）
CREATE TABLE IF NOT EXISTS providers (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  kind       TEXT NOT NULL DEFAULT 'ollama',
  endpoint   TEXT NOT NULL,
  api_key    TEXT,
  models     TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- 资料溯源（O4 · 资料模块开发文档 §3.1(c)）：原文 → 派生记忆，多对多
CREATE TABLE IF NOT EXISTS doc_lineage (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  space_id TEXT NOT NULL DEFAULT 'default',
  doc_id TEXT NOT NULL,
  chunk_ord INTEGER NOT NULL DEFAULT 0,
  unit_id TEXT,
  claim TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'source',
  created_at INTEGER NOT NULL DEFAULT 0,
  UNIQUE(doc_id, chunk_ord, claim)
);
CREATE INDEX IF NOT EXISTS idx_doc_lineage_unit ON doc_lineage(space_id, unit_id);
CREATE INDEX IF NOT EXISTS idx_doc_lineage_doc ON doc_lineage(space_id, doc_id);

-- FTS5 虚拟表
CREATE VIRTUAL TABLE IF NOT EXISTS units_fts USING fts5(
  claim, body,
  content='units',
  content_rowid='rowid'
);

-- FTS5 触发器
CREATE TRIGGER IF NOT EXISTS units_ai AFTER INSERT ON units BEGIN
  INSERT INTO units_fts(rowid, claim, body) VALUES (new.rowid, new.claim, new.body);
END;

CREATE TRIGGER IF NOT EXISTS units_ad AFTER DELETE ON units BEGIN
  INSERT INTO units_fts(units_fts, rowid, claim, body) VALUES ('delete', old.rowid, old.claim, old.body);
END;

CREATE TRIGGER IF NOT EXISTS units_au AFTER UPDATE ON units BEGIN
  INSERT INTO units_fts(units_fts, rowid, claim, body) VALUES ('delete', old.rowid, old.claim, old.body);
  INSERT INTO units_fts(rowid, claim, body) VALUES (new.rowid, new.claim, new.body);
END;

-- 反思模块提案表（O5）：整理层只写提案，落库走执行器（提案-执行分离）
CREATE TABLE IF NOT EXISTS proposals (
  id TEXT PRIMARY KEY,
  space_id TEXT NOT NULL DEFAULT 'default',
  batch INTEGER,
  kind TEXT NOT NULL,
  target_ids TEXT,
  before_json TEXT,
  after_json TEXT,
  reason TEXT,
  status TEXT NOT NULL DEFAULT 'draft',
  created_at INTEGER NOT NULL DEFAULT 0,
  decided_by TEXT,
  decided_at INTEGER,
  applied_at INTEGER,
  receipt_id INTEGER
);
CREATE INDEX IF NOT EXISTS idx_proposals_space_batch ON proposals(space_id, batch, status);
CREATE INDEX IF NOT EXISTS idx_proposals_space_status ON proposals(space_id, status, created_at);
`;

// ─── v3 迁移：units 补列 + 索引 + 旧数据回填 NULL（幂等） ──
// 铁律：occurred_at/replied_at 旧数据一律 NULL，禁拿 created_at 顶替。
// 说明：ALTER TABLE ADD COLUMN 对既有行天然回填 NULL，此处仅做一次性显式清空
//       （用 meta 标记保证只跑一次，绝不在每次打开库时误清新数据）。
export function ensureV3Schema(db) {
  const cols = db.prepare('PRAGMA table_info(units)').all().map((c) => c.name);
  if (!cols.includes('superseded_by')) db.exec('ALTER TABLE units ADD COLUMN superseded_by TEXT');
  if (!cols.includes('occurred_at')) db.exec('ALTER TABLE units ADD COLUMN occurred_at INTEGER');
  if (!cols.includes('replied_at')) db.exec('ALTER TABLE units ADD COLUMN replied_at INTEGER');
  if (!cols.includes('fixed_layer')) db.exec('ALTER TABLE units ADD COLUMN fixed_layer INTEGER NOT NULL DEFAULT 0');
  // v3 §1.4：observations 补 conf 列（归因置信度，旧库幂等迁移）
  try {
    const ocols = db.prepare('PRAGMA table_info(observations)').all().map((c) => c.name);
    if (!ocols.includes('conf')) db.exec('ALTER TABLE observations ADD COLUMN conf REAL');
  } catch {
    /* observations 表可能还没建，由 DDL 负责 */
  }

  // 索引（幂等；idx_units_status 若已存在则跳过）
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_units_strength ON units(strength DESC);
    CREATE INDEX IF NOT EXISTS idx_units_occurred ON units(occurred_at);
    CREATE INDEX IF NOT EXISTS idx_units_status ON units(status);
    CREATE INDEX IF NOT EXISTS idx_links_from ON links(src);
    CREATE INDEX IF NOT EXISTS idx_obs_unit ON observations(unit_id, id);
  `);

  // 旧数据回填：一次性把 occurred_at/replied_at 显式置 NULL（防历史脏数据，禁 created_at 顶替）
  const backfilled = db.prepare("SELECT v FROM meta WHERE k = 'v3_null_backfill'").get();
  if (!backfilled) {
    db.exec('UPDATE units SET occurred_at = NULL, replied_at = NULL');
    db.prepare(
      "INSERT INTO meta (k, v) VALUES ('v3_null_backfill', '1') ON CONFLICT(k) DO UPDATE SET v = excluded.v"
    ).run();
  }
}

/**
 * v4 账本迁移（回放模块 B 批）：批次号 / 空间隔离 / 执据来源 / 归档原因。
 * 幂等：只补列 + 只回填一次（meta 标记）。
 */
export function ensureLedgerSchema(db) {
  const addCol = (table, col, decl) => {
    try {
      const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
      if (!cols.includes(col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${decl}`);
    } catch {
      /* 表可能还没建，由 DDL 负责 */
    }
  };
  addCol('receipts', 'batch', 'INTEGER');
  addCol('receipts', 'space_id', "TEXT DEFAULT 'unknown'");
  addCol('receipts', 'kind', "TEXT DEFAULT 'replay'");
  addCol('tombstones', 'space_id', "TEXT DEFAULT 'unknown'");
  addCol('tombstones', 'batch', 'INTEGER');
  addCol('tombstones', 'reason', 'TEXT');
  addCol('links', 'created_at', 'INTEGER NOT NULL DEFAULT 0');
  // O19：老库里资料动作（op 以 doc- 开头）当年都落成 kind='replay' —— 回填成 'doc'，
  //   这样「资料动作标 kind=replay 的条数」在新旧库上都是 0（开发文档 §9.2 基线）。
  const docKind = db.prepare("SELECT v FROM meta WHERE k = 'doc_receipt_kind_backfill_v1'").get();
  if (!docKind) {
    try {
      db.prepare("UPDATE receipts SET kind = 'doc' WHERE op LIKE 'doc-%' AND (kind IS NULL OR kind = 'replay')").run();
      db.prepare("INSERT INTO meta (k, v) VALUES ('doc_receipt_kind_backfill_v1', '1') ON CONFLICT(k) DO UPDATE SET v = excluded.v").run();
    } catch {
      /* 回填失败不阻断开库 */
    }
  }
  const done = db.prepare("SELECT v FROM meta WHERE k = 'ledger_backfill'").get();
  if (!done) {
    try {
      db.exec("UPDATE receipts SET space_id = 'unknown' WHERE space_id IS NULL");
      db.exec("UPDATE tombstones SET space_id = 'unknown' WHERE space_id IS NULL");
      db.exec("UPDATE tombstones SET reason = 'legacy' WHERE reason IS NULL");
      db.exec("UPDATE links SET created_at = updated_at WHERE created_at IS NULL OR created_at = 0");
      db.prepare(
        "INSERT INTO meta (k, v) VALUES ('ledger_backfill', '1') ON CONFLICT(k) DO UPDATE SET v = excluded.v"
      ).run();
    } catch {
      /* 回填失败不阻断开库 */
    }
  }
}

/**
 * 反思模块提案表迁移（O5）：幂等补列 + 补索引。
 * 表本身已在 DDL 里建好；老库补列、重复列异常只吞不改。
 */
export function ensureProposalSchema(db) {
  const addCol = (table, col, decl) => {
    try {
      const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
      if (!cols.includes(col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${decl}`);
    } catch {
      /* 重复列 / 锁表：吞掉，下一次开库再试 */
    }
  };
  addCol('proposals', 'decided_by', 'TEXT');
  addCol('proposals', 'decided_at', 'INTEGER');
  addCol('proposals', 'applied_at', 'INTEGER');
  addCol('proposals', 'receipt_id', 'INTEGER');
  try {
    db.exec(
      'CREATE INDEX IF NOT EXISTS idx_proposals_space_batch ON proposals(space_id, batch, status);' +
      'CREATE INDEX IF NOT EXISTS idx_proposals_space_status ON proposals(space_id, status, created_at);'
    );
  } catch {
    /* 索引已存在 */
  }
}

// ─── 数据库连接 ─────────────────────────────────────────────
let _db = null;

export function getDb(dbPath = DEFAULT_DB_PATH) {
  if (_db) return _db;
  
  // 确保目录存在
  const dbDir = dirname(dbPath);
  if (!existsSync(dbDir)) {
    mkdirSync(dbDir, { recursive: true });
  }
  
  _db = new DatabaseSync(dbPath);
  return _db;
}

export function closeDb() {
  if (_db) {
    _db.close();
    _db = null;
  }
}

// ─── 迁移 ───────────────────────────────────────────────────
export function migrate(dbPath = DEFAULT_DB_PATH, dryRun = true) {
  if (dryRun) {
    console.log('[migrate] DRY-RUN mode: DDL would be executed');
    console.log('[migrate] Database:', dbPath);
    console.log('[migrate] Schema version: 6');
    console.log('[migrate] Embedding model: nomic-embed-text-v2-moe (768 dim)');
    return { dryRun: true, ddlLines: DDL.split('\n').filter(l => l.trim()).length };
  }
  
  const db = getDb(dbPath);
  
  // 执行 DDL
  db.exec(DDL);
  
  // v3 补列 + 索引 + 旧数据回填 NULL（幂等）
  ensureV3Schema(db);
  
  // 写入 meta
  const now = Math.floor(Date.now() / 1000);
  db.prepare(`INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)`).run('schema_version', '6');
  db.prepare(`INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)`).run('embedding_model', 'nomic-embed-text-v2-moe');
  db.prepare(`INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)`).run('embedding_dim', '768');
  db.prepare(`INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)`).run('created_at', String(now));
  db.prepare(`INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)`).run('last_migrate_at', String(now));
  
  // 写入 receipt
  db.prepare(`INSERT INTO receipts (at, op, target, before_json, after_json, reason, dry_run) 
              VALUES (?, ?, ?, ?, ?, ?, ?)`).run(
    now, 'migrate', 'schema', null, 
    JSON.stringify({ schema_version: 6 }), 
    'Initial migration', 0
  );
  
  console.log('[migrate] Complete');
  return { dryRun: false, tables: ['units', 'links', 'observations', 'receipts', 'tombstones', 'meta', 'units_fts'] };
}

// ─── 统计 ───────────────────────────────────────────────────
export function stat(dbPath = DEFAULT_DB_PATH, dryRun = true) {
  const result = {
    path: dbPath,
    dryRun,
    units: {},
    links: 0,
    observations: 0,
    receipts: 0,
    meta: {}
  };
  
  if (dryRun) {
    result.status = 'dry-run (no database)';
    return result;
  }
  
  const db = getDb(dbPath);
  
  // 单元统计
  const unitCounts = db.prepare(`
    SELECT status, COUNT(*) as cnt 
    FROM units 
    GROUP BY status
  `).all();
  
  for (const row of unitCounts) {
    result.units[row.status] = row.cnt;
  }
  
  // Links
  const linksRow = db.prepare('SELECT COUNT(*) as cnt FROM links').get();
  result.links = linksRow?.cnt || 0;
  
  // Observations
  const obsRow = db.prepare('SELECT COUNT(*) as cnt FROM observations').get();
  result.observations = obsRow?.cnt || 0;
  
  // Receipts
  const receiptRow = db.prepare('SELECT COUNT(*) as cnt FROM receipts').get();
  result.receipts = receiptRow?.cnt || 0;
  
  // Meta
  const metaRows = db.prepare('SELECT k, v FROM meta').all();
  for (const row of metaRows) {
    result.meta[row.k] = row.v;
  }
  
  return result;
}

export default {
  DDL,
  getDb,
  closeDb,
  migrate,
  stat,
  ensureV3Schema,
  ensureLedgerSchema
};
