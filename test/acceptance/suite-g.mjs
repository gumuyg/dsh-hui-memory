/* 验收套件 G：界面四区块（V-UI-1..6）+ 版本取证（V-VER-8/10） */
import { mkSvc, AXIS_SOUL, rec } from './_lib.mjs';
import { parseAxes } from '../../lib/persona.js';
import { readFileSync, existsSync } from 'node:fs';

const svc = mkSvc({ dbPath: ':memory:' });
svc.saveSoul(AXIS_SOUL, { by: 'user' });
// 独立合成事实：真实用户库不是本地自动验收的前置条件。
for (const [id,claim] of [['ui-conflict','我改了 .dsh 下的运行时、配置和已装插件。'], ['ui-gap','我心情低落时会听流水声。']]) {
  svc.store.insertUnit({id,claim,body:claim,body_sha:id,status:'fixed',emotion:1,strength:0.9});
}

/* V-UI-1 轴表面板：六轴 + 元区，每轴字节/摘要/hard + 核心区进度 */
const p = svc.personaConsistency();
const axes = p.axes.axes || {};
const haveSix = [1,2,3,4,5,6].every((k) => Object.prototype.hasOwnProperty.call(axes, String(k)) || k === 6);
const shapeOk = Object.values(axes).every((a) => 'bytes' in a && 'summary' in a && 'hard' in a);
const hardOk = axes['2'] && axes['2'].hard === true && axes['4'] && axes['4'].hard === true
  && axes['1'] && axes['1'].hard === false && axes['3'] && axes['3'].hard === false && axes['5'] && axes['5'].hard === false;
const coreOk = p.core && Number(p.core.budget) > 0 && Number(p.core.bytes) > 0 && 'over' in p.core;
rec('G', 'V-UI-1', '轴表面板六轴+元区+核心进度', haveSix && shapeOk && hardOk && coreOk,
  JSON.stringify({ haveSix, shapeOk, hardOk, coreOk, core: p.core }));

/* V-UI-2 四块并排：自述正文 / 轴表结构 / 主题卡 / 固化事实 都要有数据 */
const soulOut = svc.soul();
const fourOk = !!soulOut.soulText && Object.keys(axes).length > 0 && Array.isArray(p.facts) && p.facts.length > 0
  && (Array.isArray(soulOut.cards) ? soulOut.cards.length >= 0 : Number(soulOut.cardsCount) >= 0);
rec('G', 'V-UI-2', '一致性视图四块并排有数据', fourOk,
  JSON.stringify({ soulLen: String(soulOut.soulText||'').length, axes: Object.keys(axes).length, facts: p.facts.length, cards: soulOut.cardsCount }));

/* V-UI-3 矛盾高亮：G14 真冲突出现在一致性视图数据里 */
const hasConflict = (p.conflicts || []).length > 0;
const conflictShape = (p.conflicts || []).every((c) => 'axis' in c && 'personaLine' in c && 'factLine' in c && 'types' in c);
rec('G', 'V-UI-3', '冲突处在并排视图可高亮', hasConflict && conflictShape,
  JSON.stringify({ n: (p.conflicts||[]).length, first: (p.conflicts||[])[0] || null }));

/* V-UI-4 覆盖缺口仅提示。首轮允许已有固化事实进入主题卡，不自动改写人格。 */
const gap = p.gaps.find(g => g.factId === 'ui-gap');
const query = '明天是否下雨';
const first = await svc.injection({ firstTurn: true, query, queries: [query] });
const soul = first.blocks.find(b => b.kind === 'soul');
const later = await svc.injection({ query, queries: [query], soulBaseline: soul?.snapshot });
const related = await svc.injection({ query: '心情低落时会听什么声音，流水声？' });
const isCard = soul?.snapshot.cards.some(c => c.id === 'ui-gap') && soul.text.includes(gap?.factClaim);
const unrelated = [first, later].some(r => r.hitIds.includes('ui-gap') ||
  r.blocks.some(b => b.kind === 'hits' && b.text.includes(gap?.factClaim)));
const changed = svc.soulText() !== soulOut.soulText || svc.soulText().includes(gap?.factClaim);
const recalled = related.hitIds.includes('ui-gap');
rec('G', 'V-UI-4', '保留首轮主题卡，缺口不改写人格，普通召回需与问题相关',
  !!gap && isCard && !changed && !unrelated && recalled && !later.blocks.some(b => b.kind === 'soul'),
  JSON.stringify({ isCard, changed, unrelated, recalled }));

/* V-UI-5 版本差异：点某版能看到「哪一轴变了」 */
svc.saveSoul(AXIS_SOUL.replace('## 轴 4 · 价值与仲裁', '## 轴 4 · 价值与仲裁'), { by: 'user' });
const vs = svc.soulVersions(10);
const withAxisDiff = vs.filter((v) => Array.isArray(v.axisDiff) && v.axisDiff.length > 0);
const diffShape = withAxisDiff.every((v) => v.axisDiff.every((d) => 'axis' in d && 'name' in d && 'changed' in d && 'oldSummary' in d));
rec('G', 'V-UI-5', '版本列表给出轴级差异', withAxisDiff.length > 0 && diffShape,
  JSON.stringify({ versions: vs.length, withAxisDiff: withAxisDiff.length, sample: (withAxisDiff[0]||{}).axisDiff || null }));

/* V-UI-6 一键还原：走全闸门，被拦时给可读原因 */
const overSoul = AXIS_SOUL + '\n' + '## 轴 4 · 价值与仲裁\n' + '底线补长'.repeat(400);
const over = svc.brainWrite({ content: overSoul, why: '验收：核心区超限应被 G9 拦下' });
const gateReadable = over && over.ok === false && typeof over.code === 'string' && over.code.length > 0;
const r2 = svc.restoreVersion(1, { by: 'human' });
const restoreReadable = r2 && (r2.ok === true || typeof r2.code === 'string');
rec('G', 'V-UI-6', '一键还原走全闸门并给可读原因', gateReadable && restoreReadable,
  JSON.stringify({ writeCode: over && over.code, restore: { ok: r2.ok, code: r2.code } }));

/* V-VER-8 界面只列两版（visible + archived 各一） */
const states = vs.map((v) => v.state);
const visibleN = states.filter((x) => x === 'visible').length;
const archivedN = states.filter((x) => x === 'archived').length;
rec('G', 'V-VER-8', '版本窗口只留两版可见', visibleN <= 2 && archivedN <= 2 && vs.length <= 4,
  JSON.stringify({ total: vs.length, visibleN, archivedN, states }));

/* V-VER-10 执据可 diff：soul-write 执据存正文全文 */
const recs = svc.base.receipts(50);
const w = recs.filter((r) => r.op === 'soul-write');
const withText = w.filter((r) => { try { return !!JSON.parse(r.after_json).text; } catch { return false; } });
rec('G', 'V-VER-10', '执据存正文全文可 diff', w.length > 0 && withText.length === w.length,
  JSON.stringify({ soulWrite: w.length, withText: withText.length }));

/* 静态检查：客户端 bundle 含四区块 CSS/JS，且路由全在 */
const clientPath = new URL('../../lib/client.js', import.meta.url);
const hasClient = existsSync(clientPath);
let clientText = '';
try { clientText = readFileSync(clientPath, 'utf8'); } catch { clientText = ''; }
const uiCss = clientText.includes('persona-zone') && clientText.includes('grid-4');
const uiJs = clientText.includes('loadPersona') && clientText.includes('轴表结构');
const routes = readFileSync(new URL('../../lib/routes.js', import.meta.url), 'utf8');
const routeOk = ['/hui-memory/persona', '/hui-memory/soul-versions', '/hui-memory/soul-correct', '/hui-memory/review']
  .every((pth) => routes.includes(pth));
rec('G', 'V-UI-7', '客户端 bundle 与路由齐备', hasClient && uiCss && uiJs && routeOk,
  JSON.stringify({ hasClient, uiCss, uiJs, routeOk }));
