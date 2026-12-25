/**
 * 反思模块：提案生成（只读采集）+ 提案执行（八门顺序）。
 *
 * 落点（开发文档 §3.2–§3.4）：
 *   - collectProposals()  只读扫描 -> 产出 merge / tombstone / rephrase / conflict 四类提案
 *   - executeProposals()  八门顺序执行器；任一门不过，整条拒执行（不部分执行）
 *   - 阈值一律来自 cfg.thresholds（阈值单一来源，代码里不留字面量）
 *   - 判据只调用 lib/conflict.js 与 lib/decay.js，不复制实现（F4）
 *   - 反思路径一律不写 strength（权重只归回放，O8 F8）
 */

import { THRESHOLD_DEFAULTS } from './config.js';
import { cosine } from './embedder.js';
import { claimEquivalent, factValueConflict } from './conflict.js';
import { calculateLambdaEff } from './decay.js';

// 失败码统一放 guard.js（回放 21 条与反思 16 条分表，验收按码断言）
import { REFLECT_FAIL_CODES } from './guard.js';

export { REFLECT_FAIL_CODES };

/** status 取值域（O18）：'merged' 只作别名，不落库 */
export const UNIT_STATUS_DOMAIN = ['live', 'deep', 'fixed', 'superseded', 'tombstone'];
export const STATUS_ALIAS = { merged: 'superseded' };

/** 每类提案允许写入的字段（O8 · F5 白名单） */
export const PROPOSAL_FIELD_ALLOW = {
  merge: ['status', 'superseded_by'],
  tombstone: ['status'],
  rephrase: ['claim'],
  conflict: ['needs_review', 'needs_review_reason', 'needs_review_at']
};

/** 提案状态取值域（Q5） */
export const PROPOSAL_STATUS = ['draft', 'approved', 'applied', 'rejected', 'stale', 'expired'];

/** 提案类型取值域 */
export const PROPOSAL_KINDS = ['merge', 'tombstone', 'rephrase', 'conflict'];

const SEC_DAY = 86400;
const HOURS_PER_DAY = 24;

function nowSec() {
  return Math.floor(Date.now() / 1000);
}

function th(cfg, key) {
  const t = (cfg && cfg.thresholds) || {};
  const v = Number(t[key]);
  return Number.isFinite(v) ? v : Number(THRESHOLD_DEFAULTS[key]);
}

function parseJson(text, fallback) {
  try {
    const v = JSON.parse(text || '');
    return v && typeof v === 'object' ? v : fallback;
  } catch {
    return fallback;
  }
}

/** 单元快照（F7 一致性比对用） */
export function unitSnapshot(unit) {
  return {
    id: unit.id,
    claim: String(unit.claim || ''),
    body: String(unit.body || '').slice(0, 900),
    body_sha: unit.body_sha || '',
    status: String(unit.status || 'live'),
    strength: Number(unit.strength || 0),
    superseded_by: unit.superseded_by || null
  };
}

export function snapshotMatches(snap, unit) {
  if (!snap || !unit) return false;
  const cur = unitSnapshot(unit);
  return (
    snap.status === cur.status &&
    (snap.body_sha || '') === cur.body_sha &&
    snap.claim === cur.claim &&
    Number(snap.strength) === cur.strength &&
    (snap.superseded_by || null) === cur.superseded_by
  );
}

/* ─── 立碑判据（O10） ─────────────────────────────────────────── */

/**
 * 立碑三判据的前两项：触底预测 + 豁免集。
 * 第三项（互斥检查）在采集侧做，命中只打标不归档。
 * tombstoneSilentDays 只作兜底（静默超期也允许提案）。
 */
export function tombstoneEligibility(unit, cfg, now = nowSec()) {
  const floor = th(cfg, 'strengthFloor');
  const silentLimit = th(cfg, 'tombstoneSilentDays');
  const status = String(unit.status || 'live');
  if (status !== 'deep') {
    return { eligible: false, reason: 'status=' + status + '（立碑只对 deep 生效）' };
  }
  if (Number(unit.emotion || 0) >= 1) return { eligible: false, reason: '豁免集：emotion>=1' };
  if (Number(unit.anchored || 0) === 1) return { eligible: false, reason: '豁免集：anchored=1' };
  const last = Number(unit.last_seen_at || unit.encoded_at || 0);
  const silentDays = last ? (now - last) / SEC_DAY : 0;
  const lambda = calculateLambdaEff({ emotion: Number(unit.emotion || 0) }, []);
  const s = Number(unit.strength || 0);
  const daysToFloor = lambda > 0 && s > floor ? Math.log(s / floor) / lambda / HOURS_PER_DAY : 0;
  const predictedHit = daysToFloor <= silentLimit;
  const silentFallback = silentDays >= silentLimit;
  if (!predictedHit && !silentFallback) {
    return {
      eligible: false,
      reason:
        '触底预测 ' +
        daysToFloor.toFixed(1) +
        ' 天（阈值 ' +
        silentLimit +
        ' 天），静默 ' +
        silentDays.toFixed(1) +
        ' 天',
      daysToFloor,
      silentDays
    };
  }
  return {
    eligible: true,
    reason:
      '触底预测 ' +
      daysToFloor.toFixed(1) +
      ' 天 · 静默 ' +
      silentDays.toFixed(1) +
      ' 天 · 判据 ' +
      (predictedHit ? '触底预测' : '静默兜底'),
    daysToFloor,
    silentDays,
    predictedHit,
    silentFallback
  };
}

/* ─── 候选层 + 判定层（O7） ────────────────────────────────────── */

/**
 * 候选层：向量近邻 topK + claimEquivalent 双条件 -> O(n*K)
 * 判定层：并查集聚合 + 逐对闭包复核（簇内每对都 >= dedupCos 才成簇，否则切开）
 */
export function clusterUnits(units, vecs, cfg) {
  const dedupCos = th(cfg, 'dedupCos');
  const topK = th(cfg, 'reflectCandidateTopK');
  const parent = new Map();
  const find = (x) => {
    while (parent.get(x) !== x) {
      parent.set(x, parent.get(parent.get(x)));
      x = parent.get(x);
    }
    return x;
  };
  const union = (x, y) => {
    const rx = find(x);
    const ry = find(y);
    if (rx !== ry) parent.set(rx, ry);
  };
  for (const u of units) parent.set(u.id, u.id);

  const pairs = new Map();
  for (const a of units) {
    const av = vecs.get(a.id);
    if (!av || !av.length) continue;
    const scored = [];
    for (const b of units) {
      if (b.id === a.id) continue;
      const bv = vecs.get(b.id);
      if (!bv || !bv.length || bv.length !== av.length) continue;
      const c = cosine(av, bv);
      if (c >= dedupCos) scored.push([b, c]);
    }
    scored.sort((x, y) => y[1] - x[1]);
    for (const pair of scored.slice(0, topK)) {
      const b = pair[0];
      const c = pair[1];
      const pk = a.id < b.id ? a.id + '|' + b.id : b.id + '|' + a.id;
      if (!pairs.has(pk)) {
        pairs.set(pk, {
          a: a.id,
          b: b.id,
          cos: c,
          equivalent: claimEquivalent(a.claim, b.claim)
        });
      }
    }
  }
  for (const p of pairs.values()) if (p.equivalent) union(p.a, p.b);

  const groups = new Map();
  for (const u of units) {
    const r = find(u.id);
    if (!groups.has(r)) groups.set(r, []);
    groups.get(r).push(u);
  }

  const sim = (x, y) => {
    const vx = vecs.get(x);
    const vy = vecs.get(y);
    if (!vx || !vy || vx.length !== vy.length) return 0;
    return cosine(vx, vy);
  };

  const clusters = [];
  for (const g of groups.values()) {
    if (g.length < 2) continue;
    const rest = [...g];
    while (rest.length) {
      const seed = rest.shift();
      const sub = [seed];
      const left = [];
      for (const cand of rest) {
        let all = true;
        for (const m of sub) {
          if (sim(cand.id, m.id) < dedupCos) {
            all = false;
            break;
          }
        }
        if (all) sub.push(cand);
        else left.push(cand);
      }
      rest.length = 0;
      rest.push(...left);
      if (sub.length < 2) continue;
      const keep = [...sub].sort((x, y) => {
        const lx = String(x.claim || '').length;
        const ly = String(y.claim || '').length;
        if (lx !== ly) return lx - ly;
        return Number(y.strength || 0) - Number(x.strength || 0);
      })[0];
      const drop = sub.filter((x) => x.id !== keep.id);
      clusters.push({
        keep: keep.id,
        keepClaim: keep.claim,
        drop: drop.map((d) => d.id),
        size: sub.length,
        cos: Number(sim(keep.id, drop[0].id) || 0)
      });
    }
  }
  return { clusters, pairs };
}

/* ─── 提案生成（O6 / O17 / O19） ───────────────────────────────── */

/**
 * chat 缩句：单独包一层，便于降级。embedder.chat 返回纯文本。
 */
export async function rephraseClaim(embedder, claim, maxChars) {
  if (!embedder || typeof embedder.chat !== 'function') return null;
  const prompt =
    '把下面这句记忆主张改写成更短更准的一句话，不超过 ' +
    maxChars +
    ' 字，只输出改写结果本身：\n' +
    String(claim || '');
  const raw = await embedder.chat(prompt, { maxTokens: 120 });
  const text = String(raw == null ? '' : raw).trim();
  if (!text) return null;
  const first = text.split('\n').map((s) => s.trim()).filter(Boolean)[0] || '';
  const cleaned = first.replace(/^[\"'「『]+|[\"'」』]+$/g, '').trim();
  if (!cleaned) return null;
  if (cleaned.length > maxChars) return null;
  return cleaned;
}

/**
 * 只读采集：产出四类提案（不写库；写库由调用方决定）。
 * 返回 { proposals, clusters, prune, longClaims, conflicts, degraded }。
 */
export async function collectProposals({
  store,
  cfg,
  spaceId = 'default',
  now = nowSec(),
  embedder = null,
  autoApproveKinds = null,
  includeRephrase = true,
  batch = null
} = {}) {
  const dedupCos = th(cfg, 'dedupCos');
  const longChars = th(cfg, 'longClaimChars');
  const autoKinds = Array.isArray(autoApproveKinds)
    ? autoApproveKinds.map(String)
    : cfg && cfg.reflect && Array.isArray(cfg.reflect.autoApproveKinds)
      ? cfg.reflect.autoApproveKinds.map(String)
      : [];
  const batchNo =
    batch == null
      ? Number(typeof store.peekReplaySeq === 'function' ? store.peekReplaySeq() : 0)
      : Number(batch);

  const units = (store.allUnits() || []).filter(
    (u) => !['tombstone', 'superseded'].includes(String(u.status || 'live'))
  );
  const vecs = new Map((store.allVectors() || []).map((r) => [r.id, r.vec]));
  const { clusters, pairs } = clusterUnits(units, vecs, cfg);

  const proposals = [];
  const used = new Set();
  let seq = 0;
  const mk = (kind, targetIds, after, reason, extra = {}) => {
    const key = kind + '|' + targetIds.join(',');
    if (used.has(key)) return null;
    used.add(key);
    const targets = targetIds.map((id) => store.getUnit(id)).filter(Boolean);
    const before =
      targets.length === 1 ? unitSnapshot(targets[0]) : { units: targets.map(unitSnapshot) };
    seq += 1;
    const p = {
      id: 'prp_' + kind + '_' + batchNo + '_' + seq,
      space_id: spaceId,
      batch: batchNo,
      kind,
      target_ids: targetIds.join(','),
      before_json: JSON.stringify(before),
      after_json: JSON.stringify(after || {}),
      reason: String(reason || '').slice(0, 400),
      status: 'draft',
      created_at: now,
      decided_by: null,
      decided_at: null,
      applied_at: null,
      receipt_id: null
    };
    Object.assign(p, extra);
    return p;
  };

  // (1) 合并提案：旧条 -> 新条（superseded_by 指向存活条；正文不动、强度不动）
  for (const c of clusters) {
    for (const dropId of c.drop) {
      const p = mk(
        'merge',
        [dropId],
        { status: 'superseded', superseded_by: c.keep },
        'cos=' +
          c.cos.toFixed(3) +
          ' >= ' +
          dedupCos +
          ' 且语义等价 · 存活条 ' +
          c.keep
      );
      if (p) proposals.push(p);
    }
  }

  // (2) 立碑提案：三判据（触底预测 + 豁免集 + 互斥检查）
  const prune = [];
  for (const u of units) {
    const check = tombstoneEligibility(u, cfg, now);
    if (!check.eligible) continue;
    let conflict = null;
    for (const o of units) {
      if (o.id === u.id) continue;
      const fc = factValueConflict(u, o);
      if (fc && fc.conflict) {
        conflict = { other: o.id, types: fc.types || [] };
        break;
      }
    }
    if (conflict) {
      const p = mk(
        'conflict',
        [u.id],
        {
          needs_review: 1,
          needs_review_reason:
            '立碑前互斥：与 ' + conflict.other + ' 冲突（' + conflict.types.join('/') + '）',
          needs_review_at: now
        },
        '立碑判据命中但与 ' + conflict.other + ' 互斥 -> 只打标不归档'
      );
      if (p) proposals.push(p);
      prune.push({ id: u.id, claim: u.claim, blocked: true, reason: '与 ' + conflict.other + ' 互斥' });
      continue;
    }
    const p = mk('tombstone', [u.id], { status: 'tombstone' }, check.reason);
    if (p) proposals.push(p);
    prune.push({ id: u.id, claim: u.claim, blocked: false, reason: check.reason });
  }

  // (3) 冲突提案（O19）：只打标，不合并
  const conflicts = [];
  for (const pr of pairs.values()) {
    if (pr.equivalent) continue;
    const a = store.getUnit(pr.a);
    const b = store.getUnit(pr.b);
    if (!a || !b) continue;
    const fc = factValueConflict(a, b);
    if (!fc || !fc.conflict) continue;
    conflicts.push({ a: pr.a, b: pr.b, types: fc.types || [] });
    const p = mk(
      'conflict',
      [pr.a, pr.b],
      {
        needs_review: 1,
        needs_review_reason: '与 ' + pr.b + ' 冲突（' + (fc.types || []).join('/') + '）',
        needs_review_at: now
      },
      'cos=' + pr.cos.toFixed(3) + ' 且互斥值冲突 -> 只打标待复核'
    );
    if (p) proposals.push(p);
  }

  // (4) 长主张缩句（O17）：走 chat 模型；缺模型 -> degraded
  const longClaims = [];
  let degraded = false;
  for (const u of units) {
    const len = String(u.claim || '').length;
    if (len <= longChars) continue;
    longClaims.push({ id: u.id, claim: u.claim, len });
    if (!includeRephrase) continue;
    let candidate = null;
    try {
      candidate = await rephraseClaim(embedder, u.claim, longChars);
    } catch {
      candidate = null;
    }
    if (!candidate) {
      degraded = true;
      const p = mk(
        'rephrase',
        [u.id],
        { claim: '' },
        '主张 ' + len + ' 字 > ' + longChars + ' · 缺 chat 模型，降级只报告不执行',
        { degraded: true }
      );
      if (p) proposals.push(p);
      continue;
    }
    const p = mk(
      'rephrase',
      [u.id],
      { claim: candidate },
      '主张 ' + len + ' 字 > ' + longChars + ' · 缩句候选：' + candidate
    );
    if (p) proposals.push(p);
  }

  // 自动批准：只有 cfg.reflect.autoApproveKinds 里的类型（Q1=B：合并与立碑必须人批）
  for (const p of proposals) {
    if (p.degraded) continue;
    if (autoKinds.includes(p.kind)) {
      p.status = 'approved';
      p.decided_by = 'auto';
      p.decided_at = now;
    }
  }

  return { proposals, clusters, prune, longClaims, conflicts, degraded };
}

/* ─── 执行器（O8 / O9 / O10） ───────────────────────────────────── */

function fail(code, detail) {
  return { ok: false, code, detail: String(detail || '') };
}

/**
 * 八门顺序执行器：
 *   F6 批准门 -> F7 快照一致 -> F5 字段白名单 -> F8 权重须在回放事务内 ->
 *   F9 状态取值域 -> F18 立碑三判据 -> F3 冲突不合并 -> F20 不闭合 open_loop
 */
export function executeProposal({
  store,
  cfg,
  proposal,
  dryRun = true,
  now = nowSec(),
  decidedBy = null
} = {}) {
  if (!proposal) return fail('proposal_not_found', '提案不存在');
  // 幂等短路：已执行过的不再落第二条
  if (proposal.applied_at) {
    return {
      ok: true,
      skipped: true,
      code: 'proposal_already_applied',
      detail: '同 batch 重跑不产生第二条 applied'
    };
  }
  const kind = String(proposal.kind || '');

  // F6 批准门
  if (String(proposal.status || '') !== 'approved') {
    return fail('proposal_not_approved', 'status=' + proposal.status + '（合并与立碑必须人批）');
  }

  const before = parseJson(proposal.before_json, {});
  const after = parseJson(proposal.after_json, null);
  if (!after) return fail('proposal_stale', 'after_json 解析失败');

  // F5 字段白名单
  const allowed = PROPOSAL_FIELD_ALLOW[kind] || [];
  if (!allowed.length) return fail('proposal_field_not_allowed', '未知提案类型 ' + kind);
  for (const k of Object.keys(after)) {
    if (!allowed.includes(k)) {
      return fail('proposal_field_not_allowed', '字段 ' + k + ' 不在 ' + kind + ' 白名单');
    }
  }
  // F1 正文不可改写
  if ('body' in after || 'body_sha' in after) {
    return fail('reflect_body_mutated', '提案不得改写正文');
  }
  // F8 权重只在回放事务内 -> 反思路径一律不写 strength
  if ('strength' in after) {
    return fail('reflect_strength_mutated', '反思路径不得写 strength（交给回放）');
  }
  // F9 status 取值域
  if ('status' in after) {
    const st = STATUS_ALIAS[after.status] || after.status;
    if (!UNIT_STATUS_DOMAIN.includes(st)) {
      return fail('reflect_status_invalid', 'status=' + after.status);
    }
    after.status = st;
  }
  // F20 不自动闭合 open_loop
  for (const k of Object.keys(after)) {
    if (/loop/i.test(k)) {
      return fail('reflect_closed_open_loop', '提案不得闭合 open_loop（字段 ' + k + '）');
    }
  }

  const targetIds = String(proposal.target_ids || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  if (kind === 'merge') {
    const drop = targetIds[0] ? store.getUnit(targetIds[0]) : null;
    const keepId = after.superseded_by;
    if (!drop) return fail('proposal_stale', '目标不存在');
    if (!keepId) return fail('proposal_supersede_direction', '缺替代指向');
    const keep = store.getUnit(keepId);
    if (!keep) return fail('proposal_supersede_direction', '替代目标不存在');
    if (keep.id === drop.id) return fail('proposal_supersede_direction', '替代方向自指');
    if (String(keep.status || '') === 'superseded') {
      return fail('proposal_supersede_direction', '替代目标已被替代（方向不一致）');
    }
    // F7 快照一致
    if (before && before.id && !snapshotMatches(before, drop)) {
      return fail('proposal_stale', '目标已变化（快照不一致）');
    }
    // F3 冲突不合并
    const fc = factValueConflict(drop, keep);
    if (fc && fc.conflict) {
      return fail('conflict_entry_split', '冲突项不合并：' + (fc.types || []).join('/'));
    }
    if (dryRun) {
      return {
        ok: true,
        dryRun: true,
        code: 'reflect_dryrun_mutated',
        detail: '试算：只报告不落库',
        would: { op: 'merge', drop: drop.id, keep: keep.id }
      };
    }
    store.patchUnit(drop.id, { status: 'superseded', superseded_by: keep.id });
    store.addReceipt({
      op: 'reflect-apply',
      target: drop.id,
      before: {
        status: before && before.status ? before.status : drop.status,
        body: String(drop.body || '').slice(0, 900),
        strength: Number(drop.strength || 0)
      },
      after: { status: 'superseded', superseded_by: keep.id },
      reason: '反思合并 · ' + String(proposal.reason || '').slice(0, 200),
      dryRun: false,
      batch: proposal.batch,
      spaceId: proposal.space_id,
      kind: 'reflect'
    });
    return { ok: true, op: 'merge', drop: drop.id, keep: keep.id };
  }

  if (kind === 'tombstone') {
    const u = targetIds[0] ? store.getUnit(targetIds[0]) : null;
    if (!u) return fail('proposal_stale', '目标不存在');
    if (before && before.id && !snapshotMatches(before, u)) {
      return fail('proposal_stale', '目标已变化（快照不一致）');
    }
    // F18 立碑三判据
    const check = tombstoneEligibility(u, cfg, now);
    if (!check.eligible) return fail('reflect_tombstone_criteria', check.reason);
    if (dryRun) {
      return {
        ok: true,
        dryRun: true,
        code: 'reflect_dryrun_mutated',
        detail: '试算：只报告不落库',
        would: { op: 'tombstone', id: u.id }
      };
    }
    store.archiveUnit(u.id, {
      reason: 'reflect: ' + String(proposal.reason || '').slice(0, 160),
      batch: proposal.batch,
      spaceId: proposal.space_id
    });
    store.addReceipt({
      op: 'reflect-apply',
      target: u.id,
      before: {
        status: u.status,
        body: String(u.body || '').slice(0, 900),
        strength: Number(u.strength || 0)
      },
      after: { status: 'tombstone' },
      reason: '反思立碑 · ' + String(proposal.reason || '').slice(0, 200),
      dryRun: false,
      batch: proposal.batch,
      spaceId: proposal.space_id,
      kind: 'reflect'
    });
    return { ok: true, op: 'tombstone', id: u.id };
  }

  if (kind === 'rephrase') {
    const u = targetIds[0] ? store.getUnit(targetIds[0]) : null;
    if (!u) return fail('proposal_stale', '目标不存在');
    const claim = String(after.claim || '').trim();
    if (!claim) return fail('proposal_stale', '缩句候选为空');
    if (before && before.id && !snapshotMatches(before, u)) {
      return fail('proposal_stale', '目标已变化（快照不一致）');
    }
    if (dryRun) {
      return {
        ok: true,
        dryRun: true,
        code: 'reflect_dryrun_mutated',
        detail: '试算：只报告不落库',
        would: { op: 'rephrase', id: u.id, claim }
      };
    }
    store.patchUnit(u.id, { claim });
    store.addReceipt({
      op: 'reflect-apply',
      target: u.id,
      before: { claim: String(u.claim || '') },
      after: { claim },
      reason: '反思缩句 · ' + String(proposal.reason || '').slice(0, 200),
      dryRun: false,
      batch: proposal.batch,
      spaceId: proposal.space_id,
      kind: 'reflect'
    });
    return { ok: true, op: 'rephrase', id: u.id, claim };
  }

  if (kind === 'conflict') {
    // 冲突只打标、不合并；两边都标（V-LAW-04：两条都保留、都挂待复核）
    const targets = targetIds.map((id) => store.getUnit(id)).filter(Boolean);
    if (!targets.length) return fail('proposal_stale', '目标不存在');
    if (dryRun) {
      return {
        ok: true,
        dryRun: true,
        code: 'reflect_dryrun_mutated',
        detail: '试算：只报告不落库',
        would: { op: 'conflict', ids: targets.map((t) => t.id) }
      };
    }
    for (const t of targets) {
      store.patchUnit(t.id, {
        needs_review: 1,
        needs_review_reason: String(after.needs_review_reason || '冲突待复核'),
        needs_review_at: now
      });
    }
    store.addReceipt({
      op: 'reflect-apply',
      target: targets[0].id,
      before: { status: targets[0].status, needs_review: Number(targets[0].needs_review || 0) },
      after: { needs_review: 1, ids: targets.map((t) => t.id) },
      reason: '反思冲突打标 · ' + String(proposal.reason || '').slice(0, 200),
      dryRun: false,
      batch: proposal.batch,
      spaceId: proposal.space_id,
      kind: 'reflect'
    });
    return { ok: true, op: 'conflict', id: targets[0].id, ids: targets.map((t) => t.id) };
  }

  return fail('proposal_field_not_allowed', '未知提案类型 ' + kind);
}

/** 批量执行：整条拒执行，绝不部分执行 */
export function executeProposals({
  store,
  cfg,
  ids = [],
  dryRun = true,
  now = nowSec(),
  decidedBy = null
} = {}) {
  const results = [];
  for (const id of ids) {
    const p = typeof store.getProposal === 'function' ? store.getProposal(id) : null;
    const r = executeProposal({ store, cfg, proposal: p, dryRun, now, decidedBy });
    results.push({ id, ...r });
    // F7：快照不一致 -> 提案标 stale（不再留着等人批一条作废的提案）
    if (!r.ok && r.code === 'proposal_stale' && typeof store.updateProposal === 'function') {
      store.updateProposal(id, { status: 'stale', reason: '快照不一致 · 提案作废' });
    }
    if (r.ok && !r.dryRun && !r.skipped && typeof store.updateProposal === 'function') {
      store.updateProposal(id, {
        status: 'applied',
        decided_by: decidedBy || (p && p.decided_by) || 'manual',
        decided_at: (p && p.decided_at) || now,
        applied_at: now,
        receipt_id: lastReceiptId(store)
      });
    }
  }
  const applied = results.filter((r) => r.ok && !r.dryRun && !r.skipped).length;
  const failed = results.filter((r) => !r.ok);
  return { ok: failed.length === 0, applied, failed: failed.length, results };
}

function lastReceiptId(store) {
  try {
    const row = store.db.prepare('SELECT id FROM receipts ORDER BY id DESC LIMIT 1').get();
    return row ? row.id : null;
  } catch {
    return null;
  }
}

/** 提案清理：stale/rejected/expired 超过 TTL 才清；approved/applied 永久留 */
export function pruneProposals({ store, cfg, now = nowSec() } = {}) {
  const ttl = th(cfg, 'reflectProposalTtlDays');
  const cutoff = now - ttl * SEC_DAY;
  try {
    const rows = store.db
      .prepare(
        "SELECT id FROM proposals WHERE status IN ('stale','rejected','expired') AND created_at < ?"
      )
      .all(cutoff);
    for (const r of rows) {
      store.db.prepare('DELETE FROM proposals WHERE id = ?').run(r.id);
    }
    return { pruned: rows.length, ttlDays: ttl };
  } catch {
    return { pruned: 0, ttlDays: ttl };
  }
}

/** 提案摘要（O16：进注入时整体落命中池预算内） */
export function proposalSummary(proposals, maxBytes = 2560) {
  const lines = [];
  let used = 0;
  for (const p of proposals || []) {
    const line =
      '- [' +
      p.kind +
      '] ' +
      String(p.reason || '').slice(0, 120) +
      '（' +
      p.status +
      '）';
    if (used + line.length > maxBytes) break;
    lines.push(line);
    used += line.length;
  }
  return { text: lines.join('\n'), bytes: used };
}

export default {
  REFLECT_FAIL_CODES,
  UNIT_STATUS_DOMAIN,
  STATUS_ALIAS,
  PROPOSAL_FIELD_ALLOW,
  PROPOSAL_STATUS,
  PROPOSAL_KINDS,
  unitSnapshot,
  snapshotMatches,
  tombstoneEligibility,
  clusterUnits,
  collectProposals,
  rephraseClaim,
  executeProposal,
  executeProposals,
  pruneProposals,
  proposalSummary
};
