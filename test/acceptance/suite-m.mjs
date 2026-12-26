/* 验收套件 M：召回与注入闸门 B6 批（O12/O25/O26 三池预算与池间去重） */
import { mkSvc, rec, AXIS_SOUL } from './_lib.mjs';
import * as engine from '../../lib/engine.js';
import { DEFAULTS } from '../../lib/config.js';

const TERM = 'dsh-hui-memory';
const injectCfg = (over) => ({ ...DEFAULTS.inject, ...(over || {}) });
function seedPools(svc) {
  svc.saveSoul(AXIS_SOUL);
  svc.store.insertUnit({id:'pool-m',claim:'dsh-hui-memory 预算测试',body:'dsh-hui-memory 预算测试正文',body_sha:'pool-m-sha',status:'live',strength:.9,emotion:1});
  svc.store.setVector('pool-m',[1,0]);
  Object.defineProperty(svc,'embedder',{value:{embed:async()=>[1,0]}});
}


/* V-B6-1 三池额度各归各：出参给出 budgets，块上标 pool，三池字节各算各的 */
{
  const svc = mkSvc();
  seedPools(svc);
  const inj = await svc.injection({ firstTurn: true, query: TERM, queries: [TERM] });
  const b = inj.budgets || {};
  const pb = inj.poolBytes || {};
  const soulBlock = (inj.blocks || []).find((x) => x.kind === 'soul');
  const hitBlock = (inj.blocks || []).find((x) => x.kind === 'hits');
  const soulBudget = Number(svc.engineCfg.soulBudgetBytes ?? 3072);
  const okBudget = b.soul === soulBudget && b.hit === 2560 && b.doc === 1200;
  const okTags = soulBlock?.pool === 'soul' && hitBlock?.pool === 'hit';
  const okBytes = Number(pb.soul || 0) <= soulBudget && Number(pb.hit || 0) <= 2560 && Number(pb.doc || 0) <= 1200;
  rec('M', 'V-B6-1', '三池额度各归各（常驻/命中 2560 / 资料 1200，块上标 pool）',
    okBudget && okTags && okBytes,
    JSON.stringify({ budgets: b, soulBudget, poolBytes: pb, soulPool: soulBlock?.pool, hitPool: hitBlock?.pool }));
}

/* V-B6-2 资料块：≤2 段、每段 ≤320 字、总量 ≤1200B（R21 资料块预算门） */
{
  const svc = mkSvc();
  const mk = (i, cos) => ({ title: '预算测试资料', ord: i, cos, text: '第' + i + '段' + '甲'.repeat(500) });
  const inj = await engine.buildInjection(svc.store, svc.engineCfg, {
    query: '',
    docPassages: [mk(0, 0.9), mk(1, 0.85), mk(2, 0.8)]
  });
  const docBlock = ((inj && inj.blocks) || []).find((x) => x.kind === 'docs');
  const text = String(docBlock?.text || '');
  const segs = text.split('\n').filter((l) => l.includes('［'));
  const segLens = segs.map((l) => l.slice(l.indexOf('］') + 1).trim().length);
  const ok = Boolean(docBlock) && segs.length <= 2 && segLens.every((n) => n <= 321) && Number(docBlock.bytes) <= 1200;
  rec('M', 'V-B6-2', '资料块 ≤2 段、每段 ≤320 字、总量 ≤1200B',
    ok, JSON.stringify({ segs: segs.length, segLens, bytes: docBlock?.bytes ?? null }));
}

/* V-B6-3 资料池可关：inject.docBlockBytes = 0 → 不出资料块 */
{
  const svc = mkSvc({ inject: injectCfg({ docBlockBytes: 0 }) });
  const inj = await engine.buildInjection(svc.store, svc.engineCfg, {
    query: '',
    docPassages: [{ title: 't', ord: 0, cos: 0.95, text: '一段很长的资料原文'.repeat(50) }]
  });
  const docBlock = ((inj && inj.blocks) || []).find((x) => x.kind === 'docs');
  rec('M', 'V-B6-3', 'docBlockBytes=0 时关掉资料块', !docBlock,
    JSON.stringify({ docBlock: docBlock ? docBlock.bytes : null }));
}

/* V-B6-4 人格块只计常驻池，命中块只计命中池（R20 池归属门） */
{
  const svc = mkSvc();
  seedPools(svc);
  const inj = await svc.injection({ firstTurn: true, query: TERM, queries: [TERM] });
  const pb = inj.poolBytes || {};
  const soulBlock = (inj.blocks || []).find((x) => x.kind === 'soul');
  const hitBlock = (inj.blocks || []).find((x) => x.kind === 'hits');
  const soulBudget = Number(svc.engineCfg.soulBudgetBytes ?? 3072);
  const ok = Number(pb.soul || 0) > 0 && Number(pb.hit || 0) > 0
    && Number(pb.soul || 0) === Number(soulBlock?.bytes || 0)
    && Number(pb.hit || 0) === Number(hitBlock?.bytes || 0)
    && Number(soulBlock?.bytes || 0) <= soulBudget && Number(hitBlock?.bytes || 0) <= 2560;
  rec('M', 'V-B6-4', '人格块只计常驻池、命中块只计命中池',
    ok, JSON.stringify({ poolBytes: pb, soulBytes: soulBlock?.bytes ?? null, hitBytes: hitBlock?.bytes ?? null, soulBudget }));
}

/* V-B6-5 池间去重：同一段原文已在命中池给过，资料池不再给（R13） */
{
  const svc = mkSvc();
  const TOKEN = 'probe_token_b6';
  const claim = '这段话不该在资料池里重复出现';
  const id = 'u_b6_' + Math.random().toString(36).slice(2, 10);
  svc.store.insertUnit({
    id,
    space_id: 'default',
    claim,
    body: '这条记忆正文提到 ' + TOKEN + ' 这个词，用来验证池间去重。',
    body_sha: 'sha_b6_' + id,
    strength: 0.6,
    emotion: 0,
    status: 'live'
  });
  const inj = await engine.buildInjection(svc.store, svc.engineCfg, {
    query: TOKEN,
    queries: [TOKEN],
    docPassages: [{ title: '重复资料', ord: 0, cos: 0.95, text: claim + '，并且后面还有更多内容。' }]
  });
  const hitBlock = ((inj && inj.blocks) || []).find((x) => x.kind === 'hits');
  const docBlock = ((inj && inj.blocks) || []).find((x) => x.kind === 'docs');
  const docText = String(docBlock?.text || '');
  const leaked = docText.includes(claim);
  const inHitPool = String(hitBlock?.text || '').includes(claim);
  rec('M', 'V-B6-5', '命中池已给过的原文，资料池不再重复给',
    inHitPool && !leaked,
    JSON.stringify({ inHitPool, leaked, docText: docText.slice(0, 120) }));
}
/* V-B6-6 命中池超预算时截断自己，不借资料池字节（R12 三池预算门） */
{
  const svc = mkSvc({ inject: injectCfg({ blockMaxBytes: 400, docBlockBytes: 1200 }) });
  const inj = await engine.buildInjection(svc.store, svc.engineCfg, {
    query: TERM,
    queries: [TERM],
    docPassages: [{ title: '长资料', ord: 0, cos: 0.95, text: '乙'.repeat(900) }]
  });
  const hitBlock = ((inj && inj.blocks) || []).find((x) => x.kind === 'hits');
  const docBlock = ((inj && inj.blocks) || []).find((x) => x.kind === 'docs');
  const ok = Number(hitBlock?.bytes || 0) <= 400 && Number(docBlock?.bytes || 0) <= 1200;
  rec('M', 'V-B6-6', '命中池截断自己，不借资料池字节',
    ok, JSON.stringify({ hitBytes: hitBlock?.bytes ?? null, docBytes: docBlock?.bytes ?? null }));
}

/* V-B6-7 三池账目随出参一起给出，便于验收直接核对（R12） */
{
  const svc = mkSvc();
  seedPools(svc);
  const inj = await svc.injection({ firstTurn: true, query: TERM, queries: [TERM] });
  const b = inj.budgets || {};
  const pb = inj.poolBytes || {};
  const keys = ['soul', 'hit', 'doc'];
  const ok = keys.every((k) => Number.isFinite(Number(b[k])) && Number.isFinite(Number(pb[k])));
  rec('M', 'V-B6-7', '出参带 budgets 与 poolBytes 三池账目',
    ok, JSON.stringify({ budgets: b, poolBytes: pb }));
}
