/**
 * 资料库（吸收 dsh-mnemon 的 Documents 引擎，但只保留「喂进来 → 切片 → 语义检索」这条主线）。
 *
 * 设计取舍：
 * - 不建独立的文档库：和记忆共用 hui.db，用 space_id 隔离，跟记忆空间同一个边界。
 * - 切片按段落贪心拼到 600 字，相邻块留 80 字重叠（够接上下文，又不至于整篇重复）。
 * - 向量单独放 doc_vectors，不混进 embedding_vectors —— 记忆单元的维度校验是硬闸门，
 *   把文档块塞进同一张表会让「换模型必须 reindex」的判断变得含糊。
 * - 检索走「向量优先 + 关键词兜底」：Ollama 挂了也还能按标题/正文找。
 */
import { createHash } from 'node:crypto';
import { THRESHOLD_DEFAULTS } from './config.js';

export const CHUNK_CHARS = 600;
export const CHUNK_OVERLAP = 80;
export const DOC_DDL = `
CREATE TABLE IF NOT EXISTS documents (
  id          TEXT PRIMARY KEY,
  space_id    TEXT NOT NULL DEFAULT 'default',
  title       TEXT NOT NULL,
  source      TEXT,
  bytes       INTEGER NOT NULL DEFAULT 0,
  sha         TEXT NOT NULL,
  chunks      INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_docs_space ON documents(space_id, updated_at);
CREATE TABLE IF NOT EXISTS doc_chunks (
  id        TEXT PRIMARY KEY,
  doc_id    TEXT NOT NULL,
  space_id  TEXT NOT NULL DEFAULT 'default',
  ord       INTEGER NOT NULL,
  text      TEXT NOT NULL,
  bytes     INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_chunks_doc ON doc_chunks(doc_id, ord);
CREATE INDEX IF NOT EXISTS idx_chunks_space ON doc_chunks(space_id);
CREATE TABLE IF NOT EXISTS doc_vectors (
  chunk_id  TEXT PRIMARY KEY,
  doc_id    TEXT NOT NULL,
  space_id  TEXT NOT NULL DEFAULT 'default',
  dim       INTEGER NOT NULL,
  vector    BLOB NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_docvec_space ON doc_vectors(space_id);
`;

const sha = (s) => createHash('sha256').update(s, 'utf8').digest('hex');
const nid = (prefix) => `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

/** 按段落切片：整段短于 CHUNK_CHARS 就并进当前块；超长段落硬切。 */
export function chunkText(text, { size = CHUNK_CHARS, header = '' } = {}) {
  const raw = String(text || '').replace(/\r\n/g, '\n').trim();
  if (!raw) return [];
  const head = String(header || '').trim();

  // 按「段落 → 换行 → 句末 → 分句 → 空白」由粗到细递归切；整篇塞进一块就别切
  const SEPS = ['\n\n', '\n', '。', '！', '？', '；', '，', ' '];
  const hardSplit = (t, seps) => {
    if (t.length <= size) return [t];
    if (!seps.length) {
      const out = [];
      for (let i = 0; i < t.length; i += size) out.push(t.slice(i, i + size));
      return out;
    }
    const [sep, ...rest] = seps;
    const parts = t.split(sep);
    if (parts.length < 2) return hardSplit(t, rest);
    const merged = [];
    let buf = '';
    for (const part of parts) {
      const piece = part + sep;
      if ((buf + piece).length > size) {
        if (buf) merged.push(buf);
        buf = piece.length > size ? '' : piece;
        if (piece.length > size) merged.push(...hardSplit(piece, rest));
      } else {
        buf += piece;
      }
    }
    if (buf) merged.push(buf);
    return merged;
  };

  const pieces = hardSplit(raw, SEPS).map((x) => x.trim()).filter(Boolean);
  // 1 句重叠：拿上一块最后一句（以句末标点切），最多 80 字
  const tailSentence = (t) => {
    const m = t.match(/[^。！？；\n]{1,80}[。！？；]/g);
    return m && m.length ? m[m.length - 1] : '';
  };
  const out = [];
  let prevTail = '';
  for (const piece of pieces) {
    const body = prevTail ? prevTail + piece : piece;
    const withHead = head && out.length === 0 ? head + '\n' + body : body;
    out.push(withHead.trim());
    prevTail = tailSentence(piece);
  }
  // 末块太碎就并回上一块（合并后不超过 1.5 倍 size 才并）
  if (out.length > 1) {
    const last = out[out.length - 1];
    const prev = out[out.length - 2];
    if (last.length < size * 0.35 && prev.length + last.length <= size * 1.5) {
      out.splice(out.length - 2, 2, prev + last);
    }
  }

  // 超长块按最近句末重切；实在没有标点才硬切
  const splitAtSentence = (t) => {
    if (t.length <= size) return [t];
    const window = t.slice(Math.floor(size * 0.45), Math.floor(size * 1.25));
    const marks = [...window.matchAll(/[。！？；\n]/g)];
    const mid = Math.floor((window.length - 1) / 2);
    let cut = -1;
    if (marks.length) {
      let best = marks[0];
      for (const m of marks) if (Math.abs(m.index - mid) < Math.abs(best.index - mid)) best = m;
      cut = Math.floor(size * 0.45) + best.index + 1;
    }
    if (cut <= 0 || cut >= t.length) cut = Math.min(size, t.length - 1);
    return [t.slice(0, cut).trim(), ...splitAtSentence(t.slice(cut).trim())];
  };

  const final = [];
  for (const c of out) final.push(...splitAtSentence(c));

  // rebalance：碎块向下合并，避免出现 100~200 字的小块
  const rebalance = (arr) => {
    const res = [];
    for (const c of arr) {
      if (res.length) {
        const prev = res[res.length - 1];
        if (c.length < size * 0.5 && prev.length + c.length <= size * 1.05) {
          res[res.length - 1] = prev + c;
          continue;
        }
      }
      res.push(c);
    }
    return res;
  };
  return rebalance(final).filter(Boolean);
}

export function ensureDocSchema(db) {
  const d = db && typeof db.prepare === 'function' ? db : db && db.db;
  if (!d) return;
  d.exec(DOC_DDL);
  // ── 资料模块 B 批迁移（O1 · 开发文档 §3.1）──
  // 铁律：迁移失败必须抛出来并阻止写入（静默跳过 = 老库跑新代码走不通）。
  {
    const addCol = (table, col, decl) => {
      const cols = d.prepare('PRAGMA table_info(' + table + ')').all().map((c) => c.name);
      if (!cols.includes(col)) d.exec('ALTER TABLE ' + table + ' ADD COLUMN ' + col + ' ' + decl);
    };
    addCol('documents', 'version', 'INTEGER NOT NULL DEFAULT 1');
    addCol('documents', 'supersedes_id', 'TEXT');
    addCol('documents', 'superseded_by', 'TEXT');
    addCol('documents', 'archived_at', 'INTEGER NOT NULL DEFAULT 0');
    addCol('documents', 'embed_state', `TEXT NOT NULL DEFAULT 'none'`);
    addCol('documents', 'embed_error', 'TEXT');
    addCol('doc_chunks', 'embed_state', `TEXT NOT NULL DEFAULT 'none'`);
    addCol('doc_chunks', 'embed_error', 'TEXT');
    d.exec('CREATE INDEX IF NOT EXISTS idx_documents_title ON documents(space_id, title);');
    d.exec('CREATE INDEX IF NOT EXISTS idx_documents_archived ON documents(space_id, archived_at);');
    d.exec('CREATE INDEX IF NOT EXISTS idx_documents_supersedes ON documents(supersedes_id);');
  }
  // 资料由 agent 接管：整理过的打时间戳，之后就不再重复提炼
  try {
    const cols = d.prepare('PRAGMA table_info(documents)').all().map((c) => c.name);
    if (!cols.includes('digested_at')) d.exec('ALTER TABLE documents ADD COLUMN digested_at INTEGER NOT NULL DEFAULT 0');
    if (!cols.includes('digest_note')) d.exec("ALTER TABLE documents ADD COLUMN digest_note TEXT NOT NULL DEFAULT ''");
    const ccols = d.prepare('PRAGMA table_info(doc_chunks)').all().map((c) => c.name);
    if (ccols.length && !ccols.includes('sha')) d.exec("ALTER TABLE doc_chunks ADD COLUMN sha TEXT NOT NULL DEFAULT ''");
    // P0 原文落盘：老的库也要补上 origin / sid / seq / archived
    if (!cols.includes('origin')) d.exec("ALTER TABLE documents ADD COLUMN origin TEXT NOT NULL DEFAULT 'manual'");
    if (!cols.includes('sid')) d.exec("ALTER TABLE documents ADD COLUMN sid TEXT NOT NULL DEFAULT ''");
    if (!cols.includes('seq')) d.exec('ALTER TABLE documents ADD COLUMN seq INTEGER NOT NULL DEFAULT 0');
    if (!cols.includes('archived')) d.exec('ALTER TABLE documents ADD COLUMN archived INTEGER');
    // v3 §2 双时间：事件发生/回复时刻（缺失标 NULL，禁拿 created_at 顶替）
    if (!cols.includes('occurred_at')) d.exec('ALTER TABLE documents ADD COLUMN occurred_at INTEGER');
    if (!cols.includes('replied_at')) d.exec('ALTER TABLE documents ADD COLUMN replied_at INTEGER');
    // 块也要能归档（搜索/统计都带 archived IS NULL）
    if (ccols.length && !ccols.includes('archived')) d.exec('ALTER TABLE doc_chunks ADD COLUMN archived INTEGER')
    // B9 · O21 迁移：老库里 origin='capture' 却从没打戳的（封存了但一直没被提炼过），
    // 语义上就是「已封存待提炼」→ 升为 capture-pending，这样它才会进待提炼清单。
    // 已打戳的（digested_at≠0）保持 capture 不动。幂等：跑多少次结果都一样。
    d.exec("UPDATE documents SET origin = 'capture-pending' WHERE origin = 'capture' AND COALESCE(digested_at, 0) = 0");
  } catch {
    /* 老库没有这张表也不影响主流程 */
  }
}

/**
 * 资料侧 FTS5（O10 · 开发文档 §3.1(d)）：
 *   doc_fts        —— unicode61 全文索引（英文/数字有效）
 *   doc_fts_bigram —— 中文 2 字滑窗表（unicode61 不切中文）
 * sqlite 没编 FTS5 时降级（返回 ok:false），检索落回 LIKE 兜底并在自检里报 degraded。
 */
export function ensureDocFts(db) {
  const d = db && typeof db.prepare === 'function' ? db : db && db.db;
  if (!d) return { ok: false, error: 'no db' };
  try {
    d.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS doc_fts USING fts5(
      text, doc_id UNINDEXED, chunk_ord UNINDEXED, tokenize='unicode61')`);
    d.exec('CREATE TABLE IF NOT EXISTS doc_fts_bigram (doc_id TEXT NOT NULL, chunk_ord INTEGER NOT NULL, term TEXT NOT NULL, PRIMARY KEY(doc_id, chunk_ord, term));');
    d.exec('CREATE INDEX IF NOT EXISTS idx_doc_fts_bigram_term ON doc_fts_bigram(term);');
    d.exec('CREATE TRIGGER IF NOT EXISTS doc_fts_ai AFTER INSERT ON doc_chunks BEGIN INSERT INTO doc_fts(rowid, text, doc_id, chunk_ord) VALUES (new.rowid, new.text, new.doc_id, new.ord); END');
    d.exec('CREATE TRIGGER IF NOT EXISTS doc_fts_ad AFTER DELETE ON doc_chunks BEGIN DELETE FROM doc_fts WHERE rowid = old.rowid; END');
    d.exec('CREATE TRIGGER IF NOT EXISTS doc_fts_au AFTER UPDATE ON doc_chunks BEGIN DELETE FROM doc_fts WHERE rowid = old.rowid; INSERT INTO doc_fts(rowid, text, doc_id, chunk_ord) VALUES (new.rowid, new.text, new.doc_id, new.ord); END');
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
}

/** RRF 融合常数（O11 · 开发文档 §3.5）：k=60 —— 局部实现，不复用已删的 recallMulti。 */
const RRF_K = 60;

/** 中文切词：连续汉字串 → 2 字滑窗（单字成串时保留单字）。FTS 的 unicode61 不切中文，所以另建一张 bigram 表。 */
function cjkTerms(text) {
  const out = [];
  for (const m of String(text || '').matchAll(/[\u4e00-\u9fff]+/g)) {
    const run = m[0];
    if (run.length === 1) {
      out.push(run);
      continue;
    }
    for (let i = 0; i + 1 < run.length; i += 1) out.push(run.slice(i, i + 2));
  }
  return out;
}

/** 检索词拆分：拉丁词（走 doc_fts）+ 中文 2 字（走 doc_fts_bigram）。 */
function docSearchTerms(q) {
  const latin = [];
  const cjk = [];
  const s = String(q || '');
  for (const m of s.matchAll(/[a-z0-9_][a-z0-9_.\-]*/gi)) {
    const t = String(m[0]).toLowerCase();
    if (t.length >= 2 && !latin.includes(t)) latin.push(t);
  }
  for (const t of cjkTerms(s)) if (!cjk.includes(t)) cjk.push(t);
  return { latin, cjk };
}

/**
 * 老库一次性回填 FTS（O10）：doc_fts 索引 + doc_fts_bigram 词表。
 * 触发器只对「之后的写入」生效，老库里已有的块必须补一次。回填标记写 meta，跑一次就够。
 */
export function backfillDocFts(db) {
  const d = db && typeof db.prepare === 'function' ? db : db && db.db;
  if (!d) return { ok: false, error: 'no db' };
  try {
    const mark = d.prepare('SELECT v FROM meta WHERE k = ?').get('doc_fts_backfill_v1');
    if (mark && String(mark.v || '') === 'done') return { ok: true, skipped: true, reason: 'already_backfilled' };
    const chunks = d.prepare('SELECT rowid AS rid, doc_id, ord, text FROM doc_chunks').all();
    const insFts = d.prepare('INSERT OR REPLACE INTO doc_fts(rowid, text, doc_id, chunk_ord) VALUES (?, ?, ?, ?)');
    const insBg = d.prepare('INSERT OR IGNORE INTO doc_fts_bigram(doc_id, chunk_ord, term) VALUES (?, ?, ?)');
    let n = 0;
    // 整个回填放一个事务里：逐条提交时每条 bigram 都要刷一次 WAL，
    // 老库（943 块 → 9.5 万行 bigram）实测要 100 秒以上，插件开库被拖死。
    // 单事务提交后同量级只要几百毫秒。
    let inTx = false;
    try {
      d.exec('BEGIN IMMEDIATE');
      inTx = true;
    } catch {
      /* 已经在事务里（或不支持事务）就照旧逐条写 */
    }
    try {
      for (const c of chunks) {
        const did = String(c.doc_id || '');
        const ord = Number(c.ord || 0);
        try {
          insFts.run(Number(c.rid), String(c.text || ''), did, ord);
        } catch {
          /* 单块失败不拖垮整库回填 */
        }
        for (const t of cjkTerms(c.text)) {
          try {
            insBg.run(did, ord, t);
          } catch {}
        }
        n += 1;
      }
    } finally {
      if (inTx) {
        try { d.exec('COMMIT'); } catch { try { d.exec('ROLLBACK'); } catch {} }
      }
    }
    try {
      d.prepare('INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run('doc_fts_backfill_v1', 'done');
    } catch {}
    return { ok: true, chunks: n };
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
}

export class Documents {
  constructor(store, embedder) {
    this.store = store;
    this.embedder = embedder;
    ensureDocSchema(store.db);
    this.db = store.db;
    this.spaceId = store.spaceId || 'default';
    // 资料侧 FTS（O10）：sqlite 没编 FTS5 时降级 → 检索落 LIKE 兜底
    this.fts = ensureDocFts(store.db);
    // O10：老库一次性回填 FTS（触发器只管之后的写入）
    this.ftsBackfill = this.fts && this.fts.ok ? backfillDocFts(store.db) : { ok: false, error: 'fts_unavailable' };
  }

  list() {
    // V-D26：前端批 F1–F4 需要 archived / version / embed_state —— 服务端先把字段带出来
    return this.db
      .prepare(
        `SELECT id, title, source, bytes, chunks, created_at, updated_at,
                COALESCE(archived_at, 0) AS archived_at, version, embed_state, embed_error,
                supersedes_id, superseded_by, origin
           FROM documents WHERE space_id = ? ORDER BY updated_at DESC LIMIT 200`
      )
      .all(this.spaceId);
  }

  get(id) {
    const doc = this.db
      .prepare('SELECT * FROM documents WHERE id = ? AND space_id = ?')
      .get(id, this.spaceId);
    if (!doc) return null;
    const rows = this.db
      .prepare('SELECT id, ord, text, bytes FROM doc_chunks WHERE doc_id = ? ORDER BY ord')
      .all(id);
    // documents.chunks 是「段数」，这里是「段对象数组」；同名字段两种类型会坑前端（问题单 #28）
    return {
      ...doc,
      chunkCount: Number(doc.chunks || rows.length || 0),
      chunkRows: rows,
      text: rows.map((r) => r.text).join(String.fromCharCode(10, 10))
    };
  }

  /**
   * 归档（O2 · 开发文档 §3.3）：**只写 archived_at**，块文本与向量全部保留，不删任何行。
   *   supersededBy 有值时一并写上（版本链 O3 用）。
   *   归档后检索仍能命中该篇，命中项带 archived 标记（O24 打标而不是先排除）。
   */
  archive(id, { reason = '', supersededBy = null } = {}) {
    const now = Math.floor(Date.now() / 1000);
    const info = this.db
      .prepare(
        `UPDATE documents
            SET archived_at = ?,
                superseded_by = COALESCE(?, superseded_by),
                updated_at = ?
          WHERE id = ? AND space_id = ? AND COALESCE(archived_at, 0) = 0`
      )
      .run(now, supersededBy ? String(supersededBy) : null, now, String(id), this.spaceId);
    const ok = Number(info.changes || 0) > 0;
    return {
      ok,
      archived: ok,
      id: String(id),
      at: ok ? now : 0,
      reason: String(reason || '').slice(0, 200),
      alreadyArchived: !ok
    };
  }

  /**
   * 彻底删除（O2）：物理删三表 —— **只在用户明确要求彻底删除时走**，必须带 reason 与 confirmToken。
   *   调用前必须先把正文摘要写进 receipts（服务层负责），删了也留痕。
   */
  purge(id, { reason = '', confirmToken = null } = {}) {
    const docId = String(id || '');
    if (!docId) return { ok: false, error: 'doc_purge_confirm_required' };
    if (!confirmToken) return { ok: false, error: 'doc_purge_confirm_required' };
    const summary = this.summary(docId);
    this.db.prepare('DELETE FROM doc_vectors WHERE doc_id = ?').run(docId);
    this.db.prepare('DELETE FROM doc_chunks WHERE doc_id = ?').run(docId);
    // O10：词面索引也要跟着删（doc_fts 由触发器处理，bigram 表自己清）
    try {
      this.db.prepare('DELETE FROM doc_fts_bigram WHERE doc_id = ?').run(docId);
    } catch {}
    const info = this.db.prepare('DELETE FROM documents WHERE id = ? AND space_id = ?').run(docId, this.spaceId);
    return {
      ok: Number(info.changes || 0) > 0,
      purged: Number(info.changes || 0) > 0,
      id: docId,
      reason: String(reason || '').slice(0, 200),
      summary
    };
  }

  /** 一篇原文的摘要（彻底删除前的执据用）。 */
  summary(id) {
    const doc = this.db
      .prepare('SELECT id, title, sha, chunks, bytes, version, archived_at FROM documents WHERE id = ? AND space_id = ?')
      .get(String(id), this.spaceId);
    if (!doc) return null;
    const chunks = this.db
      .prepare('SELECT ord, text, bytes FROM doc_chunks WHERE doc_id = ? ORDER BY ord')
      .all(String(id));
    return {
      id: String(doc.id),
      title: String(doc.title || ''),
      sha: String(doc.sha || ''),
      chunks: Number(doc.chunks || chunks.length || 0),
      bytes: Number(doc.bytes || 0),
      version: Number(doc.version || 1),
      archived: Number(doc.archived_at || 0) > 0,
      preview: chunks
        .slice(0, 3)
        .map((c) => String(c.text || '').slice(0, 120))
        .join(' / '),
      segments: chunks.length
    };
  }

  /**
   * 旧接口：保留但**改成归档**（O2 —— 全库「原文只增不删」的最后一处物理删入口从这里关掉）。
   *   真正要物理删走 purge()。
   */
  remove(id) {
    const r = this.archive(id);
    return !!r.ok;
  }

  /**
   * 待整理：还没被 agent 提炼成记忆点的原文。
   * B9 · O21：过滤条件只看「有没有被提炼过」，不再按 origin 排除会话原文 ——
   * 会话原文（capture-pending）必须能进待提炼清单，否则它既不入向量又永不入清单，
   * 成了双重排除的孤岛。已提炼完成的（digested_at ≠ 0）自然不在清单里。
   */
  pending(limit = 20) {
    return this.db
      .prepare(
        `SELECT id, title, source, bytes, chunks, created_at, digested_at, origin
           FROM documents
          WHERE space_id = ? AND COALESCE(digested_at, 0) = 0
          ORDER BY created_at ASC LIMIT ?`
      )
      .all(this.spaceId, Math.max(1, Math.min(50, Number(limit) || 20)));
  }

  /** 待提炼总数（不受 list 的 limit 影响）—— 统计口径用这个，别用 pending().length。 */
  pendingCount() {
    try {
      const row = this.db
        .prepare('SELECT COUNT(*) AS n FROM documents WHERE space_id = ? AND COALESCE(digested_at, 0) = 0')
        .get(this.spaceId);
      return Number(row && row.n) || 0;
    } catch {
      return 0;
    }
  }

  /** 最老那篇待提炼原文的年龄（天）—— pending 列表按 created_at 升序，第一条就是最老的。 */
  pendingOldestDays() {
    try {
      const row = this.db
        .prepare(
          `SELECT MIN(created_at) AS oldest FROM documents
             WHERE space_id = ? AND COALESCE(digested_at, 0) = 0`
        )
        .get(this.spaceId);
      const created = Number(row && row.oldest) || 0;
      if (!created) return 0;
      const now = Math.floor(Date.now() / 1000);
      return Math.max(0, Math.floor((now - created) / 86400));
    } catch {
      return 0;
    }
  }

  /**
   * 标记某篇原文已经整理过（agent 自己调，记一句是什么被提炼走了）。
   * B9 · O21：origin 四取值 manual / import / capture-pending / capture。
   * 提炼完成 → capture-pending 升为 capture（这时才入检索池）；reopen → 退回 capture-pending。
   */
  markDigested(id, note = '', reopen = false) {
    const now = Math.floor(Date.now() / 1000);
    const info = reopen
      ? this.db
          .prepare(
            `UPDATE documents
                SET digested_at = NULL, digest_note = ?, updated_at = ?,
                    origin = CASE WHEN origin = 'capture' THEN 'capture-pending' ELSE origin END
              WHERE id = ? AND space_id = ?`
          )
          .run(String(note || '').slice(0, 400), now, String(id), this.spaceId)
      : this.db
          .prepare(
            `UPDATE documents
                SET digested_at = ?, digest_note = ?, updated_at = ?,
                    origin = CASE WHEN origin = 'capture-pending' THEN 'capture' ELSE origin END
              WHERE id = ? AND space_id = ?`
          )
          .run(now, String(note || '').slice(0, 400), now, String(id), this.spaceId);
    return Number(info.changes || 0) > 0;
  }

  /** 写入一篇：同 sha 同空间视为同一篇（覆盖更新）。 */
  async add({ title = '', text = '', source = '', embed = true, replace = true, origin = 'import', sid = null, seq = null, occurred_at = null, replied_at = null } = {}) {
    const body = String(text || '').trim();
    if (!body) throw new Error('text is required');
    const hash = sha(body);
    const now = Math.floor(Date.now() / 1000);
    const exist = this.db
      .prepare('SELECT * FROM documents WHERE space_id = ? AND sha = ?')
      .get(this.spaceId, hash);
    if (exist) return { ...exist, deduped: true };

    // 同标题视为同一篇：内容变了就写新版本（O3）—— **旧篇不删，归档 + 版本链互指**。
    // 旧块的文本与向量全部保留，记忆指向旧 doc_id + chunk_ord 依然成立（用户决定②：记忆不动）。
    let replaced = null;
    let carry = [];
    let prevVersion = 0;
    if (replace !== false && title) {
      const same = this.db
        .prepare(
          `SELECT id, sha, version, archived_at FROM documents
            WHERE space_id = ? AND title = ?
            ORDER BY (COALESCE(archived_at, 0) = 0) DESC, updated_at DESC
            LIMIT 1`
        )
        .get(this.spaceId, String(title));
      // 已归档的旧篇不再算「同篇覆盖」：按新篇处理，避免历史版本链被串成一条
      if (same && same.sha !== hash && Number(same.archived_at || 0) === 0) {
        replaced = same.id;
        prevVersion = Number(same.version || 1);
        // 先把旧块的 sha→向量 收在内存里：写新篇时直接复用，省一次 embedding
        try {
          carry = this.db
            .prepare(
              `SELECT c.sha AS sha, v.dim AS dim, v.vector AS vector
                 FROM doc_chunks c JOIN doc_vectors v ON v.chunk_id = c.id
                WHERE c.doc_id = ? AND c.sha <> ''`
            )
            .all(same.id);
        } catch {
          carry = [];
        }
      }
    }

    const head = title ? `〔${String(title).slice(0, 60)}〕` : '';
    const pieces = chunkText(body, { header: head });
    const id = nid('doc');
    this.db
      .prepare(
        `INSERT INTO documents (id, space_id, title, source, bytes, sha, chunks, created_at, updated_at, origin, sid, seq, occurred_at, replied_at, version, supersedes_id, embed_state)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        this.spaceId,
        title || body.slice(0, 24),
        source || '',
        Buffer.byteLength(body, 'utf8'),
        hash,
        pieces.length,
        now,
        now,
        origin,
        sid === null || sid === undefined ? '' : String(sid),
        seq === null || seq === undefined ? 0 : Number(seq),
        occurred_at === null || occurred_at === undefined ? null : Number(occurred_at),
        replied_at === null || replied_at === undefined ? null : Number(replied_at),
        prevVersion ? prevVersion + 1 : 1,
        replaced || null,
        embed ? 'pending' : 'none'
      );
      // O3：旧篇归档并回填 superseded_by → 双向互指，链上无悬空
      if (replaced) {
        this.archive(replaced, { reason: 'replaced_by_version', supersededBy: id });
      }

    const norm = (t) => String(t).replace(/\s+/g, ' ').trim();
    const rows = pieces.map((p, i) => ({
      id: `${id}c${String(i).padStart(3, '0')}`,
      doc_id: id,
      space_id: this.spaceId,
      ord: i,
      text: p,
      sha: sha(norm(p)).slice(0, 32),
      bytes: Buffer.byteLength(p, 'utf8')
    }));
    for (const r of rows) {
      this.db
        .prepare('INSERT INTO doc_chunks (id, doc_id, space_id, ord, text, bytes, sha) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(r.id, r.doc_id, r.space_id, r.ord, r.text, r.bytes, r.sha);
      // O10：中文 2 字滑窗词表也要跟着写 —— 触发器只维护 doc_fts，
      // 没有这一步的话**新写的块中文检索会漏**（老块靠 backfillDocFts 补）。
      if (this.fts && this.fts.ok) {
        const bg = cjkTerms(r.text);
        if (bg.length) {
          const insBg = this.db.prepare('INSERT OR IGNORE INTO doc_fts_bigram(doc_id, chunk_ord, term) VALUES (?, ?, ?)');
          for (const term of bg) insBg.run(r.doc_id, r.ord, term);
        }
      }
    }

    let embedded = 0;
    let reused = 0;
    if (embed && this.embedder) {
      const r = await this.embedChunks(id, rows, carry, now);
      embedded = r.embedded;
      reused = r.reused;
      this.setEmbedState(id, r && r.failed ? 'failed' : 'ok', r && r.error ? String(r.error) : '');
    }
    return {
      id,
      title: title || body.slice(0, 24),
      chunks: pieces.length,
      bytes: Buffer.byteLength(body, 'utf8'),
      embedded,
      reused,
      source,
      replaced,
      version: prevVersion ? prevVersion + 1 : 1,
      supersedes_id: replaced || null
    };
  }

  /**
   * 给一篇文档的块补向量（增量复用：同一句话在别处算过就不再花一次 embedding）。
   * 向量失败不抛：还能靠关键词捞，错误记在 lastEmbedError。
   */
  async embedChunks(docId, rows, carry = [], now = Math.floor(Date.now() / 1000)) {
    let embedded = 0;
    let reused = 0;
    if (!this.embedder) return { embedded, reused, failed: false, skipped: true };
    try {
      const findVec = this.db.prepare(
        `SELECT v.dim, v.vector FROM doc_chunks c JOIN doc_vectors v ON v.chunk_id = c.id
          WHERE c.space_id = ? AND c.sha = ? AND c.id <> ? LIMIT 1`
      );
      const carryMap = new Map();
      for (const c of carry) if (c && c.sha && c.vector) carryMap.set(c.sha, c);
      const todo = [];
      for (const r of rows) {
        const hit = carryMap.get(r.sha) || findVec.get(this.spaceId, r.sha, r.id);
        if (hit && hit.vector) {
          this.db
            .prepare(
              `INSERT INTO doc_vectors (chunk_id, doc_id, space_id, dim, vector, updated_at)
               VALUES (?, ?, ?, ?, ?, ?)
               ON CONFLICT(chunk_id) DO UPDATE SET dim=excluded.dim, vector=excluded.vector, updated_at=excluded.updated_at`
            )
            .run(r.id, docId, this.spaceId, hit.dim, hit.vector, now);
          reused += 1;
        } else {
          todo.push(r);
        }
      }
      // O18：块数 ≥ 8 走 embedBatch 一次提交（少于此数逐条更划算）。
      //   顺序必须与 todo 一一对应 —— embedBatch 已按索引保序，这里再断言一次（doc_embed_not_batched）。
      const vecs = [];
      if (todo.length >= 8 && typeof this.embedder.embedBatch === 'function') {
        const batched = await this.embedder.embedBatch(todo.map((r) => r.text), 'document');
        if (!Array.isArray(batched) || batched.length !== todo.length) {
          const err = new Error('doc_embed_not_batched：批量嵌入返回条数与输入不一致');
          this.lastEmbedError = err.message;
          return { embedded, reused, failed: true, error: err.message };
        }
        for (const v of batched) vecs.push(v);
      } else {
        for (const r of todo) vecs.push(await this.embedder.embed(r.text, 'document'));
      }
      for (let i = 0; i < todo.length; i += 1) {
        const v = vecs[i];
        if (!v || !v.length) continue;
        this.db
          .prepare(
            `INSERT INTO doc_vectors (chunk_id, doc_id, space_id, dim, vector, updated_at)
             VALUES (?, ?, ?, ?, ?, ?)
             ON CONFLICT(chunk_id) DO UPDATE SET dim=excluded.dim, vector=excluded.vector, updated_at=excluded.updated_at`
          )
          .run(todo[i].id, docId, this.spaceId, v.length, Buffer.from(new Float32Array(v).buffer), now);
        embedded += 1;
      }
      return { embedded, reused, failed: false };
    } catch (err) {
      this.lastEmbedError = err && err.message ? err.message : String(err);
      return { embedded, reused, failed: true, error: this.lastEmbedError };
    }
  }

  /**
   * B9 · O21：提炼完成后把会话原文送进检索池（capture-pending → capture 的那一步）。
   * 没有 embedder 就只保证不抛；向量补不上时仍能靠关键词检索。
   */
  async ensureVectors(docId, { policy = 'on-read' } = {}) {
    // O12：policy=none → 一律不补（用户自己关掉了补向量这条路）
    if (String(policy || 'on-read') === 'none') {
      return { embedded: 0, reused: 0, failed: false, skipped: true, reason: 'embed_policy_none' };
    }
    const rows = this.db
      .prepare('SELECT id, doc_id, ord, text, bytes, sha FROM doc_chunks WHERE doc_id = ? ORDER BY ord')
      .all(String(docId));
    if (!rows.length) return { embedded: 0, reused: 0, failed: false, skipped: true };
    this.setEmbedState(String(docId), 'pending', '');
    const out = await this.embedChunks(String(docId), rows, [], Math.floor(Date.now() / 1000));
    this.setEmbedState(String(docId), out && out.failed ? 'failed' : 'ok', out && out.error ? String(out.error) : '');
    return out;
  }

  /** 写 embed_state（O1 的列；O12 用它标「补过没有 / 补失败」） */
  setEmbedState(docId, state, error = '') {
    try {
      this.db
        .prepare('UPDATE documents SET embed_state = ?, embed_error = ? WHERE id = ? AND space_id = ?')
        .run(String(state || 'none'), error ? String(error).slice(0, 400) : null, String(docId), this.spaceId);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: String(err && err.message ? err.message : err) };
    }
  }

  // ── 溯源（O4 · 开发文档 §3.1(c)）：原文 → 派生记忆 ──
  /** 写一条血缘：这条记忆来自这篇原文的第几段。unitId 可空（先记血缘，后补记忆 id）。 */
  docLineageAdd({ docId, chunkOrd = 0, claim, unitId = null, role = 'source' } = {}) {
    const doc = String(docId || '');
    const cl = String(claim || '').trim();
    if (!doc || !cl) return { ok: false, error: 'doc_lineage_missing_fields' };
    const now = Math.floor(Date.now() / 1000);
    try {
      this.db
        .prepare(
          `INSERT INTO doc_lineage (space_id, doc_id, chunk_ord, unit_id, claim, role, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(doc_id, chunk_ord, claim)
             DO UPDATE SET unit_id = COALESCE(excluded.unit_id, doc_lineage.unit_id), role = excluded.role`
        )
        .run(this.spaceId, doc, Number(chunkOrd) || 0, unitId || null, cl, String(role || 'source'), now);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: String(err && err.message ? err.message : err) };
    }
  }

  /** 血缘反查：这条记忆来自哪些原文。 */
  docLineageForUnit(unitId) {
    const id = String(unitId || '');
    if (!id) return [];
    try {
      return this.db
        .prepare('SELECT id, doc_id, chunk_ord, unit_id, claim, role, created_at FROM doc_lineage WHERE space_id = ? AND unit_id = ? ORDER BY id')
        .all(this.spaceId, id);
    } catch {
      return [];
    }
  }

  /** 这篇原文派生了哪些记忆。 */
  docLineageForDoc(docId) {
    const id = String(docId || '');
    if (!id) return [];
    try {
      return this.db
        .prepare('SELECT id, doc_id, chunk_ord, unit_id, claim, role, created_at FROM doc_lineage WHERE space_id = ? AND doc_id = ? ORDER BY id')
        .all(this.spaceId, id);
    } catch {
      return [];
    }
  }

  /** 回填 unit_id：先记血缘、后落记忆时用（O5 的 done 流程走这条）。 */
  docLineageSetUnit(docId, chunkOrd, claim, unitId) {
    try {
      const info = this.db
        .prepare('UPDATE doc_lineage SET unit_id = ? WHERE space_id = ? AND doc_id = ? AND chunk_ord = ? AND claim = ?')
        .run(unitId || null, this.spaceId, String(docId || ''), Number(chunkOrd) || 0, String(claim || '').trim());
      return { ok: true, changed: Number(info.changes || 0) };
    } catch (err) {
      return { ok: false, error: String(err && err.message ? err.message : err) };
    }
  }

  /** 关键词兜底：标题命中优先，其次正文。 */
  keyword(query, k = 4) {
    const q = String(query || '').trim();
    if (!q) return [];
    const like = `%${q.replace(/[%_]/g, '')}%`;
    return this.db
      .prepare(
        `SELECT c.id, c.doc_id, c.ord, c.text, d.title, d.version, d.archived_at,
                CASE WHEN d.title LIKE ? THEN 1 ELSE 0 END AS titleHit
           FROM doc_chunks c JOIN documents d ON d.id = c.doc_id
          WHERE c.space_id = ? AND (c.text LIKE ? OR d.title LIKE ?)
          ORDER BY titleHit DESC, c.ord ASC LIMIT ?`
      )
      .all(like, this.spaceId, like, like, k)
      .map((r) => ({ ...r, archived: Number(r.archived_at || 0) > 0 }));
  }

  /**
   * 词面检索（O10）：FTS5（拉丁词）+ 中文 2 字滑窗（doc_fts_bigram）。
   * FTS 不可用（sqlite 没编 FTS5）→ 落 LIKE 兜底，via 标 keyword_like_fallback。
   */
  searchLexical(query, k = 4) {
    const q = String(query || '').trim();
    if (!q) return { rows: [], via: 'keyword' };
    if (!this.fts || !this.fts.ok) {
      const rows = this.keyword(q, k);
      return { rows, via: rows.length ? 'keyword_like_fallback' : 'keyword' };
    }
    const terms = docSearchTerms(q);
    const score = new Map();
    const keyOf = (docId, ord) => `${docId}#${ord}`;
    // 拉丁词 → doc_fts
    if (terms.latin.length) {
      try {
        const match = terms.latin.map((t) => `"${t.replace(/"/g, '')}"`).join(' OR ');
        const rows = this.db
          .prepare('SELECT rowid, doc_id, chunk_ord FROM doc_fts WHERE doc_fts MATCH ? ORDER BY rank LIMIT ?')
          .all(match, Math.max(1, k * 4));
        for (const r of rows) {
          const kk = keyOf(r.doc_id, r.chunk_ord);
          const cur = score.get(kk) || { docId: String(r.doc_id || ''), ord: Number(r.chunk_ord || 0), s: 0, hit: 0 };
          cur.s += 1;
          cur.hit += 1;
          score.set(kk, cur);
        }
      } catch (err) {
        this.lastKeywordError = String(err && err.message ? err.message : err);
      }
    }
    // 中文 → doc_fts_bigram（命中词越多越相关）
    if (terms.cjk.length) {
      try {
        const ph = terms.cjk.map(() => '?').join(',');
        const rows = this.db
          .prepare(`SELECT doc_id, chunk_ord, COUNT(*) AS c FROM doc_fts_bigram WHERE term IN (${ph}) GROUP BY doc_id, chunk_ord ORDER BY c DESC LIMIT ?`)
          .all(...terms.cjk, Math.max(1, k * 4));
        for (const r of rows) {
          const kk = keyOf(r.doc_id, r.chunk_ord);
          const cur = score.get(kk) || { docId: String(r.doc_id || ''), ord: Number(r.chunk_ord || 0), s: 0, hit: 0 };
          cur.s += Number(r.c) || 1;
          cur.hit += 1;
          score.set(kk, cur);
        }
      } catch (err) {
        this.lastKeywordError = String(err && err.message ? err.message : err);
      }
    }
    if (!score.size) {
      const rows = this.keyword(q, k);
      return { rows, via: rows.length ? 'keyword_like_fallback' : 'keyword' };
    }
    const out = [];
    for (const cur of score.values()) {
      const row = this.db
        .prepare('SELECT c.id, c.doc_id, c.ord, c.text, d.title, d.version, d.archived_at FROM doc_chunks c JOIN documents d ON d.id = c.doc_id WHERE c.doc_id = ? AND c.ord = ?')
        .get(cur.docId, cur.ord);
      if (!row) continue;
      out.push({ ...row, score: cur.s, hits: cur.hit, archived: Number(row.archived_at || 0) > 0 });
    }
    out.sort((a, b) => (Number(b.score || 0) - Number(a.score || 0)) || (Number(a.ord || 0) - Number(b.ord || 0)));
    // 标题命中优先（老口径：标题命中排正文命中前面）
    out.sort((a, b) => (String(b.title || '').includes(q) ? 1 : 0) - (String(a.title || '').includes(q) ? 1 : 0));
    return { rows: out.slice(0, Math.max(1, k)), via: 'fts' };
  }

  /**
   * 检索（O8/O9/O10/O11/O24）：
   *   - minCos 必须显式传（注入侧 thresholds.docMinCos，工具侧 thresholds.docLoose）——不再有隐藏默认值；
   *   - mode = vector | keyword | rrf（rrf：向量路 top 2k + 词面路 top 2k，k=60 融合）；
   *   - 维度对不上 → 显式报 doc_embedding_dim_mismatch + reindex 指引，**不静默落关键词**；
   *   - 库里一条向量都没有 → 才允许落词面。
   *   返回项统一带 docId / chunkOrd / archived / version（O24）。
   */
  async search(query, { k = 4, minCos = null, mode = 'rrf', includeArchived = true } = {}) {
    const q = String(query || '').trim();
    if (!q) return { passages: [], via: 'none' };
    const thr = Number(minCos);
    if (!Number.isFinite(thr)) {
      return {
        passages: [],
        via: 'none',
        error: 'doc_min_cos_required',
        message: '资料检索必须显式给 minCos（注入侧 thresholds.docMinCos，工具侧 thresholds.docLoose）'
      };
    }
    const m = String(mode || 'rrf');
    let vec = [];
    let vecError = null;
    let vecNote = '';
    if (this.embedder && (m === 'vector' || m === 'rrf')) {
      try {
        const qv = await this.embedder.embed(q, 'query');
        const dim = qv.length;
        // O9：库里已有别的维度的向量 → 维度错配，显式报错，不许用关键词掩盖
        const dims = this.db
          .prepare('SELECT DISTINCT dim FROM doc_vectors WHERE space_id = ?')
          .all(this.spaceId)
          .map((r) => Number(r.dim))
          .filter((d) => d && d !== dim);
        if (dims.length) {
          vecError = {
            error: 'doc_embedding_dim_mismatch',
            message: `资料向量是 ${dims[0]} 维，当前嵌入模型是 ${dim} 维：换模型后必须 reindex（重建资料向量），不要靠关键词凑合`,
            expectedDim: dim,
            foundDims: dims
          };
        } else {
          const rows = this.db
            .prepare(
              `SELECT v.vector, v.dim, c.id, c.doc_id, c.ord, c.text, d.title, d.version, d.archived_at
                 FROM doc_vectors v JOIN doc_chunks c ON c.id = v.chunk_id
                 JOIN documents d ON d.id = c.doc_id
                WHERE v.space_id = ? AND v.dim = ?`
            )
            .all(this.spaceId, dim);
          const scored = rows.map((r) => {
            const f = new Float32Array(r.vector.buffer, r.vector.byteOffset, r.dim);
            let dot = 0;
            let na = 0;
            let nb = 0;
            for (let i = 0; i < dim; i += 1) {
              const a = qv[i];
              const b = f[i];
              dot += a * b;
              na += a * a;
              nb += b * b;
            }
            const cos = dot / (Math.sqrt(na) * Math.sqrt(nb) || 1);
            return { ...r, cos, archived: Number(r.archived_at || 0) > 0 };
          });
          scored.sort((a, b) => b.cos - a.cos);
          vec = scored.filter((r) => r.cos >= thr).slice(0, m === 'rrf' ? k * 2 : k);
        }
      } catch (err) {
        // 嵌入服务临时故障：不是维度问题 → 可以退词面，但要说清楚
        vecError = { error: 'doc_vector_search_failed', message: String(err && err.message ? err.message : err) };
        vecNote = '向量路失败（嵌入服务不可用），已退回词面检索';
      }
    }
    // O9：维度错配 → 明确报错，不落关键词
    if (vecError && vecError.error === 'doc_embedding_dim_mismatch') {
      return {
        passages: [],
        via: 'none',
        error: vecError.error,
        message: vecError.message,
        expectedDim: vecError.expectedDim,
        foundDims: vecError.foundDims,
        reindex: '重建资料向量（reindex）后再检索'
      };
    }
    let lex = [];
    let lexVia = 'keyword';
    if (m === 'keyword' || m === 'rrf') {
      const r = this.searchLexical(q, m === 'rrf' ? k * 2 : k);
      lex = r.rows;
      lexVia = r.via;
    }
    let passages = [];
    let via = 'none';
    if (m === 'vector') {
      passages = vec;
      via = vec.length ? 'vector' : 'none';
    } else if (m === 'keyword') {
      passages = lex.map((r) => ({ ...r, cos: null }));
      via = lexVia === 'fts' ? 'keyword' : lexVia;
    } else {
      // RRF（O11）：两路各取 top 2k，按 1/(60+rank) 融合，取 top k
      const map = new Map();
      const push = (row, rank, cos) => {
        const key = `${row.doc_id}#${row.ord}`;
        const cur = map.get(key) || { row, cos: cos === undefined ? null : cos, rrf: 0 };
        cur.rrf += 1 / (RRF_K + rank);
        if (cos !== null && cos !== undefined) cur.cos = cos;
        map.set(key, cur);
      };
      vec.forEach((r, i) => push(r, i + 1, r.cos));
      lex.forEach((r, i) => push(r, i + 1, null));
      passages = [...map.values()]
        .sort((a, b) => b.rrf - a.rrf)
        .slice(0, Math.max(1, k))
        .map((x) => ({ ...x.row, cos: x.cos, rrf: Number(x.rrf.toFixed(6)) }));
      via = passages.length ? 'rrf' : 'none';
    }
    // O24：统一字段（docId / chunkOrd / archived / version）
    const out = passages.map((p) => ({
      docId: String(p.doc_id || ''),
      chunkOrd: Number(p.ord || 0),
      ord: Number(p.ord || 0),
      title: String(p.title || ''),
      text: String(p.text || ''),
      cos: p.cos === null || p.cos === undefined ? null : Number(p.cos),
      archived: Number(p.archived_at || 0) > 0,
      version: Number(p.version || 1),
      ...(p.rrf !== undefined ? { rrf: p.rrf } : {})
    }));
    const kept = includeArchived ? out : out.filter((p) => !p.archived);
    return { passages: kept, via, note: vecNote };
  }

  stats() {
    const row = this.db
      .prepare(
        `SELECT (SELECT COUNT(*) FROM documents WHERE space_id = ?) AS docs,
                (SELECT COUNT(*) FROM doc_chunks WHERE space_id = ? AND (archived IS NULL OR archived = 0)) AS chunks,
                (SELECT COUNT(*) FROM doc_vectors WHERE space_id = ?) AS vectors,
                (SELECT COALESCE(SUM(bytes),0) FROM documents WHERE space_id = ?) AS bytes`
      )
      .get(this.spaceId, this.spaceId, this.spaceId, this.spaceId);
    return row || { docs: 0, chunks: 0, vectors: 0, bytes: 0 };
  }
}
