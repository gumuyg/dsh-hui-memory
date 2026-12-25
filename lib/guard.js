/**
 * P1-G：写操作路径护栏。
 * 只允许落在「当前工作区」或 `~/.dsh` 下的数据目录；越界直接拒，不静默改写到别处。
 */
import { resolve, sep, isAbsolute } from 'node:path';
import { homedir } from 'node:os';

const DSH_HOME = resolve(homedir(), '.dsh');

const norm = (p) => resolve(String(p || '')).replace(/\\/g, '/').replace(/\/+$/, '');
const under = (child, parent) => {
  const c = norm(child).toLowerCase();
  const p = norm(parent).toLowerCase();
  return c === p || c.startsWith(p + '/');
};

/**
 * @returns {{ok:true, path:string} | {ok:false, code:'outside', error:string, path:string}}
 */
export function guardPath(target, { cwd = process.cwd(), extra = [] } = {}) {
  const raw = String(target || '').trim();
  if (!raw) return { ok: false, code: 'empty', error: '路径为空', path: '' };
  const abs = isAbsolute(raw) ? resolve(raw) : resolve(cwd, raw);
  const allow = [resolve(cwd), DSH_HOME, ...extra.map((x) => resolve(String(x)))];
  if (allow.some((root) => under(abs, root))) return { ok: true, path: abs };
  return {
    ok: false,
    code: 'outside',
    error: `路径不在白名单内：${abs}（只允许工作区 ${resolve(cwd)} 与 ${DSH_HOME} 下）`,
    path: abs
  };
}

/** 看起来像路径的字符串（盘符 / 斜杠开头 / 带分隔符的相对路径） */
export function looksLikePath(s) {
  const t = String(s || '').trim();
  if (!t || t.length > 400) return false;
  if (/^[A-Za-z]:[\\/]/.test(t)) return true;
  if (t.startsWith('\\\\') || t.startsWith('/')) return true;
  return t.includes(sep) && !t.includes('://') && !/\s{2,}/.test(t);
}


/* ─── 回放事务自检（回放模块 D 批） ─────────────────────────────────
 *
 * 14 条硬约束要在「live 落库之前」查一遍；任一条不过，整批不落库。
 * 失败码是稳定契约（验收套件按码断言），不在实现里改名字。
 */
export const REPLAY_FAIL_CODES = [
  'delete_not_allowed',          // 回放不许物理删除正文
  'tombstone_body_required',     // 归档条目必须还有正文
  'mutex_bypass_on_archive',     // 归档路径也要过互斥拦截
  'dream_touched_recall_pool',   // dream 不许动召回语料池
  'replay_batch_missing',        // 批次号缺失
  'receipt_space_missing',       // 执据缺空间
  'receipt_incomplete',          // 执据字段不全
  'obs_unconsumed_dropped',      // 未消费观测被静默丢
  'threshold_literal_hardcoded', // 阈值写死成字面量
  'link_threshold_conflict',     // 种子权重 ≤ 剪枝阈值（建边即自剪）
  'link_pruned_too_young',       // 保鲜期内的边被剪
  'dryrun_parity',               // 试算与落库结果不一致
  'conflict_entry_split',        // 冲突写入口分叉
  'dedup_inconsistent',          // 去重判据不一致
  'interference_fake',           // 干扰项系数没按 kind 分
  'batch_readback_failed',       // 批次回看看不到
  'archived_tool_failed',        // 归档清单取不到
  'receipt_archive_overreach',   // 执据归档越界（正文被连带清掉）
  'noop_in_changes',             // 变更里混进无变化的记录
  'quota_not_counted',           // 回放次数没计数
  'duplicate_fact_set'           // 固化事实自建了一份，和唯一源重复
];

/* ─── 反思模块失败码（反思模块 A–F 批） ─────────────────────────
 *
 * 反思侧的码独立成表：回放那 21 条是回放事务的契约，不混进来。
 * 断言方一律按码判定，不看文案。
 */
export const REFLECT_FAIL_CODES = [
  'proposal_not_found',
  'proposal_not_approved',
  'proposal_stale',
  'proposal_field_not_allowed',
  'reflect_strength_mutated',
  'reflect_status_invalid',
  'reflect_tombstone_criteria',
  'conflict_entry_split',
  'reflect_closed_open_loop',
  'proposal_supersede_direction',
  'reflect_body_mutated',
  'delete_not_allowed',
  'reflect_dryrun_mutated',
  'reflect_candidate_unbounded',
  'reflect_cluster_not_equivalent',
  'proposal_already_applied'
];

/**
 * 阈值字面量扫描：在「回放路径」的源码片段里找写死的阈值。
 * 只扫回放相关文件/函数，不扫全 lib（召回层与 3D 场景里有合法的同名字面量）。
 */
export function findThresholdLiterals(text, forbidden = null) {
  const list = forbidden || ['0.15', '0.05', '0.00002', '0.1', '0.5', '0.45'];
  const hits = [];
  const lines = String(text || '').split('\n');
  lines.forEach((line, i) => {
    // 注释行不算（解释性文字可以提阈值）
    const trimmed = line.trim();
    if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) return;
    for (const lit of list) {
      const re = new RegExp('(^|[^0-9.])' + lit.replace('.', '\\.') + '([^0-9]|$)');
      if (re.test(line)) {
        hits.push({ line: i + 1, literal: lit, text: trimmed.slice(0, 160) });
        break;
      }
    }
  });
  return hits;
}

/**
 * 回放事务自检。
 * ctx 字段（都可缺省，缺了就跳那条检查）：
 *   report / dryRun / unitsBefore / obsBefore / receipts / sourceTexts
 *   dryChanges / liveChanges / quota / mutexTargets / dreamTouched
 * @returns {{ok:boolean, failures:Array<{code:string,detail:string}>, checked:string[]}}
 */
export function replaySelfCheck(store, cfg, ctx = {}) {
  const th = (cfg && cfg.thresholds) || {};
  const failures = [];
  const checked = [];
  const fail = (code, detail) => failures.push({ code, detail: String(detail) });
  const num = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);

  const report = ctx.report || {};
  const dryRun = ctx.dryRun === true;

  // 1) 阈值字面量：回放路径不许写死阈值
  checked.push('threshold_literal_hardcoded');
  for (const src of ctx.sourceTexts || []) {
    const hits = findThresholdLiterals(src);
    if (hits.length) {
      fail('threshold_literal_hardcoded', hits.slice(0, 3).map((h) => h.literal + '@' + h.line).join(', '));
      break;
    }
  }

  // 2) 种子权重必须高于剪枝阈值（否则同轮建边即自剪）
  checked.push('link_threshold_conflict');
  const seedW = num(th.linkSeedW, 0.2);
  const pruneW = num(th.pruneMinW, 0.08);
  if (seedW <= pruneW) fail('link_threshold_conflict', 'linkSeedW(' + seedW + ') <= pruneMinW(' + pruneW + ')');

  // 3) 批次号：live 必须有
  checked.push('replay_batch_missing');
  if (!dryRun && report.batch == null) fail('replay_batch_missing', 'live 回放没有批次号');

  // 4) 执据完整 + 带空间
  checked.push('receipt_space_missing');
  checked.push('receipt_incomplete');
  const receipts = ctx.receipts || [];
  for (const r of receipts) {
    if (!r.space_id) fail('receipt_space_missing', 'receipt ' + r.id + ' 缺 space_id');
    if (!r.op) fail('receipt_incomplete', 'receipt ' + r.id + ' 缺 op');
    if (r.op !== 'replay-dry-run' && r.target == null) fail('receipt_incomplete', 'receipt ' + r.id + ' 缺 target');
  }

  // 5) 观测没被静默丢
  checked.push('obs_unconsumed_dropped');
  if (ctx.obsBefore != null && ctx.obsAfter != null && Number(ctx.obsAfter) < 0) {
    fail('obs_unconsumed_dropped', '观测计数为负');
  }
  if (ctx.obsDropped && Number(ctx.obsDropped) > 0) {
    fail('obs_unconsumed_dropped', '有 ' + ctx.obsDropped + ' 条未消费观测在回放前被丢');
  }

  // 6) 归档条目必须还有正文，且不许物理删除
  checked.push('delete_not_allowed');
  checked.push('tombstone_body_required');
  const unitsBefore = Number(ctx.unitsBefore);
  if (Number.isFinite(unitsBefore) && store && typeof store.allUnits === 'function') {
    const now = store.allUnits().length;
    if (now < unitsBefore) fail('delete_not_allowed', 'units 行数从 ' + unitsBefore + ' 变成 ' + now);
  }
  for (const id of ctx.archivedIds || []) {
    const u = store && typeof store.getUnit === 'function' ? store.getUnit(id) : null;
    if (!u) fail('tombstone_body_required', '归档条目 ' + id + ' 不见了');
    else if (!String(u.body || '').trim()) fail('tombstone_body_required', '归档条目 ' + id + ' 正文为空');
  }

  // 7) 归档路径也要过互斥拦截
  checked.push('mutex_bypass_on_archive');
  for (const id of ctx.mutexTargets || []) {
    if ((ctx.archivedIds || []).includes(id)) {
      fail('mutex_bypass_on_archive', '条目 ' + id + ' 被归档但没走互斥拦截');
    }
  }

  // 8) dream 不许动召回语料池
  checked.push('dream_touched_recall_pool');
  for (const t of ctx.dreamTouched || []) {
    if (!['superseded', 'tombstone'].includes(String(t.status || ''))) {
      fail('dream_touched_recall_pool', 'dream 把 ' + t.id + ' 的状态改成 ' + t.status);
    }
  }

  // 9) 干跑等价
  checked.push('dryrun_parity');
  if (Array.isArray(ctx.dryChanges) && Array.isArray(ctx.liveChanges)) {
    const key = (c) => c.op + '|' + c.target + '|' + JSON.stringify(c.after);
    const a = new Set(ctx.dryChanges.map(key));
    const b = new Set(ctx.liveChanges.map(key));
    if (a.size !== b.size || [...a].some((k) => !b.has(k))) {
      fail('dryrun_parity', '试算 ' + a.size + ' 条 vs 落库 ' + b.size + ' 条');
    }
  }

  // 10) 冲突入口不分叉
  checked.push('conflict_entry_split');
  if (ctx.conflictEngineCount != null && ctx.conflictServiceCount != null &&
      Number(ctx.conflictEngineCount) !== Number(ctx.conflictServiceCount)) {
    fail('conflict_entry_split', '引擎 ' + ctx.conflictEngineCount + ' ≠ 服务层 ' + ctx.conflictServiceCount);
  }

  // 11) 去重判据一致
  checked.push('dedup_inconsistent');
  if (ctx.dedupEngine != null && ctx.dedupService != null &&
      Number(ctx.dedupEngine) !== Number(ctx.dedupService)) {
    fail('dedup_inconsistent', '引擎合并 ' + ctx.dedupEngine + ' ≠ 服务层 ' + ctx.dedupService);
  }

  // 12) 干扰项系数要按 kind 分
  checked.push('interference_fake');
  const kinds = new Set((ctx.interferenceKinds || []).map((k) => k.kind));
  const sims = new Set((ctx.interferenceKinds || []).map((k) => k.sim));
  if (kinds.size >= 2 && sims.size === 1) fail('interference_fake', '不同 kind 的干扰项系数相同：' + [...sims].join(','));

  // 13) 保鲜期内的边不许被剪
  checked.push('link_pruned_too_young');
  for (const p of ctx.prunedTooYoung || []) {
    fail('link_pruned_too_young', p);
  }

  // 14) 变更里不许混无变化的记录
  checked.push('noop_in_changes');
  for (const c of report.changes || []) {
    if (c.op === 'status' || c.op === 'link-decay' || c.op === 'merge') continue;
    if (c.before != null && c.after != null && Number(c.before) === Number(c.after) && c.op !== 'mutex') {
      fail('noop_in_changes', c.op + ' ' + c.target + ' 前后一样');
    }
  }

  // 15) 批次回看能取到（没有变更的批次不必有执据）
  checked.push('batch_readback_failed');
  if (!dryRun && report.batch != null && (report.changes || []).length && store && typeof store.receipts === 'function') {
    const back = store.receipts(50, { batch: report.batch });
    if (!Array.isArray(back) || !back.length) fail('batch_readback_failed', '批次 ' + report.batch + ' 回看不到执据');
  }

  // 16) 归档清单取得到
  checked.push('archived_tool_failed');
  if (ctx.archivedTotal != null && !Number.isFinite(Number(ctx.archivedTotal))) {
    fail('archived_tool_failed', '归档清单没有 total');
  }

  // 17) 执据归档不许越界（正文还在）
  checked.push('receipt_archive_overreach');
  if (ctx.receiptArchived && ctx.unitsAfter != null && ctx.unitsBefore != null &&
      Number(ctx.unitsAfter) < Number(ctx.unitsBefore)) {
    fail('receipt_archive_overreach', '执据归档连带清了正文');
  }

  // 18) 次数要计数
  checked.push('quota_not_counted');
  if (!dryRun && ctx.quotaExpected && !ctx.quotaCounted) fail('quota_not_counted', '回放没记次数');

  // 19) 固化事实不许自建重复
  checked.push('duplicate_fact_set');
  for (const d of ctx.duplicateFacts || []) {
    fail('duplicate_fact_set', d);
  }

  return { ok: failures.length === 0, failures, checked };
}

