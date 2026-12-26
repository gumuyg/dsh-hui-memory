/**
 * 工作台的 HTTP 接口。
 *
 * 全部挂在 /hui-memory/* 下，并且只接受回环地址 + 同源请求：
 * 记忆库是私有数据，不允许跨站读。
 *
 * 空间（space）通过 `?space=` 或 body.space 指定；没给就用默认空间。
 */

import { readFileSync } from 'node:fs';
import { THRESHOLD_DEFAULTS } from './config.js';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { exec } from 'node:child_process';

const HERE = dirname(fileURLToPath(import.meta.url));
// 全量星图页：复用与「记忆系统」完全相同的渲染栈（lib/client.js 整个 Workbench +
// 03-scene 力导向星图 + 分区规则）与数据链路（/hui-memory/*）。
let starPage;

const MAX_BODY = 512 * 1024;

function isLoopback(req) {
  const addr = req.socket && req.socket.remoteAddress ? String(req.socket.remoteAddress) : '';
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

function sameOrigin(req) {
  if (req.headers?.['sec-fetch-site'] === 'cross-site') return false;
  // 防 DNS rebinding：本地 socket 不是可信 Host 的充分条件。
  const host = String(req.headers?.host || '');
  try {
    const parsed = new URL('http://' + host);
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname) || parsed.host.toLowerCase() !== host.toLowerCase()) return false;
  } catch { return false; }
  const origin = req.headers && req.headers.origin ? String(req.headers.origin) : '';
  if (!origin) return true; // 同源 GET 不带 Origin
  try {
    const u = new URL(origin);
    const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname);
    return loopback && u.protocol === (req.socket?.encrypted ? 'https:' : 'http:') && u.host.toLowerCase() === String(req.headers.host || '').toLowerCase();
  } catch {
    return false;
  }
}

function send(res, code, payload) {
  const body = JSON.stringify(payload);
  res.statusCode = code;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  res.end(body);
}

async function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(routeError('body too large', 413));
        chunks.length = 0;
        return;
      }
      if (size <= MAX_BODY) chunks.push(c);
    });
    req.on('end', () => {
      if (size > MAX_BODY) return;
      if (!chunks.length) return resolve({});
      try {
        const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('json object required');
        resolve(value);
      } catch {
        reject(routeError('invalid json', 400));
      }
    });
    req.on('error', reject);
  });
}

/**
 * @param {{
 *   service: import('./service.js').HuiService,
 *   resolveSpace?: (spaceId: string|null) => import('./service.js').HuiService,
 *   logger?: object,
 *   token?: string
 * }} deps
 */
function qsOf(url) {
  return Object.fromEntries(new URL(String(url || '/'), 'http://127.0.0.1').searchParams);
}

function routeError(message, statusCode) {
  return Object.assign(new Error(message), { statusCode });
}

export function makeRoutes({ service = null, getService = null, resolveSpace = null, cwdInfo = null, pinCwd = null, logger, token = '', onClientLog = null }) {
  /* 路由注册那一刻 lastCwd 还没就绪，按值捕获会把整套工作台钉在宿主 profile 的库上。
     这里改成每次请求现取：getService() → serviceFor(currentCwd(), …)。 */
  const baseService = () => (getService ? getService() : service);
  if (getService) {
    service = new Proxy({}, {
      get(_t, k) {
        const s = baseService();
        if (!s) throw new Error('hui-memory: service 未就绪');
        const v = s[k];
        return typeof v === 'function' ? v.bind(s) : v;
      }
    });
  }
  const log = (msg) => {
    try {
      logger?.info?.(`hui-memory: ${msg}`);
    } catch {}
  };

  const pick = (req, body = null) => {
    const u = new URL(req.url || '/', 'http://127.0.0.1');
    const querySpace = u.searchParams.get('space');
    if (body?.space && querySpace && String(body.space) !== querySpace) throw routeError('conflicting space parameters', 400);
    const id = (body && body.space) || querySpace || null;
    if (!id) return service;
    const idStr = String(id);
    if (!resolveSpace) {
      if ((service?.spaceId || 'default') === idStr) return service;
      throw routeError('space not found', 404);
    }
    // 不存在或已删除的空间不能默默回退默认空间，否则写入可能误落主库。
    const db = baseService()?.base?.db;
    if (db && !db.prepare('SELECT id FROM spaces WHERE id = ?').get(idStr)) throw routeError('space not found', 404);
    const target = resolveSpace(idStr);
    if (!target) {
      throw routeError('space not found', 404);
    }
    return target;
  };

  const guard = (handler) => (req, res) => {
    if (!isLoopback(req) || !sameOrigin(req)) {
      return send(res, 403, { ok: false, error: 'loopback only' });
    }
    if (token) {
      const given = String(req.headers['x-hui-token'] || '');
      if (given !== token) return send(res, 401, { ok: false, error: 'bad token' });
    }
    Promise.resolve()
      .then(() => handler(req, res))
      .catch((err) => {
        log(`route error: ${err && err.message ? err.message : err}`);
        if (!res.headersSent && !res.destroyed) send(res, err.statusCode || 500, { ok: false, error: String((err && err.message) || err) });
      });
  };

  const urlOf = (req) => new URL(req.url || '/', 'http://127.0.0.1');

  const routes = [];
  const add = (path, handler) => routes.push({ kind: 'exact', path, handler });
  const on = (path, handler, method) => add(path, guard((req, res) => {
    if (method && req.method !== method) return send(res, 405, { ok: false, error: method + ' only' });
    return handler(req, res);
  }));
  const get = (path, handler) => on(path, handler, 'GET');
  const post = (path, handler) => on(path, handler, 'POST');
  const params = (req) => urlOf(req).searchParams;
  const ok = (res, data) => send(res, 200, data);
  const result = (res, out) => send(res, out.ok ? 200 : 400, out);
  const list = (res, { items, total, note }) => ok(res, { ok: true, items, total, note });
  const missing = (res, error) => send(res, 404, { ok: false, error });
  const csv = (v) => String(v || '').split(',').map((x) => x.trim()).filter(Boolean);
  // 读写接口在读完 POST 正文后统一校验空间；GET 仅从查询参数选取。
  const readWrite = (path, fn) => on(path, async (req, res) => {
    if (req.method !== 'GET' && req.method !== 'POST') return send(res, 405, { ok: false, error: 'GET or POST only' });
    const body = req.method === 'POST' ? await readJson(req) : null;
    return fn(pick(req, body), body, res, req);
  });
  const read = (path, fn) => on(path, async (req, res) => ok(res, await fn(pick(req), params(req))));
  const edit = (path, fn) => post(path, async (req, res) => {
    const body = await readJson(req);
    result(res, await fn(pick(req, body), body));
  });
  const manage = (path, fn) => post(path, async (req, res) => result(res, fn(await readJson(req))));
  const digest = (svc, body) => svc.docDigestDone(
    String(body.id || ''), String(body.note || ''), !!body.reopen,
    Array.isArray(body.claims) ? body.claims : [], body.empty === true
  );

  on('/hui-memory/why', (req, res) => {
    const q = qsOf(req.url);
    const id = q.id || q.unit;
    if (!id) return send(res, 400, { ok: false, error: 'id required' });
    ok(res, pick(req).why(String(id)));
  });
  get('/hui-memory/map', (req, res) => {
    const q = qsOf(urlOf(req));
    ok(res, pick(req).map({ view: q.view || 'all', limit: Number(q.limit) || 20 }));
  });
  get('/hui-memory/workspaces', (req, res) => {
    ok(res, typeof cwdInfo === 'function' ? { ok: true, ...cwdInfo() } : { ok: false, error: 'no cwd info' });
  });
  post('/hui-memory/pin-cwd', async (req, res) => {
    if (typeof pinCwd !== 'function') return ok(res, { ok: false, error: 'no pin support' });
    const body = await readJson(req);
    ok(res, { ok: true, ...pinCwd(body?.cwd ? String(body.cwd) : null) });
  });
  read('/hui-memory/status', async (svc, q) => {
    const status = svc.status();
    if (typeof cwdInfo === 'function') {
      const info = cwdInfo();
      status.cwd = info.current;
      status.pinnedCwd = info.pinned;
      status.recentCwd = info.recent;
      if (info.dbPath) status.dbPath = info.dbPath;
    }
    if (q.get('probe') === '1') status.embedding.probe = await svc.probeEmbedder(true);
    status.spaces_list = svc.spaces();
    status.providers_list = svc.providers();
    return status;
  });
  post('/hui-memory/doc-brief', async (req, res) => {
    const body = await readJson(req).catch(() => ({}));
    ok(res, service.docBrief({ limit: Number(body?.limit || 5) }));
  });
  add('/hui-memory/reflect-brief', async (req, res, body) => {
    ok(res, service.reflectBrief({ dryRun: body?.dryRun !== false }));
  });
  add('/hui-memory/run-log', async (req, res) => {
    const q = qsOf(req.url);
    ok(res, pick(req).runLog({ limit: Number(q.limit) || 20, kinds: csv(q.kinds) }));
  });
  add('/hui-memory/reflect-log', async (req, res) => {
    ok(res, service.reflectLog({ limit: Number(qsOf(req.url).limit) || 40 }));
  });

  // 内嵌星图至多 150 点，独立页面可请求全量。
  read('/hui-memory/graph', (svc, q) => {
    const n = Number(q.get('limit'));
    const limit = q.get('full') === '1' ? n || 100000 : Math.min(150, n || 150);
    return { ok: true, ...svc.graph({ minW: Number(q.get('minW') || 0.1), limit }) };
  });
  get('/hui-memory/star', (req, res) => {
    const q = params(req);
    ok(res, pick(req).starGraph({
      after: Number(q.get('after')) || 0, minW: Number(q.get('minW')) || 0.1, limit: Number(q.get('limit')) || 0
    }));
  });
  get('/hui-memory/open-star', (req, res) => {
    const url = `http://127.0.0.1:${req.socket?.localPort || 0}/hui-memory/star-page`;
    const cmd = process.platform === 'win32' ? `start "" "${url}"`
      : process.platform === 'darwin' ? `open "${url}"` : `xdg-open "${url}"`;
    exec(cmd, (err) => err ? send(res, 500, { ok: false, error: String(err.message || err), url }) : ok(res, { ok: true, url }));
  });
  add('/hui-memory/star-page', (req, res) => {
    if (req.method !== 'GET') return send(res, 405, { ok: false, error: 'GET only' });
    res.statusCode = 200;
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.setHeader('cache-control', 'no-store');
    if (!starPage) {
      const html = readFileSync(join(HERE, 'full-page.html'), 'utf8');
      const js = readFileSync(join(HERE, 'client.js'), 'utf8');
      starPage = Buffer.from(html.replace('<!-- @@CLIENT_JS@@ -->', () => '<script>' + js + '</script>'));
    }
    res.end(starPage);
  });
  get('/hui-memory/conflicts', (req, res) => {
    const cv = pick(req).conflictView({ limit: Number(params(req).get('limit')) || 100 });
    ok(res, { ...cv, conflicts: cv.memory?.items || [] });
  });
  post('/hui-memory/conflict-resolve', async (req, res) => {
    const body = await readJson(req);
    result(res, pick(req, body).resolveConflict(String(body.a || ''), String(body.b || '')));
  });
  read('/hui-memory/units', (svc, q) => ({
    ok: true, units: svc.units({ q: q.get('q') || '', status: q.get('status') || 'all', limit: Number(q.get('limit') || 200) })
  }));
  on('/hui-memory/unit', (req, res) => {
    const unit = pick(req).unit(params(req).get('id') || '');
    return unit ? ok(res, { ok: true, unit }) : missing(res, 'unit not found');
  });

  // 资料提炼与原文读取的旧、新接口各有自己的响应结构。
  read('/hui-memory/intake-pending', (svc, q) => {
    const limit = Number(q.get('limit') || 50);
    return { ok: true, ...svc.docPending(Number.isFinite(limit) ? limit : 50) };
  });
  on('/hui-memory/intake-read', async (req, res) => {
    const doc = await pick(req).docReadFull(params(req).get('id') || '');
    return doc ? ok(res, { ok: true, doc }) : missing(res, 'document not found');
  });
  post('/hui-memory/intake-done', async (req, res) => {
    const body = await readJson(req);
    const out = await digest(pick(req, body), body);
    send(res, out.ok ? 200 : 400, {
      ok: out.ok, error: out.error ? String(out.error) : undefined,
      message: out.message ? String(out.message) : undefined,
      lineage: Array.isArray(out.lineage) ? out.lineage : undefined
    });
  });
  post('/hui-memory/intake-digest', async (req, res) => {
    const body = await readJson(req);
    ok(res, pick(req, body).docDigest());
  });
  read('/hui-memory/doc-list', svc => ({ ok: true, ...svc.docList() }));
  on('/hui-memory/doc-get', (req, res) => {
    const document = pick(req).docGet(params(req).get('id') || '');
    return document ? ok(res, { ok: true, document }) : missing(res, 'document not found');
  });
  post('/hui-memory/doc-add', async (req, res) => {
    const body = await readJson(req);
    const svc = pick(req, body);
    const document = await svc.docAdd({
      title: String(body.title || '').slice(0, 120), text: String(body.text || ''),
      source: String(body.source || 'paste').slice(0, 120)
    });
    if (document?.ok === false) return send(res, 400, { ok: false, document, error: document.error });
    ok(res, { ok: true, document });
  });
  read('/hui-memory/doc-pending', (svc, q) => ({ ok: true, ...svc.docPending(Number(q.get('limit') || 20)) }));
  on('/hui-memory/doc-read', async (req, res) => {
    const out = await pick(req).docReadFull(params(req).get('id') || '');
    return out ? ok(res, { ok: true, ...out }) : missing(res, 'document not found');
  });
  post('/hui-memory/doc-digest-done', async (req, res) => {
    const body = await readJson(req);
    const out = await digest(pick(req, body), body);
    send(res, out?.ok === false ? 400 : 200, out);
  });
  read('/hui-memory/doc-search', async (svc, q) => {
    const ths = svc.cfg?.thresholds || {};
    const rawMin = q.get('minCos');
    const out = await svc.docSearch(q.get('q') || '', {
      k: Number(q.get('k') || 4),
      minCos: rawMin ? Number(rawMin) : Number(ths.docLoose ?? THRESHOLD_DEFAULTS.docLoose)
    });
    return { ok: true, ...out };
  });
  // 删除只归档。彻底删除须先取确认令牌，并受 allowPurge 开关约束。
  post('/hui-memory/doc-delete', async (req, res) => {
    const body = await readJson(req);
    const svc = pick(req, body);
    const id = String(body.id || '');
    const r = svc.docArchive(id, { reason: String(body.reason || 'user_requested') });
    if (r?.ok) return ok(res, { ok: true, archived: true, id, at: r.at });
    send(res, 404, { ok: false, error: r?.error || 'doc_not_found', id });
  });
  edit('/hui-memory/doc-purge-precheck', (svc, body) => svc.docPurgePrecheck(String(body.id || '')));
  post('/hui-memory/doc-purge', async (req, res) => {
    const body = await readJson(req);
    const svc = pick(req, body);
    result(res, svc.docPurge(String(body.id || ''), {
      reason: String(body.reason || ''), confirmToken: body.confirmToken ? String(body.confirmToken) : null
    }));
  });
  read('/hui-memory/recall', async (svc, q) => ({ ok: true, ...await svc.recall(q.get('q') || '') }));
  read('/hui-memory/recall-debug', async (svc, q) => ({ ok: true, ...await svc.recallDebug(q.get('q') || '') }));
  read('/hui-memory/injection', async (svc, q) => ({
    ok: true, ...await svc.injection({ firstTurn: q.get('firstTurn') === '1', query: q.get('q') || '' })
  }));

  readWrite('/hui-memory/soul', (svc, body, res) => {
    if (!body) return ok(res, { ok: true, ...svc.soul() });
    result(res, svc.saveSoul(String(body.text || ''), { by: 'user' }));
  });
  edit('/hui-memory/persona/migrate', (svc, body) => svc.personaAxisMigration({ dryRun: body.dryRun === true }));
  read('/hui-memory/persona', svc => ({ ok: true, ...svc.personaConsistency() }));
  readWrite('/hui-memory/soul-versions', (svc, body, res, req) => {
    if (!body) {
      return ok(res, { ok: true, versions: svc.soulVersions(Number(params(req).get('limit') || 10)) });
    }
    const out = svc.restoreVersion(Number(body.version), { by: body.by || 'human' });
    send(res, out.ok ? 200 : 400, { ...out, versions: svc.soulVersions(10) });
  });
  edit('/hui-memory/soul-correct', (svc, { axis, content, why }) => svc.soulCorrect({ axis, content, why }));
  readWrite('/hui-memory/review', (svc, body, res) => {
    if (body) {
      const ids = Array.isArray(body.ids) ? body.ids : csv(body.ids);
      const out = svc.reviewAll(ids, { decision: body.decision || 'accepted', note: body.note || '' });
      return ok(res, { ...out, items: svc.pendingReviews(50) });
    }
    const items = svc.pendingReviews(50);
    ok(res, { ok: true, count: items.length, items });
  });
  edit('/hui-memory/brain-write', (svc, { content, why }) => svc.brainWrite({ content, why }));
  edit('/hui-memory/brain-approve', (svc, body) => svc.brainApprove({ remember: body.remember !== false }));
  post('/hui-memory/brain-reject', async (req, res) => {
    const body = await readJson(req);
    ok(res, pick(req, body).brainReject({ why: body.why }));
  });
  read('/hui-memory/loops', (svc, q) => ({
    ok: true, ...svc.loopList({ status: q.get('status') || 'open', limit: Number(q.get('limit') || 50) })
  }));
  edit('/hui-memory/loop-add', (svc, body) => svc.loopAdd({
    claim: body.claim, detail: body.detail, source: body.source || 'human'
  }));
  edit('/hui-memory/loop-close', (svc, body) => svc.loopClose(String(body.id || ''), { by: body.by || 'human' }));
  post('/hui-memory/doc-from-message', async (req, res) => {
    const body = await readJson(req);
    let svc = pick(req, body);
    // 未指定空间时，助手消息跟随注入空间。
    if (!body.space) {
      try {
        const target = body.settings?.injectSpace || service.settings().injectSpace;
        if (target && target !== 'default' && resolveSpace) svc = resolveSpace(target) || svc;
      } catch {}
    }
    result(res, await svc.docFromMessage({ sessionId: body.sessionId, messageId: body.messageId }));
  });

  read('/hui-memory/receipts', (svc, q) => ({ ok: true, receipts: svc.store.receipts(Number(q.get('limit') || 100)) }));
  on('/hui-memory/batches', (req, res) => {
    const q = params(req);
    list(res, pick(req).replayBatches({ limit: Number(q.get('limit') || 30), kind: q.get('kind') || null }));
  });
  on('/hui-memory/archived', (req, res) => {
    const q = params(req);
    list(res, pick(req).archived({
      batch: q.get('batch') ? Number(q.get('batch')) : null, since: q.get('since') ? Number(q.get('since')) : null,
      reason: q.get('reason') || null, limit: Number(q.get('limit') || 50)
    }));
  });
  post('/hui-memory/replay', async (req, res) => {
    const body = await readJson(req);
    const dryRun = body.dryRun === undefined ? null : !!body.dryRun;
    const report = await pick(req, body).replay({ dryRun });
    log(`replay ${report.mode}: ${report.summary.changes} change(s)`);
    ok(res, { ok: true, report });
  });
  post('/hui-memory/unit-update', async (req, res) => {
    const body = await readJson(req);
    result(res, pick(req, body).updateUnit(String(body.id || ''), body));
  });
  post('/hui-memory/observe', async (req, res) => {
    const body = await readJson(req);
    ok(res, pick(req, body).observe(String(body.id || ''), body.kind || 'recall', body.session || null));
  });
  read('/hui-memory/attention', (svc, q) => ({ ok: true, attention: svc.attention(Number(q.get('limit') || 12)) }));
  post('/hui-memory/embed', async (req, res) => {
    const body = await readJson(req);
    const out = await pick(req, body).fillVectors({ force: !!body.force });
    send(res, out.ok ? 200 : 500, out);
  });
  on('/hui-memory/dream', async (req, res) => {
    const body = req.method === 'POST' ? await readJson(req) : {};
    ok(res, { ok: true, ...await pick(req, body).dream({ apply: !!body.apply }) });
  });

  on('/hui-memory/spaces', (req, res) => ok(res, { ok: true, spaces: service.spaces() }));
  get('/hui-memory/sessions', (req, res) => {
    const q = qsOf(req.url);
    ok(res, service.sessionsList({ pick: q.pick || 'all', cwd: q.cwd || undefined, limit: Number(q.limit) || 40 }));
  });
  manage('/hui-memory/space-import', body => {
    if (!Array.isArray(body.ids) || !body.ids.length) return { ok: false, error: 'ids required' };
    return service.importSessions({
      cwd: body.cwd || undefined, ids: body.ids.map(String).slice(0, 8),
      scope: body.scope === 'session' ? 'session' : 'shared', sessionId: body.sessionId || null,
      maxChars: Math.min(400000, Number(body.maxChars) || 200000),
      userOnly: body.userOnly !== false, confirm: body.confirm === true
    });
  });
  manage('/hui-memory/space-create', body => service.createSpace(body));
  manage('/hui-memory/space-update', body => service.updateSpace(String(body.id || ''), body));
  manage('/hui-memory/space-delete', body => service.deleteSpace(String(body.id || '')));
  on('/hui-memory/providers', (req, res) => ok(res, { ok: true, providers: service.providers() }));
  post('/hui-memory/provider-save', async (req, res) => {
    const body = await readJson(req);
    ok(res, service.saveProvider(body));
  });
  manage('/hui-memory/provider-delete', body => service.deleteProvider(String(body.id || '')));
  readWrite('/hui-memory/settings', (svc, body, res) => {
    ok(res, { ok: true, settings: body ? svc.setSettings(body) : svc.settings() });
  });
  read('/hui-memory/self-check', svc => ({ ok: true, ...svc.selfCheck() }));
  post('/hui-memory/reflect-now', async (req, res) => {
    const body = await readJson(req);
    const svc = pick(req, body);
    ok(res, await svc.reflect({ dryRun: body.apply !== true }));
  });
  on('/hui-memory/provider-test', async (req, res) => {
    const body = req.method === 'POST' ? await readJson(req) : {};
    ok(res, await service.testProvider(body.id ? String(body.id) : null));
  });
  post('/hui-memory/adopt', async (req, res) => {
    const body = await readJson(req);
    const items = Array.isArray(body.items) ? body.items : [];
    ok(res, pick(req, body).adopt(items, { source: body.source || 'mnemon' }));
  });
  post('/hui-memory/client-log', async (req, res) => {
    const body = await readJson(req);
    const where = String(body.where || 'unknown').slice(0, 120);
    const msg = String(body.msg || '').slice(0, 4000);
    const line = `[client] ${where}: ${msg.replace(/\s+/g, ' ').slice(0, 600)}`;
    try { logger?.warn?.(`hui-memory ${line}`); } catch {}
    try { onClientLog?.(line); } catch {}
    ok(res, { ok: true });
  });
  return routes;
}

export default { makeRoutes };
