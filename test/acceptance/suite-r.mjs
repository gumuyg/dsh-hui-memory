/* 验收套件 R：召回与注入闸门 B11 批
   O16 冷却上限 / O17 删 recallMulti / O18 Soul 只补差异 / O19 召回 debug 面板
   对应规格 V20 / V21 / V22 / V24（§5.2）。 */
import { mkSvc, rec, AXIS_SOUL } from './_lib.mjs';
import { makeRoutes } from '../../lib/routes.js';
import { cooldownSkip } from '../../lib/index.js';
import { DEFAULTS } from '../../lib/config.js';

const R = 'R';

/* O19 八项丢弃原因枚举（规格 §3.14 固定串） */
const DROP_REASONS = [
  'cos_below_floor',
  'no_lexical_support',
  'weak_seed',
  'dedup_cos',
  'budget_exceeded',
  'cooldown',
  'fixed_excluded',
  'layer_quota'
];

/* ── V-B11-1（V20）首轮整块 Soul；之后只补差异，差异为空无 Soul 块且总字节更省 ── */
{
  const svc = mkSvc();
  svc.saveSoul(AXIS_SOUL, { by: 'user' });
  const first = await svc.injection({ firstTurn: true, query: '' });
  const soulBlock = (first.blocks || []).find((b) => b.kind === 'soul');
  const baseline = soulBlock && soulBlock.snapshot;
  const q = '回放事务里权重是怎么改的';
  /* 第 2 轮与第 3 轮同参同 baseline：Soul 没变 → 两轮都无 Soul 块，命中块一致 */
  const turn2 = await svc.injection({ firstTurn: false, query: q, soulBaseline: baseline });
  const turn3 = await svc.injection({ firstTurn: false, query: q, soulBaseline: baseline });
  const turn1Bytes = Buffer.byteLength(first.text || '', 'utf8') + Buffer.byteLength(turn2.text || '', 'utf8');
  const turn3Bytes = Buffer.byteLength(turn3.text || '', 'utf8');
  const noSoul2 = !(turn2.blocks || []).some((b) => b.kind === 'soul');
  const noSoul3 = !(turn3.blocks || []).some((b) => b.kind === 'soul');
  /* 变化路径：改轴 3 → 差异块只含该轴，且比整块小 */
  const changed = AXIS_SOUL.replace('说话简短，不绕弯子。', '说话简短，不绕弯子；先结论后依据。');
  svc.saveSoul(changed, { by: 'user' });
  const diffOut = await svc.injection({ firstTurn: false, query: q, soulBaseline: baseline });
  const diffBlock = (diffOut.blocks || []).find((b) => b.kind === 'soul');
  const diffOk =
    !!diffBlock &&
    diffBlock.diff === true &&
    diffBlock.text.includes('轴 3') &&
    diffBlock.text.includes('先结论后依据') &&
    !diffBlock.text.includes('我叫洄') &&
    diffBlock.bytes < soulBlock.bytes;
  const ok = !!soulBlock && !!baseline && noSoul2 && noSoul3 && turn3Bytes < turn1Bytes && diffOk;
  rec(R, 'V-B11-1', 'V20 首轮整块/之后只补差异', ok, JSON.stringify({
    turn1Bytes,
    turn3Bytes,
    noSoul2,
    noSoul3,
    diff: diffBlock ? { bytes: diffBlock.bytes, full: soulBlock.bytes } : null
  }));
}

/* ── V-B11-2（V21）同一 claim 连续 15 轮：第 13 轮起重新允许（冷却上限 12） ── */
{
  const claims = new Map();
  let reAllowed = null;
  const skipped = [];
  for (let turn = 1; turn <= 15; turn += 1) {
    const skip = cooldownSkip(claims, turn, 12);
    const allowed = !skip.has('claim X');
    if (turn === 1) {
      claims.set('claim X', turn); /* rememberShown 在本轮末尾记账 */
    } else if (allowed) {
      if (reAllowed === null) reAllowed = turn;
    } else {
      skipped.push(turn);
    }
  }
  /* 旧口径（claimCooldownTurns=3）对照：第 4 轮起重新允许 */
  const claims3 = new Map([['c', 1]]);
  let re3 = null;
  for (let turn = 2; turn <= 6; turn += 1) {
    if (!cooldownSkip(claims3, turn, 3).has('c')) { re3 = turn; break; }
  }
  /* 默认值：DEFAULTS 与函数缺省都是 12 */
  const dftOk =
    DEFAULTS.inject.claimCooldownMaxTurns === 12 &&
    !cooldownSkip(new Map([['c', 1]]), 13).has('c') &&
    cooldownSkip(new Map([['c', 1]]), 12).has('c');
  const ok = reAllowed === 13 && skipped.length === 11 && skipped[0] === 2 && skipped[10] === 12 && re3 === 4 && dftOk;
  rec(R, 'V-B11-2', 'V21 冷却上限12 第13轮起重新允许', ok, JSON.stringify({ reAllowed, skipped, re3, dftOk }));
}

/* ── V-B11-3（V22）召回 debug 面板：dropped 带枚举 reason；thresholdsUsed/budgets 与 cfg 一致 ── */
{
  const svc = mkSvc();
  /* 全零向量桩：语义通道全体 cos=0 → 全部落到 floor 闸以下，droppedList 必非空 */
  const dim = Number(svc.store.metaGet('embedding_dim', 1024)) || 1024;
  svc.store.insertUnit({ id: 'r-drop', claim: '远足路线', body: '周末远足路线', body_sha: 'r-drop' });
  svc.store.setVector('r-drop', new Array(dim).fill(1));
  const stub = { embed: async () => new Array(dim).fill(0) };
  const panel = await svc.recallDebug('回放事务权重', { embedder: stub });
  const reasonsOk = panel.dropped.every((x) => DROP_REASONS.includes(x.reason));
  const th = svc.cfg.thresholds;
  const thOk =
    panel.thresholdsUsed.recallMinCos === th.recallMinCos &&
    panel.thresholdsUsed.injectFloor === th.injectFloor &&
    panel.thresholdsUsed.conflictMinCos === th.conflictMinCos;
  const budgetsOk =
    panel.budgets.soul === svc.engineCfg.soulBudgetBytes &&
    panel.budgets.hit === svc.engineCfg.inject.blockMaxBytes &&
    panel.budgets.doc === svc.engineCfg.inject.docBlockBytes;
  const shapeOk = ['query', 'channels', 'dropped', 'thresholdsUsed', 'budgets'].every((k) => k in panel);
  const recOk = reasonsOk && thOk && budgetsOk && shapeOk && panel.dropped.length > 0;
  rec(R, 'V-B11-3a', 'V22 面板 dropped/thresholds/budgets', recOk, JSON.stringify({
    dropped: panel.dropped.length,
    reasons: [...new Set(panel.dropped.map((x) => x.reason))],
    th: panel.thresholdsUsed,
    budgets: panel.budgets
  }));

  /* 端点：真实路由 + guard（回环放行）；embedding 端点指到死端口，避免真等 ollama */
  const svc2 = mkSvc({ embedding: { ...DEFAULTS.embedding, endpoint: 'http://127.0.0.1:9' } });
  const routes = makeRoutes({ service: svc2 });
  const route = routes.find((r) => r.path === '/hui-memory/recall-debug');
  const res = { statusCode: 0, body: null, setHeader() {}, end(body) { this.body = body ? JSON.parse(body) : null; } };
  const req = { method: 'GET', url: '/hui-memory/recall-debug?q=' + encodeURIComponent('回放事务权重'), headers: {host:'127.0.0.1'}, socket: { remoteAddress: '127.0.0.1' } };
  if (route) route.handler(req, res);
  for (let i = 0; i < 100 && res.statusCode === 0; i += 1) await new Promise((r2) => setTimeout(r2, 100));
  const b = res.body || {};
  const routeOk =
    res.statusCode === 200 &&
    b.ok === true &&
    Array.isArray(b.dropped) &&
    b.dropped.every((x) => DROP_REASONS.includes(x.reason)) &&
    !!b.thresholdsUsed &&
    b.thresholdsUsed.recallMinCos === svc2.cfg.thresholds.recallMinCos &&
    !!b.budgets &&
    b.budgets.hit === svc2.engineCfg.inject.blockMaxBytes;
  rec(R, 'V-B11-3b', 'V22 /hui-memory/recall-debug 端点', routeOk, JSON.stringify({
    status: res.statusCode,
    dropped: (b.dropped || []).length,
    th: b.thresholdsUsed || null,
    err: b.error || null
  }));
}

/* ── V-B11-4（V24）open() 出参与 v0.2.1 逐字段一致；recallMulti 已删 ── */
{
  const svc = mkSvc();
  svc.store.insertUnit({ id: 'r-open', claim: '短号打开', body: '按短号打开原文', body_sha: 'r-open' });
  const units = svc.store.listUnits({ limit: 1 });
  const id = units.length ? units[0].id : null;
  const code = id ? svc.codesFor([{ id, kind: 'unit' }]).get('unit:' + id) || '' : '';
  const okRes = code ? svc.open({ refs: [code] }) : null;
  const badRes = svc.open({ refs: ['ZZZZZZ'] });
  const topKeys = ['ok', 'items', 'text', 'bytes', 'refs'];
  const okItemKeys = ['ref', 'code', 'kind', 'ok', 'text', 'truncated', 'meta'];
  const badItemKeys = ['ref', 'ok', 'reason'];
  const okOk =
    !!okRes &&
    okRes.ok === true &&
    topKeys.every((k) => k in okRes) &&
    okRes.items.length === 1 &&
    okItemKeys.every((k) => k in okRes.items[0]) &&
    okRes.items[0].ok === true;
  const badOk =
    badRes.ok === true &&
    topKeys.every((k) => k in badRes) &&
    badRes.items.length === 1 &&
    badItemKeys.every((k) => k in badRes.items[0]) &&
    badRes.items[0].ok === false &&
    typeof badRes.items[0].reason === 'string';
  const gone = svc.recallMulti === undefined;
  rec(R, 'V-B11-4', 'V24 open() 出参不变 + recallMulti 已删', okOk && badOk && gone, JSON.stringify({
    okOk,
    badOk,
    gone,
    okItem: okRes && okRes.items[0] ? Object.keys(okRes.items[0]) : null,
    badItem: badRes.items[0] ? Object.keys(badRes.items[0]) : null
  }));
}
