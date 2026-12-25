/**
 * 存储层：hui.db 的唯一入口（node:sqlite，无第三方依赖）。
 *
 * 规格 v6 的约束在这里落地：
 *   - body 只增不删（upsert 冲突时不覆盖 body）
 *   - strength 是唯一权重真值
 *   - observations 是环形表（写入时裁到 5000 行）
 *   - 每笔权重/合并/沉淀变更必须留 receipt
 */

import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, existsSync } from 'node:fs';
import { dirname } from 'node:path';
import { DDL, ensureV3Schema, ensureLedgerSchema, ensureProposalSchema } from './db.js';
import { ensureSpaceSchema, DEFAULT_SPACE_ID } from './spaces.js';
import { CONFLICT_STORE_FLOOR } from './config.js';

export const OBS_CAP = 5000;

function num(v, d = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
}

function f32(arr) {
  const out = new Float32Array(arr.length);
  for (let i = 0; i < arr.length; i++) out[i] = arr[i];
  return out;
}

export class Store {
  /**
   * @param {string} dbPath
   * @param {{readOnly?: boolean}} [opts]
   */
  constructor(dbPath, opts = {}) {
    const dir = dirname(dbPath);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    this.path = dbPath;
    this.db = new DatabaseSync(dbPath, opts.readOnly ? { readOnly: true } : {});
    /* 宿主和脚本会同时开同一个库（反思定时器 + 手工脚本）：
       - WAL：读写不互斥
       - busy_timeout：碰上别人正在写，等 8 秒而不是直接抛 "database is locked" */
    try {
      if (!opts.readOnly) this.db.exec('PRAGMA journal_mode=WAL;');
      this.db.exec('PRAGMA busy_timeout=8000;');
      this.db.exec('PRAGMA synchronous=NORMAL;');
    } catch {
      /* 只读库 / 老文件：能跑就行，不阻断 */
    }
    if (!opts.readOnly) {
      this.db.exec(DDL);
      // v3 补列 + 索引 + 旧数据 occurred_at/replied_at 回填 NULL（幂等，禁拿 created_at 顶替）
      ensureV3Schema(this.db);
      // v4 账本（回放模块 B 批）：批次号 / space_id / kind / 归档原因（幂等）
      ensureLedgerSchema(this.db);
      // 反思模块提案表（O5）：提案-执行分离，DDL 幂等
      ensureProposalSchema(this.db);
    // 时间有效性（E）：旧库补列，新库同样走这里，幂等
    try {
      const cols = this.db.prepare('PRAGMA table_info(units)').all().map((c) => c.name);
      if (!cols.includes('valid_from')) this.db.exec('ALTER TABLE units ADD COLUMN valid_from INTEGER');
      if (!cols.includes('invalid_at')) this.db.exec('ALTER TABLE units ADD COLUMN invalid_at INTEGER');
      if (!cols.includes('needs_review')) this.db.exec('ALTER TABLE units ADD COLUMN needs_review INTEGER DEFAULT 0');
    } catch {}
      ensureSpaceSchema(this.db);
      this.ensureVectorTable();
    }
    if (opts.spaceId) this.spaceId = opts.spaceId;
  }

  ensureVectorTable() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS embedding_vectors (
        unit_id    TEXT PRIMARY KEY,
        dim        INTEGER NOT NULL,
        vector     BLOB NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_obs_unit ON observations(unit_id, id);
      CREATE INDEX IF NOT EXISTS idx_links_src ON links(src);
      CREATE INDEX IF NOT EXISTS idx_units_status ON units(status);
    `);
  }

  close() {
    try {
      this.db.close();
    } catch {}
  }

  // ─── meta ────────────────────────────────────────────────
  metaAll() {
    const out = {};
    for (const r of this.db.prepare('SELECT k, v FROM meta').all()) out[r.k] = r.v;
    return out;
  }

  metaGet(k, d = null) {
    const r = this.db.prepare('SELECT v FROM meta WHERE k = ?').get(k);
    return r ? r.v : d;
  }

  metaSet(k, v) {
    this.db
      .prepare('INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v')
      .run(k, String(v));
  }

  // ─── units 读 ────────────────────────────────────────────
  /**
   * @param {{status?:string, q?:string, limit?:number, offset?:number, emotion?:number}} f
   */
  listUnits(f = {}) {
    const where = [];
    const args = [];
    if (f.status && f.status !== 'all') {
      const arr = String(f.status).split(',').filter(Boolean);
      if (arr.length) {
        where.push(`status IN (${arr.map(() => '?').join(',')})`);
        args.push(...arr);
      }
    }
    if (Number.isFinite(f.emotion)) {
      where.push('emotion = ?');
      args.push(f.emotion);
    }
    if (f.q && String(f.q).trim()) {
      const like = `%${String(f.q).trim()}%`;
      where.push('(claim LIKE ? OR body LIKE ?)');
      args.push(like, like);
    }
    if (f.anchoredOnly) where.push('anchored = 1');

    const sql = `SELECT * FROM units ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
      ORDER BY (strength * 0.7 + COALESCE(emotion,0) * 0.15) DESC, encoded_at DESC
      LIMIT ? OFFSET ?`;
    args.push(num(f.limit, 500), num(f.offset, 0));
    return this.db.prepare(sql).all(...args);
  }

  getUnit(id) {
    return this.db.prepare('SELECT * FROM units WHERE id = ?').get(id) || null;
  }

  allUnits() {
    return this.db.prepare('SELECT * FROM units').all();
  }

  /** 单跳邻居，按权重降序 */
  neighborsOf(id, minW = 0.3, limit = 3) {
    return this.db
      .prepare(
        `SELECT u.*, l.w AS link_w, l.kind AS link_kind, 'out' AS dir
           FROM links l JOIN units u ON u.id = l.dst
          WHERE l.src = ? AND l.w >= ?
         UNION
         SELECT u.*, l.w AS link_w, l.kind AS link_kind, 'in' AS dir
           FROM links l JOIN units u ON u.id = l.src
          WHERE l.dst = ? AND l.w >= ?
          ORDER BY link_w DESC
          LIMIT ?`
      )
      .all(id, minW, id, minW, limit);
  }

  linksFor(id) {
    return this.db
      .prepare(
        `SELECT l.src, l.dst, l.w, l.kind, u.claim AS dst_claim, s.claim AS src_claim
           FROM links l
           LEFT JOIN units u ON u.id = l.dst
           LEFT JOIN units s ON s.id = l.src
          WHERE l.src = ? OR l.dst = ?
          ORDER BY l.w DESC`
      )
      .all(id, id);
  }

  allLinks() {
    return this.db.prepare('SELECT * FROM links ORDER BY w DESC').all();
  }

  stats() {
    const one = (sql, ...a) => this.db.prepare(sql).get(...a) || {};
    const byStatus = {};
    for (const r of this.db.prepare('SELECT status, COUNT(*) AS n FROM units GROUP BY status').all()) {
      byStatus[r.status] = r.n;
    }
    const byEmotion = {};
    for (const r of this.db.prepare('SELECT emotion, COUNT(*) AS n FROM units GROUP BY emotion').all()) {
      byEmotion[r.emotion] = r.n;
    }
    const avg = one('SELECT AVG(strength) AS v, COUNT(*) AS n FROM units');
    return {
      units: one('SELECT COUNT(*) AS n FROM units').n || 0,
      links: one('SELECT COUNT(*) AS n FROM links').n || 0,
      observations: one('SELECT COUNT(*) AS n FROM observations').n || 0,
      pending: one('SELECT COUNT(*) AS n FROM observations WHERE consumed_at IS NULL').n || 0,
      receipts: one('SELECT COUNT(*) AS n FROM receipts').n || 0,
      tombstones: one('SELECT COUNT(*) AS n FROM tombstones').n || 0,
      vectors: one('SELECT COUNT(*) AS n FROM embedding_vectors').n || 0,
      avgStrength: Number(avg.v || 0),
      byStatus,
      byEmotion,
      meta: this.metaAll()
    };
  }

  // ─── units 写 ────────────────────────────────────────────
  insertUnit(u) {
    const now = Math.floor(Date.now() / 1000);
    this.db
      .prepare(
        `INSERT INTO units (id, space_id, claim, body, body_sha, strength, emotion, anchored, confidence,
                            status, valid_until, temporal, encoded_at, last_seen_at, source, created_at,
                            occurred_at, replied_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO NOTHING`
      )
      .run(
        u.id,
        u.space_id || this.spaceId || DEFAULT_SPACE_ID,
        u.claim,
        u.body,
        u.body_sha,
        num(u.strength, 0.3),
        num(u.emotion, 0),
        u.anchored ? 1 : 0,
        num(u.confidence, 1),
        u.status || 'live',
        u.valid_until ?? null,
        u.temporal ?? null,
        num(u.encoded_at, now),
        u.last_seen_at ?? null,
        u.source || 'user',
        num(u.created_at, now),
        u.occurred_at ?? null,
        u.replied_at ?? null
      );
    return this.getUnit(u.id);
  }

  /** 只允许改这些字段；body 永不覆盖（规格 §3「原文只增不删」） */
  patchUnit(id, patch) {
    const allowed = [
      'claim',
      'strength',
      'emotion',
      'anchored',
      'confidence',
      'status',
      'valid_until',
      'temporal',
      'last_seen_at',
      'source',
      // body 只在两条**显式**路径写：dream 合并（把被合并条正文并进存活条）与工作台人工编辑。
      // 回放的其余步骤（衰减 / 结算 / 焊核 / 剪枝）一律不动正文。
      'body',
      'body_sha',
      'superseded_by',
      'needs_review',
      'needs_review_reason',
      'needs_review_at'
    ];
    const sets = [];
    const args = [];
    for (const k of allowed) {
      if (patch[k] === undefined) continue;
      sets.push(`${k} = ?`);
      args.push(typeof patch[k] === 'boolean' ? (patch[k] ? 1 : 0) : patch[k]);
    }
    if (!sets.length) return this.getUnit(id);
    args.push(id);
    this.db.prepare(`UPDATE units SET ${sets.join(', ')} WHERE id = ?`).run(...args);
    return this.getUnit(id);
  }

  deleteUnit(id) {
    this.db.prepare('DELETE FROM links WHERE src = ? OR dst = ?').run(id, id);
    this.db.prepare('DELETE FROM embedding_vectors WHERE unit_id = ?').run(id);
    this.db.prepare('DELETE FROM units WHERE id = ?').run(id);
  }

  // ─── links ───────────────────────────────────────────────
  linkUpsert(src, dst, w, kind = 'cooccur') {
    if (src === dst) return;
    const now = Math.floor(Date.now() / 1000);
    this.db
      .prepare(
        `INSERT INTO links (src, dst, w, kind, updated_at, created_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(src, dst) DO UPDATE SET
           w = MAX(links.w, excluded.w),
           kind = CASE WHEN excluded.w >= links.w THEN excluded.kind ELSE links.kind END,
           updated_at = excluded.updated_at`
      )
      .run(src, dst, num(w, 0.1), kind, now, now);
  }

  // ─── observations ────────────────────────────────────────
  recordObservation({ unit_id, kind = 'recall', session = null, weight = 1.0, at = null, conf = null }) {
    const now = num(at, Math.floor(Date.now() / 1000));
    this.db
      .prepare('INSERT INTO observations (unit_id, kind, at, session, weight, conf) VALUES (?, ?, ?, ?, ?, ?)')
      .run(unit_id, kind, now, session, num(weight, 1), conf === null || conf === undefined ? null : num(conf, null));
    // 环形裁剪（R13 / O9 / Q7）：两段式。
    //   第一段：已消费行立即回收 —— 不占空间。
    //   第二段：未消费行只有在超过硬上限（cfg.thresholds.obsHardCap，默认 20000）时才淘汰最老的，
    //           并把淘汰条数记进 backlog 供回放报告读取。
    //   旧实现只看 ORDER BY id ASC LIMIT，会把「还没结算的观测」静默删掉。
    try {
      this.db.prepare('DELETE FROM observations WHERE consumed_at IS NOT NULL').run();
    } catch {
      /* ignore */
    }
    const n = this.db.prepare('SELECT COUNT(*) AS n FROM observations').get().n || 0;
    if (n > OBS_CAP) {
      const hardCap = num(this.obsHardCap, 20000);
      const unconsumed = this.db
        .prepare('SELECT COUNT(*) AS n FROM observations WHERE consumed_at IS NULL')
        .get().n || 0;
      if (unconsumed > hardCap) {
        // 未消费超额：淘汰最老的未消费行，并记账 backlog
        this.db
          .prepare(
            `DELETE FROM observations WHERE consumed_at IS NULL AND id IN (
               SELECT id FROM observations WHERE consumed_at IS NULL ORDER BY id ASC LIMIT ?)`
          )
          .run(unconsumed - hardCap);
        this.obsBacklog = (this.obsBacklog || 0) + (unconsumed - hardCap);
      } else if (unconsumed > OBS_CAP) {
        // 未消费未超硬上限，但总量超软上限：只回收已消费（上面已做），未消费一行不动
        this.obsBacklog = this.obsBacklog || 0;
      }
    }
  }

  /** 上一次淘汰的未消费观测条数（回放报告用） */
  obsBacklogCount() {
    return Number(this.obsBacklog || 0);
  }

  /** 把配置里的观测硬上限交给存储层（阈值单一来源） */
  configureThresholds(th = {}) {
    if (th.obsHardCap != null) this.obsHardCap = num(th.obsHardCap, 20000);
    return this;
  }

  pendingObservations() {
    return this.db
      .prepare(
        `SELECT unit_id, kind, COUNT(*) AS n, MAX(at) AS last_at, AVG(weight) AS w
           FROM observations WHERE consumed_at IS NULL GROUP BY unit_id, kind`
      )
      .all();
  }

  consumeObservations(at = Math.floor(Date.now() / 1000)) {
    this.db.prepare('UPDATE observations SET consumed_at = ? WHERE consumed_at IS NULL').run(at);
  }

  // ─── tombstones / receipts ───────────────────────────────
  /**
   * 写墓碑行（只记「这条没了」，不碰正文）。
   * 正文只增不删：units 行仍在，正文仍在，只是 status=tombstone。
   */
  tombstone(id, claim_sha, why, { batch = null, spaceId = null, reason = null } = {}) {
    const now = Math.floor(Date.now() / 1000);
    this.db
      .prepare(
        `INSERT OR REPLACE INTO tombstones (id, claim_sha, at, why, space_id, batch, reason)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        claim_sha || '',
        now,
        why || null,
        spaceId || this.spaceId || DEFAULT_SPACE_ID,
        batch == null ? null : Number(batch),
        reason || why || null
      );
  }

  tombstones(limit = 50, { space = null, batch = null, reason = null } = {}) {
    const where = [];
    const args = [];
    if (space) {
      where.push('space_id = ?');
      args.push(space);
    }
    if (batch != null) {
      where.push('batch = ?');
      args.push(Number(batch));
    }
    if (reason) {
      where.push('reason = ?');
      args.push(reason);
    }
    const sql = `SELECT * FROM tombstones ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY at DESC LIMIT ?`;
    args.push(num(limit, 50));
    return this.db.prepare(sql).all(...args);
  }

  addReceipt({ op, target, before = null, after = null, reason = null, dryRun = true, batch = null, spaceId = null, kind = null }) {
    const now = Math.floor(Date.now() / 1000);
    this.db
      .prepare(
        `INSERT INTO receipts (at, op, target, before_json, after_json, reason, dry_run, batch, space_id, kind)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        now,
        op,
        target,
        before == null ? null : JSON.stringify(before),
        after == null ? null : JSON.stringify(after),
        reason,
        dryRun ? 1 : 0,
        batch == null ? null : Number(batch),
        spaceId || this.spaceId || DEFAULT_SPACE_ID,
        kind || 'replay'
      );
  }

  receipts(limit = 200, { batch = null, space = null, kind = null } = {}) {
    const where = [];
    const args = [];
    if (batch != null) {
      where.push('batch = ?');
      args.push(Number(batch));
    }
    if (space) {
      where.push('space_id = ?');
      args.push(space);
    }
    if (kind) {
      where.push('kind = ?');
      args.push(kind);
    }
    const sql = `SELECT * FROM receipts ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY id DESC LIMIT ?`;
    args.push(num(limit, 200));
    const rows = this.db.prepare(sql).all(...args);
    // O19：after/before 的内容（资料执据的 sha / embed_state / version 都在里面）
    //   原始行里是 after_json 字符串 —— 这里解一份成对象，调用方直接用 r.after。
    for (const r of rows) {
      if (r && r.after == null && r.after_json) {
        try { r.after = JSON.parse(String(r.after_json)); } catch { r.after = null; }
      }
      if (r && r.before == null && r.before_json) {
        try { r.before = JSON.parse(String(r.before_json)); } catch { r.before = null; }
      }
    }
    return rows;
  }

  /** 批次账本：按 batch 汇总执据（E 批 UI 按批次折叠用） */
  batches({ limit = 30, kind = null, space = null } = {}) {
    const where = ['batch IS NOT NULL'];
    const args = [];
    if (kind) {
      where.push('kind = ?');
      args.push(kind);
    }
    if (space) {
      where.push('space_id = ?');
      args.push(space);
    }
    args.push(num(limit, 30));
    return this.db
      .prepare(
        `SELECT batch AS batch, MAX(at) AS at, COUNT(*) AS changes,
                SUM(CASE WHEN dry_run = 1 THEN 1 ELSE 0 END) AS dry,
                MAX(kind) AS kind, MAX(space_id) AS space_id
         FROM receipts
         WHERE ${where.join(' AND ')}
         GROUP BY batch
         ORDER BY batch DESC
         LIMIT ?`
      )
      .all(...args);
  }

  /** 执据滚动归档（O20）：只保留最近 N 批完整执据，归档的是执据不是正文 */
  archiveReceipts({ keepBatches = 30, space = null } = {}) {
    const keep = num(keepBatches, 30);
    const args = [keep];
    let spaceFilter = '';
    if (space) {
      spaceFilter = ' AND space_id = ?';
      args.push(space);
    }
    const before = this.db.prepare('SELECT COUNT(*) AS n FROM receipts').get().n;
    const del = this.db
      .prepare(
        `DELETE FROM receipts
         WHERE batch IS NOT NULL
           AND batch NOT IN (
             SELECT batch FROM (SELECT DISTINCT batch FROM receipts WHERE batch IS NOT NULL ORDER BY batch DESC LIMIT ?)
           )${spaceFilter}`
      )
      .run(...args);
    const after = this.db.prepare('SELECT COUNT(*) AS n FROM receipts').get().n;
    return { removed: before - after, before, after, keepBatches: keep };
  }

  /** 单个批次内按 op 汇总（折叠展开时显示「这一步改了几条」） */
  batchOps(batch, { limit = 20 } = {}) {
    const b = Number(batch);
    if (!Number.isFinite(b)) return [];
    return this.db
      .prepare(
        `SELECT op AS op, COUNT(*) AS n, SUM(CASE WHEN dry_run = 1 THEN 1 ELSE 0 END) AS dry
         FROM receipts WHERE batch = ?
         GROUP BY op ORDER BY n DESC LIMIT ?`
      )
      .all(b, num(limit, 20));
  }

  // ─── 批次号（meta.replay_seq + 1，单调递增） ───────────────
  nextReplaySeq() {
    const cur = Number(this.metaGet('replay_seq', 0)) || 0;
    const next = cur + 1;
    this.metaSet('replay_seq', String(next));
    return next;
  }

  peekReplaySeq() {
    return Number(this.metaGet('replay_seq', 0)) || 0;
  }

  // ─── 反思提案（O5 · 提案-执行分离） ─────────────────────────
  insertProposal(p) {
    if (!p || !p.id) throw new Error('proposal id required');
    const now = Math.floor(Date.now() / 1000);
    this.db
      .prepare(
        `INSERT OR REPLACE INTO proposals
          (id, space_id, batch, kind, target_ids, before_json, after_json, reason, status, created_at, decided_by, decided_at, applied_at, receipt_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        p.id,
        p.space_id || this.spaceId || DEFAULT_SPACE_ID,
        p.batch == null ? null : Number(p.batch),
        String(p.kind || ''),
        p.target_ids == null ? null : String(p.target_ids),
        p.before_json == null ? null : String(p.before_json),
        p.after_json == null ? null : String(p.after_json),
        p.reason == null ? null : String(p.reason),
        String(p.status || 'draft'),
        Number(p.created_at || now),
        p.decided_by == null ? null : String(p.decided_by),
        p.decided_at == null ? null : Number(p.decided_at),
        p.applied_at == null ? null : Number(p.applied_at),
        p.receipt_id == null ? null : Number(p.receipt_id)
      );
    return this.getProposal(p.id);
  }

  getProposal(id) {
    if (!id) return null;
    const row = this.db.prepare('SELECT * FROM proposals WHERE id = ?').get(String(id));
    return row || null;
  }

  listProposals({ limit = 100, status = null, batch = null, spaceId = null } = {}) {
    const where = [];
    const args = [];
    const sid = spaceId || this.spaceId || null;
    if (sid) {
      where.push('space_id = ?');
      args.push(sid);
    }
    if (status) {
      where.push('status = ?');
      args.push(String(status));
    }
    if (batch != null) {
      where.push('batch = ?');
      args.push(Number(batch));
    }
    const sql =
      `SELECT * FROM proposals ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY created_at DESC LIMIT ?`;
    args.push(num(limit, 100));
    return this.db.prepare(sql).all(...args);
  }

  updateProposal(id, patch = {}) {
    if (!id) return null;
    const allowed = [
      'status',
      'decided_by',
      'decided_at',
      'applied_at',
      'receipt_id',
      'reason',
      'after_json',
      'before_json',
      'batch'
    ];
    const sets = [];
    const args = [];
    for (const k of allowed) {
      if (patch[k] === undefined) continue;
      sets.push(k + ' = ?');
      args.push(patch[k]);
    }
    if (!sets.length) return this.getProposal(id);
    args.push(String(id));
    this.db.prepare(`UPDATE proposals SET ${sets.join(', ')} WHERE id = ?`).run(...args);
    return this.getProposal(id);
  }

  approveProposal(id, by = 'manual', at = null) {
    return this.updateProposal(id, {
      status: 'approved',
      decided_by: String(by || 'manual'),
      decided_at: at == null ? Math.floor(Date.now() / 1000) : Number(at)
    });
  }

  /**
   * 归档一条单元（A 批止血的核心）：
   *   - 写 tombstones 行（含 space_id / batch / reason）
   *   - units.status = 'tombstone'，body / body_sha 原样保留
   *   - embedding_vectors.vector 置 NULL（向量失效，行不删）
   *   - 不碰 links 行（边的清理由边剪枝负责）
   * 绝不调用 deleteUnit —— 正文只增不删。
   */
  archiveUnit(id, { reason = 'archived', batch = null, spaceId = null } = {}) {
    const u = this.getUnit(id);
    if (!u) return null;
    const now = Math.floor(Date.now() / 1000);
    this.db
      .prepare(
        `INSERT OR REPLACE INTO tombstones (id, claim_sha, at, why, space_id, batch, reason)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        u.body_sha || '',
        now,
        reason,
        spaceId || u.space_id || this.spaceId || DEFAULT_SPACE_ID,
        batch == null ? null : Number(batch),
        reason
      );
    this.db.prepare("UPDATE units SET status = 'tombstone' WHERE id = ?").run(id);
    // 向量失效：embedding_vectors.vector 是 NOT NULL，置 NULL 会被约束拒（原来静默吞错，
    // 向量其实还活着）—— 改成删向量行。正文仍在 units 里：「正文只增不删」说的是
    // units.body，不是向量；向量可重建（reindex）。
    try {
      this.db.prepare('DELETE FROM embedding_vectors WHERE unit_id = ?').run(id);
    } catch {
      /* 向量表可能不存在 */
    }
    return this.getUnit(id);
  }

  // ─── vectors ─────────────────────────────────────────────
  setVector(id, arr) {
    const now = Math.floor(Date.now() / 1000);
    const buf = Buffer.from(f32(arr).buffer);
    this.db
      .prepare(
        `INSERT INTO embedding_vectors (unit_id, dim, vector, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(unit_id) DO UPDATE SET
           dim = excluded.dim, vector = excluded.vector, updated_at = excluded.updated_at`
      )
      .run(id, arr.length, buf, now, now);
  }

  getVector(id) {
    const r = this.db.prepare('SELECT dim, vector FROM embedding_vectors WHERE unit_id = ?').get(id);
    if (!r) return null;
    return decodeVector(r.vector, r.dim);
  }

  allVectors(minDim = 0) {
    const out = [];
    for (const r of this.db.prepare('SELECT unit_id, dim, vector FROM embedding_vectors').all()) {
      if (r.dim < minDim) continue;
      out.push({ id: r.unit_id, vec: decodeVector(r.vector, r.dim) });
    }
    return out;
  }

  vectorCount() {
    return this.db.prepare('SELECT COUNT(*) AS n FROM embedding_vectors').get().n || 0;
  }

  // ─── conflicts（v3）：独立表，标相似不合并，人工裁决后才改 resolved ───
  /**
   * 标记冲突：similarity 超过 conflicts 表二次护栏（CONFLICT_STORE_FLOOR）才入库；
   * 已存在则刷新 similarity（不合并不覆盖行）。
   * 归一化方向：a_unit 与 b_unit 排序后落库，保证同一对只有一个方向。
   */
  markConflict(a, b, similarity) {
    const sim = num(similarity, 0);
    if (sim <= CONFLICT_STORE_FLOOR) return { marked: false, reason: 'similarity<=floor' };
    if (!a || !b || a === b) return { marked: false, reason: 'invalid-pair' };
    const lo = a < b ? a : b;
    const hi = a < b ? b : a;
    this.db
      .prepare(
        `INSERT INTO conflicts (a_unit, b_unit, similarity, resolved) VALUES (?, ?, ?, 0)
         ON CONFLICT(a_unit, b_unit) DO UPDATE SET similarity = excluded.similarity`
      )
      .run(lo, hi, sim);
    return { marked: true, a_unit: lo, b_unit: hi, similarity: sim };
  }

  /** 列出未裁决/全部冲突（按相似度降序） */
  listConflicts(limit = 100) {
    return this.db
      .prepare('SELECT * FROM conflicts ORDER BY similarity DESC, a_unit ASC LIMIT ?')
      .all(num(limit, 100));
  }

  /** 人工裁决：resolved=1 */
  resolveConflict(a, b) {
    if (!a || !b || a === b) return { resolved: false };
    const lo = a < b ? a : b;
    const hi = a < b ? b : a;
    const r = this.db
      .prepare('UPDATE conflicts SET resolved = 1 WHERE a_unit = ? AND b_unit = ?')
      .run(lo, hi);
    return { resolved: r.changes > 0, a_unit: lo, b_unit: hi };
  }

  /** 取某个空间的视图 */
  scoped(spaceId) {
    return new ScopedStore(this, spaceId);
  }

  /** 最近被注意到的单元（心光）：本空间内最近 N 条未消费观测 */
  recentAttention(spaceId, limit = 12) {
    return this.db
      .prepare(
        `SELECT o.unit_id, o.kind, MAX(o.at) AS at, COUNT(*) AS n
           FROM observations o JOIN units u ON u.id = o.unit_id
          WHERE u.space_id = ? GROUP BY o.unit_id ORDER BY at DESC LIMIT ?`
      )
      .all(spaceId || DEFAULT_SPACE_ID, num(limit, 12));
  }

  // —— 全文检索（FTS5 + 中文兜底） ——
  /**
   * FTS5 的 unicode61 分词器把一整串汉字当成一个词，中文查询会查空。
   * 所以英文/数字走 FTS，中文退到 2-gram LIKE（原子笔记量级足够快）。
   */
  ftsSearch(q, limit = 24) {
    const n = num(limit, 24);
    const safe = sanitizeFts(q);
    let rows = [];
    if (safe) {
      try {
        rows = this.db
          .prepare(
            `SELECT u.*, bm25(units_fts) AS rank
               FROM units_fts JOIN units u ON u.rowid = units_fts.rowid
              WHERE units_fts MATCH ?
              ORDER BY rank LIMIT ?`
          )
          .all(safe, n);
      } catch {
        rows = [];
      }
      if (rows.length) return rows;
    }

    const grams = cjkGrams(q);
    if (!grams.length) return [];
    const where = grams.map(() => '(claim LIKE ? OR body LIKE ?)').join(' OR ');
    const args = [];
    for (const g of grams) args.push(`%${g}%`, `%${g}%`);
    args.push(n);
    try {
      return this.db
        .prepare(`SELECT * FROM units WHERE ${where} ORDER BY strength DESC LIMIT ?`)
        .all(...args);
    } catch {
      return [];
    }
  }
}

export function decodeVector(blob, dim) {
  const buf = Buffer.isBuffer(blob) ? blob : Buffer.from(blob);
  const n = dim || buf.byteLength / 4;
  const arr = new Float32Array(n);
  for (let i = 0; i < n; i++) arr[i] = buf.readFloatLE(i * 4);
  return arr;
}

/** FTS5 查询串消毒：去掉会炸的符号，短词加前缀通配 */
export function sanitizeFts(q) {
  const words = String(q || '')
    .replace(/["'*:^()\-+]/g, ' ')
    .split(/[\s,，、。;；?!？!：:]+/)
    .map((w) => w.trim())
    .filter((w) => w.length > 0 && !/[\u4e00-\u9fa5]/.test(w))
    .slice(0, 8);
  if (!words.length) return '';
  return words.map((w) => (w.length >= 2 ? `"${w}"*` : `"${w}"`)).join(' OR ');
}

/** 中文 2-gram：先把虚词切掉，再取相邻两字 */
export function cjkGrams(q) {
  const text = String(q || '')
    .replace(/[的了吗呢吧啊呀是我你他她它这那怎么如何什么？?！!，,。.、；;：:\s]+/g, ' ')
    .trim();
  const out = new Set();
  for (const chunk of text.split(/\s+/)) {
    const cjk = chunk.replace(/[^\u4e00-\u9fa5]/g, '');
    if (cjk.length >= 2) {
      for (let i = 0; i + 2 <= cjk.length; i++) out.add(cjk.slice(i, i + 2));
    } else if (cjk.length === 1) {
      out.add(cjk);
    }
  }
  return [...out].slice(0, 8);
}

export function openStore(dbPath) {
  return new Store(dbPath);
}

/**
 * 空间视图：同一个 hui.db 上按 space_id 隔离的只读/写入门面。
 *
 * 引擎层不需要知道自己活在哪个空间里——它照旧调用 listUnits/allUnits/ftsSearch，
 * 这里负责把 space_id 塞进 SQL。写入（insertUnit）默认落本空间。
 */
export class ScopedStore {
  constructor(base, spaceId) {
    this.base = base;
    this.spaceId = spaceId || DEFAULT_SPACE_ID;
    this.db = base.db;
    this.path = base.path;
    const sp = base.db.prepare('SELECT * FROM spaces WHERE id = ?').get(this.spaceId);
    this.space = sp || null;
  }

  // —— meta：本空间的嵌入模型信息覆盖全局 ——
  metaAll() {
    const out = this.base.metaAll();
    if (this.space) {
      if (this.space.embed_model) out.embedding_model = this.space.embed_model;
      if (this.space.embed_dim) out.embedding_dim = String(this.space.embed_dim);
    }
    out.space_id = this.spaceId;
    return out;
  }

  metaGet(k, d = null) {
    if (this.space && k === 'embedding_model' && this.space.embed_model) return this.space.embed_model;
    if (this.space && k === 'embedding_dim' && this.space.embed_dim) return String(this.space.embed_dim);
    return this.base.metaGet(k, d);
  }

  metaSet(k, v) {
    return this.base.metaSet(k, v);
  }

  // —— units ——
  listUnits(f = {}) {
    const where = ['space_id = ?'];
    if (f.includeInvalid !== true) where.push('(invalid_at IS NULL OR invalid_at = 0)');
    const args = [this.spaceId];
    if (f.status && f.status !== 'all') {
      const arr = String(f.status).split(',').filter(Boolean);
      if (arr.length) {
        where.push(`status IN (${arr.map(() => '?').join(',')})`);
        args.push(...arr);
      }
    }
    if (Number.isFinite(f.emotion)) {
      where.push('emotion = ?');
      args.push(f.emotion);
    }
    if (f.q && String(f.q).trim()) {
      const like = `%${String(f.q).trim()}%`;
      where.push('(claim LIKE ? OR body LIKE ?)');
      args.push(like, like);
    }
    if (f.anchoredOnly) where.push('anchored = 1');
    args.push(num(f.limit, 500), num(f.offset, 0));
    return this.db
      .prepare(
        `SELECT * FROM units WHERE ${where.join(' AND ')}
          ORDER BY (strength * 0.7 + COALESCE(emotion,0) * 0.15) DESC, encoded_at DESC
          LIMIT ? OFFSET ?`
      )
      .all(...args);
  }

  getUnit(id) {
    const u = this.base.getUnit(id);
    return u && u.space_id === this.spaceId ? u : null;
  }

  allUnits() {
    return this.db.prepare('SELECT * FROM units WHERE space_id = ?').all(this.spaceId);
  }

  neighborsOf(id, minW = 0.3, limit = 3) {
    return this.db
      .prepare(
        `SELECT u.*, l.w AS link_w, l.kind AS link_kind, 'out' AS dir
           FROM links l JOIN units u ON u.id = l.dst
          WHERE l.src = ? AND l.w >= ? AND u.space_id = ?
         UNION
         SELECT u.*, l.w AS link_w, l.kind AS link_kind, 'in' AS dir
           FROM links l JOIN units u ON u.id = l.src
          WHERE l.dst = ? AND l.w >= ? AND u.space_id = ?
          ORDER BY link_w DESC
          LIMIT ?`
      )
      .all(id, minW, this.spaceId, id, minW, this.spaceId, limit);
  }

  linksFor(id) {
    return this.db
      .prepare(
        `SELECT l.src, l.dst, l.w, l.kind, u.claim AS dst_claim, s.claim AS src_claim
           FROM links l
           LEFT JOIN units u ON u.id = l.dst
           LEFT JOIN units s ON s.id = l.src
          WHERE (l.src = ? OR l.dst = ?) AND (u.space_id = ? OR s.space_id = ?)
          ORDER BY l.w DESC`
      )
      .all(id, id, this.spaceId, this.spaceId);
  }

  allLinks() {
    return this.db
      .prepare(
        `SELECT l.* FROM links l JOIN units u ON u.id = l.src
          WHERE u.space_id = ? ORDER BY l.w DESC`
      )
      .all(this.spaceId);
  }

  stats() {
    const one = (sql, ...a) => this.db.prepare(sql).get(...a) || {};
    const sp = this.spaceId;
    const byStatus = {};
    for (const r of this.db.prepare('SELECT status, COUNT(*) AS n FROM units WHERE space_id = ? GROUP BY status').all(sp)) {
      byStatus[r.status] = r.n;
    }
    const byEmotion = {};
    for (const r of this.db.prepare('SELECT emotion, COUNT(*) AS n FROM units WHERE space_id = ? GROUP BY emotion').all(sp)) {
      byEmotion[r.emotion] = r.n;
    }
    const avg = one('SELECT AVG(strength) AS v FROM units WHERE space_id = ?', sp);
    return {
      space: sp,
      units: one('SELECT COUNT(*) AS n FROM units WHERE space_id = ?', sp).n || 0,
      links:
        one(
          'SELECT COUNT(*) AS n FROM links l JOIN units u ON u.id = l.src WHERE u.space_id = ?',
          sp
        ).n || 0,
      observations:
        one(
          'SELECT COUNT(*) AS n FROM observations o JOIN units u ON u.id = o.unit_id WHERE u.space_id = ?',
          sp
        ).n || 0,
      pending:
        one(
          'SELECT COUNT(*) AS n FROM observations o JOIN units u ON u.id = o.unit_id WHERE u.space_id = ? AND o.consumed_at IS NULL',
          sp
        ).n || 0,
      receipts: one('SELECT COUNT(*) AS n FROM receipts').n || 0,
      tombstones: one('SELECT COUNT(*) AS n FROM tombstones').n || 0,
      vectors:
        one(
          'SELECT COUNT(*) AS n FROM embedding_vectors v JOIN units u ON u.id = v.unit_id WHERE u.space_id = ?',
          sp
        ).n || 0,
      avgStrength: Number(avg.v || 0),
      byStatus,
      byEmotion,
      meta: this.metaAll()
    };
  }

  // —— 写入 ——
  insertUnit(u) {
    return this.base.insertUnit({ ...u, space_id: u.space_id || this.spaceId });
  }

  patchUnit(id, patch) {
    if (!this.getUnit(id)) return null;
    return this.base.patchUnit(id, patch);
  }

  deleteUnit(id) {
    if (!this.getUnit(id)) return null;
    return this.base.deleteUnit(id);
  }

  linkUpsert(src, dst, w, kind) {
    return this.base.linkUpsert(src, dst, w, kind);
  }

  recordObservation(o) {
    const unit = this.base.getUnit(o.unit_id);
    if (!unit || unit.space_id !== this.spaceId) return;
    return this.base.recordObservation(o);
  }

  pendingObservations() {
    return this.db
      .prepare(
        `SELECT o.unit_id, o.kind, COUNT(*) AS n, MAX(o.at) AS last_at, AVG(o.weight) AS w
           FROM observations o JOIN units u ON u.id = o.unit_id
          WHERE o.consumed_at IS NULL AND u.space_id = ?
          GROUP BY o.unit_id, o.kind`
      )
      .all(this.spaceId);
  }

  consumeObservations(at) {
    return this.base.consumeObservations(at);
  }

  tombstone(id, claim_sha, why, opts = {}) {
    return this.base.tombstone(id, claim_sha, why, { ...opts, spaceId: opts.spaceId || this.spaceId });
  }

  tombstones(limit, opts = {}) {
    return this.base.tombstones(limit, opts);
  }

  addReceipt(r) {
    return this.base.addReceipt(r);
  }

  receipts(limit, opts = {}) {
    return this.base.receipts(limit, opts);
  }

  batches(opts = {}) {
    return this.base.batches({ ...opts, space: opts.space || this.spaceId });
  }

  batchOps(batch, opts = {}) {
    return this.base.batchOps(batch, opts);
  }

  archiveReceipts(opts = {}) {
    return this.base.archiveReceipts({ ...opts, space: opts.space || this.spaceId });
  }

  /** 归档（A 批止血）：正文保留，只标状态 + 向量失效 */
  archiveUnit(id, opts = {}) {
    const u = this.getUnit(id);
    if (!u) return null;
    return this.base.archiveUnit(id, { ...opts, spaceId: opts.spaceId || this.spaceId });
  }

  nextReplaySeq() {
    return this.base.nextReplaySeq();
  }

  peekReplaySeq() {
    return this.base.peekReplaySeq();
  }

  // —— proposals（反思模块） ——
  insertProposal(p) {
    return this.base.insertProposal({ ...p, space_id: p.space_id || this.spaceId });
  }

  getProposal(id) {
    const row = this.base.getProposal(id);
    if (!row) return null;
    return row.space_id === this.spaceId ? row : null;
  }

  listProposals(opts = {}) {
    return this.base.listProposals({ ...opts, spaceId: opts.spaceId || this.spaceId });
  }

  updateProposal(id, patch) {
    const row = this.getProposal(id);
    if (!row) return null;
    return this.base.updateProposal(id, patch);
  }

  approveProposal(id, by, at) {
    const row = this.getProposal(id);
    if (!row) return null;
    return this.base.approveProposal(id, by, at);
  }

  obsBacklogCount() {
    return this.base.obsBacklogCount();
  }

  configureThresholds(th = {}) {
    this.base.configureThresholds(th);
    return this;
  }

  setVector(id, arr) {
    return this.base.setVector(id, arr);
  }

  getVector(id) {
    return this.base.getVector(id);
  }

  allVectors(minDim = 0) {
    const out = [];
    const stmt = this.db.prepare(
      `SELECT v.unit_id, v.dim, v.vector FROM embedding_vectors v
         JOIN units u ON u.id = v.unit_id WHERE u.space_id = ?`
    );
    for (const r of stmt.all(this.spaceId)) {
      if (r.dim < minDim) continue;
      out.push({ id: r.unit_id, vec: decodeVector(r.vector, r.dim) });
    }
    return out;
  }

  vectorCount() {
    return this.allVectors().length;
  }

  // —— conflicts（v3）：透传到 base，本空间视图同样可用 ——
  markConflict(a, b, similarity) {
    return this.base.markConflict(a, b, similarity);
  }

  listConflicts(limit) {
    return this.base.listConflicts(limit);
  }

  resolveConflict(a, b) {
    return this.base.resolveConflict(a, b);
  }

  ftsSearch(q, limit = 24) {
    const n = num(limit, 24);
    const safe = sanitizeFts(q);
    if (safe) {
      try {
        const rows = this.db
          .prepare(
            `SELECT u.*, bm25(units_fts) AS rank
               FROM units_fts JOIN units u ON u.rowid = units_fts.rowid
              WHERE units_fts MATCH ? AND u.space_id = ?
              ORDER BY rank LIMIT ?`
          )
          .all(safe, this.spaceId, n);
        if (rows.length) return rows;
      } catch {}
    }
    const grams = cjkGrams(q);
    if (!grams.length) return [];
    const where = grams.map(() => '(claim LIKE ? OR body LIKE ?)').join(' OR ');
    const args = [];
    for (const g of grams) args.push(`%${g}%`, `%${g}%`);
    args.push(this.spaceId, n);
    try {
      return this.db
        .prepare(
          `SELECT * FROM units WHERE (${where}) AND space_id = ? ORDER BY strength DESC LIMIT ?`
        )
        .all(...args);
    } catch {
      return [];
    }
  }
}

export default { Store, ScopedStore, openStore, decodeVector, sanitizeFts, OBS_CAP };
