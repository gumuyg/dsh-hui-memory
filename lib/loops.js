/**
 * open_loops：还没闭合的问题。
 *
 * 反思（hui_reflect）与 agent 都可以往里写「这件事还没解决」，解决后由人（或宿主开关
 * 允许时的 agent）关闭。关闭默认是手动的：`loop_auto_close=0`。
 *
 * 和 units 的区别：units 是「我记住的事」，open_loops 是「我还没做完/还没想通的事」，
 * 两者的生命周期完全不同——units 靠衰减，open_loops 只靠人点头。
 *
 * 取用排序（B8 · O4 / R11）：注入时取的是「最该处理的」几条 —— severity 优先、
 * similarity 次之、created_at 只做并列裁决。老库补两列走 ensureLoopSchema 的幂等
 * ALTER TABLE；历史值回填是独立脚本 scripts/backfill-loops.mjs，不进主链路。
 */

import { ensureColumns } from './schema.js';
const LOOP_DDL = `
CREATE TABLE IF NOT EXISTS open_loops (
  id         TEXT PRIMARY KEY,
  space_id   TEXT NOT NULL DEFAULT 'default',
  claim      TEXT NOT NULL,
  detail     TEXT NOT NULL DEFAULT '',
  source     TEXT NOT NULL DEFAULT 'reflect',
  status     TEXT NOT NULL DEFAULT 'open',
  created_at INTEGER NOT NULL,
  closed_at  INTEGER NOT NULL DEFAULT 0,
  closed_by  TEXT NOT NULL DEFAULT '',
  similarity REAL DEFAULT NULL,
  severity   TEXT DEFAULT 'normal'
);
CREATE INDEX IF NOT EXISTS idx_loops_space ON open_loops(space_id, status, created_at DESC);
`;

/** 取用排序索引：依赖新加的两列，必须在 ALTER 补列之后单独建（老库先建会失败）。 */
const LOOP_PICK_INDEX =
  'CREATE INDEX IF NOT EXISTS idx_loops_pick ON open_loops(space_id, status, severity, similarity)';

/** severity 排序权重：high 最先，medium 次之，normal 最后（未知按 normal）。 */
const SEVERITY_ORDER = { high: 0, medium: 1, normal: 2 };

export function severityRank(sev) {
  const s = String(sev || 'normal').toLowerCase();
  return Object.prototype.hasOwnProperty.call(SEVERITY_ORDER, s) ? SEVERITY_ORDER[s] : SEVERITY_ORDER.normal;
}

/** 兼容裸 DatabaseSync 与 Store。 */
const D = (x) => (x && typeof x.prepare === 'function' ? x : (x?.db) || x);

export function ensureLoopSchema(db) {
  const d = D(db);
  if (!d) return;
  try {
    d.exec(LOOP_DDL);
  } catch {
    /* 表已存在或库只读：都不影响主流程 */
  }
  // 先补列再建排序索引，旧库只读时跳过。
  const ready = ensureColumns(d, 'open_loops', { similarity: 'REAL DEFAULT NULL', severity: "TEXT DEFAULT 'normal'" }, true);
  if (ready) {
    try { d.exec(LOOP_PICK_INDEX); } catch {}
  }
}

const rid = () =>
  'lp_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

export class Loops {
  constructor(store) {
    this.store = store;
    this.db = D(store);
    this.spaceId = (store?.spaceId) || 'default';
    ensureLoopSchema(this.db);
  }

  /**
   * 取用排序（B8 · O4 / R11）：severity 优先、similarity 次之，created_at 只做最后的并列裁决。
   * 失败码 loops_sorted_by_time —— 注入时取到的必须是「最该处理的」，不是「最近开的」。
   */
  list({ status = 'open', limit = 50 } = {}) {
    const st = status === 'all' ? null : String(status);
    const ORDER_BY =
      "ORDER BY CASE LOWER(COALESCE(severity, 'normal'))" +
      " WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END ASC," +
      ' COALESCE(similarity, -1) DESC, created_at DESC';
    return st
      ? this.db
          .prepare('SELECT * FROM open_loops WHERE space_id = ? AND status = ? ' + ORDER_BY + ' LIMIT ?')
          .all(this.spaceId, st, limit)
      : this.db
          .prepare('SELECT * FROM open_loops WHERE space_id = ? ' + ORDER_BY + ' LIMIT ?')
          .all(this.spaceId, limit);
  }

  count() {
    const r = this.db
      .prepare(
        `SELECT SUM(CASE WHEN status='open' THEN 1 ELSE 0 END) AS open_n, COUNT(*) AS total
           FROM open_loops WHERE space_id = ?`
      )
      .get(this.spaceId);
    return { open: Number(r?.open_n || 0), total: Number(r?.total || 0) };
  }

  add({ claim, detail = '', source = 'reflect', at = null, severity = 'normal', similarity = null } = {}) {
    const text = String(claim || '').trim();
    if (!text) return { ok: false, error: 'claim 不能为空' };
    // 同空间同主张还开着就别重复开
    const dup = this.db
      .prepare(
        "SELECT id FROM open_loops WHERE space_id = ? AND status = 'open' AND claim = ? LIMIT 1"
      )
      .get(this.spaceId, text);
    if (dup) return { ok: true, deduped: true, id: dup.id };
    const id = rid();
    const sev = String(severity || 'normal').toLowerCase();
    const sim = Number.isFinite(Number(similarity)) ? Number(similarity) : null;
    this.db
      .prepare(
        `INSERT INTO open_loops (id, space_id, claim, detail, source, status, created_at, similarity, severity)
         VALUES (?, ?, ?, ?, ?, 'open', ?, ?, ?)`
      )
      .run(
        id,
        this.spaceId,
        text,
        String(detail || ''),
        String(source || 'reflect'),
        Number(at) || Date.now(),
        sim,
        sev
      );
    return { ok: true, id };
  }

  close(id, { by = 'human' } = {}) {
    const row = this.db
      .prepare('SELECT * FROM open_loops WHERE id = ? AND space_id = ?')
      .get(id, this.spaceId);
    if (!row) return { ok: false, error: 'loop not found' };
    this.db
      .prepare("UPDATE open_loops SET status='closed', closed_at=?, closed_by=? WHERE id=?")
      .run(Date.now(), String(by || 'human'), id);
    return { ok: true, id, before: row };
  }

  reopen(id) {
    this.db
      .prepare("UPDATE open_loops SET status='open', closed_at=0, closed_by='' WHERE id=? AND space_id=?")
      .run(id, this.spaceId);
    return { ok: true, id };
  }
}

export default { Loops, ensureLoopSchema, severityRank, LOOP_DDL };
