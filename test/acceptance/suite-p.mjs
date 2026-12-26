/* 验收套件 P：召回与注入闸门 B9 批（O21 资料入库闭环 · V15/V16/V17） */
import { mkSvc, rec } from './_lib.mjs';

async function pendingCapture() {
  const svc = mkSvc({ dbPath: ':memory:' });
  const embedder = { embed: async () => [1, 0] };
  svc.embedderFor = () => embedder;
  await svc.docs.add({
    title: '待提炼会话', text: '测试会话原文，封存后等待提炼。',
    source: 'session:b9', origin: 'capture-pending', embed: false
  });
  return svc;
}

/* V-B9-1 会话原文封存后进待提炼清单，origin=capture-pending（原来被 origin<>'capture' 过滤掉了） */
{
  const svc = mkSvc({ dbPath: ':memory:' });
  const sid = 'session-b9probe01';
  const session = { id: sid, ts: Date.now() };
  svc.noteCapture(session, {
    seq: 1,
    type: 'user/message',
    data: { message: { content: [{ type: 'text', text: 'B9 探针：会话原文封存测试' }] } }
  });
  svc.noteCapture(session, { seq: 2, type: 'turn/end', data: {} });
  const sealed = await svc.sealCaptures();
  const out = svc.docPending({ limit: 50 });
  const rows = out.pending || [];
  const mine = rows.find((d) => String(d.source || '') === 'session:' + sid);
  const cs = svc.captureStats();
  rec('P', 'V-B9-1', '会话原文封存后进待提炼清单（origin=capture-pending）',
    !!mine && String(mine.origin) === 'capture-pending' && Number(sealed.sealed || 0) >= 1,
    JSON.stringify({
      sealed: sealed.sealed,
      found: !!mine,
      origin: mine && mine.origin,
      capturePending: cs.pending,
      captureTotal: cs.captures,
      captureDigested: cs.digested
    }));
}

/* V-B9-2 待提炼清单每条都带 created_at / digested_at / age_days（V15） */
{
  const svc = await pendingCapture();
  const out = svc.docPending({ limit: 50 });
  const rows = out.pending || [];
  const okRows = rows.length > 0 && rows.every(
    (d) => typeof d.created_at === 'number' && d.created_at > 0 &&
      typeof d.digested_at === 'number' && d.digested_at >= 0 &&
      typeof d.age_days === 'number' && d.age_days >= 0 &&
      typeof d.origin === 'string' && d.origin.length > 0
  );
  const oldest = rows.length ? Math.max(...rows.map((d) => Number(d.age_days || 0))) : -1;
  rec('P', 'V-B9-2', '待提炼清单每条带 created_at / digested_at / age_days（V15）',
    okRows && typeof out.total === 'number' && typeof out.oldestDays === 'number',
    JSON.stringify({
      n: rows.length,
      total: out.total,
      oldestDays: out.oldestDays,
      maxAgeDays: oldest,
      sample: rows[0] ? {
        id: rows[0].id,
        created_at: rows[0].created_at,
        digested_at: rows[0].digested_at,
        age_days: rows[0].age_days,
        origin: rows[0].origin
      } : null
    }));
}

/* V-B9-3 hui_stat 的 pendingDocs 附 oldestDays（V16） */
{
  const svc = mkSvc();
  const st = svc.status();
  const stats = st && st.stats ? st.stats : {};
  const pendingCount = Number(svc.docs.pendingCount() || 0);
  const ok = typeof stats.pendingDocs === 'number' &&
    stats.pendingDocs === pendingCount &&
    typeof stats.pendingDocsOldestDays === 'number' &&
    stats.pendingDocsOldestDays >= 0;
  rec('P', 'V-B9-3', 'hui_stat 的 pendingDocs 附 oldestDays（V16）', ok,
    JSON.stringify({
      pendingDocs: stats.pendingDocs,
      pendingCount,
      pendingDocsOldestDays: stats.pendingDocsOldestDays
    }));
}

/* V-B9-4 资料检索空命中时回指待提炼清单，并给出待提炼条数 */
{
  const svc = mkSvc();
  const probe = 'zzz_no_such_token_b9_9f3a';
  const out = await svc.docSearch(probe, { k: 4, minCos: 0.99 });
  const passages = out.passages || [];
  const note = String(out.note || '');
  const pendingCount = Number(svc.docs.pendingCount() || 0);
  rec('P', 'V-B9-4', '资料检索空命中时回指 hui_intake 待提炼清单并报条数',
    passages.length === 0 && note.includes('hui_intake') && Number(out.pendingDocs) === pendingCount,
    JSON.stringify({ passages: passages.length, note, pendingDocs: out.pendingDocs, pendingCount }));
}

/* V-B9-5 提炼完成后 origin 升为 capture，并补向量进检索池 */
{
  const svc = await pendingCapture();
  const out = svc.docPending({ limit: 50 });
  const target = (out.pending || []).find((d) => String(d.origin) === 'capture-pending');
  if (!target) {
    rec('P', 'V-B9-5', '提炼完成后 origin 升为 capture 并补向量', false,
      JSON.stringify({ reason: 'pending 清单里没有 capture-pending 的会话原文' }));
  } else {
    // O5：提炼必须带 claims[] 或 empty:true —— 这里给一条 claim，并挂上血缘
    const r = await svc.docDigestDone(
      String(target.id),
      'B9 探针：提炼成一条 claim',
      false,
      [{ claim: 'B9 探针：会话原文封存后进检索池', chunkOrd: 0, role: 'source' }],
      false
    );
    const after = svc.docs.get(String(target.id));
    const still = (svc.docPending({ limit: 50 }).pending || []).some((d) => String(d.id) === String(target.id));
    rec('P', 'V-B9-5', '提炼完成后 origin 升为 capture 并补向量进检索池',
      !!r && r.ok === true && after && String(after.origin) === 'capture' &&
      Number(after.digested_at || 0) > 0 && !still &&
      r.vectors?.embedded > 0 && !r.vectors.failed,
      JSON.stringify({
        id: target.id,
        ok: r && r.ok,
        origin: after && after.origin,
        digested_at: after && after.digested_at,
        vectors: r && r.vectors,
        stillPending: still
      }));
  }
}

/* V-B9-6 自检 docs-intake-closed-loop 为绿：已提炼的不得留在清单里 */
{
  const svc = mkSvc();
  const self = svc.selfCheck();
  const checks = self.checks || [];
  const hit = checks.find((c) => c.id === 'docs-intake-closed-loop');
  const leaked = (svc.docs.pending(50) || []).filter((d) => Number(d.digested_at || 0) > 0);
  rec('P', 'V-B9-6', '自检含 docs-intake-closed-loop 且为绿（intake_pending_leak）',
    !!hit && hit.ok === true && leaked.length === 0,
    JSON.stringify({ present: !!hit, ok: hit && hit.ok, detail: hit && hit.detail, leaked: leaked.length }));
}
