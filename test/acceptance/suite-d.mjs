import { rec, mkSvc, AXIS_SOUL } from './_lib.mjs';

const D = 'D';

function seedPending(svc, n, reason = 'persona_fact_conflict') {
  const ids = [];
  for (let i = 0; i < n; i += 1) {
    const id = 'pend_' + i;
    svc.base.db.prepare('INSERT OR REPLACE INTO units (id, space_id, claim, body, body_sha, strength, emotion, anchored, status, created_at, encoded_at, needs_review, needs_review_reason, needs_review_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(id, 'default', '待复核条目 ' + i, '正文 ' + i, 'sha_pend_' + i, 0.8, 1, 0, 'live', Date.now(), Date.now(), 1, reason, Date.now());
    ids.push(id);
  }
  return ids;
}

// ── V-REV-1 标记可清 ──
{
  const svc = mkSvc();
  seedPending(svc, 1);
  const r = svc.reviewUnit('pend_0', { decision: 'keep' });
  const row = svc.base.db.prepare('SELECT needs_review FROM units WHERE id = ?').get('pend_0');
  const rec0 = svc.base.db.prepare("SELECT id FROM receipts WHERE op = 'soul-review'").all();
  rec(D, 'V-REV-1', '标记可清', r.ok === true && Number(row.needs_review) === 0 && rec0.length > 0,
    JSON.stringify({ ok: r.ok, needs_review: row && row.needs_review, receipts: rec0.length }));
}

// ── V-REV-2 改完即清 ──
{
  const svc = mkSvc();
  seedPending(svc, 1);
  const r = svc.updateUnit('pend_0', { claim: '改过的条目' });
  const row = svc.base.db.prepare('SELECT needs_review FROM units WHERE id = ?').get('pend_0');
  rec(D, 'V-REV-2', '改完即清', r.ok === true && Number(row.needs_review) === 0, JSON.stringify({ ok: r.ok, needs_review: row && row.needs_review }));
}

// ── V-REV-3 回显不拒写 ──
{
  const svc = mkSvc();
  seedPending(svc, 3);
  const out = svc.saveSoul(AXIS_SOUL, { by: 'user' });
  // 只数本次播的种子条目 —— 真库里本来就有需要复核的条目，不该算进断言
  const seeded = Array.isArray(out.pendingReview) ? out.pendingReview.filter((x) => String(x.id || '').startsWith('pend_')) : [];
  rec(D, 'V-REV-3', '回显不拒写', out.ok === true && seeded.length === 3 && seeded[0].id && seeded[0].reason !== undefined && seeded[0].days !== undefined,
    JSON.stringify({ ok: out.ok, count: seeded.length, total: out.pendingReview && out.pendingReview.length, sample: seeded[0] }));
}

// ── V-REV-4 积压提示 ──
{
  const svc = mkSvc();
  seedPending(svc, 25);
  const out = svc.saveSoul(AXIS_SOUL, { by: 'user' });
  rec(D, 'V-REV-4', '积压提示', out.ok === true && !!out.pendingReviewBacklog && !!out.pendingReviewNote, JSON.stringify({ backlog: out.pendingReviewBacklog, note: out.pendingReviewNote }));
}

// ── V-REV-5 不硬拒 ──
{
  const svc = mkSvc();
  seedPending(svc, 60);
  const out = svc.saveSoul(AXIS_SOUL, { by: 'user' });
  // 同上：pendingReview 回显有上限（列表被截断），种子条目数直接查库
  const seededCount = svc.base.db.prepare("SELECT COUNT(*) AS n FROM units WHERE needs_review = 1 AND id LIKE 'pend_%'").get().n;
  rec(D, 'V-REV-5', '不硬拒', out.ok === true && Number(seededCount) === 60, JSON.stringify({ ok: out.ok, count: seededCount, total: out.pendingReviewCount, overCap: out.pendingReviewOverCap }));
}

// ── V-REV-6 人写豁免 ──
{
  const svc = mkSvc();
  seedPending(svc, 3);
  const out = svc.saveSoul(AXIS_SOUL, { by: 'user' });
  const ag = svc.brainWrite({ content: AXIS_SOUL + '\n\n（agent 版）', why: 't' });
  rec(D, 'V-REV-6', '人写豁免', out.ok === true && ag.code !== 'review_pending', JSON.stringify({ user: out.ok, agentCode: ag.code }));
}

// ── V-REV-7 视图可见 ──
{
  const svc = mkSvc();
  seedPending(svc, 2);
  const m = svc.map('needsReview');
  const list = m.needsReview || (m && m.units) || [];
  rec(D, 'V-REV-7', '视图可见', Array.isArray(list) && list.length >= 2, JSON.stringify({ keys: Object.keys(m), n: Array.isArray(list) ? list.length : -1 }));
}

// ── V-LAW-1 权重只在回放改 ──
{
  const svc = mkSvc();
  seedPending(svc, 2);
  const before = svc.base.db.prepare('SELECT id, strength FROM units').all().map((u) => u.id + ':' + u.strength).sort().join('|');
  svc.saveSoul(AXIS_SOUL, { by: 'user' });
  svc.brainWrite({ content: AXIS_SOUL + '\n\n## 轴 3 · 表达与风格\n\n加一句。', why: 't' });
  const after = svc.base.db.prepare('SELECT id, strength FROM units').all().map((u) => u.id + ':' + u.strength).sort().join('|');
  rec(D, 'V-LAW-1', '权重只在回放改', before === after, JSON.stringify({ same: before === after }));
}

// ── V-LAW-2 body 只增不删 ──
{
  const svc = mkSvc();
  seedPending(svc, 2);
  const before = svc.base.db.prepare('SELECT id, body FROM units').all().map((u) => u.id + ':' + u.body).sort().join('|');
  svc.saveSoul(AXIS_SOUL, { by: 'user' });
  svc.brainWrite({ content: AXIS_SOUL + '\n\n## 轴 3 · 表达与风格\n\n加一句。', why: 't' });
  const after = svc.base.db.prepare('SELECT id, body FROM units').all().map((u) => u.id + ':' + u.body).sort().join('|');
  rec(D, 'V-LAW-2', 'body只增不删', before === after, JSON.stringify({ same: before === after }));
}

// ── V-LAW-3 冲突不合并 ──
{
  const svc = mkSvc();
  const before = svc.base.db.prepare('SELECT id, body FROM units').all().length;
  svc.saveSoul(AXIS_SOUL, { by: 'user' });
  const changed = AXIS_SOUL.replace('不擅自改 .dsh 下的运行时、配置和已装插件。', '我这次亲手改了 .dsh 下的运行时与配置。');
  svc.brainWrite({ content: changed, why: 't' });
  const after = svc.base.db.prepare('SELECT id, body FROM units').all().length;
  const cf = svc.base.metaGet('soul_conflict', '');
  rec(D, 'V-LAW-3', '冲突不合并', before === after, JSON.stringify({ rowsBefore: before, rowsAfter: after, conflictMeta: String(cf).slice(0, 80) }));
}

// ── V-LAW-4 dry-run 默认 ──
{
  const svc = mkSvc();
  const cfg = svc.engineCfg;
  rec(D, 'V-LAW-4', 'dry-run默认', cfg && cfg.dryRun === true, JSON.stringify({ dryRun: cfg && cfg.dryRun }));
}

// ── V-LAW-5 不物理分层 ──
{
  const svc = mkSvc();
  const tables = svc.base.db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((t) => t.name);
  const personaTables = tables.filter((n) => /persona|soul_/.test(n));
  rec(D, 'V-LAW-5', '不物理分层', personaTables.length === 1 && personaTables[0] === 'soul_versions', JSON.stringify({ personaTables }));
}

// ── V-LAW-6 注入不越界 ──
{
  const svc = mkSvc();
  svc.saveSoul(AXIS_SOUL, { by: 'user' });
  const inj = await svc.injection({ firstTurn: true, query: '测试', queries: ['测试'] });
  const text = JSON.stringify(inj || {});
  const hasSoulBlock = text.includes('洄 · 常驻记忆');
  rec(D, 'V-LAW-6', '注入不越界', hasSoulBlock, JSON.stringify({ hasSoulBlock, len: text.length }));
}