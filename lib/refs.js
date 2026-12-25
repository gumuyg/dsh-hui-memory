/**
 * 永久短号：号跟记忆走，不跟会话走。
 *
 * - `refs` 是号的所有者：code → (kind, ref_id)，入库时分配，永久不变。
 * - `session_refs` 只做「本会话见过的号 → 缓存」，不是所有权的第二份。
 *
 * 为什么要有号：注入里的每条记忆要能被「指认」；没有号，agent 只能说
 * 「我记得有那么一条」，说不清是哪条，更展不开原话。
 */

const ALPHABET = 'ABCDEFGHJKMNPQRSTVWXYZ23456789'; // 去掉 I/L/O/U/0/1，手抄不歧义
const CODE_LEN = 6;

export function ensureRefSchema(db) {
  const d = db && typeof db.exec === 'function' ? db : db && db.db;
  if (!d) throw new Error('ensureRefSchema: no db');
  d.exec(`
CREATE TABLE IF NOT EXISTS refs (
  code      TEXT PRIMARY KEY,
  space_id  TEXT NOT NULL DEFAULT 'default',
  kind      TEXT NOT NULL,          -- 'unit' | 'doc_para' | 'episode'
  ref_id    TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (space_id, kind, ref_id)
);
CREATE INDEX IF NOT EXISTS idx_refs_target ON refs(space_id, kind, ref_id);
CREATE TABLE IF NOT EXISTS session_refs (
  sid  TEXT NOT NULL,
  n    INTEGER NOT NULL,
  code TEXT NOT NULL,
  PRIMARY KEY (sid, n)
);
`);
}

function raw(db) {
  return db && typeof db.exec === 'function' ? db : db && db.db;
}

export function makeCode(random = Math.random) {
  let out = '';
  for (let i = 0; i < CODE_LEN; i += 1) out += ALPHABET[Math.floor(random() * ALPHABET.length)];
  return out;
}

/** 取（或分配）一条引用的永久号。重复调用返回同一个号。 */
export function codeFor(store, kind, refId, spaceId = 'default', random = Math.random) {
  const d = raw(store);
  const hit = d.prepare('SELECT code FROM refs WHERE space_id=? AND kind=? AND ref_id=?').get(spaceId, kind, String(refId));
  if (hit && hit.code) return hit.code;
  for (let attempt = 0; attempt < 24; attempt += 1) {
    const code = makeCode(random);
    try {
      d.prepare('INSERT INTO refs (code, space_id, kind, ref_id, created_at) VALUES (?,?,?,?,?)').run(
        code,
        spaceId,
        kind,
        String(refId),
        Date.now()
      );
      return code;
    } catch (err) {
      // 号撞了：换一个；别的错（比如表不存在）要冒出来
      if (!/UNIQUE|PRIMARY/i.test(String(err && err.message))) throw err;
    }
  }
  throw new Error('分配短号失败：连续冲突');
}

/** 批量取号：一次查完，避免 N 次往返。 */
export function codesFor(store, items, spaceId = 'default') {
  const out = new Map();
  if (!Array.isArray(items) || !items.length) return out;
  const d = raw(store);
  const stmt = d.prepare('SELECT code FROM refs WHERE space_id=? AND kind=? AND ref_id=?');
  for (const it of items) {
    if (!it || !it.id) continue;
    const kind = it.kind || 'unit';
    const hit = stmt.get(spaceId, kind, String(it.id));
    out.set(`${kind}:${it.id}`, hit && hit.code ? hit.code : codeFor(store, kind, it.id, spaceId));
  }
  return out;
}

/** 号 → 目标。解析不出来就返回 null，由调用方明说「这个号不在本库」。 */
export function resolveCode(store, code, spaceId = 'default') {
  const raw0 = String(code || '').trim().replace(/^#/, '');
  if (!raw0) return null;
  const d = raw(store);
  const norm = raw0.toUpperCase();
  const byCode =
    d
      .prepare('SELECT code, kind, ref_id FROM refs WHERE code=? AND space_id=?')
      .get(norm, spaceId) ||
    d.prepare('SELECT code, kind, ref_id FROM refs WHERE code=?').get(norm);
  if (byCode) return { code: byCode.code, kind: byCode.kind, refId: byCode.ref_id };
  // 兜底：传进来的可能是单元 id（小写 12 位）——按 ref_id 查
  const byRef =
    d
      .prepare("SELECT code, kind, ref_id FROM refs WHERE ref_id=? AND space_id=? AND kind='unit'")
      .get(raw0, spaceId) ||
    d.prepare("SELECT code, kind, ref_id FROM refs WHERE ref_id=? AND kind='unit'").get(raw0);
  if (byRef) return { code: byRef.code, kind: byRef.kind, refId: byRef.ref_id };
  // 再兜一层：库里还没号的单元（懒分配）——确认是真单元就现补一个号，别让老 id 白丢。
  let unitRow = null;
  try {
    unitRow = d.prepare('SELECT id FROM units WHERE id=?').get(raw0);
  } catch {
    unitRow = null;
  }
  if (unitRow) {
    const m = codesFor(store, [{ id: raw0, kind: 'unit' }], spaceId);
    const c = m.get(`unit:${raw0}`);
    if (c) return { code: c, kind: 'unit', refId: raw0 };
  }
  return null;
}

export function refCount(store) {
  const d = raw(store);
  try {
    return d.prepare('SELECT COUNT(*) AS n FROM refs').get().n;
  } catch {
    return 0;
  }
}
