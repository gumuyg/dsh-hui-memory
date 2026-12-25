/* 验收套件 O：召回与注入闸门 B8 批（O4 loops 取用排序 + O14 两列与回填 · R11） */
import { mkSvc, rec } from './_lib.mjs';
import { classifySeverity } from './backfill-loops.mjs';

/* V-B8-1 open_loops 表已有 similarity / severity 两列（老库 ALTER 幂等补列） */
{
  const svc = mkSvc();
  const cols = new Set(
    (svc.store.db.prepare('PRAGMA table_info(open_loops)').all() || []).map((r) => String(r.name || ''))
  );
  rec('O', 'V-B8-1', 'open_loops 增 similarity / severity 两列（老库幂等补列）',
    cols.has('similarity') && cols.has('severity'),
    JSON.stringify({ hasSimilarity: cols.has('similarity'), hasSeverity: cols.has('severity') }));
}

/* V-B8-2 取用排序按 severity + similarity，不按 created_at */
{
  const svc = mkSvc();
  const t0 = Date.now();
  // 三条 open loop：created_at 逆序，severity 分别是 normal / high / medium
  svc.loops.add({ claim: 'loop_probe_normal', severity: 'normal', similarity: 0.2, at: t0 + 3000 });
  svc.loops.add({ claim: 'loop_probe_high', severity: 'high', similarity: 0.9, at: t0 + 1000 });
  svc.loops.add({ claim: 'loop_probe_medium', severity: 'medium', similarity: 0.5, at: t0 + 2000 });
  const rows = svc.loops.list({ status: 'open', limit: 50 });
  const probes = rows.filter((l) => String(l.claim || '').startsWith('loop_probe_'));
  const order = probes.map((l) => String(l.claim));
  rec('O', 'V-B8-2', '取用排序按 severity + similarity 降序（不得按 created_at）',
    order[0] === 'loop_probe_high' && order[1] === 'loop_probe_medium' && order[2] === 'loop_probe_normal',
    JSON.stringify({ order }));
}

/* V-B8-3 注入取到的第一条是 severity=high 那条（开发文档 V9） */
{
  const svc = mkSvc();
  const t0 = Date.now();
  svc.loops.add({ claim: 'loop_probe_normal', severity: 'normal', similarity: 0.2, at: t0 + 3000 });
  svc.loops.add({ claim: 'loop_probe_high', severity: 'high', similarity: 0.9, at: t0 + 1000 });
  svc.loops.add({ claim: 'loop_probe_medium', severity: 'medium', similarity: 0.5, at: t0 + 2000 });
  const inj = await svc.injection({ query: '今天天气怎么样' });
  const loopBlock = ((inj && inj.blocks) || []).find((b) => b.kind === 'loops');
  const text = String(loopBlock?.text || '');
  const firstLine = text.split('\n').find((l) => l.startsWith('· ')) || '';
  rec('O', 'V-B8-3', '注入取到的第一条 open_loops 是 severity=high 那条',
    firstLine.includes('loop_probe_high'),
    JSON.stringify({ firstLine, n: loopBlock?.n ?? null }));
}

/* V-B8-4 回填脚本的 severity 粗分规则 */
{
  const cases = [
    ['两条记忆打架，冲突没裁', 'high'],
    ['注入报错需要排查失败原因', 'high'],
    ['这个阈值待确认一下', 'medium'],
    ['资料块需要核对', 'medium'],
    ['今天想写一篇随笔', 'normal']
  ];
  const got = cases.map(([claim]) => classifySeverity(claim));
  const want = cases.map(([, sev]) => sev);
  rec('O', 'V-B8-4', '回填脚本按 claim 文本粗分 severity（high/medium/normal）',
    got.join('/') === want.join('/'),
    JSON.stringify({ got, want }));
}

/* V-B8-5 自检新增 loops 排序断言为绿 */
{
  const svc = mkSvc();
  const self = svc.selfCheck();
  const ids = (self.checks || []).map((c) => c.id);
  const hit = (self.checks || []).find((c) => c.id === 'loops-ordered-by-severity');
  rec('O', 'V-B8-5', '自检含 loops 排序断言且为绿（loops_sorted_by_time）',
    ids.includes('loops-ordered-by-severity') && !!hit && hit.ok,
    JSON.stringify({ present: ids.includes('loops-ordered-by-severity'), detail: hit && hit.detail }));
}

/* V-B8-6 loopAdd 能带 severity / similarity 落库并回读 */
{
  const svc = mkSvc();
  const r = svc.loopAdd({ claim: 'loop_probe_write', detail: 'd', severity: 'high', similarity: 0.77 });
  const row = svc.loops.list({ status: 'open', limit: 200 }).find((l) => String(l.id) === String(r.id));
  rec('O', 'V-B8-6', 'loopAdd 写 severity / similarity 并可回读',
    !!row && String(row.severity) === 'high' && Number(row.similarity) === 0.77,
    JSON.stringify({ id: r.id, severity: row && row.severity, similarity: row && row.similarity }));
}
