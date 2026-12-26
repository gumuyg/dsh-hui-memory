import { mkSvc, rec } from './_lib.mjs';
import { scoreUnit } from '../../lib/engine.js';

// B1 · V1：乘法化打分（O1）—— 相关性做主因子，强度高但相关性低不再压过相关性高
{
  const now = Date.now();
  const A = { strength: 1.0, encoded_at: now, emotion: 0 };
  const B = { strength: 0.25, encoded_at: now, emotion: 0 };
  const sa = scoreUnit(A, 0.30, now);
  const sb = scoreUnit(B, 0.85, now);
  const z = scoreUnit(A, 0, now);
  rec('S', 'V-B1-1', 'V1 打分乘法：B(cos0.85/str0.25) 分 > A(cos0.30/str1.0) 分', sb.score > sa.score, JSON.stringify({ a: sa.score, b: sb.score }));
  rec('S', 'V-B1-2', 'V1 cos=0 条目 score 严格为 0', z.score === 0, JSON.stringify({ zero: z.score }));
  rec('S', 'V-B1-3', 'V1 O1 fixedBoost 恒 0（加性 boost 已删）', sa.fixedBoost === 0 && sb.fixedBoost === 0, JSON.stringify({ f: sa.fixedBoost }));
}

// V27：每条命中结果 channel 非空且属于四枚举（O8 通道标记的配套面）
{
  const svc = mkSvc();
  const query = '回放事务里权重是怎么改的';
  svc.store.insertUnit({ id: 's-channel', claim: query, body: query, body_sha: 's-channel' });
  const r = await svc.recall(query);
  const hits = (r && r.hits) || [];
  const ok = hits.length > 0 && hits.every((h) => ['semantic', 'lexical', 'expanded', 'identity'].includes(h.channel));
  rec('S', 'V-B1-4', 'V27 命中结果 channel 非空且属四枚举', ok, JSON.stringify({ n: hits.length, channels: [...new Set(hits.map((h) => h.channel))] }));
}
console.log('suite-s done');
