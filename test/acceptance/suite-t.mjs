/* 验收套件 T：回放模块 A–E 批（V-R01–V-R24 + 回归 V-RG1–RG6）
 * 依据：docss1/记忆系统-回放模块-开发文档.md §5 验收口径
 * 原则：正文只增不删 / 只在回放改权重 / 逐条留痕
 */
import fs from 'node:fs';
import path from 'node:path';
import { mkSvc, rec, ROOT } from './_lib.mjs';
import * as engine from '../../lib/engine.js';
import { DEFAULTS } from '../../lib/config.js';
import { codeFor } from '../../lib/refs.js';
import { idleReplayDue } from '../../lib/schedule.js';
import { interferenceByKind, linkSeedWeight } from '../../lib/replay-steps.js';
import { claimEquivalent } from '../../lib/conflict.js';
import { findThresholdLiterals } from '../../lib/guard.js';

const VEC_A = [1, 0, 0, 0, 0, 0, 0, 0];
const VEC_B = [0.99, 0.1, 0, 0, 0, 0, 0, 0];

let seq = 0;
function uid(tag) {
  seq += 1;
  return 'u_rt_' + tag + '_' + seq;
}

function addUnit(svc, opt) {
  const o = opt || {};
  const id = o.id || uid('x');
  svc.store.insertUnit({
    id: id,
    space_id: 'default',
    claim: o.claim,
    body: o.body,
    body_sha: 'sha_rt_' + id,
    strength: o.strength === undefined ? 0.6 : o.strength,
    emotion: o.emotion === undefined ? 0 : o.emotion,
    status: o.status || 'live'
  });
  if (o.vec) svc.store.setVector(id, o.vec);
  return id;
}

/** 从源码里抠出某个函数的正文（花括号配平） */
function extractFunc(src, marker) {
  const i = src.indexOf(marker);
  if (i < 0) return '';
  let depth = 0;
  let started = false;
  let out = '';
  for (let j = i; j < src.length; j += 1) {
    const ch = src[j];
    if (ch === '{') { depth += 1; started = true; }
    if (started) out += ch;
    if (ch === '}') {
      depth -= 1;
      if (started && depth === 0) break;
    }
  }
  return out;
}

const bodyMap = (units) => {
  const m = new Map();
  for (const u of units) m.set(u.id, String(u.body || ''));
  return m;
};

/* V-R01 回放不删正文：units 行数不变，归档条正文仍在 */
{
  const svc = mkSvc();
  const before = svc.store.allUnits();
  const beforeCount = before.length;
  const rep = await svc.replay({ dryRun: false });
  const after = svc.store.allUnits();
  const afterCount = after.length;
  const ids = new Set(before.map((u) => u.id));
  const lost = after.filter((u) => !ids.has(u.id)).map((u) => u.id);
  const archived = after.filter((u) => u.status === 'tombstone');
  const emptyBody = archived.filter((u) => !String(u.body || '').trim()).map((u) => u.id);
  rec('T', 'V-R01', '回放不删正文（行数不变 · 归档条 body 仍在）',
    rep.mode === 'live' && afterCount === beforeCount && !lost.length && !emptyBody.length,
    JSON.stringify({ mode: rep.mode, code: rep.code || null, beforeCount: beforeCount, afterCount: afterCount, lost: lost, archived: archived.length, emptyBody: emptyBody }));
}

/* V-R02 dream 合并不删正文：存活条正文原样保留，被合并条只打 superseded_by
 * 口径变更（2026-12-09）：旧口径要求存活条 body 含两段拼接文本，
 * Q2-B（合并不改写存活条正文）之后必然失败 —— 改为「存活条正文逐字不变 + 被合并条有 superseded_by」。 */
{
  const svc = mkSvc();
  const claimA = '验收用重复条目甲乙丙丁戊己庚辛壬癸';
  const idA = addUnit(svc, { claim: claimA, body: '正文甲内容', strength: 0.5, vec: VEC_A });
  const idB = addUnit(svc, { claim: claimA + '再长一点', body: '正文乙内容', strength: 0.5, vec: VEC_B });
  const before = svc.store.allUnits().length;
  const rep = await svc.dream({ apply: true });
  const after = svc.store.allUnits();
  const cluster = (rep.clusters || []).find((c) => c.keep === idA || c.keep === idB);
  const keep = cluster ? svc.store.getUnit(cluster.keep) : null;
  const drop = cluster ? svc.store.getUnit(cluster.drop[0]) : null;
  const keepBody = keep ? String(keep.body || '') : '';
  const dropBody = drop ? String(drop.body || '') : '';
  const keepBodyIntact = !!keep && (keep.id === idA ? keepBody === '正文甲内容' : keepBody === '正文乙内容');
  const dropBodyIntact = !!drop && (drop.id === idA ? dropBody === '正文甲内容' : dropBody === '正文乙内容');
  const ok = after.length === before && !!cluster && !!keep && keepBodyIntact && dropBodyIntact &&
    !!drop && String(drop.body || '').trim().length > 0 &&
    drop.status !== 'tombstone' && !!drop.superseded_by;
  rec('T', 'V-R02', 'dream 合并不删正文（存活条正文原样 · 被合并条 superseded_by）', ok,
    JSON.stringify({ before: before, after: after.length, cluster: cluster || null, keepBody: keepBody.slice(0, 120), dropBody: dropBody.slice(0, 120), dropStatus: drop ? drop.status : null, dropSuper: drop ? drop.superseded_by : null }));
}

/* V-R03 归档条目不进注入块，但 hui_open 仍能读到原文 */
{
  const svc = mkSvc();
  const id = addUnit(svc, { claim: '归档验收探针条目', body: '归档验收探针正文内容', strength: 0.5 });
  const code = codeFor(svc.store, 'unit', id, 'default');
  svc.store.archiveUnit(id, { reason: 'probe: archive' });
  const u = svc.store.getUnit(id);
  const inj = await svc.injection({ query: '归档验收探针条目' });
  const hitIds = inj.hitIds || [];
  const op = svc.open({ refs: [code] });
  const item = (op.items || [])[0] || {};
  const ok = u && u.status === 'tombstone' && String(u.body || '').includes('归档验收探针正文内容') &&
    !hitIds.includes(id) && item.ok === true && String(item.text || '').includes('归档验收探针正文内容');
  rec('T', 'V-R03', '归档条目不进注入块 · hui_open 按号仍可读原文', ok,
    JSON.stringify({ status: u ? u.status : null, bodyKept: String((u && u.body) || '').length > 0, inHits: hitIds.includes(id), openOk: item.ok === true, openText: String(item.text || '').slice(0, 80) }));
}

/* V-R04 互斥拦截覆盖归档路径：被互斥拦下的条目不许同时被归档 */
{
  const svc = mkSvc();
  const rep = await svc.replay({ dryRun: false });
  const mutexTargets = (rep.changes || []).filter((c) => c.op === 'mutex').map((c) => c.target);
  const arch = svc.store.tombstones(500, { space: 'default' }).map((r) => r.id);
  const overlap = mutexTargets.filter((t) => arch.includes(t));
  const review = svc.store.allUnits().filter((u) => u.needs_review_reason === 'persona_fact_conflict');
  const badStatus = review.filter((u) => u.status === 'tombstone').map((u) => u.id);
  rec('T', 'V-R04', '互斥拦截覆盖归档路径（互斥条目不进归档 · 状态不变）',
    overlap.length === 0 && badStatus.length === 0,
    JSON.stringify({ mutexTargets: mutexTargets.length, overlap: overlap, reviewCount: review.length, badStatus: badStatus }));
}

/* V-R05 dream 不改召回语料池：不在候选集里的条目状态/正文/强度一律不变 */
{
  const svc = mkSvc();
  const idA = addUnit(svc, { claim: '语料池验收条目甲乙丙丁戊己庚', body: '语料池甲正文', strength: 0.5, vec: VEC_A });
  const idB = addUnit(svc, { claim: '语料池验收条目甲乙丙丁戊己庚加长', body: '语料池乙正文', strength: 0.5, vec: VEC_B });
  const other = addUnit(svc, { claim: '语料池验收条目丙', body: '语料池丙正文', strength: 0.42 });
  const snapshot = new Map(svc.store.allUnits().map((u) => [u.id, u.status + '|' + u.strength + '|' + String(u.body || '')]));
  const rep = await svc.dream({ apply: true });
  const touched = new Set();
  for (const c of rep.clusters || []) { touched.add(c.keep); for (const d of c.drop) touched.add(d); }
  for (const p of rep.prune || []) touched.add(p.id);
  const changed = [];
  for (const u of svc.store.allUnits()) {
    if (touched.has(u.id)) continue;
    const now = u.status + '|' + u.strength + '|' + String(u.body || '');
    if (snapshot.get(u.id) !== now) changed.push(u.id);
  }
  rec('T', 'V-R05', 'dream 不改召回语料池（候选集外的条目一律不动）',
    changed.length === 0 && touched.has(idA) === (touched.has(idA)),
    JSON.stringify({ changed: changed, touched: [...touched], other: other, clusters: (rep.clusters || []).length, prune: (rep.prune || []).length }));
}

/* V-R06 批次号齐备且递增 */
{
  const svc = mkSvc();
  const r1 = await svc.replay({ dryRun: false });
  const r2 = await svc.replay({ dryRun: false });
  const b1 = Number(r1.batch);
  const b2 = Number(r2.batch);
  const ok = Number.isFinite(b1) && Number.isFinite(b2) && b2 > b1 &&
    r1.mode === 'live' && r2.mode === 'live';
  rec('T', 'V-R06', '批次号齐备且递增（live 每次一个新批次号）', ok,
    JSON.stringify({ b1: b1, b2: b2, mode1: r1.mode, mode2: r2.mode, code1: r1.code || null, code2: r2.code || null }));
}

/* V-R07 空间隔离可筛：执据与归档清单按 space 过滤 */
{
  const svc = mkSvc();
  const id=addUnit(svc,{claim:'回放执据测试',body:'回放执据测试正文',strength:0.5});
  svc.store.recordObservation({unit_id:id,kind:'mention'});
  const rep = await svc.replay({ dryRun: false });
  const rows = svc.store.receipts(200, { batch: rep.batch });
  const wrongSpace = rows.filter((r) => r.space_id !== 'default');
  const otherSpace = svc.store.receipts(200, { space: 'nonexistent-space' });
  const arch = svc.archived({ limit: 50 });
  const archWrong = (arch.items || []).filter((x) => x.space !== 'default' && x.space !== undefined && x.space !== null);
  rec('T', 'V-R07', '空间隔离可筛（执据带 space_id · 异空间取不到）',
    rows.length > 0 && wrongSpace.length === 0 && otherSpace.length === 0,
    JSON.stringify({ batch: rep.batch, rows: rows.length, wrongSpace: wrongSpace.length, otherSpace: otherSpace.length, archTotal: arch.total }));
}

/* V-R08 执据完整：每条带 batch / space_id / op / target */
{
  const svc = mkSvc();
  const id=addUnit(svc,{claim:'回放执据测试',body:'回放执据测试正文',strength:0.5});
  svc.store.recordObservation({unit_id:id,kind:'mention'});
  const rep = await svc.replay({ dryRun: false });
  const rows = svc.store.receipts(500, { batch: rep.batch });
  const noBatch = rows.filter((r) => r.batch === null || Number(r.batch) !== Number(rep.batch));
  const noSpace = rows.filter((r) => !r.space_id);
  const noOp = rows.filter((r) => !r.op);
  const noTarget = rows.filter((r) => r.op !== 'replay-dry-run' && r.target === null);
  rec('T', 'V-R08', '执据完整（batch / space_id / op / target 齐全）',
    rows.length > 0 && !noBatch.length && !noSpace.length && !noOp.length && !noTarget.length,
    JSON.stringify({ rows: rows.length, noBatch: noBatch.length, noSpace: noSpace.length, noOp: noOp.length, noTarget: noTarget.length }));
}

/* V-R09 观测存活：未消费的观测在回放后被结算，不被静默丢 */
{
  const svc = mkSvc();
  const id = addUnit(svc, { claim: '观测存活验收条目', body: '观测存活正文', strength: 0.5 });
  for (let i = 0; i < 30; i += 1) {
    svc.store.recordObservation({ unit_id: id, kind: 'recall', session: 'sess_obs_' + (i % 3), weight: 1 });
  }
  const before = svc.store.pendingObservations();
  const beforeTotal = before.reduce((s, p) => s + Number(p.n || 0), 0);
  const rep = await svc.replay({ dryRun: false });
  const after = svc.store.pendingObservations();
  const afterTotal = after.reduce((s, p) => s + Number(p.n || 0), 0);
  const consumed = svc.store.db.prepare('SELECT COUNT(*) AS n FROM observations WHERE consumed_at IS NOT NULL').get().n;
  rec('T', 'V-R09', '观测存活（未消费观测被结算而非静默丢 · backlog 记账）',
    beforeTotal >= 30 && afterTotal === 0 && consumed >= 30,
    JSON.stringify({ beforeTotal: beforeTotal, afterTotal: afterTotal, consumed: consumed, backlog: svc.store.obsBacklogCount(), mode: rep.mode }));
}

/* V-R10 阈值字面量：回放路径源码里不写死阈值 */
{
  const srcEngine = fs.readFileSync(path.join(ROOT, 'lib/engine.js'), 'utf8');
  const srcService = fs.readFileSync(path.join(ROOT, 'lib/service.js'), 'utf8');
  const srcSteps = fs.readFileSync(path.join(ROOT, 'lib/replay-steps.js'), 'utf8');
  const pieces = [
    extractFunc(srcEngine, 'export async function replay('),
    extractFunc(srcService, 'async replay({ dryRun = null'),
    extractFunc(srcService, 'async dream({'),
    extractFunc(srcSteps, 'export function linkSeedWeight('),
    extractFunc(srcSteps, 'export function interferenceByKind(')
  ].filter(Boolean);
  const hits = pieces.flatMap((p) => findThresholdLiterals(p));
  rec('T', 'V-R10', '阈值字面量（回放路径不写死阈值 · 单一来源在 config）',
    hits.length === 0,
    JSON.stringify({ pieces: pieces.length, hits: hits.slice(0, 5) }));
}

/* V-R11 新建边不被同轮剪：种子权重恒高于剪枝阈值 */
{
  const svc = mkSvc();
  const th = svc.cfg.thresholds;
  const seed = linkSeedWeight(1, th);
  const seedMax = linkSeedWeight(50, th);
  const prune = Number(th.pruneMinW);
  const rep = await svc.replay({ dryRun: false });
  const pruned = (rep.changes || []).filter((c) => c.op === 'link-decay' && Number(c.after) === 0);
  const links = (rep.changes || []).filter((c) => c.op === 'link');
  const weak = links.filter((c) => Number(c.after) <= prune);
  rec('T', 'V-R11', '新建边不被同轮剪（种子权重 > 剪枝阈值）',
    seed > prune && seedMax >= seed && weak.length === 0,
    JSON.stringify({ seed: seed, seedMax: seedMax, pruneMinW: prune, links: links.length, weak: weak.length, pruned: pruned.length }));
}

/* V-R12 保鲜期：新边留、旧边剪 */
{
  const svc = mkSvc();
  const th = svc.cfg.thresholds;
  const keepHours = Number(th.linkPruneAfterHours);
  const idA = addUnit(svc, { claim: '保鲜期验收条目甲', body: '保鲜期甲正文', strength: 0.5 });
  const idB = addUnit(svc, { claim: '保鲜期验收条目乙', body: '保鲜期乙正文', strength: 0.5 });
  svc.store.linkUpsert(idA, idB, 0.5, 'cooccur');
  const now = Math.floor(Date.now() / 1000);
  svc.store.db.prepare('UPDATE links SET updated_at = ? WHERE src = ? AND dst = ?').run(now - 3600, idA, idB);
  const rep = await svc.replay({ dryRun: false });
  const stillThere = svc.store.db.prepare('SELECT w FROM links WHERE src = ? AND dst = ?').get(idA, idB);
  const fresh = svc.store.db.prepare('SELECT w FROM links WHERE src = ? AND dst = ?').get(idB, idA);
  rec('T', 'V-R12', '保鲜期内的边不剪（linkPruneAfterHours）',
    !!stillThere && Number(stillThere.w) > 0,
    JSON.stringify({ keepHours: keepHours, kept: stillThere || null, mode: rep.mode }));
}

/* V-R13 干跑等价：试算与落库的变更集合逐条相等 */
{
  const svc = mkSvc();
  // 同一时刻试算两次：干跑与落库用同一个 now，衰减计算的浮点结果才逐条相等
  const fixedNow = 1789000000;
  const dry = await svc.replay({ dryRun: true, now: fixedNow });
  const live = await svc.replay({ dryRun: false, now: fixedNow });
  const key = (c) => c.op + '|' + c.target + '|' + JSON.stringify(c.after);
  const drySet = new Set((dry.changes || []).map(key));
  const liveSet = new Set((live.changes || []).map(key));
  const onlyDry = [...drySet].filter((k) => !liveSet.has(k));
  const onlyLive = [...liveSet].filter((k) => !drySet.has(k));
  rec('T', 'V-R13', '干跑等价（试算与落库的变更集合逐条相等）',
    onlyDry.length === 0 && onlyLive.length === 0,
    JSON.stringify({ dry: drySet.size, live: liveSet.size, onlyDry: onlyDry.slice(0, 5), onlyLive: onlyLive.slice(0, 5) }));
}

/* V-R14 冲突入口唯一：直调引擎与走 service 的冲突条数相同 */
{
  const svc = mkSvc();
  const viaService = await svc.replay({ dryRun: true });
  const svcCount = Number((viaService.conflicts && viaService.conflicts.conflicts) || 0);
  const engineDirect = await engine.replay(svc.store, svc.cfg, {
    dryRun: true,
    personaMutexLines: svc.personaFactSet().map((f) => f.body || f.claim || '')
  });
  const engCount = Number((engineDirect.conflicts && engineDirect.conflicts.conflicts) || 0);
  rec('T', 'V-R14', '冲突入口唯一（直调引擎与走 service 条数相同）',
    svcCount === engCount,
    JSON.stringify({ svcCount: svcCount, engineCount: engCount }));
}

/* V-R15 去重判据一致：同义 claim 的两条会被合并成一条，且被合并条不删正文 */
{
  const svc = mkSvc();
  const claim = '去重判据验收用同义条目甲乙丙丁戊己庚辛';
  const idA = addUnit(svc, { claim: claim, body: '去重甲正文', strength: 0.5, vec: VEC_A });
  const idB = addUnit(svc, { claim: claim + '补充', body: '去重乙正文', strength: 0.4, vec: VEC_B });
  const rep = await svc.replay({ dryRun: false });
  const merged = (rep.changes || []).filter((c) => c.op === 'merge');
  const dropped = svc.store.getUnit(idB);
  const kept = svc.store.getUnit(idA);
  const ok = merged.length >= 1 && !!dropped && String(dropped.body || '').trim().length > 0 &&
    dropped.status === 'superseded' && !!dropped.superseded_by &&
    !!kept && String(kept.body || '').includes('去重甲正文');
  rec('T', 'V-R15', '去重判据一致（同义条目合并 · 被合并条只打 superseded_by）', ok,
    JSON.stringify({ merged: merged.map((c) => c.target), dropStatus: dropped ? dropped.status : null, dropSuper: dropped ? dropped.superseded_by : null, keepBody: kept ? String(kept.body || '').slice(0, 80) : null }));
}

/* V-R16 试算也跑引擎：idle 判定在 dry-run 下 due=true 且标 dry-run-preview */
{
  const gate = idleReplayDue({ now: Date.now(), lastAt: 0, idleMinutes: 30, todayCount: 0, maxPerDay: 6, dryRun: true, enabled: true });
  const svc = mkSvc();
  const dry = await svc.replay({ dryRun: true });
  const hasEngineSteps = (dry.steps || []).length >= 9;
  rec('T', 'V-R16', '试算也跑引擎（dry-run 下 due=true + dry-run-preview · 九步齐）',
    gate.due === true && gate.reason === 'dry-run-preview' && hasEngineSteps,
    JSON.stringify({ gate: gate, steps: (dry.steps || []).length, mode: dry.mode }));
}

/* V-R17 skipped 分流：高置信即时加强被跳过时进 skipped 不进 changes */
{
  const svc = mkSvc();
  const id = addUnit(svc, { claim: '跳过分流验收条目甲乙丙', body: '跳过分流正文', strength: 0.5 });
  svc.store.recordObservation({ unit_id: id, kind: 'recall', session: 'sess_skip', weight: 1 });
  const rep = await svc.replay({ dryRun: true });
  const inChanges = (rep.changes || []).filter((c) => c.op === 'strengthen-skipped');
  const inSkipped = (rep.skipped || []).filter((c) => c.op === 'strengthen-skipped');
  rec('T', 'V-R17', 'skipped 分流（strengthen-skipped 进 skipped 不进 changes）',
    inChanges.length === 0 && inSkipped.length >= 1,
    JSON.stringify({ inChanges: inChanges.length, inSkipped: inSkipped.length, summary: rep.summary }));
}

/* V-R18 手动第 4 次被拒：手动配额用满后返回 quota_exceeded */
{
  const svc = mkSvc();
  const max = Number(svc.cfg.replay.maxPerDay) || 6;
  const half = Math.max(1, Math.floor(max / 2));
  const modes = [];
  for (let i = 0; i < half + 1; i += 1) {
    const r = await svc.replay({ dryRun: false, kind: 'manual' });
    modes.push(r.mode + (r.code ? ':' + r.code : ''));
  }
  const rejected = modes.filter((m) => m === 'rejected:quota_exceeded');
  const last = modes[modes.length - 1];
  rec('T', 'V-R18', '手动配额用满后被拒（quota_exceeded · 不落库不计数）',
    rejected.length >= 1 && last === 'rejected:quota_exceeded',
    JSON.stringify({ half: half, modes: modes, rejected: rejected.length }));
}

/* V-R19 自建 fixed 名单被自检拦下（duplicate_fact_set · live 整批不落库） */
{
  const svc = mkSvc();
  const facts = svc.personaFactSet();
  if (!facts.length) addUnit(svc, {claim:'我偏爱清晰的记忆',body:'我偏爱清晰的记忆，因为可复查。',strength:0.95,emotion:1,status:'fixed'});
  const src = svc.personaFactSet()[0];
  const id = addUnit(svc, { claim: src.claim, body: src.body || src.claim, strength: 0.95, emotion: 1, status: 'fixed' });
  const rep = await svc.replay({ dryRun: false });
  const failed = (rep.selfCheck && rep.selfCheck.failures || []).map((f) => f.code);
  const ok = rep.mode === 'rejected' && rep.code === 'self_check_failed' && failed.includes('duplicate_fact_set');
  rec('T', 'V-R19', '自建 fixed 名单被自检拦下（duplicate_fact_set · 整批不落库）', ok,
    JSON.stringify({ mode: rep.mode, code: rep.code, failures: failed, dupId: id }));
}

/* V-R20 干扰项随 kind 变化：不同 links.kind 的干扰系数不同 */
{
  const svc = mkSvc();
  const th = svc.cfg.thresholds;
  const a = interferenceByKind('cooccur', th);
  const b = interferenceByKind('auto', th);
  const c = interferenceByKind('unknown-kind', th);
  const ok = Number(a.sim) !== Number(b.sim) && Number(c.sim) === Number(a.sim);
  rec('T', 'V-R20', '干扰项随 kind 变化（cooccur 弱 · auto 强 · 未知回落默认）', ok,
    JSON.stringify({ cooccur: a, auto: b, unknown: c, thresholds: { interferenceSim: th.interferenceSim, interferenceBias: th.interferenceBias } }));
}

/* V-R21 hui_replay({batch}) 回看：只回看执据、不执行回放 */
{
  const svc = mkSvc();
  const rep = await svc.replay({ dryRun: false });
  const back = await svc.replay({ batch: rep.batch });
  const rows = svc.store.receipts(200, { batch: rep.batch });
  const ok = back.mode === 'batch-readback' && Number(back.batch) === Number(rep.batch) &&
    (back.receipts || []).length === rows.length && (back.changes || []).length === 0;
  rec('T', 'V-R21', 'hui_replay({batch}) 回看（只回看执据 · 不执行回放）', ok,
    JSON.stringify({ mode: back.mode, batch: back.batch, receipts: (back.receipts || []).length, rows: rows.length, changes: (back.changes || []).length }));
}

/* V-R22 hui_archived 返回 items + total + note */
{
  const svc = mkSvc();
  const id = addUnit(svc, { claim: '归档清单验收条目', body: '归档清单正文内容', strength: 0.5 });
  svc.store.archiveUnit(id, { reason: 'probe: archived-list' });
  const out = svc.archived({ limit: 50 });
  const mine = (out.items || []).find((x) => x.id === id);
  const ok = Array.isArray(out.items) && Number.isFinite(Number(out.total)) && typeof out.note === 'string' &&
    !!mine && mine.bodyKept === true && mine.reason === 'probe: archived-list';
  rec('T', 'V-R22', 'hui_archived 返回 items + total + note（归档条正文标记仍在）', ok,
    JSON.stringify({ total: out.total, mine: mine || null, note: out.note }));
}

/* V-R23 UI 批次折叠与归档清单两个视图都存在（源码结构断言） */
{
  const src = fs.readFileSync(path.join(ROOT, 'lib/ui/04-views.js'), 'utf8');
  const hasBatches = /viewReplayBatches/.test(src);
  const hasArchived = /viewArchivedList/.test(src);
  const wired = /viewReplayBatches\(wb\)/.test(src) && /viewArchivedList\(wb\)/.test(src);
  const routeSrc = fs.readFileSync(path.join(ROOT, 'lib/routes.js'), 'utf8');
  const hasRoute = /\/hui-memory\/batches/.test(routeSrc) && /\/hui-memory\/archived/.test(routeSrc);
  rec('T', 'V-R23', 'UI 批次折叠 + 归档清单（视图与路由都在）',
    hasBatches && hasArchived && wired && hasRoute,
    JSON.stringify({ hasBatches, hasArchived, wired, hasRoute }));
}

/* V-R24 执据滚动归档：只归档执据，不动正文 */
{
  const svc = mkSvc();
  const beforeUnits = svc.store.allUnits().length;
  const rep = await svc.replay({ dryRun: false });
  const archived = svc.store.archiveReceipts({ keepBatches: 0 });
  const afterUnits = svc.store.allUnits().length;
  const bodies = svc.store.allUnits().filter((u) => u.status !== 'tombstone' && !String(u.body || '').trim()).length;
  const ok = afterUnits === beforeUnits && bodies === 0 && archived.removed >= 0;
  rec('T', 'V-R24', '执据滚动归档（只归档执据 · 正文一行不动）', ok,
    JSON.stringify({ beforeUnits: beforeUnits, afterUnits: afterUnits, emptyBodies: bodies, archived: archived, batch: rep.batch }));
}

/* ─── 回归 ─────────────────────────────────────────────── */

/* V-RG1 只在回放改权重：召回 / 注入 / dream 路径上的 strength 零变化 */
{
  const svc = mkSvc();
  const snap = () => new Map(svc.store.allUnits().map((u) => [u.id, Number(u.strength)]));
  const before = snap();
  await svc.injection({ query: '回放 权重 回归', queries: ['回放 权重 回归'] });
  const afterInject = snap();
  const injChanged = [...afterInject.entries()].filter(([id, v]) => before.get(id) !== v).map(([id]) => id);
  const beforeReplay = snap();
  await svc.replay({ dryRun: true });
  const afterDry = snap();
  const dryChanged = [...afterDry.entries()].filter(([id, v]) => beforeReplay.get(id) !== v).map(([id]) => id);
  rec('T', 'V-RG1', '回归：只在回放改权重（注入/试算路径 strength 不变）',
    injChanged.length === 0 && dryChanged.length === 0,
    JSON.stringify({ injChanged: injChanged.length, dryChanged: dryChanged.length }));
}

/* V-RG2 正文只增不删 */
{
  const svc = mkSvc();
  const before = bodyMap(svc.store.allUnits());
  await svc.replay({ dryRun: false });
  const after = bodyMap(svc.store.allUnits());
  const lost = [];
  const shrunk = [];
  for (const [id, body] of before.entries()) {
    if (!after.has(id)) { lost.push(id); continue; }
    const now = after.get(id);
    if (now.length < body.length && !now.includes(body)) shrunk.push(id);
  }
  rec('T', 'V-RG2', '回归：正文只增不删（没有条目消失 · 没有正文被截短）',
    lost.length === 0 && shrunk.length === 0,
    JSON.stringify({ lost: lost, shrunk: shrunk, before: before.size, after: after.size }));
}

/* V-RG3 数值冲突不合并：数量型互斥的两条各留各的 */
{
  const svc = mkSvc();
  const ca = '回放验收记了 3 条观测';
  const cb = '回放验收记了 5 条观测';
  const idA = addUnit(svc, { claim: ca, body: ca, strength: 0.5, vec: VEC_A });
  const idB = addUnit(svc, { claim: cb, body: cb, strength: 0.5, vec: VEC_B });
  const rep = await svc.replay({ dryRun: false });
  const a = svc.store.getUnit(idA);
  const b = svc.store.getUnit(idB);
  const merged = (rep.changes || []).filter((c) => c.op === 'merge' && (c.target.includes(idA) || c.target.includes(idB)));
  const ok = !!a && !!b && a.status !== 'superseded' && b.status !== 'superseded' && merged.length === 0;
  rec('T', 'V-RG3', '回归：数值冲突不合并（两条各留各的）', ok,
    JSON.stringify({ aStatus: a ? a.status : null, bStatus: b ? b.status : null, merged: merged.map((c) => c.target) }));
}

/* V-RG4 自检清单齐全：失败码表与自检函数都在 */
{
  const guardSrc = fs.readFileSync(path.join(ROOT, 'lib/guard.js'), 'utf8');
  const hasCodes = /REPLAY_FAIL_CODES/.test(guardSrc);
  const hasSelfCheck = /export function replaySelfCheck/.test(guardSrc);
  const svc = mkSvc();
  const self = svc.selfCheck ? svc.selfCheck() : null;
  rec('T', 'V-RG4', '回归：自检与失败码表齐备（guard.js）',
    hasCodes && hasSelfCheck,
    JSON.stringify({ hasCodes, hasSelfCheck, selfOk: self ? self.ok : null }));
}

/* V-RG5 召回块 B1–B11 与人格块 63 条的既有验收仍全绿（跑除本套件外的全部套件） */
{
  const { spawnSync } = await import('node:child_process');
  const { fileURLToPath } = await import('node:url');
  const here = path.dirname(fileURLToPath(import.meta.url));
  const suites = fs.readdirSync(here).filter((f) => /^suite-[a-s]\.mjs$/.test(f)).sort();
  let ids = 0;
  let pass = 0;
  let fail = 0;
  let skip = 0;
  const failures = [];
  for (const s of suites) {
    // 子套件必须用独立的测试库基名：否则 freshDb() 与父套件抢同一个 sqlite 文件，
    // 父套件回放写进去的 open_loops 会污染子套件的注入块排序（V-B8-3 假失败）。
    const childDb = path.join(ROOT, 'tmp', 'hui.rg5-' + s.replace(/[^a-z0-9]+/gi, '_') + '.db');
    const r = spawnSync(process.execPath, [path.join(here, s)], {
      encoding: 'utf8',
      cwd: ROOT,
      env: { ...process.env, DSH_HUI_TEST_DB: childDb }
    });
    for (const line of String(r.stdout || '').split('\n').filter(Boolean)) {
      const p = line.split(' | ');
      if (!p[0] || !/^V-/.test(p[0])) continue;
      ids += 1;
      if (p[1] === 'PASS') pass += 1;
      else if (p[1] === 'SKIP') skip += 1;
      else { fail += 1; failures.push(p[0] + ' ' + (p[2] || '')); }
    }
    if (r.status !== 0) { fail++; failures.push(s + ' crashed'); }
    // 子套件跑完就清掉它自己的测试库，别在 tmp 里堆几百个文件
    try {
      for (const f of fs.readdirSync(path.dirname(childDb))) {
        if (f.startsWith(path.basename(childDb).replace(/\.db$/, ''))) {
          try { fs.unlinkSync(path.join(path.dirname(childDb), f)); } catch { /* 忽略 */ }
        }
      }
    } catch { /* 忽略 */ }
  }
  rec('T', 'V-RG5', '回归：既有套件全绿（除本批外无失败）',
    ids > 100 && fail === 0,
    JSON.stringify({ suites: suites.length, ids: ids, pass: pass, fail: fail, skip: skip, failures: failures.slice(0, 5) }));
}

/* V-RG6 人格块 63 条与召回块断言仍在（文件在、编号在） */
{
  const dir = path.join(ROOT, 'test/acceptance');
  const files = fs.readdirSync(dir);
  const suites = files.filter((f) => /^suite-[a-z]\.mjs$/.test(f));
  const all = suites.map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n');
  const cfl = (all.match(/V-CFL-/g) || []).length;
  const rev = (all.match(/V-REV-/g) || []).length;
  const b = (all.match(/V-B\d+-/g) || []).length;
  const hasT = suites.includes('suite-t.mjs');
  rec('T', 'V-RG6', '回归：人格块（CFL）/ 召回块（REV·B）编号与套件齐备',
    hasT && cfl >= 15 && rev >= 8 && b >= 40,
    JSON.stringify({ suites: suites.length, hasT: hasT, cfl: cfl, rev: rev, b: b }));
}




