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
// full.html 里 @@CLIENT_JS@@ 占位在启动时替换成最新构建的 client bundle。
const FULL_HTML = readFileSync(join(HERE, 'full-page.html'), 'utf8');
const CLIENT_JS = readFileSync(join(HERE, 'client.js'), 'utf8');

const MAX_BODY = 512 * 1024;

function isLoopback(req) {
  const addr = req.socket && req.socket.remoteAddress ? String(req.socket.remoteAddress) : '';
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1' || addr === '';
}

function sameOrigin(req) {
  const origin = req.headers && req.headers.origin ? String(req.headers.origin) : '';
  if (!origin) return true; // 同源 GET 不带 Origin
  try {
    const u = new URL(origin);
    return u.hostname === '127.0.0.1' || u.hostname === 'localhost' || u.hostname === '::1';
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
        reject(new Error('body too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new Error('invalid json'));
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
  const i = String(url || '').indexOf('?');
  const out = {};
  if (i < 0) return out;
  for (const kv of String(url).slice(i + 1).split('&')) {
    if (!kv) continue;
    const [k, v] = kv.split('=');
    out[decodeURIComponent(k)] = decodeURIComponent(v || '');
  }
  return out;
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
    const id = (body && body.space) || u.searchParams.get('space') || null;
    if (!id || !resolveSpace) return service;
    try {
      return resolveSpace(String(id)) || service;
    } catch {
      return service;
    }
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
        if (!res.headersSent) send(res, 500, { ok: false, error: String((err && err.message) || err) });
      });
  };

  const urlOf = (req) => new URL(req.url || '/', 'http://127.0.0.1');

  const routes = [
    {
      path: '/hui-memory/why',
      handler: guard((req, res) => {
        const q = qsOf(req.url);
        const id = q.id || q.unit || '';
        if (!id) return send(res, 400, { ok: false, error: 'id required' });
        return send(res, 200, pick(req).why(String(id)));
      })
    },
    {
      path: '/hui-memory/map',
      handler: guard(async (req, res) => {
        if (req.method !== 'GET') return send(res, 405, { ok: false, error: 'GET only' });
        const q = qsOf(urlOf(req));
        const svc = pick(req);
        send(res, 200, svc.map({ view: q.view || 'all', limit: Number(q.limit) || 20 }));
      })
    },
    {
      path: '/hui-memory/workspaces',
      handler: guard(async (req, res) => {
        if (req.method !== 'GET') return send(res, 405, { ok: false, error: 'GET only' });
        if (typeof cwdInfo !== 'function') return send(res, 200, { ok: false, error: 'no cwd info' });
        const info = cwdInfo();
        send(res, 200, { ok: true, ...info });
      })
    },
    {
      path: '/hui-memory/pin-cwd',
      handler: guard(async (req, res) => {
        if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'POST only' });
        if (typeof pinCwd !== 'function') return send(res, 200, { ok: false, error: 'no pin support' });
        const body = await readJson(req);
        const info = pinCwd(body && body.cwd ? String(body.cwd) : null);
        send(res, 200, { ok: true, ...info });
      })
    },
    {
      path: '/hui-memory/status',
      handler: guard(async (req, res) => {
        const svc = pick(req);
        const probe = urlOf(req).searchParams.get('probe');
        const status = svc.status();
        if (typeof cwdInfo === 'function') {
          const info = cwdInfo();
          status.cwd = info.current;
          status.pinnedCwd = info.pinned;
          status.recentCwd = info.recent;
          if (info.dbPath) status.dbPath = info.dbPath;
        }
        if (probe === '1') status.embedding.probe = await svc.probeEmbedder(true);
        status.spaces_list = svc.spaces();
        status.providers_list = svc.providers();
        send(res, 200, status);
      })
    },
    {
      kind: 'exact',
      path: '/hui-memory/doc-brief',
      handler: guard(async (req, res) => {
        if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'POST only' });
        const body = await readJson(req, 64 * 1024).catch(() => ({}));
        send(res, 200, service.docBrief({ limit: Number((body && body.limit) || 5) }));
      })
    },
    {
      path: '/hui-memory/reflect-brief',
      handler: async (req, res, body) => {
        const b = body || {};
        send(res, 200, service.reflectBrief({ dryRun: b.dryRun !== false }));
      }
    },
    {
      /* 通用执行日志：回放 / 反思 / 资料提炼 各看各的 */
      kind: 'exact',
      path: '/hui-memory/run-log',
      handler: async (req, res) => {
        const q = qsOf(req.url || '');
        const kinds = String(q.kinds || '').split(',').map((x) => x.trim()).filter(Boolean);
        const svc = pick(req);
        send(res, 200, svc.runLog({ limit: Number(q.limit) || 20, kinds }));
      }
    },
    {
      kind: 'exact',
      path: '/hui-memory/reflect-log',
      handler: async (req, res) => {
        const q = qsOf(req.url || '');
        send(res, 200, service.reflectLog({ limit: Number(q.limit) || 40 }));
      }
    },
    {
      path: '/hui-memory/graph',
      handler: guard((req, res) => {
        const u = urlOf(req);
        const svc = pick(req);
        // 内嵌渲染只画部分记忆点（≤150）；star-page 的 Workbench 带 full=1 → 不钳上限
        const full = u.searchParams.get('full') === '1';
        const limit = full
          ? Number(u.searchParams.get('limit')) || 100000
          : Math.min(150, Number(u.searchParams.get('limit')) || 150);
        send(res, 200, {
          ok: true,
          ...svc.graph({
            minW: Number(u.searchParams.get('minW') || 0.1),
            limit
          })
        });
      })
    },
    {
      path: '/hui-memory/star',
      handler: guard((req, res) => {
        if (req.method !== 'GET') return send(res, 405, { ok: false, error: 'GET only' });
        const u = urlOf(req);
        const svc = pick(req);
        // 全量星图：网页端渲染所有记忆点，不设 150 上限
        const out = svc.starGraph({
          after: Number(u.searchParams.get('after')) || 0,
          minW: Number(u.searchParams.get('minW')) || 0.1,
          limit: Number(u.searchParams.get('limit')) || 0
        });
        send(res, 200, out);
      })
    },
    {
      path: '/hui-memory/open-star',
      handler: guard(async (req, res) => {
        if (req.method !== 'GET') return send(res, 405, { ok: false, error: 'GET only' });
        // 用系统默认浏览器打开全量星图（DSH 壳对非 https 的 window.open 一律 deny，
        // 走宿主进程 cmd start 完全绕开 Electron 拦截）。
        const u = urlOf(req);
        const port = req.socket && req.socket.localPort ? req.socket.localPort : 0;
        const url = `http://127.0.0.1:${port}/hui-memory/star-page`;
        const cmd = process.platform === 'win32'
          ? `start "" "${url}"`
          : process.platform === 'darwin'
            ? `open "${url}"`
            : `xdg-open "${url}"`;
        exec(cmd, (err) => {
          if (err) {
            return send(res, 500, { ok: false, error: String(err && err.message ? err.message : err), url });
          }
          return send(res, 200, { ok: true, url });
        });
      })
    },
    {
      path: '/hui-memory/star-page',
      handler: (req, res) => {
        if (req.method !== 'GET') return send(res, 405, { ok: false, error: 'GET only' });
        res.statusCode = 200;
        res.setHeader('content-type', 'text/html; charset=utf-8');
        res.setHeader('cache-control', 'no-store');
        const html = FULL_HTML.replace('<!-- @@CLIENT_JS@@ -->', '<script>' + CLIENT_JS + '</script>');
        res.end(html);
      }
    },
    {
      path: '/hui-memory/conflicts',
      handler: guard((req, res) => {
        if (req.method !== 'GET') return send(res, 405, { ok: false, error: 'GET only' });
        const u = urlOf(req);
        const svc = pick(req);
        // B10 · O28：一次请求返回两段（人格分歧 / 记忆冲突），两段同一判据
        const cv = svc.conflictView({ limit: Number(u.searchParams.get('limit')) || 100 });
        send(res, 200, { ...cv, conflicts: (cv.memory && cv.memory.items) || [] });
      })
    },
    {
      path: '/hui-memory/conflict-resolve',
      handler: guard(async (req, res) => {
        if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'POST only' });
        const body = await readJson(req);
        const svc = pick(req, body);
        const out = svc.resolveConflict(String(body.a || ''), String(body.b || ''));
        send(res, out.ok ? 200 : 400, out);
      })
    },
    {
      path: '/hui-memory/units',
      handler: guard((req, res) => {
        const u = urlOf(req);
        const svc = pick(req);
        send(res, 200, {
          ok: true,
          units: svc.units({
            q: u.searchParams.get('q') || '',
            status: u.searchParams.get('status') || 'all',
            limit: Number(u.searchParams.get('limit') || 200)
          })
        });
      })
    },
    {
      path: '/hui-memory/unit',
      handler: guard((req, res) => {
        const svc = pick(req);
        const id = urlOf(req).searchParams.get('id') || '';
        const unit = svc.unit(id);
        if (!unit) return send(res, 404, { ok: false, error: 'unit not found' });
        send(res, 200, { ok: true, unit });
      })
    },
    {
      path: '/hui-memory/intake-pending',
      handler: guard((req, res) => {
        const svc = pick(req);
        const limit = Number(urlOf(req).searchParams.get('limit') || 50);
        const out = svc.docPending(Number.isFinite(limit) ? limit : 50);
        send(res, 200, { ok: true, ...out });
      })
    },
    {
      path: '/hui-memory/intake-read',
      handler: guard(async (req, res) => {
        const svc = pick(req);
        const id = urlOf(req).searchParams.get('id') || '';
        // O12：docReadFull 现在是异步的（读之前先补向量）
        const d = await svc.docReadFull(id);
        if (!d) return send(res, 404, { ok: false, error: 'document not found' });
        send(res, 200, { ok: true, doc: d });
      })
    },
    {
      path: '/hui-memory/intake-done',
      handler: guard(async (req, res) => {
        const svc = pick(req);
        const body = bodyOf(req);
        const id = String(body.id || '');
        const note = String(body.note || '');
        const claims = Array.isArray(body.claims) ? body.claims : [];
        const out = await svc.docDigestDone(id, note, !!body.reopen, claims, body.empty === true);
        send(res, out.ok ? 200 : 400, {
          ok: out.ok,
          error: out.error ? String(out.error) : undefined,
          message: out.message ? String(out.message) : undefined,
          lineage: Array.isArray(out.lineage) ? out.lineage : undefined
        });
      })
    },
    {
      kind: 'exact',
      path: '/hui-memory/intake-digest',
      handler: async (req, res) => {
        if (req.method !== 'POST') return send(res, 405, { error: 'POST only' });
        send(res, 200, service.docDigest());
      }
    },
    {
      path: '/hui-memory/doc-list',
      handler: guard((req, res) => {
        const svc = pick(req);
        send(res, 200, { ok: true, ...svc.docList() });
      })
    },
    {
      path: '/hui-memory/doc-get',
      handler: guard((req, res) => {
        const svc = pick(req);
        const id = urlOf(req).searchParams.get('id') || '';
        const doc = svc.docGet(id);
        if (!doc) return send(res, 404, { ok: false, error: 'document not found' });
        send(res, 200, { ok: true, document: doc });
      })
    },
    {
      path: '/hui-memory/doc-add',
      handler: guard(async (req, res) => {
        const svc = pick(req);
        const body = await readJson(req);
        const out = await svc.docAdd({
          title: String(body.title || '').slice(0, 120),
          text: String(body.text || ''),
          source: String(body.source || 'paste').slice(0, 120)
        });
        send(res, 200, { ok: true, document: out });
      })
    },
    {
      path: '/hui-memory/doc-pending',
      handler: guard(async (req, res) => {
        const svc = pick(req);
        const u = urlOf(req);
        send(res, 200, { ok: true, ...svc.docPending(Number(u.searchParams.get('limit') || 20)) });
      })
    },
    {
      path: '/hui-memory/doc-read',
      handler: guard(async (req, res) => {
        const svc = pick(req);
        const u = urlOf(req);
        const id = u.searchParams.get('id') || '';
        const out = await svc.docReadFull(id);
        send(res, out ? 200 : 404, out ? { ok: true, ...out } : { ok: false, error: 'document not found' });
      })
    },
    {
      path: '/hui-memory/doc-digest-done',
      handler: guard(async (req, res) => {
        if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'POST only' });
        const svc = pick(req);
        const body = await readJson(req);
        // O5：提炼必须带 claims[] 或 empty:true —— 端点也得把这两个参数传下去，
        // 否则收紧后这个端点只会一直回 doc_digest_no_claim。
        const claims = Array.isArray(body.claims) ? body.claims : [];
        const out = await svc.docDigestDone(
          String(body.id || ''),
          String(body.note || ''),
          !!body.reopen,
          claims,
          body.empty === true
        );
        send(res, out && out.ok === false ? 400 : 200, out);
      })
    },
    {
      path: '/hui-memory/doc-search',
      handler: guard(async (req, res) => {
        const svc = pick(req);
        const u = urlOf(req);
        const q = u.searchParams.get('q') || '';
        const ths = (svc.cfg && svc.cfg.thresholds) || {};
        const rawMin = u.searchParams.get('minCos');
        const out = await svc.docSearch(q, {
          k: Number(u.searchParams.get('k') || 4),
          // O8：HTTP 主动检索与工具侧同口径 → thresholds.docLoose（不再取 injectFloor）
          minCos: rawMin != null && rawMin !== '' ? Number(rawMin) : Number(ths.docLoose ?? THRESHOLD_DEFAULTS.docLoose)
        });
        send(res, 200, { ok: true, ...out });
      })
    },
    {
      // O20：删除 = 归档（只写 archived_at，不删正文与向量）。响应 removed 改名 archived。
      path: '/hui-memory/doc-delete',
      handler: guard(async (req, res) => {
        const svc = pick(req);
        const body = await readJson(req);
        const id = String(body.id || '');
        const r = svc.docArchive(id, { reason: String(body.reason || 'user_requested') });
        send(res, r && r.ok ? 200 : 404, r && r.ok
          ? { ok: true, archived: true, id, at: r.at }
          : { ok: false, error: (r && r.error) || 'doc_not_found', id });
      })
    },
    {
      // O23：彻底删除的前置确认 —— 返回 token + 摘要 + 不可恢复警告
      path: '/hui-memory/doc-purge-precheck',
      handler: guard(async (req, res) => {
        const svc = pick(req);
        const body = await readJson(req);
        const id = String(body.id || '');
        const out = svc.docPurgePrecheck(id);
        send(res, out.ok ? 200 : 400, out);
      })
    },
    {
      // O20/O23：彻底删除 —— 必须带 reason + confirmToken；开关 doc.allowPurge 默认关闭
      path: '/hui-memory/doc-purge',
      handler: guard(async (req, res) => {
        const svc = pick(req);
        const body = await readJson(req);
        const id = String(body.id || '');
        const out = svc.docPurge(id, {
          reason: String(body.reason || ''),
          confirmToken: body.confirmToken ? String(body.confirmToken) : null
        });
        send(res, out.ok ? 200 : 400, out);
      })
    },
    {
      path: '/hui-memory/recall',
      handler: guard(async (req, res) => {
        const svc = pick(req);
        const q = urlOf(req).searchParams.get('q') || '';
        const r = await svc.recall(q);
        send(res, 200, { ok: true, ...r });
      })
    },
    {
      // O19（§3.14）：召回 debug 面板 —— 走既有 guard 回环保护
      path: '/hui-memory/recall-debug',
      handler: guard(async (req, res) => {
        const svc = pick(req);
        const q = urlOf(req).searchParams.get('q') || '';
        const out = await svc.recallDebug(q);
        send(res, 200, { ok: true, ...out });
      })
    },
    {
      path: '/hui-memory/injection',
      handler: guard(async (req, res) => {
        const svc = pick(req);
        const u = urlOf(req);
        const out = await svc.injection({
          firstTurn: u.searchParams.get('firstTurn') === '1',
          query: u.searchParams.get('q') || ''
        });
        send(res, 200, { ok: true, ...out });
      })
    },
    {
      path: '/hui-memory/soul',
      handler: guard(async (req, res) => {
        const svc = pick(req);
        if (req.method === 'POST') {
          const body = await readJson(req);
          const out = svc.saveSoul(String(body.text || ''), { by: 'user' });
          return send(res, out.ok ? 200 : 400, out);
        }
        send(res, 200, { ok: true, ...svc.soul() });
      })
    },
    {
      path: '/hui-memory/persona/migrate',
      method: 'POST',
      handler: (req, res, body) => {
        const svc = serviceFor(req);
        send(res, 200, svc.personaAxisMigration({ dryRun: body.dryRun === true }));
      }
    },
    {
      path: '/hui-memory/persona',
      handler: guard((req, res) => {
        const svc = pick(req);
        send(res, 200, { ok: true, ...svc.personaConsistency() });
      })
    },
    {
      path: '/hui-memory/soul-versions',
      handler: guard(async (req, res) => {
        const svc = pick(req);
        const q = urlOf(req).searchParams;
        if (req.method === 'POST') {
          const body = await readJson(req);
          const out = svc.restoreVersion(Number(body.version), { by: body.by || 'human' });
          return send(res, out.ok ? 200 : 400, { ...out, versions: svc.soulVersions(10) });
        }
        send(res, 200, { ok: true, versions: svc.soulVersions(Number(q.get('limit') || 10)) });
      })
    },
    {
      path: '/hui-memory/soul-correct',
      handler: guard(async (req, res) => {
        if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'POST only' });
        const svc = pick(req);
        const body = await readJson(req);
        const out = svc.soulCorrect({ axis: body.axis, content: body.content, why: body.why });
        send(res, out.ok ? 200 : 400, out);
      })
    },
    {
      path: '/hui-memory/review',
      handler: guard(async (req, res) => {
        const svc = pick(req);
        if (req.method === 'POST') {
          const body = await readJson(req);
          const ids = Array.isArray(body.ids) ? body.ids : String(body.ids || '').split(',').map((x) => x.trim()).filter(Boolean);
          const out = svc.reviewAll(ids, { decision: body.decision || 'accepted', note: body.note || '' });
          return send(res, 200, { ...out, items: svc.pendingReviews(50) });
        }
        const items = svc.pendingReviews(50);
        send(res, 200, { ok: true, count: items.length, items });
      })
    },
    {
      path: '/hui-memory/brain-write',
      handler: guard(async (req, res) => {
        if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'method not allowed' });
        const svc = pick(req);
        const body = await readJson(req);
        const out = svc.brainWrite({ content: body.content, why: body.why });
        send(res, out.ok ? 200 : 400, out);
      })
    },
    {
      path: '/hui-memory/brain-approve',
      handler: guard(async (req, res) => {
        if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'POST only' });
        const svc = pick(req);
        const body = await readJson(req);
        const out = svc.brainApprove({ remember: body.remember !== false });
        send(res, out.ok ? 200 : 400, out);
      })
    },
    {
      path: '/hui-memory/brain-reject',
      handler: guard(async (req, res) => {
        if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'POST only' });
        const svc = pick(req);
        const body = await readJson(req);
        send(res, 200, svc.brainReject({ why: body.why }));
      })
    },
    {
      path: '/hui-memory/loops',
      handler: guard((req, res) => {
        const svc = pick(req);
        const q = urlOf(req).searchParams;
        send(res, 200, { ok: true, ...svc.loopList({ status: q.get('status') || 'open', limit: Number(q.get('limit') || 50) }) });
      })
    },
    {
      path: '/hui-memory/loop-add',
      handler: guard(async (req, res) => {
        if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'POST only' });
        const svc = pick(req);
        const body = await readJson(req);
        const out = svc.loopAdd({ claim: body.claim, detail: body.detail, source: body.source || 'human' });
        send(res, out.ok ? 200 : 400, out);
      })
    },
    {
      path: '/hui-memory/loop-close',
      handler: guard(async (req, res) => {
        if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'POST only' });
        const svc = pick(req);
        const body = await readJson(req);
        const out = svc.loopClose(String(body.id || ''), { by: body.by || 'human' });
        send(res, out.ok ? 200 : 400, out);
      })
    },
    {
      path: '/hui-memory/doc-from-message',
      handler: guard(async (req, res) => {
        if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'POST only' });
        const body = await readJson(req);
        // 没显式给 space 时，跟着「注入空间」走 —— 否则 assistant 回话会默默落到 default 空间
        let svc = pick(req, body);
        if (!body.space) {
          try {
            const target = (body.settings && body.settings.injectSpace) || service.settings().injectSpace || 'default';
            if (target && target !== 'default' && resolveSpace) svc = resolveSpace(target) || svc;
          } catch {
            /* 保持默认 */
          }
        }
        const out = await svc.docFromMessage({ sessionId: body.sessionId, messageId: body.messageId });
        send(res, out.ok ? 200 : 400, out);
      })
    },
    {
      path: '/hui-memory/receipts',
      handler: guard((req, res) => {
        const svc = pick(req);
        const limit = Number(urlOf(req).searchParams.get('limit') || 100);
        send(res, 200, { ok: true, receipts: svc.store.receipts(limit) });
      })
    },
    {
      path: '/hui-memory/batches',
      handler: guard((req, res) => {
        const svc = pick(req);
        const sp = urlOf(req).searchParams;
        const out = svc.replayBatches({
          limit: Number(sp.get('limit') || 30),
          kind: sp.get('kind') || null
        });
        send(res, 200, { ok: true, items: out.items, total: out.total, note: out.note });
      })
    },
    {
      path: '/hui-memory/archived',
      handler: guard((req, res) => {
        const svc = pick(req);
        const sp = urlOf(req).searchParams;
        const out = svc.archived({
          batch: sp.get('batch') ? Number(sp.get('batch')) : null,
          since: sp.get('since') ? Number(sp.get('since')) : null,
          reason: sp.get('reason') || null,
          limit: Number(sp.get('limit') || 50)
        });
        send(res, 200, { ok: true, items: out.items, total: out.total, note: out.note });
      })
    },
    {
      path: '/hui-memory/replay',
      handler: guard(async (req, res) => {
        if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'POST only' });
        const body = await readJson(req);
        const svc = pick(req, body);
        const dryRun = body.dryRun === undefined ? null : !!body.dryRun;
        const report = await svc.replay({ dryRun });
        log(`replay ${report.mode}: ${report.summary.changes} change(s)`);
        send(res, 200, { ok: true, report });
      })
    },
    {
      path: '/hui-memory/unit-update',
      handler: guard(async (req, res) => {
        if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'POST only' });
        const body = await readJson(req);
        const svc = pick(req, body);
        const out = svc.updateUnit(String(body.id || ''), body);
        send(res, out.ok ? 200 : 400, out);
      })
    },
    {
      path: '/hui-memory/observe',
      handler: guard(async (req, res) => {
        if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'POST only' });
        const body = await readJson(req);
        const svc = pick(req, body);
        send(res, 200, svc.observe(String(body.id || ''), body.kind || 'recall', body.session || null));
      })
    },
    {
      path: '/hui-memory/attention',
      handler: guard((req, res) => {
        const svc = pick(req);
        const limit = Number(urlOf(req).searchParams.get('limit') || 12);
        send(res, 200, { ok: true, attention: svc.attention(limit) });
      })
    },
    {
      path: '/hui-memory/embed',
      handler: guard(async (req, res) => {
        if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'POST only' });
        const body = await readJson(req);
        const svc = pick(req, body);
        const out = await svc.fillVectors({ force: !!body.force });
        send(res, out.ok ? 200 : 500, out);
      })
    },
    {
      path: '/hui-memory/dream',
      handler: guard(async (req, res) => {
        const body = req.method === 'POST' ? await readJson(req) : {};
        const svc = pick(req, body);
        const out = await svc.dream({ apply: !!body.apply });
        send(res, 200, { ok: true, ...out });
      })
    },
    // —— 空间 ——
    {
      path: '/hui-memory/spaces',
      handler: guard((req, res) => {
        send(res, 200, { ok: true, spaces: service.spaces() });
      })
    },
    {
      path: '/hui-memory/sessions',
      handler: guard(async (req, res) => {
        if (req.method !== 'GET') return send(res, 405, { ok: false, error: 'GET only' });
        const q = qsOf(req.url);
        const out = service.sessionsList({ pick: q.pick || 'all',
          cwd: q.cwd || undefined,
          limit: Number(q.limit) || 40
        });
        send(res, 200, out);
      })
    },
    {
      path: '/hui-memory/space-import',
      handler: guard(async (req, res) => {
        if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'POST only' });
        const body = await readJson(req);
        if (!Array.isArray(body.ids) || !body.ids.length) return send(res, 400, { ok: false, error: 'ids required' });
        const out = service.importSessions({
          cwd: body.cwd || undefined,
          ids: body.ids.map(String).slice(0, 8),
          scope: body.scope === 'session' ? 'session' : 'shared',
          sessionId: body.sessionId || null,
          maxChars: Math.min(400000, Number(body.maxChars) || 200000),
          userOnly: body.userOnly !== false,
          confirm: body.confirm === true
        });
        send(res, out.ok ? 200 : 400, out);
      })
    },
    {
      path: '/hui-memory/space-create',
      handler: guard(async (req, res) => {
        if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'POST only' });
        const body = await readJson(req);
        const out = service.createSpace(body);
        send(res, out.ok ? 200 : 400, out);
      })
    },
    {
      path: '/hui-memory/space-update',
      handler: guard(async (req, res) => {
        if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'POST only' });
        const body = await readJson(req);
        const out = service.updateSpace(String(body.id || ''), body);
        send(res, out.ok ? 200 : 400, out);
      })
    },
    {
      path: '/hui-memory/space-delete',
      handler: guard(async (req, res) => {
        if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'POST only' });
        const body = await readJson(req);
        const out = service.deleteSpace(String(body.id || ''));
        send(res, out.ok ? 200 : 400, out);
      })
    },
    // —— Provider ——
    {
      path: '/hui-memory/providers',
      handler: guard((req, res) => {
        send(res, 200, { ok: true, providers: service.providers() });
      })
    },
    {
      path: '/hui-memory/provider-save',
      handler: guard(async (req, res) => {
        if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'POST only' });
        const body = await readJson(req);
        send(res, 200, service.saveProvider(body));
      })
    },
    {
      path: '/hui-memory/provider-delete',
      handler: guard(async (req, res) => {
        if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'POST only' });
        const body = await readJson(req);
        const out = service.deleteProvider(String(body.id || ''));
        send(res, out.ok ? 200 : 400, out);
      })
    },
    {
      path: '/hui-memory/settings',
      handler: guard(async (req, res) => {
        const svc = pick(req);
        if (req.method === 'POST') {
          const body = await readJson(req);
          return send(res, 200, { ok: true, settings: svc.setSettings(body || {}) });
        }
        send(res, 200, { ok: true, settings: svc.settings() });
      })
    },
    {
      path: '/hui-memory/self-check',
      handler: guard(async (req, res) => {
        const svc = pick(req);
        const out = svc.selfCheck();
        send(res, 200, { ok: true, ...out });
      })
    },
    {
      path: '/hui-memory/reflect-now',
      handler: guard(async (req, res) => {
        if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'POST only' });
        const svc = pick(req);
        const body = await readJson(req);
        const out = await svc.reflect({ dryRun: body.apply !== true });
        send(res, 200, out);
      })
    },
    {
      path: '/hui-memory/provider-test',
      handler: guard(async (req, res) => {
        const body = req.method === 'POST' ? await readJson(req) : {};
        const out = await service.testProvider(body.id ? String(body.id) : null);
        send(res, 200, out);
      })
    },
    {
      path: '/hui-memory/adopt',
      handler: guard(async (req, res) => {
        if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'POST only' });
        const body = await readJson(req);
        const svc = pick(req, body);
        const out = svc.adopt(Array.isArray(body.items) ? body.items : [], { source: body.source || 'mnemon' });
        send(res, 200, out);
      })
    },
    {
      /* 客户端插件把自身错误回传到这里：GUI 里看不到 console 时唯一的证据 */
      path: '/hui-memory/client-log',
      handler: guard(async (req, res) => {
        if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'POST only' });
        const body = await readJson(req);
        const where = String(body.where || 'unknown').slice(0, 120);
        const msg = String(body.msg || '').slice(0, 4000);
        const line = `[client] ${where}: ${msg.replace(/\s+/g, ' ').slice(0, 600)}`;
        try {
          logger?.warn?.(`hui-memory ${line}`);
        } catch {
          /* 忽略 */
        }
        try {
          onClientLog?.(line);
        } catch {
          /* 忽略 */
        }
        send(res, 200, { ok: true });
      })
    }
  ];

  return routes.map((r) => ({ kind: 'exact', path: r.path, handler: r.handler }));
}

export default { makeRoutes };
