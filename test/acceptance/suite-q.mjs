/* 验收套件 Q：召回与注入闸门 B10 批（O28 人格分歧 / 记忆冲突 合并成一块视图） */
import fs from 'node:fs';
import { mkSvc, rec, ROOT } from './_lib.mjs';
import { makeRoutes } from '../../lib/routes.js';

const Q = 'Q';

/* 造一条带向量的记忆（测试库向量维度固定 8） */
function addVec(svc, claim, body, vec) {
  const id = 'u_b10_' + Math.random().toString(36).slice(2, 10);
  svc.store.insertUnit({
    id,
    space_id: 'default',
    claim,
    body,
    body_sha: 'sha_b10_' + id,
    strength: 0.9,
    emotion: 0,
    status: 'live'
  });
  svc.store.setVector(id, vec);
  return id;
}
const VEC_A = [1, 0, 0, 0, 0, 0, 0, 0];
const VEC_B = [0.99, 0.1, 0, 0, 0, 0, 0, 0];

/* 探针用词：库可能自带相近句子 → 用独有实体，避免和真库条目配对 */
const CLAIM_A = '我不改 b10probe 下的运行时配置';
const CLAIM_B = '我改了 b10probe 下的运行时配置';

/* 不看顺序地找一对（conflicts 表按 id 排序，a/b 谁在前是随机的） */
function findPair(items, x, y) {
  for (const it of items || []) {
    const s1 = String(it.a_claim || it.a || '');
    const s2 = String(it.b_claim || it.b || '');
    if ((s1 === x && s2 === y) || (s1 === y && s2 === x)) return it;
  }
  return null;
}

/* 造一个真冲突：两条同实体、值互斥的记忆 → 写进 conflicts 表 */
function seedMemoryConflict(svc) {
  const ia = addVec(svc, CLAIM_A, CLAIM_A, VEC_A);
  const ib = addVec(svc, CLAIM_B, CLAIM_B, VEC_B);
  svc.markConflicts({ apply: true, maxWrites: 50 });
  return { ia, ib };
}

/* 造一个人格分歧：自述新旧两版打架（等价于 G10 persistSoulConflict 写的 meta） */
function seedSoulConflict(svc, oldLine, newLine) {
  const payload = [
    {
      axis: 2,
      axisName: '规范承诺',
      hard: true,
      oldLine,
      newLine,
      types: ['negation']
    }
  ];
  const json = JSON.stringify(payload);
  svc.base.metaSet(svc.soulConflictKey(), json);
  svc.base.metaSet('soul_conflict', json);
}

/* ── V-B10-1 一次调用返回两段（人格分歧 / 记忆冲突） ── */
{
  const svc = mkSvc();
  const cv = svc.conflictView({ limit: 50 });
  const ok =
    !!cv &&
    Array.isArray(cv.sections) &&
    cv.sections.length === 2 &&
    cv.sections[0] === 'persona' &&
    cv.sections[1] === 'memory' &&
    !!cv.persona &&
    Array.isArray(cv.persona.items) &&
    !!cv.memory &&
    Array.isArray(cv.memory.items) &&
    cv.criteria &&
    cv.criteria.judge === 'judgePair';
  rec(Q, 'V-B10-1', '冲突视图一次返回两段', ok, JSON.stringify({ sections: cv.sections, counts: cv.counts, criteria: cv.criteria }));
}

/* ── V-B10-2 记忆段 = conflicts 表里的未决对（与 conflictPairs 对齐） ── */
{
  const svc = mkSvc();
  seedMemoryConflict(svc);
  const cv = svc.conflictView({ limit: 50 });
  const pairs = svc.conflictPairs({ limit: 50 });
  const mine = findPair(cv.memory.items, CLAIM_A, CLAIM_B);
  const ok = !!mine && mine.verdict === 'conflict' && (cv.memory.items || []).length === pairs.length;
  rec(Q, 'V-B10-2', '记忆段与 conflictPairs 对齐', ok, JSON.stringify({ pairs: pairs.length, view: (cv.memory.items || []).length, mine: mine || null }));
}

/* ── V-B10-3 人格段来自 meta.soul_conflict（自述新旧两版） ── */
{
  const svc = mkSvc();
  seedSoulConflict(svc, CLAIM_A, CLAIM_B);
  const cv = svc.conflictView({ limit: 50 });
  const mine = (cv.persona.items || []).find((x) => x.kind === 'soul_version');
  const ok = !!mine && mine.verdict === 'conflict' && mine.axis === 2 && mine.a === CLAIM_A && mine.b === CLAIM_B;
  rec(Q, 'V-B10-3', '人格段含自述新旧两版分歧', ok, JSON.stringify({ mine: mine || null, n: (cv.persona.items || []).length }));
}

/* ── V-B10-4 同一对文本：两段结论一致（共用判据，无第二套结论） ── */
{
  const svc = mkSvc();
  seedMemoryConflict(svc);
  seedSoulConflict(svc, CLAIM_A, CLAIM_B);
  const cv = svc.conflictView({ limit: 50 });
  const p = (cv.persona.items || []).find((x) => x.kind === 'soul_version');
  const m = findPair(cv.memory.items, CLAIM_A, CLAIM_B);
  const same = !!p && !!m && p.verdict === m.verdict;
  const noMismatch = (cv.mismatches || []).length === 0;
  rec(Q, 'V-B10-4', '同一对文本两段结论一致', same && noMismatch, JSON.stringify({ persona: p && p.verdict, memory: m && m.verdict, mismatches: cv.mismatches || [] }));
}

/* ── V-B10-5 自检断言 conflict-view-merged 为绿 ── */
{
  const svc = mkSvc();
  seedMemoryConflict(svc);
  seedSoulConflict(svc, CLAIM_A, CLAIM_B);
  const sc = svc.selfCheck();
  const c = (sc.checks || []).find((x) => x.id === 'conflict-view-merged');
  rec(Q, 'V-B10-5', '自检 conflict-view-merged 为绿', !!c && c.ok === true, JSON.stringify({ ok: sc.ok, check: c || null }));
}

/* ── V-B10-6 HTTP 端点一次返回两段（走真实路由） ── */
{
  const svc = mkSvc();
  seedMemoryConflict(svc);
  seedSoulConflict(svc, CLAIM_A, CLAIM_B);
  const routes = makeRoutes({ service: svc });
  const route = routes.find((r) => r.path === '/hui-memory/conflicts');
  const res = {
    statusCode: 0,
    body: null,
    setHeader() {},
    end(body) {
      this.body = body ? JSON.parse(body) : null;
    }
  };
  const req = { method: 'GET', url: '/hui-memory/conflicts?limit=50', headers: {host:'127.0.0.1'}, socket: { remoteAddress: '127.0.0.1' } };
  if (route) route.handler(req, res);
  await new Promise((r) => setTimeout(r, 80));
  const b = res.body || {};
  const ok =
    res.statusCode === 200 &&
    !!b.persona &&
    Array.isArray(b.persona.items) &&
    !!b.memory &&
    Array.isArray(b.memory.items) &&
    Array.isArray(b.conflicts) &&
    b.criteria &&
    b.criteria.shared === true;
  rec(Q, 'V-B10-6', '/hui-memory/conflicts 一次返回两段', ok, JSON.stringify({ status: res.statusCode, counts: b.counts, hasLegacy: Array.isArray(b.conflicts), criteria: b.criteria }));
}

/* ── V-B10-7 客户端 bundle 里冲突视图已是两块（人格分歧 + 记忆冲突） ── */
{
  const js = fs.readFileSync(ROOT + '/lib/client.js', 'utf8');
  const ok = js.includes('人格分歧') && js.includes('记忆冲突') && js.includes('reloadConflicts');
  rec(Q, 'V-B10-7', '客户端 bundle 含合并视图两段', ok, JSON.stringify({ persona: js.includes('人格分歧'), memory: js.includes('记忆冲突'), loader: js.includes('reloadConflicts') }));
}
