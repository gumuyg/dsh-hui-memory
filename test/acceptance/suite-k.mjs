/* 验收套件 K：召回与注入闸门 B4 批（O9 词面第二路 + O10 词面池 + O23 轴名剔除） */
import { mkSvc, rec } from './_lib.mjs';
import { extractTerms, lexicalQuota, axisNames } from '../../lib/lexical.js';

const TERM = 'dsh-b4-fixture';

/* 造一条正文里含硬词的条目 */
function addUnit(svc, claim, body) {
  const id = 'u_b4_' + Math.random().toString(36).slice(2, 10);
  svc.store.insertUnit({
    id,
    space_id: 'default',
    claim,
    body,
    body_sha: 'sha_b4_' + id,
    strength: 0.6,
    emotion: 0,
    status: 'live'
  });
  return id;
}

/* V-B4-1 会话里出现硬词 → 命中块里有词面条目，且带「词面命中：xxx」标记（R6 可解释门） */
{
  const svc = mkSvc();
  const id = addUnit(svc, '词面测试条目', '这个条目正文里写了 dsh-b4-fixture 这个项目名，用来验证词面第二路。');
  const inj = await svc.injection({ firstTurn: true, query: TERM, queries: [TERM] });
  const text = String(inj.text || '');
  const hasMark = /词面命中：/.test(text);
  const inHitIds = (inj.hitIds || []).includes(id);
  rec('K', 'V-B4-1', '硬词命中进命中块并带「词面命中：xxx」标记', hasMark && inHitIds,
    JSON.stringify({ id, hasMark, inHitIds, hitIds: inj.hitIds }));
}

/* V-B4-2 会话里没有任何硬词 → 词面池 0 条（不硬凑） */
{
  const svc = mkSvc();
  const inj = await svc.injection({ firstTurn: true, query: '好的谢谢', queries: ['好的谢谢'] });
  const text = String(inj.text || '');
  const lexicalLines = text.split('\n').filter((l) => /词面命中：/.test(l));
  rec('K', 'V-B4-2', '无硬词时词面池为 0 条', lexicalLines.length === 0,
    JSON.stringify({ lexicalLines }));
}

/* V-B4-3 轴名不进抽词结果（O23），轴摘要不被误剔 */
{
  const axes = axisNames();
  const terms = extractTerms('今天的叙事身份与规范承诺都讲过了，轴摘要这段话不能被当成专名。');
  const leaked = terms.filter((t) => axes.some((n) => n && t.term.includes(n)));
  rec('K', 'V-B4-3', '轴名不进抽词结果（六个轴名全部剔除）', axes.length === 6 && leaked.length === 0,
    JSON.stringify({ axes, leaked, terms: terms.map((t) => t.term) }));
}

/* V-B4-4 词面池配额随词密度动态（Q3 = B）：0 词→0；上限 5；至少 1 条 */
{
  const q0 = lexicalQuota(0, 3);
  const q4 = lexicalQuota(4, 3);
  const q20 = lexicalQuota(20, 3);
  const qCap = lexicalQuota(40, 9);
  const ok = q0 === 0 && q4 === 2 && q20 === 3 && qCap === 5 && lexicalQuota(1, 3) === 1;
  rec('K', 'V-B4-4', '词面池配额动态且封顶 5', ok, JSON.stringify({ q0, q4, q20, qCap, q1: lexicalQuota(1, 3) }));
}

/* V-B4-5 词面与语义同池、词面排前（R5 词面优先门），但不单独占块 */
{
  const svc = mkSvc();
  const id = addUnit(svc, '词面优先条目', '正文提到 dsh-b4-fixture，用于检查词面条目在块内的位置。');
  const inj = await svc.injection({ firstTurn: true, query: TERM, queries: [TERM] });
  const text = String(inj.text || '');
  const lexPos = text.indexOf('词面命中：');
  const semPos = text.indexOf('记忆｜');
  const hitsBlock = (inj.blocks || []).find((b) => b.kind === 'hits');
  const oneBlock = (inj.blocks || []).filter((b) => b.kind === 'hits').length === 1;
  const before = lexPos >= 0 && (semPos < 0 || lexPos < semPos);
  rec('K', 'V-B4-5', '词面条目在命中块内排前且不另开块', before && oneBlock && (inj.hitIds || []).includes(id),
    JSON.stringify({ id, lexPos, semPos, oneBlock, hitsBlock: hitsBlock ? hitsBlock.lexical : null }));
}

/* V-B4-6 词面第二路可关（cfg.lexical.enabled=false → 无词面标记） */
{
  const svc = mkSvc({ lexical: { enabled: false, maxTerms: 24, minTermLength: 2, channelWeight: 1.3 } });
  const inj = await svc.injection({ firstTurn: true, query: TERM, queries: [TERM] });
  const text = String(inj.text || '');
  const hasMark = /词面命中：/.test(text);
  rec('K', 'V-B4-6', '关掉 cfg.lexical.enabled 后不再产出词面命中', !hasMark, JSON.stringify({ hasMark }));
}

/* V-B4-7 六类词的抽取与权重（路径/短号/标识符/版本号/数字量/专名） */
{
  const terms = extractTerms('看 D:/DSH-work/x/lib/engine.js 的 scoreUnit，版本 v0.2.1，跑了 63 条，代号 DQ8A89，鲸落在等');
  const kinds = {};
  for (const t of terms) kinds[t.kind] = (kinds[t.kind] || 0) + 1;
  const w = {};
  for (const t of terms) w[t.kind] = t.weight;
  const hasAll = kinds.path >= 1 && kinds.short >= 1 && kinds.id >= 1 && kinds.ver >= 1 && kinds.num >= 1 && kinds.name >= 1;
  const wOk = w.path === 1.0 && w.short === 1.0 && w.id === 0.9 && w.ver === 0.8 && w.num === 0.6 && w.name === 0.7;
  rec('K', 'V-B4-7', '六类词抽取齐备且权重符合规格', hasAll && wOk,
    JSON.stringify({ kinds, w, terms: terms.map((t) => [t.term, t.kind, t.weight]) }));
}
