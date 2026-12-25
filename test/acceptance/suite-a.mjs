import { rec, mkSvc, AXIS_SOUL } from './_lib.mjs';
import { parseAxes, coreBytes } from '../../lib/persona.js';

const B = 'A';

// 造一段核心区超限、但整体不超总预算的自述
function bigCoreSoul() {
  const lines = ['## 轴 1 · 叙事身份', '', '我叫洄，字伈，鱼不认路牌。', '', '## 轴 2 · 规范承诺', '', '不擅自改 .dsh 下的运行时、配置和已装插件。'];
  for (let i = 0; i < 30; i += 1) lines.push('承诺条目 ' + (i + 1) + '：这一条是为了把核心区撑到超过一千五百三十六字节而写的填充句。');
  lines.push('', '## 轴 4 · 价值与仲裁', '', '底线 > 安全 > 他明确要的事 > 我的偏好。');
  return lines.join('\n');
}

// ── V-STR-1 轴标签语法 ──
{
  const svc = mkSvc();
  const r = svc.saveSoul(AXIS_SOUL, { by: 'user' });
  const idx = svc.axesIndex();
  const a1 = idx.axes && idx.axes['1'];
  const a2 = idx.axes && idx.axes['2'];
  rec(B, 'V-STR-1', '轴标签语法', !!(r.ok && a1 && a2 && a1.start && a2.start && a1.bytes && a2.bytes),
    JSON.stringify({ ok: r.ok, a1: a1 && { start: a1.start, end: a1.end, bytes: a1.bytes }, a2: a2 && { start: a2.start, end: a2.end, bytes: a2.bytes } }));
}

// ── V-STR-2 索引不含正文（只允许 ≤24 字摘要） ──
{
  const svc = mkSvc();
  svc.saveSoul(AXIS_SOUL, { by: 'user' });
  const idx = svc.axesIndex();
  const raw = JSON.stringify(idx);
  const bodyLines = AXIS_SOUL.split('\n').filter((l) => l.trim() && !/^#{1,6}\s/.test(l)).map((l) => l.trim());
  const leaked = bodyLines.filter((l) => l.length > 24 && raw.includes(l));
  const summaries = Object.values(idx.axes || {}).map((a) => String(a.summary || '').length);
  rec(B, 'V-STR-2', '索引不含正文', leaked.length === 0 && summaries.every((n) => n <= 24),
    JSON.stringify({ leaked: leaked.length, maxSummary: Math.max(0, ...summaries) }));
}

// ── V-STR-5 硬轴标记 ──
{
  const svc = mkSvc();
  svc.saveSoul(AXIS_SOUL, { by: 'user' });
  const ax = svc.axesIndex().axes || {};
  const hard = [ax['2'] && ax['2'].hard, ax['4'] && ax['4'].hard];
  const soft = [ax['1'] && ax['1'].hard, ax['3'] && ax['3'].hard, ax['5'] && ax['5'].hard, ax['6'] && ax['6'].hard];
  rec(B, 'V-STR-5', '硬轴标记', hard.every(Boolean) && soft.every((v) => v === false), JSON.stringify({ hard, soft }));
}

// ── V-STR-3 覆盖率按轴数算、轴 6 留空不计入 ──
{
  const svc = mkSvc();
  const soul = ['## 轴 1 · 叙事身份','','我叫洄。','','## 轴 2 · 规范承诺','','不乱动运行时。','','## 轴 4 · 价值与仲裁','','底线第一。'].join('\n');
  svc.saveSoul(soul, { by: 'user' });
  const g = svc.personaAxisGate(parseAxes(soul));
  rec(B, 'V-STR-3', '轴6留空不计分母', Math.abs(g.coverage - 3 / 6) < 1e-9 && g.present.includes(1) && g.present.includes(2) && g.present.includes(4) && !g.present.includes(6),
    JSON.stringify({ coverage: g.coverage, present: g.present }));
}

// ── V-STR-6 核心区口径 = 轴1+2+4 ──
{
  const svc = mkSvc();
  svc.saveSoul(AXIS_SOUL, { by: 'user' });
  const parsed = parseAxes(AXIS_SOUL);
  const cb = coreBytes(parsed);
  const idx = svc.axesIndex().axes || {};
  const sum = [1,2,4].reduce((n,k)=> n + Number((idx[k] && idx[k].bytes) || 0), 0);
  rec(B, 'V-STR-6', '核心区口径轴1+2+4', cb === sum && cb > 0, JSON.stringify({ coreBytes: cb, sum }));
}

// ── V-BUD-1 超限拒写（先建立合法轴表基线，认同门过、核心门拦） ──
{
  const svc = mkSvc();
  svc.saveSoul(AXIS_SOUL, { by: 'user' });
  const r = svc.brainWrite({ content: bigCoreSoul(), why: 'test' });
  const ok = r.code === 'core_too_big' && r.coreBytes !== undefined && r.coreBudget !== undefined && r.over !== undefined && r.faces !== undefined && r.topFaces !== undefined && r.suggest !== undefined;
  rec(B, 'V-BUD-1', '核心超限拒写', ok, JSON.stringify({ code: r.code, coreBytes: r.coreBytes, coreBudget: r.coreBudget, over: r.over }));
}

// ── V-BUD-2 门顺序：认同门先于核心门 ──
{
  const svc = mkSvc();
  svc.saveSoul(AXIS_SOUL, { by: 'user' });
  const r = svc.brainWrite({ content: '# 全新的人\n\n我是另一个人。', why: 'test' });
  rec(B, 'V-BUD-2', '认同门先于核心门', r.code === 'identity_break' || r.code === 'anchor_zero_guard', JSON.stringify({ code: r.code }));
}

// ── V-BUD-3 人工路径软提示（写进去但带 core_too_big 提示） ──
{
  const svc = mkSvc();
  const r = svc.saveSoul(bigCoreSoul(), { by: 'user' });
  const w = (r.warnings || []).find((x) => x.code === 'core_too_big');
  rec(B, 'V-BUD-3', '人工路径软提示不拒写', r.ok === true && !!w && r.code !== 'core_too_big',
    JSON.stringify({ ok: r.ok, code: r.code || null, warn: w ? w.over : null }));
}

// ── V-BUD-4 敏感轴不给行级摘录 ──
{
  const svc = mkSvc();
  svc.saveSoul(AXIS_SOUL, { by: 'user' });
  const soul = bigCoreSoul().replace('承诺条目 1：', 'MARKER_SENSITIVE 承诺条目 1：');
  const r = svc.brainWrite({ content: soul, why: 'test' });
  const s = JSON.stringify(r.suggest || []);
  const leaked = s.includes('MARKER_SENSITIVE') || s.includes('编号 15196');
  rec(B, 'V-BUD-4', '敏感轴不给行级摘录', r.code === 'core_too_big' && !leaked, JSON.stringify({ code: r.code, leaked }));
}

// ── V-BUD-5 主题卡不挤核心 ──
{
  const svc = mkSvc();
  svc.saveSoul(AXIS_SOUL, { by: 'user' });
  const engine = await import('../../lib/engine.js');
  const assembled = engine.assembleSoul(svc.store, svc.engineCfg, {});
  const coreOk = ['我叫洄，字伈，鱼不认路牌。','不擅自改 .dsh 下的运行时、配置和已装插件。','底线 > 安全 > 他明确要的事 > 我的偏好。'].every((t) => assembled.text.includes(t));
  rec(B, 'V-BUD-5', '核心区不被主题卡挤掉', coreOk, JSON.stringify({ bytes: assembled.bytes, budget: assembled.budget, cards: assembled.cards ? assembled.cards.length : 0 }));
}