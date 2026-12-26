/* 验收套件 I：召回与注入闸门 B2 批（O6 工具出参三修 + O7 时间形参 + O20 JSON 安全化） */
import { mkSvc, rec } from './_lib.mjs';

/* V-B2-1 hui_map(topics)：每个 topic 都有非空 units 数组（原来 r.ids 是 undefined） */
{
  const svc = mkSvc();
  for(const id of ['topic-i1','topic-i2','topic-i3']) { svc.store.insertUnit({id,claim:'记忆检索 '+id,body:'记忆检索合成条目 '+id,body_sha:'synthetic-'+id,status:'fixed',strength:.85}); svc.store.setVector(id,[1,0]); }
  svc.store.linkUpsert('topic-i1','topic-i2',0.8,'cooccur');
  svc.store.linkUpsert('topic-i2','topic-i3',0.8,'cooccur');
  const m = svc.map({ view: 'topics', limit: 20 });
  const topics = Array.isArray(m.topics) ? m.topics : [];
  const allHaveUnits = topics.length > 0 && topics.every((t) => Array.isArray(t.units) && t.units.length > 0);
  const noUndefined = topics.every((t) => !Object.keys(t).some((k) => t[k] === undefined));
  rec('I', 'V-B2-1', 'hui_map(topics) 每个 topic 有非空 units 数组', allHaveUnits && noUndefined,
    JSON.stringify({ n: topics.length, first: topics[0] ? { name: topics[0].name, units: (topics[0].units || []).length } : null }));
}

/* V-B2-2 hui_map(conflicts)：每条同时含 a 与 b（原来只给 a 侧） */
{
  const svc = mkSvc();
  for(const id of ['conflict-i1','conflict-i2']) svc.store.insertUnit({id,claim:'冲突测试 '+id,body:'冲突测试合成条目 '+id,body_sha:'synthetic-'+id,status:'conflict',strength:.7});
  svc.store.markConflict('conflict-i1','conflict-i2',.9);
  const m = svc.map({ view: 'conflicts', limit: 50 });
  const cs = Array.isArray(m.conflicts) ? m.conflicts : [];
  const both = cs.length > 0 && cs.every((c) => !!c.a && !!c.b && !!c.a_claim && !!c.b_claim && !!c.pair);
  rec('I', 'V-B2-2', 'hui_map(conflicts) 每条同时含 a 与 b', both,
    JSON.stringify({ n: cs.length, first: cs[0] ? { a: cs[0].a, b: cs[0].b, a_claim: cs[0].a_claim, b_claim: cs[0].b_claim } : null }));
}

/* V-B2-3 hui_map 出参 JSON 安全化：无 undefined / NaN / Infinity */
{
  const svc = mkSvc();
  const m = svc.map({ view: 'all', limit: 30 });
  const seen = [];
  const walk = (v, path) => {
    if (v === undefined) { seen.push(path + '=undefined'); return; }
    if (typeof v === 'number' && !Number.isFinite(v)) { seen.push(path + '=nonfinite'); return; }
    if (Array.isArray(v)) { v.forEach((x, i) => walk(x, path + '[' + i + ']')); return; }
    if (v && typeof v === 'object') { for (const [k, x] of Object.entries(v)) walk(x, path + '.' + k); }
  };
  walk(m, 'map');
  let roundTrip = true;
  try { JSON.stringify(m); } catch { roundTrip = false; }
  rec('I', 'V-B2-3', 'hui_map 出参可 JSON 序列化且无 undefined/非有限数', seen.length === 0 && roundTrip,
    JSON.stringify({ bad: seen.slice(0, 5), roundTrip }));
}

/* V-B2-4 hui_intake(read)：能读出正文段落（原来 (d.chunks||[]).map 直接抛错） */
{
  const svc = mkSvc();
  await svc.docAdd({title:'合成资料',text:'这是离线验收用的完整原文。',embed:false});
  const list = svc.docs.list() || [];
  const id = list.length ? list[0].id : null;
  let text = '';
  let threw = '';
  try {
    const d = await svc.docReadFull(String(id || ''));
    text = String((d && d.text) || '');
  } catch (err) {
    threw = String((err && err.message) || err);
  }
  rec('I', 'V-B2-4', 'hui_intake(read) 能读出正文段落', !threw && text.length > 0,
    JSON.stringify({ id, threw, len: text.length, head: text.slice(0, 60) }));
}

/* V-B2-5 写入带 occurred_at 的记忆 → occurred_at 落库、replied_at 留 NULL */
{
  const svc = mkSvc();
  const iso = '2026-11-01T00:00:00Z';
  const r = await svc.addUnit({
    claim: 'B2 时间形参样例 occurred',
    body: 'B2 时间形参样例 occurred 全文 ' + iso,
    occurredAt: iso
  });
  const row = r && r.id ? svc.base.db.prepare('SELECT occurred_at, replied_at, created_at FROM units WHERE id = ?').get(r.id) : null;
  const expect = Math.floor(Date.parse(iso) / 1000);
  const ok = !!(row && Number(row.occurred_at) > 0 && row.replied_at === null && Math.abs(Number(row.occurred_at) - expect) <= 1);
  rec('I', 'V-B2-5', '写入带 occurred_at 的记忆 → occurred_at 落库、replied_at 留 NULL', ok,
    JSON.stringify({ id: r && r.id, row, expect }));
}

/* V-B2-6 不传 occurred_at → 两列都是 NULL（走 created_at ×0.5 老路） */
{
  const svc = mkSvc();
  const r = await svc.addUnit({
    claim: 'B2 时间形参样例 无时间',
    body: 'B2 时间形参样例 无时间 全文'
  });
  const row = r && r.id ? svc.base.db.prepare('SELECT occurred_at, replied_at, created_at FROM units WHERE id = ?').get(r.id) : null;
  const ok = !!(row && row.occurred_at === null && row.replied_at === null && Number(row.created_at) > 0);
  rec('I', 'V-B2-6', '不传 occurred_at → 两列为 NULL，created_at 正常', ok, JSON.stringify({ id: r && r.id, row }));
}

/* V-B2-7 写入带 replied_at 的记忆 → replied_at 落库 */
{
  const svc = mkSvc();
  const iso = '2026-11-02T03:04:05Z';
  const r = await svc.addUnit({
    claim: 'B2 replied_at 样例',
    body: 'B2 replied_at 样例 全文',
    repliedAt: iso
  });
  const row = r && r.id ? svc.base.db.prepare('SELECT occurred_at, replied_at FROM units WHERE id = ?').get(r.id) : null;
  const expect = Math.floor(Date.parse(iso) / 1000);
  const ok = !!(row && row.occurred_at === null && Math.abs(Number(row.replied_at) - expect) <= 1);
  rec('I', 'V-B2-7', '写入带 replied_at 的记忆 → replied_at 落库', ok, JSON.stringify({ id: r && r.id, row, expect }));
}