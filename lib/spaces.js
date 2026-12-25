/**
 * 记忆空间 + 记忆来源（Provider）+ Soul。
 *
 * 设计要点：
 *   - 空间是「一套独立的记忆视图」：单元按 space_id 归属，每个空间绑定自己的嵌入模型与 Soul。
 *   - Provider 是「去哪儿算向量」：Ollama 本地，或任何 OpenAI 兼容端点（自带 key）。
 *   - Soul 只读给 AI、只写给人：本文件只暴露读写接口，插件里**没有**任何工具能改它。
 */

import { randomUUID } from 'node:crypto';

const D = (x) => (x && typeof x.prepare === 'function' ? x : x && x.db) || x;

export const DEFAULT_SPACE_ID = 'default';

const now = () => Math.floor(Date.now() / 1000);

function idOf(prefix) {
  return `${prefix}_${randomUUID().replace(/-/g, '').slice(0, 10)}`;
}

/** 迁移：老库补 space_id 列 / 建新表 / 播种默认空间与 Provider */
export function ensureSpaceSchema(db) {
  D(db).exec(`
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
  `);

  const scols = D(db).prepare("PRAGMA table_info('spaces')").all().map((r) => r.name);
  if (!scols.includes('scope')) {
    D(db).exec("ALTER TABLE spaces ADD COLUMN scope TEXT NOT NULL DEFAULT 'shared'");
  }
  if (!scols.includes('session_id')) {
    D(db).exec("ALTER TABLE spaces ADD COLUMN session_id TEXT");
  }
  if (!scols.includes('session_title')) {
    D(db).exec("ALTER TABLE spaces ADD COLUMN session_title TEXT");
  }

  const cols = D(db).prepare("PRAGMA table_info('units')").all().map((r) => r.name);
  if (!cols.includes('space_id')) {
    D(db).exec(`ALTER TABLE units ADD COLUMN space_id TEXT NOT NULL DEFAULT '${DEFAULT_SPACE_ID}'`);
  }
  D(db).exec(`CREATE INDEX IF NOT EXISTS idx_units_space ON units(space_id, status)`);

  const n = D(db).prepare('SELECT COUNT(*) AS n FROM spaces').get().n || 0;
  if (!n) {
    const t = now();
    D(db).prepare(
      `INSERT INTO spaces (id, name, description, provider_id, embed_model, embed_dim, chat_model, soul, color, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      DEFAULT_SPACE_ID,
      '主记忆',
      '默认空间：所有单元默认落在这里',
      null,
      null,
      null,
      null,
      null,
      '#b4588c',
      t,
      t
    );
  }
  D(db).prepare("UPDATE meta SET v = '7' WHERE k = 'schema_version'").run();
  D(db).prepare("INSERT INTO meta (k, v) VALUES ('schema_version', '7') ON CONFLICT(k) DO NOTHING").run();
}

// ─── spaces ──────────────────────────────────────────────────
export function listSpaces(db) {
  const rows = D(db).prepare('SELECT * FROM spaces ORDER BY created_at ASC').all();
  return rows.map((r) => {
    const n = D(db).prepare('SELECT COUNT(*) AS n FROM units WHERE space_id = ?').get(r.id).n || 0;
    const pending =
      D(db).prepare(
          `SELECT COUNT(*) AS n FROM observations o JOIN units u ON u.id = o.unit_id
            WHERE u.space_id = ? AND o.consumed_at IS NULL`
        )
        .get(r.id).n || 0;
    return {
      id: r.id,
      name: r.name,
      description: r.description || '',
      providerId: r.provider_id || null,
      embedModel: r.embed_model || null,
      embedDim: r.embed_dim || null,
      chatModel: r.chat_model || null,
      color: r.color || '#b4588c',
      scope: r.scope || 'shared',
      session_id: r.session_id || null,
      session_title: r.session_title || '',
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      units: n,
      pending,
      soulBytes: Buffer.byteLength(r.soul || '', 'utf8')
    };
  });
}

export function getSpace(db, id) {
  const r = D(db).prepare('SELECT * FROM spaces WHERE id = ?').get(id || DEFAULT_SPACE_ID);
  if (!r) return null;
  return {
    id: r.id,
    name: r.name,
    description: r.description || '',
    providerId: r.provider_id || null,
    embedModel: r.embed_model || null,
    embedDim: r.embed_dim || null,
    chatModel: r.chat_model || null,
    color: r.color || '#b4588c',
    soul: r.soul || '',
    scope: r.scope || 'shared',
    sessionId: r.session_id || null,
    sessionTitle: r.session_title || '',
    createdAt: r.created_at,
    updatedAt: r.updated_at
  };
}

export function saveSpace(db, patch) {
  const t = now();
  const id = patch.id || idOf('sp');
  const cur = getSpace(db, id);
  const v = {
    name: String(patch.name ?? cur?.name ?? '新空间').slice(0, 60),
    description: String(patch.description ?? cur?.description ?? '').slice(0, 400),
    providerId: patch.providerId ?? cur?.providerId ?? null,
    embedModel: patch.embedModel ?? cur?.embedModel ?? null,
    embedDim: patch.embedDim === undefined ? cur?.embedDim ?? null : Number(patch.embedDim) || null,
    chatModel: patch.chatModel ?? cur?.chatModel ?? null,
    color: patch.color ?? cur?.color ?? '#b4588c',
    scope: patch.scope ?? cur?.scope ?? 'shared',
    sessionId: patch.sessionId ?? cur?.session_id ?? null,
    sessionTitle: patch.sessionTitle ?? cur?.session_title ?? ''
  };
  if (cur) {
    D(db).prepare(
      `UPDATE spaces SET name=?, description=?, provider_id=?, embed_model=?, embed_dim=?, chat_model=?, color=?,
              scope=?, session_id=?, session_title=?, updated_at=?
        WHERE id=?`
    ).run(
      v.name, v.description, v.providerId, v.embedModel, v.embedDim, v.chatModel, v.color,
      v.scope, v.sessionId, v.sessionTitle, t, id
    );
  } else {
    D(db).prepare(
      `INSERT INTO spaces (id, name, description, provider_id, embed_model, embed_dim, chat_model, soul, color,
                          scope, session_id, session_title, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id, v.name, v.description, v.providerId, v.embedModel, v.embedDim, v.chatModel, '', v.color,
      v.scope, v.sessionId, v.sessionTitle, t, t
    );
  }
  return getSpace(db, id);
}

export function deleteSpace(db, id) {
  if (!id || id === DEFAULT_SPACE_ID) return { ok: false, error: '默认空间不能删除' };
  D(db).prepare('DELETE FROM spaces WHERE id = ?').run(id);
  D(db).prepare('DELETE FROM units WHERE space_id = ?').run(id);
  return { ok: true };
}

// ─── providers ───────────────────────────────────────────────
export function listProviders(db, { withKey = false } = {}) {
  const rows = D(db).prepare('SELECT * FROM providers ORDER BY created_at ASC').all();
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    kind: r.kind,
    endpoint: r.endpoint,
    models: r.models ? JSON.parse(r.models) : [],
    hasKey: !!(r.api_key && r.api_key.length),
    ...(withKey ? { apiKey: r.api_key || '' } : {}),
    createdAt: r.created_at,
    updatedAt: r.updated_at
  }));
}

export function getProvider(db, id, { withKey = false } = {}) {
  const r = D(db).prepare('SELECT * FROM providers WHERE id = ?').get(id || '');
  if (!r) return null;
  return {
    id: r.id,
    name: r.name,
    kind: r.kind,
    endpoint: r.endpoint,
    models: r.models ? JSON.parse(r.models) : [],
    hasKey: !!(r.api_key && r.api_key.length),
    ...(withKey ? { apiKey: r.api_key || '' } : {}),
    createdAt: r.created_at,
    updatedAt: r.updated_at
  };
}

export function saveProvider(db, patch) {
  const t = now();
  const id = patch.id || idOf('pv');
  const cur = getProvider(db, id);
  const models = Array.isArray(patch.models) ? patch.models : cur?.models || [];
  const v = {
    name: String(patch.name ?? cur?.name ?? '未命名来源').slice(0, 60),
    kind: String(patch.kind ?? cur?.kind ?? 'ollama'),
    endpoint: String(patch.endpoint ?? cur?.endpoint ?? 'http://localhost:11434').replace(/\/+$/, ''),
    apiKey: patch.apiKey === undefined ? null : String(patch.apiKey || ''),
    models: JSON.stringify(models)
  };
  if (cur) {
    const keepKey = patch.apiKey === undefined;
    if (keepKey) {
      D(db).prepare(
        `UPDATE providers SET name=?, kind=?, endpoint=?, models=?, updated_at=? WHERE id=?`
      ).run(v.name, v.kind, v.endpoint, v.models, t, id);
    } else {
      D(db).prepare(
        `UPDATE providers SET name=?, kind=?, endpoint=?, api_key=?, models=?, updated_at=? WHERE id=?`
      ).run(v.name, v.kind, v.endpoint, v.apiKey, v.models, t, id);
    }
  } else {
    D(db).prepare(
      `INSERT INTO providers (id, name, kind, endpoint, api_key, models, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(id, v.name, v.kind, v.endpoint, v.apiKey, v.models, t, t);
  }
  return getProvider(db, id);
}

export function deleteProvider(db, id) {
  D(db).prepare('DELETE FROM providers WHERE id = ?').run(id);
  D(db).prepare('UPDATE spaces SET provider_id = NULL WHERE provider_id = ?').run(id);
  return { ok: true };
}

// ─── 播种默认 Provider（本机 Ollama） ───────────────────────
export function ensureDefaultProvider(db, cfg) {
  const n = D(db).prepare('SELECT COUNT(*) AS n FROM providers').get().n || 0;
  if (n) return null;
  const t = now();
  D(db).prepare(
    `INSERT INTO providers (id, name, kind, endpoint, api_key, models, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    'pv_ollama',
    '本机 Ollama',
    'ollama',
    String(cfg?.endpoint || 'http://localhost:11434').replace(/\/+$/, ''),
    '',
    JSON.stringify(['bge-m3', 'nomic-embed-text-v2-moe']),
    t,
    t
  );
  D(db).prepare('UPDATE spaces SET provider_id = ? WHERE provider_id IS NULL').run('pv_ollama');
  return 'pv_ollama';
}

// ─── Soul（只读给 AI，只写给人） ─────────────────────────────
export function getSoul(db, spaceId) {
  const r = D(db).prepare('SELECT soul FROM spaces WHERE id = ?').get(spaceId || DEFAULT_SPACE_ID);
  return r?.soul || '';
}

export function setSoul(db, spaceId, text, opts = {}) {
  const t = now();
  const body = String(text || '').slice(0, 20000);
  D(db).prepare('UPDATE spaces SET soul = ?, updated_at = ? WHERE id = ?').run(
    body,
    t,
    spaceId || DEFAULT_SPACE_ID
  );
  // opts.silent = true 时不写执据（调用方自己写带正文的 soul-write 执据，避免同一动作出现两条记录）
  if (opts.silent) return { ok: true, bytes: Buffer.byteLength(body) };
  const after = { bytes: Buffer.byteLength(body) };
  // O1：执据存正文全文（截断上限交给调用方决定，这里给一个硬顶）
  if (opts.withText !== false) after.text = body.slice(0, opts.textLimit || 20000);
  D(db).prepare(
    `INSERT INTO receipts (at, op, target, before_json, after_json, reason, dry_run)
     VALUES (?, 'soul-write', ?, NULL, ?, ?, 0)`
  ).run(t, spaceId || DEFAULT_SPACE_ID, JSON.stringify(after), opts.reason || 'human edit via workbench');
  return { ok: true, bytes: Buffer.byteLength(body) };
}

export default {
  DEFAULT_SPACE_ID,
  ensureSpaceSchema,
  listSpaces,
  getSpace,
  saveSpace,
  deleteSpace,
  listProviders,
  getProvider,
  saveProvider,
  deleteProvider,
  ensureDefaultProvider,
  getSoul,
  setSoul
};
