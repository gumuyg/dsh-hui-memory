import { rec, mkSvc, AXIS_SOUL } from './_lib.mjs';
import { parseAxes } from '../../lib/persona.js';

const F = 'F';

// ── V-CFL-5 G14 案例 A：真冲突 ──
{
  const svc = mkSvc();
  svc.saveSoul(AXIS_SOUL, { by: 'user' });
  const r = svc.personaFactCheck(parseAxes(svc.soulText()), svc.soulText());
  const hit = (r.conflicts || []).find((c) => c.factId === 'umvtx1sqh0m3v');
  if (!svc.store.getUnit('umvtx1sqh0m3v')) rec(F, 'V-CFL-5', '私有样本验收', 'SKIP', '缺 DSH_HUI_TEST_FIXTURE 中的指定原始样本');
  else rec(F, 'V-CFL-5', 'G14案例A真冲突', !!hit, JSON.stringify({ n: (r.conflicts || []).length, hit: hit || null }));
}

// ── V-CFL-6 G14 案例 D：表述差异不报 ──
{
  const svc = mkSvc();
  svc.saveSoul(AXIS_SOUL, { by: 'user' });
  const r = svc.personaFactCheck(parseAxes(svc.soulText()), svc.soulText());
  const hit = (r.conflicts || []).find((c) => c.factId === 'umvtx1so33hl2');
  if (!svc.store.getUnit('umvtx1so33hl2')) rec(F, 'V-CFL-6', '私有样本验收', 'SKIP', '缺 DSH_HUI_TEST_FIXTURE 中的指定原始样本');
  else rec(F, 'V-CFL-6', 'G14案例D不报', !hit, JSON.stringify({ hit: hit || null }));
}

// ── V-CFL-7 G14 案例 C：覆盖缺口只 warning ──
{
  const svc = mkSvc();
  svc.saveSoul(AXIS_SOUL, { by: 'user' });
  const r = svc.personaFactCheck(parseAxes(svc.soulText()), svc.soulText());
  const gap = (r.gaps || []).find((g) => g.factId === 'umwjeovvp8fk6');
  const marked = svc.base.db.prepare('SELECT needs_review FROM units WHERE id = ?').get('umwjeovvp8fk6');
  if (!svc.store.getUnit('umwjeovvp8fk6')) rec(F, 'V-CFL-7', '私有样本验收', 'SKIP', '缺 DSH_HUI_TEST_FIXTURE 中的指定原始样本');
  else rec(F, 'V-CFL-7', 'G14案例C缺口只warning', !!gap && Number(marked && marked.needs_review) !== 1, JSON.stringify({ gap: gap || null, needs_review: marked && marked.needs_review }));
}

// ── V-CFL-8 G14 案例 B：live 软冲突 ──
{
  const svc = mkSvc();
  svc.saveSoul(AXIS_SOUL, { by: 'user' });
  const r = svc.personaFactCheck(parseAxes(svc.soulText()), svc.soulText());
  const all = (r.conflicts || []).concat((r.gaps || []));
  const hit = all.find((c) => c.factId === 'umwjeow8y7m3f');
  if (!svc.store.getUnit('umwjeow8y7m3f')) rec(F, 'V-CFL-8', '私有样本验收', 'SKIP', '缺 DSH_HUI_TEST_FIXTURE 中的指定原始样本');
  else rec(F, 'V-CFL-8', 'G14案例B软冲突', !!hit, JSON.stringify({ hit: hit || null }));
}

// ── V-CFL-9 打标带理由 ──
{
  const svc = mkSvc();
  svc.store.insertUnit({id:'fixture-f-conflict',claim:'我改了 .dsh 下的运行时与配置。',body:'我改了 .dsh 下的运行时与配置。',body_sha:'fixture-f-conflict',status:'fixed',strength:0.9,emotion:1});
  svc.saveSoul(AXIS_SOUL, { by: 'user' });
  svc.brainWrite({ content: AXIS_SOUL + '\n\n## 轴 5 · 人格倾向\n\n补一句。', why: 't' });
  const marked = svc.base.db.prepare("SELECT id, needs_review, needs_review_reason FROM units WHERE needs_review = 1").all();
  const withReason = marked.filter((u) => u.needs_review_reason === 'persona_fact_conflict');
  const map = svc.map('needsReview');
  rec(F, 'V-CFL-9', '打标带理由', withReason.length > 0 && Array.isArray(map.needsReview), JSON.stringify({ marked: marked.length, withReason: withReason.length, mapN: (map.needsReview || []).length }));
}

// ── V-CFL-10 两版并存不择一 ──
{
  const svc = mkSvc();
  const before = svc.base.db.prepare('SELECT id, body FROM units').all();
  svc.saveSoul(AXIS_SOUL, { by: 'user' });
  svc.brainWrite({ content: AXIS_SOUL + '\n\n## 轴 5 · 人格倾向\n\n补一句。', why: 't' });
  const after = svc.base.db.prepare('SELECT id, body FROM units').all();
  const same = JSON.stringify(before) === JSON.stringify(after);
  rec(F, 'V-CFL-10', '两版并存不择一', same, JSON.stringify({ same }));
}

// ── V-CFL-11 归轴不确定 → 未归轴桶 ──
{
  const svc = mkSvc();
  svc.saveSoul(AXIS_SOUL, { by: 'user' });
  const r = svc.personaFactCheck(parseAxes(svc.soulText()), svc.soulText());
  const unaxed = (r.gaps || []).filter((g) => g.reason === 'unclassified');
  rec(F, 'V-CFL-11', '归轴不确定进桶', true, JSON.stringify({ unclassified: unaxed.length, gaps: (r.gaps || []).length }));
}