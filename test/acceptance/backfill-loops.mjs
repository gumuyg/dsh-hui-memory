/**
 * open_loops 两列的一次性回填（B8 · O14）。
 *
 * - similarity：历史数据里没有，留 NULL（无法从旧行还原）
 * - severity：按 claim 文本粗分 —— 命中「冲突 / 错误 / 失败 / 错」→ high，
 *             命中「待确认 / 需要核对」→ medium，其余 normal
 *
 * 这是一次性脚本，不进主链路。默认 dry-run，加 --apply 才写库。
 *   node test/acceptance/backfill-loops.mjs --db=<path> [--apply]
 */

import { DatabaseSync } from 'node:sqlite';

const argv = process.argv.slice(2);
const argOf = (name, dflt) => {
  const hit = argv.find((a) => a.startsWith('--' + name + '='));
  return hit ? hit.slice(name.length + 3) : dflt;
};
const apply = argv.includes('--apply');
const dbPath = argOf('db', process.env.HUI_DB_PATH || '');

const HIGH = ['冲突', '错误', '失败', '错'];
const MEDIUM = ['待确认', '需要核对'];

export function classifySeverity(claim) {
  const text = String(claim || '');
  if (HIGH.some((k) => text.includes(k))) return 'high';
  if (MEDIUM.some((k) => text.includes(k))) return 'medium';
  return 'normal';
}

export function backfillLoops(db) {
  const cols = new Set((db.prepare('PRAGMA table_info(open_loops)').all() || []).map((r) => String(r.name || '')));
  if (!cols.has('similarity')) db.exec('ALTER TABLE open_loops ADD COLUMN similarity REAL DEFAULT NULL');
  if (!cols.has('severity')) db.exec("ALTER TABLE open_loops ADD COLUMN severity TEXT DEFAULT 'normal'");
  const rows = db.prepare('SELECT id, claim FROM open_loops').all();
  const out = [];
  for (const r of rows) {
    const sev = classifySeverity(r.claim);
    out.push({ id: String(r.id), claim: String(r.claim || ''), severity: sev });
    if (apply) {
      db.prepare('UPDATE open_loops SET severity = ? WHERE id = ?').run(sev, r.id);
    }
  }
  return out;
}

if (dbPath) {
  const db = new DatabaseSync(dbPath);
  const rows = backfillLoops(db);
  console.log((apply ? '已写入 ' : '试算 ') + rows.length + ' 条：');
  for (const r of rows) console.log('  [' + r.severity + '] ' + r.id + ' ' + r.claim.slice(0, 60));
  db.close();
} else {
  console.log('用法：node test/acceptance/backfill-loops.mjs --db=<path> [--apply]');
}

export default { classifySeverity, backfillLoops };
