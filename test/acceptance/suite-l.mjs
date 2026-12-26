/* 验收套件 L：召回与注入闸门 B5 批（O11 固定身份通道 + O27 personaFactSet 复用） */
import { mkSvc as createService, rec } from './_lib.mjs';

function mkSvc(opts) {
  const svc = createService(opts);
  const claims = ['我叫小溪', '我偏爱短句', '我喜欢登山'];
  for (const [i, claim] of claims.entries()) {
    const id = 'identity-b5-' + i;
    svc.store.insertUnit({ id, claim, body: claim, body_sha: id, status: 'fixed', emotion: 1, strength: 0.9 });
  }
  return svc;
}

const ID_Q = '我是谁';
const PLAIN_Q = '今天天气怎么样';

/* V-B5-1 身份问法 → 命中块出现「身份｜」行，且块统计带 identity 计数 */
{
  const svc = mkSvc();
  const inj = await svc.injection({ firstTurn: true, query: ID_Q, queries: [ID_Q] });
  const text = String(inj.text || '');
  const idLines = text.split('\n').filter((l) => l.includes('身份｜'));
  const hitsBlock = (inj.blocks || []).find((b) => b.kind === 'hits');
  rec('L', 'V-B5-1', '身份问法时命中块出现「身份｜」行并计入 identity 统计',
    idLines.length > 0 && Number(hitsBlock?.identity || 0) === idLines.length,
    JSON.stringify({ idLines: idLines.length, identity: hitsBlock?.identity ?? null }));
}

/* V-B5-2 非身份问法 → 不产生身份行（身份通道只对身份问法开） */
{
  const svc = mkSvc();
  const inj = await svc.injection({ firstTurn: true, query: PLAIN_Q, queries: [PLAIN_Q] });
  const text = String(inj.text || '');
  const idLines = text.split('\n').filter((l) => l.includes('身份｜'));
  const hitsBlock = (inj.blocks || []).find((b) => b.kind === 'hits');
  rec('L', 'V-B5-2', '非身份问法时不产生身份行', idLines.length === 0 && Number(hitsBlock?.identity || 0) === 0,
    JSON.stringify({ idLines: idLines.length, identity: hitsBlock?.identity ?? null }));
}

/* V-B5-3 身份候选集唯一来源 = service.personaFactSet()（实时，不落快照） */
{
  const svc = mkSvc();
  const facts = svc.personaFactSet();
  const inj = await svc.injection({ firstTurn: true, query: ID_Q, queries: [ID_Q] });
  const hitIds = inj.hitIds || [];
  const expect = facts.slice(0, Number(svc.cfg.identity?.maxFacts ?? 5)).map((f) => f.id);
  const inHits = expect.filter((id) => hitIds.includes(id));
  rec('L', 'V-B5-3', '身份候选集来自 personaFactSet() 实时产出',
    expect.length > 0 && inHits.length === expect.length,
    JSON.stringify({ facts: facts.length, expect: expect.length, inHits: inHits.length }));
}

/* V-B5-4 非身份问法时固化条目不进命中行（仍可留在候选行） */
{
  const svc = mkSvc();
  const fixedIds = svc.store.allUnits().filter((u) => u.status === 'fixed').map((u) => u.id);
  const query = '天气预报 weather-b5-fixture';
  svc.store.insertUnit({ id: 'weather-b5', claim: '天气预报', body: query, body_sha: 'weather-b5' });
  const inj = await svc.injection({ firstTurn: true, query, queries: [query] });
  const text = String(inj.text || '');
  const hitBlockText = String((inj.blocks || []).find((b) => b.kind === 'hits')?.text || '');
  const leaked = fixedIds.filter((id) => {
    const u = svc.store.getUnit(id);
    const c = String(u?.claim || '').slice(0, 20);
    return c && hitBlockText.includes(c);
  });
  rec('L', 'V-B5-4', '非身份问法时固化条目不进命中行',
    hitBlockText.length > 0 && leaked.length === 0,
    JSON.stringify({ fixed: fixedIds.length, leaked: leaked.length, hitBlockBytes: hitBlockText.length }));
}

/* V-B5-5 cfg.identity.maxFacts 生效（配额可调） */
{
  const svc = mkSvc({ identity: { enabled: true, maxFacts: 2 } });
  const inj = await svc.injection({ firstTurn: true, query: ID_Q, queries: [ID_Q] });
  const text = String(inj.text || '');
  const idLines = text.split('\n').filter((l) => l.includes('身份｜'));
  rec('L', 'V-B5-5', 'cfg.identity.maxFacts 控制身份条数', idLines.length === 2,
    JSON.stringify({ idLines: idLines.length, maxFacts: svc.cfg.identity?.maxFacts }));
}

/* V-B5-6 身份通道可关（cfg.identity.enabled=false） */
{
  const svc = mkSvc({ identity: { enabled: false, maxFacts: 5 } });
  const inj = await svc.injection({ firstTurn: true, query: ID_Q, queries: [ID_Q] });
  const text = String(inj.text || '');
  const idLines = text.split('\n').filter((l) => l.includes('身份｜'));
  rec('L', 'V-B5-6', '关掉 cfg.identity.enabled 后不再产出身份行', idLines.length === 0,
    JSON.stringify({ idLines: idLines.length }));
}

/* V-B5-7 recall.excludeFixed=true → 普通语义路不返回固化条目 */
{
  const svc = mkSvc({ recall: { ...(await import('../../lib/config.js')).DEFAULTS.recall, excludeFixed: true } });
  const res = await (await import('../../lib/engine.js')).recall(svc.store, svc.engineCfg, '洄 名字 记忆');
  const fixedIds = svc.store.allUnits().filter((u) => u.status === 'fixed').map((u) => u.id);
  const leaked = (res.all || []).filter((h) => fixedIds.includes(h.id));
  rec('L', 'V-B5-7', 'excludeFixed=true 时普通语义路不返回固化条目',
    fixedIds.length > 0 && leaked.length === 0,
    JSON.stringify({ fixed: fixedIds.length, leaked: leaked.length, hits: (res.all || []).length }));
}

/* V-B5-8 身份条目不重复占位（hitIds 内不出现两次） */
{
  const svc = mkSvc();
  const inj = await svc.injection({ firstTurn: true, query: ID_Q, queries: [ID_Q] });
  const hitIds = inj.hitIds || [];
  const uniq = new Set(hitIds);
  rec('L', 'V-B5-8', '身份条目在 hitIds 内不重复', hitIds.length === uniq.size,
    JSON.stringify({ total: hitIds.length, unique: uniq.size }));
}
