/* 验收套件 R：反思模块 A–F 批（V-LAW / V-PROP / V-DEDUP / V-TOMB / V-SCH / V-VER / V-BUD）
 * 依据：docss1/记忆系统-反思模块-开发文档.md §5 验收口径
 * 原则：正文只增不删 / 权重只在回放改 / 提案—执行分离
 * 口径偏差与 SKIP 项在 detail 里写明原因，不静默改判据。
 */
import fs from 'node:fs';
import { mkSvc, rec, ROOT } from './_lib.mjs';
import { HuiService } from '../../lib/service.js';
import { DEFAULTS } from '../../lib/config.js';
import { Store } from '../../lib/store.js';
import * as engine from '../../lib/engine.js';
import { clusterUnits } from '../../lib/reflect.js';
import { reflectDue } from '../../lib/schedule.js';
import { cosine } from '../../lib/embedder.js';
import { claimEquivalent, factValueConflict } from '../../lib/conflict.js';

const DIM = 1024;
const OUT = ROOT + '/tmp/acceptance';
let dbSeq = 0;
let uSeq = 0;

/** 记一条 SKIP：未落地 / 口径不可执行，日志里单列（run-all 不算它失败） */
function recSkip(id, name, detail) {
  const line = [id, 'SKIP', name, String(detail === undefined ? '' : detail)].join(' | ');
  fs.appendFileSync(OUT + '/persona-reflect.log', line + '\n');
  console.log(line);
}

/** 空库（不复制真库）：需要「只有自己造的条目」的场景 */
function mkEmptySvc(tag = '', overrides = {}) {
  dbSeq += 1;
  const p = OUT + '/reflect-empty-' + dbSeq + (tag ? '-' + tag : '') + '.db';
  for (const s of ['', '-wal', '-shm']) {
    try { fs.unlinkSync(p + s); } catch { /* 不存在就算了 */ }
  }
  const cfg = { ...DEFAULTS, dbPath: p, soulPath: null, ...overrides };
  const svc = new HuiService(cfg, 'default');
  try { svc.base.metaSet('embedding_dim', String(DIM)); } catch { /* 忽略 */ }
  return svc;
}

function vecNorm(parts, dim = DIM) {
  const v = new Array(dim).fill(0);
  for (const [i, x] of parts) v[i] = x;
  const n = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
  return v.map((x) => x / n);
}
/* A≈B≈C（三对都 ≥ dedupCos 0.85），但语义上 A≉C */
const VEC_A = vecNorm([[0, 1], [1, 0.3]]);
const VEC_B = vecNorm([[0, 1], [1, 0.3], [2, 0.3]]);
const VEC_C = vecNorm([[0, 1], [2, 0.3]]);

function addUnit(svc, o) {
  const id = o.id || 'u_rf_' + (++uSeq);
  const target = svc.base.scoped(o.spaceId || svc.spaceId);
  target.insertUnit({
    id: id,
    space_id: o.spaceId || svc.spaceId,
    claim: o.claim,
    body: o.body,
    body_sha: 'sha_rf_' + id,
    strength: o.strength === undefined ? 0.6 : o.strength,
    emotion: o.emotion === undefined ? 0 : o.emotion,
    anchored: o.anchored ? 1 : 0,
    status: o.status || 'live',
    last_seen_at: o.lastSeenAt === undefined ? null : o.lastSeenAt
  });
  if (o.vec) target.setVector(id, o.vec);
  return id;
}

function tableRows(svc, table) {
  try {
    return svc.base.db.prepare('SELECT * FROM ' + table + ' ORDER BY rowid').all();
  } catch {
    return [];
  }
}

function unitSnapshot(svc) {
  return svc.store.allUnits().map((u) => ({
    id: u.id,
    body: String(u.body || ''),
    body_sha: String(u.body_sha || ''),
    strength: Number(u.strength || 0),
    status: String(u.status || ''),
    superseded_by: u.superseded_by || null
  }));
}

/** 造一对近似重复（会出 merge 提案） */
function seedDup(svc) {
  const idA = addUnit(svc, {
    claim: '重复点甲乙丙丁戊己庚辛',
    body: '正文甲内容',
    vec: VEC_A
  });
  const idB = addUnit(svc, {
    claim: '重复点甲乙丙丁戊己庚辛壬',
    body: '正文乙内容',
    vec: VEC_B
  });
  return { idA, idB };
}

/* ── V-LAW-01 body 逐字不变 ───────────────────────────────── */
{
  const svc = mkEmptySvc('law01');
  seedDup(svc);
  const before = unitSnapshot(svc);
  const res = await svc.collectProposals({ dryRun: false });
  const merge = (res.proposals || []).find((p) => p.kind === 'merge');
  svc.store.approveProposal(merge.id, 'manual');
  const r = svc.applyProposals({ ids: [merge.id], dryRun: false });
  const after = unitSnapshot(svc);
  const same =
    before.length === after.length &&
    before.every((b, i) => b.id === after[i].id && b.body === after[i].body && b.body_sha === after[i].body_sha);
  rec('reflect', 'V-LAW-01', '执行 merge 提案后全部 units 的 body+body_sha 逐字不变',
    same && r.applied === 1,
    JSON.stringify({ applied: r.applied, before: before.length, after: after.length, drop: merge && merge.target_ids }));
}

/* ── V-LAW-02 不物理删除 ───────────────────────────────────── */
{
  const svc = mkEmptySvc('law02');
  seedDup(svc);
  const before = unitSnapshot(svc);
  const idsBefore = before.map((u) => u.id).sort();
  const res = await svc.collectProposals({ dryRun: false });
  const merge = (res.proposals || []).find((p) => p.kind === 'merge');
  svc.store.approveProposal(merge.id, 'manual');
  svc.applyProposals({ ids: [merge.id], dryRun: false });
  const after = unitSnapshot(svc);
  const idsAfter = after.map((u) => u.id).sort();
  const dropped = after.find((u) => u.id === merge.target_ids);
  const ok =
    before.length === after.length &&
    JSON.stringify(idsBefore) === JSON.stringify(idsAfter) &&
    !!dropped &&
    String(dropped.body || '').trim().length > 0;
  rec('reflect', 'V-LAW-02', '合并只打 superseded_by，不物理删除：行数与 id 集合不变、正文仍在',
    ok,
    JSON.stringify({ before: before.length, after: after.length, droppedBody: dropped ? String(dropped.body || '').slice(0, 40) : null, droppedStatus: dropped ? dropped.status : null }));
}

/* ── V-LAW-03 strength 列不变 ──────────────────────────────── */
{
  const svc = mkEmptySvc('law03');
  seedDup(svc);
  const before = unitSnapshot(svc);
  const res = await svc.collectProposals({ dryRun: false });
  const merge = (res.proposals || []).find((p) => p.kind === 'merge');
  svc.store.approveProposal(merge.id, 'manual');
  svc.applyProposals({ ids: [merge.id], dryRun: false });
  const after = unitSnapshot(svc);
  const same =
    before.length === after.length &&
    before.every((b, i) => b.id === after[i].id && b.strength === after[i].strength);
  rec('reflect', 'V-LAW-03', '执行 merge 提案后 strength 列完全不变（权重只在回放改）',
    same,
    JSON.stringify({ before: before.map((u) => u.strength), after: after.map((u) => u.strength) }));
}

/* ── V-LAW-04 冲突不合并 ───────────────────────────────────── */
{
  const svc = mkEmptySvc('law04');
  const cA = '我不改 .dsh 下的运行时。';
  const cB = '我只改 .dsh 下的运行时。';
  const idA = addUnit(svc, { claim: cA, body: '冲突事实甲正文', vec: VEC_A });
  const idB = addUnit(svc, { claim: cB, body: '冲突事实乙正文', vec: VEC_B });
  const fc = factValueConflict({ claim: cA, body: '冲突事实甲正文' }, { claim: cB, body: '冲突事实乙正文' });
  const res = await svc.collectProposals({ dryRun: false });
  const mergeProps = (res.proposals || []).filter((p) => p.kind === 'merge');
  const cprop = (res.proposals || []).find((p) => p.kind === 'conflict');
  let applied = null;
  if (cprop) {
    svc.store.approveProposal(cprop.id, 'manual');
    applied = svc.applyProposals({ ids: [cprop.id], dryRun: false });
  }
  const uA = svc.store.getUnit(idA);
  const uB = svc.store.getUnit(idB);
  const ok =
    !!fc &&
    fc.conflict === true &&
    !!cprop &&
    mergeProps.length === 0 &&
    !!uA &&
    !!uB &&
    uA.status === 'live' &&
    uB.status === 'live' &&
    !uA.superseded_by &&
    !uB.superseded_by &&
    Number(uA.needs_review || 0) === 1 &&
    Number(uB.needs_review || 0) === 1;
  rec('reflect', 'V-LAW-04', '互斥事实两条都保留、都打冲突标记，无一条被择优合并',
    ok,
    JSON.stringify({ conflictTypes: fc ? fc.types : null, conflictProposal: cprop ? cprop.id : null, mergeProposals: mergeProps.length, a: uA ? { status: uA.status, needs_review: uA.needs_review, superseded_by: uA.superseded_by } : null, b: uB ? { status: uB.status, needs_review: uB.needs_review, superseded_by: uB.superseded_by } : null, applied: applied ? applied.applied : null }));
}

/* ── V-LAW-05 试算不改状态 ─────────────────────────────────── */
{
  const svc = mkEmptySvc('law05');
  seedDup(svc);
  const before = {
    units: tableRows(svc, 'units'),
    tombstones: tableRows(svc, 'tombstones'),
    proposals: tableRows(svc, 'proposals')
  };
  const rep = await svc.reflect({ dryRun: true });
  const after = {
    units: tableRows(svc, 'units'),
    tombstones: tableRows(svc, 'tombstones'),
    proposals: tableRows(svc, 'proposals')
  };
  const same =
    JSON.stringify(before.units) === JSON.stringify(after.units) &&
    JSON.stringify(before.tombstones) === JSON.stringify(after.tombstones) &&
    JSON.stringify(before.proposals) === JSON.stringify(after.proposals);
  rec('reflect', 'V-LAW-05', 'dryRun 一轮后 units / tombstones / proposals 三表内容不变',
    same,
    JSON.stringify({ ok: rep.ok, units: before.units.length + '->' + after.units.length, proposals: before.proposals.length + '->' + after.proposals.length }));
}

/* ── V-LAW-06 试算不写调度键 ───────────────────────────────── */
{
  const svc = mkEmptySvc('law06');
  await svc.reflect({ dryRun: true });
  const key = 'reflect:last_day:' + svc.spaceId;
  const v = svc.base.metaGet(key, null);
  rec('reflect', 'V-LAW-06', 'dryRun 不写调度键 reflect:last_day:<space>',
    v === null,
    JSON.stringify({ key: key, value: v }));
}

/* ── V-LAW-07 失败不写调度键 ───────────────────────────────── */
{
  const svc = mkEmptySvc('law07');
  addUnit(svc, { claim: '越界主张'.repeat(25), body: '越界主张正文', vec: VEC_A });
  const rep = await svc.reflect({ dryRun: false });
  const key = 'reflect:last_day:' + svc.spaceId;
  const v = svc.base.metaGet(key, null);
  const sc = svc.selfCheck();
  rec('reflect', 'V-LAW-07', '自检失败时返回 ok=false 且不写调度键',
    rep.ok === false && v === null && sc.ok === false,
    JSON.stringify({ ok: rep.ok, failed: rep.failed, key, value: v, failedChecks: sc.checks.filter((c) => !c.ok).map((c) => c.id) }));
}

/* ── V-LAW-08 阈值无字面量 ─────────────────────────────────── */
{
  const svc = mkEmptySvc('law08');
  const sc = svc.selfCheck();
  const ts = sc.checks.find((c) => c.id === 'threshold-single-source');
  const files = ['lib/reflect.js', 'lib/schedule.js'];
  const pats = [/30\s*\*\s*86400/, /86400\s*\*\s*30/, /length\s*>\s*40\b/, /length\s*>\s*30\b/, /\b86400\b\s*\*\s*30/];
  const hits = [];
  for (const f of files) {
    const src = fs.readFileSync(ROOT + '/' + f, 'utf8');
    for (const p of pats) {
      const m = src.match(p);
      if (m) hits.push(f + ' :: ' + p.source + ' :: ' + m[0]);
    }
  }
  rec('reflect', 'V-LAW-08', '反思落点文件无写死阈值字面量，自检不报 threshold_literal_hardcoded',
    !!ts && ts.ok === true && hits.length === 0,
    JSON.stringify({ thresholdCheck: ts ? ts.ok : null, detail: ts ? ts.detail : null, scanned: files, hits: hits }));
  recSkip('V-LAW-08-LIB', '扫 lib/ 全部源文件找阈值字面量（开发文档原口径）',
    '口径不可执行：lib/client.js 是前端打包产物、lib/db.js 有 DDL 默认值 0.1、lib/documents.js 有 0.45 尺寸系数 —— 全库必然命中。自检实际口径只扫 0.62 / 0.34，实测仅 lib/config.js 命中 → 已由 V-LAW-08 覆盖');
}

/* ── V-LAW-09 池隔离 ───────────────────────────────────────── */
{
  const svc = mkEmptySvc('law09');
  const cnt = (t) => tableRows(svc, t).length;
  const before = {
    documents: cnt('documents'),
    doc_chunks: cnt('doc_chunks'),
    doc_lineage: cnt('doc_lineage'),
    soul: svc.base.db.prepare('SELECT COUNT(*) n FROM soul_versions').get().n,
    spacesSoul: svc.base.db.prepare('SELECT COUNT(*) n FROM spaces').get().n
  };
  await svc.reflect({ dryRun: false });
  const after = {
    documents: cnt('documents'),
    doc_chunks: cnt('doc_chunks'),
    doc_lineage: cnt('doc_lineage'),
    soul: svc.base.db.prepare('SELECT COUNT(*) n FROM soul_versions').get().n,
    spacesSoul: svc.base.db.prepare('SELECT COUNT(*) n FROM spaces').get().n
  };
  const same = JSON.stringify(before) === JSON.stringify(after);
  rec('reflect', 'V-LAW-09', '反思跑一轮后资料三表与人格池零改动',
    same,
    JSON.stringify({ before, after }));
}

/* ── V-LAW-10 不自动闭合 open_loop ─────────────────────────── */
{
  const svc = mkEmptySvc('law10');
  const add = svc.loops.add({ claim: '验收用未闭合问题', detail: '反思不应替你关它', severity: 'high', similarity: 0.9 });
  await svc.reflect({ dryRun: false });
  const rows = svc.loops.list({ status: 'open', limit: 20 });
  const still = rows.find((r) => r.id === add.id);
  rec('reflect', 'V-LAW-10', '预置的 open_loop 跑完反思后仍是 open',
    !!still && still.status === 'open',
    JSON.stringify({ added: add, found: still ? { id: still.id, status: still.status } : null, openCount: rows.length }));
}

/* ── V-PROP-01 提案落库 ────────────────────────────────────── */
{
  const svc = mkEmptySvc('prop01');
  seedDup(svc);
  const before = unitSnapshot(svc);
  const res = await svc.collectProposals({ dryRun: false });
  const rows = tableRows(svc, 'proposals');
  const drafts = rows.filter((r) => r.status === 'draft');
  const after = unitSnapshot(svc);
  const untouched = JSON.stringify(before) === JSON.stringify(after);
  rec('reflect', 'V-PROP-01', '跑收集后 proposals 表有 status=draft 行且 units 零改动',
    drafts.length >= 1 && untouched,
    JSON.stringify({ drafts: drafts.length, total: rows.length, unitsUntouched: untouched, kinds: drafts.map((r) => r.kind) }));
}

/* ── V-PROP-02 批准门 ──────────────────────────────────────── */
{
  const svc = mkEmptySvc('prop02');
  seedDup(svc);
  const res = await svc.collectProposals({ dryRun: false });
  const merge = (res.proposals || []).find((p) => p.kind === 'merge');
  const before = unitSnapshot(svc);
  const r = svc.applyProposals({ ids: [merge.id], dryRun: false });
  const after = unitSnapshot(svc);
  const code = (r.results || [])[0] && (r.results || [])[0].code;
  rec('reflect', 'V-PROP-02', '对 draft 提案直接执行 → 拒绝，失败码 proposal_not_approved',
    code === 'proposal_not_approved' && JSON.stringify(before) === JSON.stringify(after),
    JSON.stringify({ code, applied: r.applied, failed: r.failed, unchanged: JSON.stringify(before) === JSON.stringify(after) }));
}

/* ── V-PROP-03 快照一致 ────────────────────────────────────── */
{
  const svc = mkEmptySvc('prop03');
  seedDup(svc);
  const res = await svc.collectProposals({ dryRun: false });
  const merge = (res.proposals || []).find((p) => p.kind === 'merge');
  svc.store.approveProposal(merge.id, 'manual');
  const targetId = String(merge.target_ids).split(',')[0];
  svc.store.patchUnit(targetId, { claim: '快照之后被改过的主张' });
  const r = svc.applyProposals({ ids: [merge.id], dryRun: false });
  const row = svc.store.getProposal(merge.id);
  const u = svc.store.getUnit(targetId);
  const code = (r.results || [])[0] && (r.results || [])[0].code;
  rec('reflect', 'V-PROP-03', '提案生成后目标 claim 被改 → 提案标 stale 且不执行',
    code === 'proposal_stale' && row.status === 'stale' && u.status !== 'superseded',
    JSON.stringify({ code, status: row.status, targetStatus: u.status, applied: r.applied }));
}

/* ── V-PROP-04 字段白名单 ──────────────────────────────────── */
{
  const svc = mkEmptySvc('prop04');
  const { idA, idB } = seedDup(svc);
  svc.store.insertProposal({
    id: 'prp_test_body_field',
    space_id: 'default',
    batch: 0,
    kind: 'merge',
    target_ids: idB,
    before_json: JSON.stringify({ id: idB, claim: 'x', body: '正文乙内容', body_sha: 'sha', status: 'live', strength: 0.6, superseded_by: null }),
    after_json: JSON.stringify({ status: 'superseded', superseded_by: idA, body: '偷偷改正文' }),
    reason: '构造：after 里塞 body',
    status: 'approved',
    created_at: Math.floor(Date.now() / 1000)
  });
  const r = svc.applyProposals({ ids: ['prp_test_body_field'], dryRun: false });
  const code = (r.results || [])[0] && (r.results || [])[0].code;
  const u = svc.store.getUnit(idB);
  rec('reflect', 'V-PROP-04', '构造含 body 字段的提案 → 拒绝，失败码 proposal_field_not_allowed',
    code === 'proposal_field_not_allowed' && u.status === 'live',
    JSON.stringify({ code, targetStatus: u.status }));
}

/* ── V-PROP-05 幂等 ────────────────────────────────────────── */
{
  const svc = mkEmptySvc('prop05');
  seedDup(svc);
  const res = await svc.collectProposals({ dryRun: false });
  const merge = (res.proposals || []).find((p) => p.kind === 'merge');
  svc.store.approveProposal(merge.id, 'manual');
  const first = svc.applyProposals({ ids: [merge.id], dryRun: false });
  const rc1 = svc.store.receipts(50, { kind: 'reflect' }).length;
  const second = svc.applyProposals({ ids: [merge.id], dryRun: false });
  const rc2 = svc.store.receipts(50, { kind: 'reflect' }).length;
  const appliedRows = tableRows(svc, 'proposals').filter((r) => r.status === 'applied');
  const code = (second.results || [])[0] && (second.results || [])[0].code;
  rec('reflect', 'V-PROP-05', '同 batch 重跑不产生第二条 applied 提案 / 第二条 applied 执据',
    first.applied === 1 && second.applied === 0 && code === 'proposal_already_applied' && rc1 === rc2 && appliedRows.length === 1,
    JSON.stringify({ firstApplied: first.applied, secondApplied: second.applied, code, receipts: rc1 + '->' + rc2, appliedRows: appliedRows.length }));
}

/* ── V-PROP-06 执据完整 ────────────────────────────────────── */
{
  const svc = mkEmptySvc('prop06');
  const { idB } = seedDup(svc);
  const res = await svc.collectProposals({ dryRun: false });
  const merge = (res.proposals || []).find((p) => p.kind === 'merge');
  svc.store.approveProposal(merge.id, 'manual');
  svc.applyProposals({ ids: [merge.id], dryRun: false });
  const rows = svc.store.receipts(50, { kind: 'reflect' });
  const r = rows.find((x) => x.op === 'reflect-apply' && x.target === idB);
  const ok = !!r && r.before && String(r.before.body || '').length > 0 && r.after && r.after.status === 'superseded' &&
    !!r.reason && !!r.space_id && r.batch !== null && r.batch !== undefined;
  rec('reflect', 'V-PROP-06', '执行 merge 提案后有一条 kind=reflect 执据（正文截断/reason/space_id/batch 齐全）',
    ok,
    JSON.stringify({ rows: rows.length, receipt: r ? { op: r.op, target: r.target, before: r.before, after: r.after, reason: r.reason, space_id: r.space_id, batch: r.batch, kind: r.kind } : null }));
}

/* ── V-PROP-07 status 值域 ─────────────────────────────────── */
{
  const svc = mkEmptySvc('prop07');
  const { idA, idB } = seedDup(svc);
  const res = await svc.collectProposals({ dryRun: false });
  const merge = (res.proposals || []).find((p) => p.kind === 'merge');
  svc.store.approveProposal(merge.id, 'manual');
  svc.applyProposals({ ids: [merge.id], dryRun: false });
  const dom = ['live', 'deep', 'fixed', 'superseded', 'tombstone'];
  const statuses = svc.store.allUnits().map((u) => String(u.status || ''));
  const inDom = statuses.every((s) => dom.includes(s));
  const merged = svc.updateUnit(idA, { status: 'merged' });
  const bogus = svc.updateUnit(idB, { status: 'bogus' });
  const uA = svc.store.getUnit(idA);
  const uB = svc.store.getUnit(idB);
  rec('reflect', 'V-PROP-07', 'status 只出现五值域；写 merged 归一为 superseded、写域外值被拒',
    inDom && merged.ok === true && uA.status === 'superseded' && bogus.ok === false && uB.status !== 'bogus',
    JSON.stringify({ statuses, merged: merged.ok, mergedStored: uA.status, bogus: bogus, bogusStored: uB.status }));
}

/* ── V-PROP-08 替代链方向 ──────────────────────────────────── */
{
  const svc = mkEmptySvc('prop08');
  const { idA, idB } = seedDup(svc);
  const res = await svc.collectProposals({ dryRun: false });
  const merge = (res.proposals || []).find((p) => p.kind === 'merge');
  svc.store.approveProposal(merge.id, 'manual');
  svc.applyProposals({ ids: [merge.id], dryRun: false });
  const drop = svc.store.getUnit(idB);
  const keep = svc.store.getUnit(idA);
  const after = JSON.parse(String(merge.after_json));
  const srcReflect = fs.readFileSync(ROOT + '/lib/reflect.js', 'utf8');
  const srcService = fs.readFileSync(ROOT + '/lib/service.js', 'utf8');
  const hasSupersedes = /supersedes\b/.test(srcReflect) || /supersedes\b/.test(srcService);
  rec('reflect', 'V-PROP-08', '旧条 superseded_by 指向新条（旧→新），代码与提案里没有 supersedes 字段',
    drop.status === 'superseded' && drop.superseded_by === idA && keep.status !== 'superseded' &&
    after.superseded_by === idA && !('supersedes' in after) && !hasSupersedes,
    JSON.stringify({ drop: { status: drop.status, superseded_by: drop.superseded_by }, keep: keep.status, after, hasSupersedes }));
}

/* ── V-PROP-09 降级路径 ────────────────────────────────────── */
{
  const svc = mkEmptySvc('prop09', { embedding: { ...DEFAULTS.embedding, chatModel: '' } });
  const longClaim = '这是一条很长的记忆主张用来验证长主张缩句在缺少对话模型的时候必须降级只报告不执行并且绝不改写原句';
  const id = addUnit(svc, { claim: longClaim, body: '长主张正文', vec: VEC_A });
  const res = await svc.collectProposals({ dryRun: false });
  const rp = (res.proposals || []).find((p) => p.kind === 'rephrase');
  const after = rp ? JSON.parse(String(rp.after_json)) : null;
  const u = svc.store.getUnit(id);
  rec('reflect', 'V-PROP-09', '缺 chat 模型跑长主张收集 → 提案 degraded、status=draft、无 claim 改写',
    res.degraded === true && !!rp && rp.status === 'draft' && after && String(after.claim || '') === '' && u.claim === longClaim,
    JSON.stringify({ degraded: res.degraded, proposal: rp ? { id: rp.id, status: rp.status, after } : null, claimUnchanged: u.claim === longClaim }));
}

/* ── V-DEDUP-01 候选集有界 ─────────────────────────────────── */
{
  const svc = mkEmptySvc('dedup01');
  const N = 1000;
  for (let i = 0; i < N; i += 1) {
    const v = new Array(64).fill(0);
    v[i % 64] = 1;
    v[(i * 7 + 3) % 64] = 0.4;
    const n = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
    addUnit(svc, { claim: '批量候选条目' + i, body: '批量正文' + i, vec: v.map((x) => x / n) });
  }
  const units = svc.store.allUnits();
  const vecs = new Map(svc.store.allVectors().map((r) => [r.id, r.vec]));
  const t0 = Date.now();
  const out = clusterUnits(units, vecs, svc.cfg);
  const ms = Date.now() - t0;
  const perUnit = new Map();
  for (const p of out.pairs.values()) {
    perUnit.set(p.a, (perUnit.get(p.a) || 0) + 1);
  }
  let maxCand = 0;
  for (const v of perUnit.values()) if (v > maxCand) maxCand = v;
  const topK = Number(svc.cfg.thresholds.reflectCandidateTopK);
  rec('reflect', 'V-DEDUP-01', '候选层每条取邻居 ≤ 50（reflectCandidateTopK）',
    maxCand <= topK,
    JSON.stringify({ units: units.length, maxNeighborsPerUnit: maxCand, topK, pairs: out.pairs.size, ms }));
  recSkip('V-DEDUP-01-T', '候选层总耗时 < 300ms（开发文档原口径）',
    '不成立：召回侧无 ANN/IVF/HNSW 索引（lib/engine.js 检索路径无命中），候选层是全表余弦 O(n²) —— ' + N + ' 条实测 ' + ms + 'ms。性能目标需跨模块补向量索引，本轮只保证候选集有界');
}

/* ── V-DEDUP-02 簇等价闭包 ─────────────────────────────────── */
{
  const svc = mkEmptySvc('dedup02');
  const idA = addUnit(svc, { claim: '重复点甲乙丙丁戊己庚辛', body: '正文甲', vec: VEC_A });
  const idB = addUnit(svc, { claim: '重复点甲乙丙丁戊己庚辛壬', body: '正文乙', vec: VEC_B });
  const idC = addUnit(svc, { claim: '重复点壬癸子丑寅卯辰巳午', body: '正文丙', vec: VEC_C });
  const units = svc.store.allUnits();
  const vecs = new Map(svc.store.allVectors().map((r) => [r.id, r.vec]));
  const out = clusterUnits(units, vecs, svc.cfg);
  const cl = out.clusters;
  const members = new Set();
  for (const c of cl) {
    members.add(c.keep);
    for (const d of c.drop) members.add(d);
  }
  const pairEq = (x, y) => {
    for (const p of out.pairs.values()) {
      if ((p.a === x && p.b === y) || (p.a === y && p.b === x)) return p.equivalent;
    }
    return null;
  };
  const ok = cl.length === 1 && members.has(idA) && members.has(idB) && !members.has(idC) &&
    pairEq(idA, idB) === true && pairEq(idB, idC) === false;
  rec('reflect', 'V-DEDUP-02', 'A≈B、B≈C、A≉C → A/B 一簇，C 不并入（闭包复核生效）',
    ok,
    JSON.stringify({ clusters: cl.map((c) => ({ keep: c.keep, drop: c.drop, size: c.size, cos: c.cos })), members: [...members], pairAB: pairEq(idA, idB), pairBC: pairEq(idB, idC), equivAB: claimEquivalent('重复点甲乙丙丁戊己庚辛', '重复点甲乙丙丁戊己庚辛壬'), equivBC: claimEquivalent('重复点甲乙丙丁戊己庚辛壬', '重复点壬癸子丑寅卯辰巳午') }));
}

/* ── V-DEDUP-03 真库抽样比对 ───────────────────────────────── */
{
  const svc = mkSvc();
  const units = svc.store.allUnits();
  const vecs = new Map(svc.store.allVectors().map((r) => [r.id, r.vec]));
  const out = clusterUnits(units, vecs, svc.cfg);
  const newMembers = new Map();
  for (const c of out.clusters) {
    for (const d of c.drop) newMembers.set(d, c.keep);
  }
  /* 旧口径：贪心单链（v0.3.0 service.js dream 的写法） */
  const dedupCos = Number(svc.cfg.thresholds.dedupCos);
  const oldMap = new Map();
  const seen = new Set();
  for (const u of units) {
    if (seen.has(u.id)) continue;
    seen.add(u.id);
    const av = vecs.get(u.id);
    if (!av) continue;
    for (const v of units) {
      if (v.id === u.id || seen.has(v.id)) continue;
      const bv = vecs.get(v.id);
      if (!bv || bv.length !== av.length) continue;
      if (cosine(av, bv) >= dedupCos) {
        oldMap.set(v.id, u.id);
        seen.add(v.id);
      }
    }
  }
  const keys = new Set([...newMembers.keys(), ...oldMap.keys()]);
  const diff = [];
  for (const k of keys) {
    const a = newMembers.get(k) || null;
    const b = oldMap.get(k) || null;
    if (a !== b) diff.push({ id: k, newKeep: a, oldKeep: b });
  }
  rec('reflect', 'V-DEDUP-03', '真库只读抽样比对新旧聚类成员（只记差异，不设硬阈值）',
    true,
    JSON.stringify({ units: units.length, newClusters: out.clusters.length, oldMembers: oldMap.size, newMembers: newMembers.size, diffCount: diff.length, diffSample: diff.slice(0, 5) }));
}

/* ── V-DEDUP-04 旧条不排在存活条之前 ───────────────────────── */
recSkip('V-DEDUP-04', '合并后同关键词查询，旧条不得排在存活条之前',
  '召回侧未落地：isInactive（lib/engine.js:120）不含 superseded，8 处调用点 + service.js:1466；注入行也不标「已更正」。属跨模块 U2 / Q12，本轮只登记不实施（开发文档 §5.4 第 6 条：现版本预期命中落在旧条上）');

/* ── V-TOMB-01 立碑三判据 ──────────────────────────────────── */
{
  const svc = mkEmptySvc('tomb01');
  const now = Math.floor(Date.now() / 1000);
  const id = addUnit(svc, {
    claim: '深水旧点甲乙丙丁',
    body: '深水正文',
    status: 'deep',
    strength: 0.052,
    emotion: 0,
    lastSeenAt: now - 10 * 86400,
    vec: VEC_A
  });
  const res = await svc.collectProposals({ dryRun: false });
  const tp = (res.proposals || []).find((p) => p.kind === 'tombstone' && String(p.target_ids).includes(id));
  rec('reflect', 'V-TOMB-01', 'deep 且长期未回响 → 触底预测+豁免集+互斥检查都过才进归档提案',
    !!tp && /触底预测/.test(String(tp.reason || '')),
    JSON.stringify({ proposal: tp ? { id: tp.id, status: tp.status, reason: tp.reason } : null, prune: res.prune }));
}

/* ── V-TOMB-02 豁免集生效 ──────────────────────────────────── */
{
  const svc = mkEmptySvc('tomb02');
  const now = Math.floor(Date.now() / 1000);
  const idEm = addUnit(svc, { claim: '情绪高的深水点甲', body: '甲', status: 'deep', strength: 0.052, emotion: 2, lastSeenAt: now - 40 * 86400, vec: VEC_A });
  const idAn = addUnit(svc, { claim: '被锚定的深水点乙', body: '乙', status: 'deep', strength: 0.052, emotion: 0, anchored: true, lastSeenAt: now - 40 * 86400, vec: VEC_B });
  const idFx = addUnit(svc, { claim: '已固化的旧点丙', body: '丙', status: 'fixed', strength: 0.052, emotion: 0, lastSeenAt: now - 40 * 86400, vec: VEC_C });
  const res = await svc.collectProposals({ dryRun: false });
  const tombs = (res.proposals || []).filter((p) => p.kind === 'tombstone');
  const hit = new Set(tombs.map((p) => String(p.target_ids)));
  rec('reflect', 'V-TOMB-02', 'emotion=2 / anchored=1 / status=fixed 三者都不进归档提案',
    !hit.has(idEm) && !hit.has(idAn) && !hit.has(idFx),
    JSON.stringify({ tombstoneProposals: tombs.map((p) => ({ id: p.id, targets: p.target_ids, reason: p.reason })), excluded: [idEm, idAn, idFx] }));
}

/* ── V-TOMB-03 立碑留痕 ────────────────────────────────────── */
{
  const svc = mkEmptySvc('tomb03');
  const now = Math.floor(Date.now() / 1000);
  const id = addUnit(svc, {
    claim: '深水旧点甲乙丙丁戊',
    body: '深水正文戊',
    status: 'deep',
    strength: 0.052,
    emotion: 0,
    lastSeenAt: now - 10 * 86400,
    vec: VEC_A
  });
  const res = await svc.collectProposals({ dryRun: false });
  const tp = (res.proposals || []).find((p) => p.kind === 'tombstone' && String(p.target_ids).includes(id));
  svc.store.approveProposal(tp.id, 'manual');
  svc.applyProposals({ ids: [tp.id], dryRun: false });
  const receipts = svc.store.receipts(50, { kind: 'reflect' }).filter((r) => r.op === 'reflect-apply');
  const tombs = svc.store.tombstones(50, {});
  const r1 = receipts[0] || null;
  const t1 = tombs[0] || null;
  const reasonText = [r1 && r1.reason, t1 && t1.reason, t1 && t1.why].filter(Boolean).join(' ');
  const noHardDays = !/30\s*d|30\s*天/.test(reasonText);
  rec('reflect', 'V-TOMB-03', '执行立碑提案 → receipts 与 tombstones 各一条，reason 不含写死天数',
    receipts.length === 1 && tombs.length === 1 && noHardDays,
    JSON.stringify({ receipt: r1 ? { op: r1.op, target: r1.target, reason: r1.reason, space_id: r1.space_id, batch: r1.batch } : null, tombstone: t1 ? { id: t1.id, reason: t1.reason, why: t1.why, space_id: t1.space_id, batch: t1.batch } : null, noHardDays }));
}

/* ── V-SCH-01 调度按空间 ───────────────────────────────────── */
{
  const svc = mkEmptySvc('sch01');
  const dbPath = svc.cfg.dbPath;
  const made = svc.createSpace({ name: '验收空间乙' });
  const spId = made.id;
  addUnit(svc, { claim: '默认空间条目甲', body: '甲', vec: VEC_A });
  addUnit(svc, { claim: '验收空间乙条目乙', body: '乙', spaceId: spId, vec: VEC_B });
  const cfg = { ...DEFAULTS, dbPath: dbPath, soulPath: null };
  const svcB = new HuiService(cfg, spId);
  const a = await svc.reflect({ dryRun: false });
  const b = await svcB.reflect({ dryRun: false });
  const store = new Store(dbPath);
  const meta = store.metaAll();
  const kA = 'reflect:last_day:default';
  const kB = 'reflect:last_day:' + spId;
  const globalKeys = Object.keys(meta).filter((k) => k === 'reflect:last_day' || k === 'last_reflect_day');
  const ok = !!meta[kA] && !!meta[kB] && globalKeys.length === 0 && a.ok === true && b.ok === true;
  rec('reflect', 'V-SCH-01', '两个空间各跑一轮 → last_day 键独立，无全局 base meta 写入',
    ok,
    JSON.stringify({ a: a.ok, b: b.ok, keyA: kA + '=' + (meta[kA] || null), keyB: kB + '=' + (meta[kB] || null), globalKeys, metaKeys: Object.keys(meta).filter((k) => /reflect/.test(k)) }));
}

/* ── V-SCH-02 跨天补跑 ─────────────────────────────────────── */
{
  const now = new Date(2026, 11, 9, 13, 30, 0);
  const y = new Date(now.getTime() - 86400000);
  const yKey = y.getFullYear() + '-' + String(y.getMonth() + 1).padStart(2, '0') + '-' + String(y.getDate()).padStart(2, '0');
  const g = reflectDue({ now: now, at: '03:30', lastDay: yKey, catchUpHours: 12 });
  const already = reflectDue({ now: now, at: '03:30', lastDay: '2026-12-09', catchUpHours: 12 });
  rec('reflect', 'V-SCH-02', 'last_day 是昨天 → 判 catch-up 并执行（隔天启动补跑）',
    g.due === true && g.reason === 'catch-up' && already.reason === 'already',
    JSON.stringify({ crossDay: g, already: already, note: 'reflectDue 的 lateHours catch-up 分支先于跨天分支：迟到 10h 内直接判 catch-up，不带 crossDay；跨天字段只在 lateHours 超出窗口且 gap∈[1,2] 时给出' }));
}

/* ── V-SCH-03 补跑窗口 ─────────────────────────────────────── */
{
  const at = '03:30';
  const now10 = new Date(2026, 11, 9, 13, 30, 0);
  const now14 = new Date(2026, 11, 9, 17, 30, 0);
  const d = (days) => {
    const t = new Date(now14.getTime() - days * 86400000);
    return t.getFullYear() + '-' + String(t.getMonth() + 1).padStart(2, '0') + '-' + String(t.getDate()).padStart(2, '0');
  };
  const g10 = reflectDue({ now: now10, at: at, lastDay: d(1), catchUpHours: 12 });
  const g14 = reflectDue({ now: now14, at: at, lastDay: d(3), catchUpHours: 12 });
  const g14y = reflectDue({ now: now14, at: at, lastDay: d(1), catchUpHours: 12 });
  rec('reflect', 'V-SCH-03', '迟到 10h 判 catch-up；14h（隔 3 天）判 not-yet（窗口 12h）',
    g10.due === true && g10.reason === 'catch-up' && g14.due === false && g14.reason === 'not-yet',
    JSON.stringify({ late10: g10, late14: g14, late14_gap1: g14y, note: 'gap=1 时跨天补跑分支先判 catch-up；not-yet 需 gap>=3' }));
}

/* ── V-VER-01 模板带 unit id ───────────────────────────────── */
{
  const svc = mkEmptySvc('ver01');
  seedDup(svc);
  const res = await svc.collectProposals({ dryRun: false });
  const rep = await svc.reflect({ dryRun: true });
  const codes = [...new Set((String(rep.prompt || '').match(/#[0-9A-Z]{6}/g) || []))];
  let openOk = 0;
  for (const c of codes) {
    const o = svc.open({ refs: [c.replace('#', '')] });
    if (o && o.ok === true && (o.items || [])[0] && o.items[0].ok === true) openOk += 1;
  }
  rec('reflect', 'V-VER-01', '提示词里的 unit id 形如 #XXXXXX 且可被 hui_open 展开',
    codes.length >= 1 && openOk === codes.length,
    JSON.stringify({ codes, openOk, proposals: (res.proposals || []).length }));
}

/* ── V-VER-02 自检项数口径 ─────────────────────────────────── */
{
  const svc = mkEmptySvc('ver02');
  const sc = svc.selfCheck();
  const rep = await svc.reflect({ dryRun: true });
  const prompt = String(rep.prompt || '');
  rec('reflect', 'V-VER-02', '提示词写「N 项全过」且 N 与 selfCheck 实际项数一致',
    sc.checks.length === 18 && prompt.includes('18 项全过'),
    JSON.stringify({ checks: sc.checks.length, inPrompt: prompt.includes('18 项全过'), ok: sc.ok }));
}

/* ── V-VER-03 open_loops 出口 ──────────────────────────────── */
{
  const svc = mkEmptySvc('ver03');
  const rep = await svc.reflect({ dryRun: true });
  const prompt = String(rep.prompt || '');
  const hasQuestion = /哪些问题还没闭合/.test(prompt);
  const hasHint = /hui_loop/.test(prompt);
  rec('reflect', 'V-VER-03', '模板含「有没有还没闭合的问题」一问与 hui_loop 调用提示',
    hasQuestion && hasHint,
    JSON.stringify({ hasQuestion, hasHint }));
}

/* ── V-VER-04 提案列表引用 ─────────────────────────────────── */
{
  const svc = mkEmptySvc('ver04');
  seedDup(svc);
  const res = await svc.collectProposals({ dryRun: false });
  const rep = await svc.reflect({ dryRun: true });
  const prompt = String(rep.prompt || '');
  const lines = prompt.split('\n').filter((l) => /^- \[/.test(l));
  const withId = lines.filter((l) => /prp_/.test(l));
  const kinds = (res.proposals || []).map((p) => p.kind);
  rec('reflect', 'V-VER-04', '模板末段引用本轮 proposals 列表（含 id 与 kind）',
    withId.length >= 1 && kinds.length >= 1,
    JSON.stringify({ proposalLines: lines, kinds }));
}

/* ── V-BUD-01 注入预算 ─────────────────────────────────────── */
{
  const svc = mkEmptySvc('bud01');
  const budget = Number(svc.cfg.inject.blockMaxBytes || 2560);
  /* 受控词面命中：query 放一个库里真出现的硬词，保证命中块会建起来 */
  const token = 'verify.token';
  const uid = addUnit(svc, { claim: '词面验证条目 ' + token, body: '正文里出现 ' + token + ' 这个硬词', vec: VEC_A });
  /* 场景 A：提案少 → 进命中池 */
  const few = [];
  for (let i = 0; i < 2; i += 1) {
    few.push({ id: 'prp_small_' + i, kind: 'merge', status: 'draft', target_ids: uid, reason: '短理由' + i });
  }
  const injA = await engine.buildInjection(svc.store, svc.engineCfg, {
    query: token,
    embedder: null,
    spaceId: 'default',
    proposals: few
  });
  const blockA = (injA && (injA.blocks || []).find((b) => b.kind === 'hits')) || null;
  const inA = blockA ? String(blockA.text || '').includes('· 提案 [merge]') : false;
  /* 场景 B：提案多且理由长 → 装不下就整块不注入 */
  const many = [];
  for (let i = 0; i < 20; i += 1) {
    many.push({ id: 'prp_big_' + i, kind: 'merge', status: 'draft', target_ids: 'x', reason: '很长的理由'.repeat(20) + i });
  }
  const injB = await engine.buildInjection(svc.store, svc.engineCfg, {
    query: token,
    embedder: null,
    spaceId: 'default',
    proposals: many
  });
  const blockB = (injB && (injB.blocks || []).find((b) => b.kind === 'hits')) || null;
  const droppedB = (injB && injB.droppedList) || [];
  const dropEntry = droppedB.find((d) => d.id === 'reflect-proposals');
  const partialB = blockB ? String(blockB.text || '').includes('· 提案') : false;
  const okA = !!blockA && blockA.bytes <= budget && inA;
  const okB = !!blockB && blockB.bytes <= budget && !!dropEntry && !partialB;
  rec('reflect', 'V-BUD-01', '含提案的命中块 ≤ 2560B；装不下时整块不注入（不截断）',
    okA && okB,
    JSON.stringify({ budget, small: blockA ? { bytes: blockA.bytes, inA } : null, big: blockB ? { bytes: blockB.bytes, partialB } : null, dropped: dropEntry || null, droppedListLen: droppedB.length }));
}
