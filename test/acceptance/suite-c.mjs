import { rec, mkSvc, AXIS_SOUL } from './_lib.mjs';

const C = 'C';
const V2 = AXIS_SOUL + '\n\n## 轴 5 · 人格倾向\n\n补充一句。';

// ── V-ID-1 轴级锚点生效 ──
{
  const svc = mkSvc();
  svc.saveSoul(AXIS_SOUL, { by: 'user' });
  const r = svc.brainWrite({ content: V2, why: 't' });
  rec(C, 'V-ID-1', '轴级锚点生效', r.ok === true && r.anchors && r.anchors.kept >= 5,
    JSON.stringify({ ok: r.ok, anchors: r.anchors, code: r.code }));
}

// ── V-ID-2 零锚点守卫 ──
{
  const svc = mkSvc();
  svc.saveSoul(AXIS_SOUL, { by: 'user' });
  const empty = '## 轴 1 · 叙事身份\n\n## 轴 6 · 情绪基线';
  const r = svc.brainWrite({ content: empty, why: 't' });
  rec(C, 'V-ID-2', '零锚点守卫拒写', r.ok === false && r.code === 'anchor_zero_guard', JSON.stringify({ code: r.code }));
}

// ── V-ID-3 认同门仍能拦 ──
{
  const svc = mkSvc();
  svc.saveSoul(AXIS_SOUL, { by: 'user' });
  const changed = AXIS_SOUL
    .replace('我叫洄，字伈，鱼不认路牌。', '我如今换了称呼与来历，完全不同的人。')
    .replace('不擅自改 .dsh 下的运行时、配置和已装插件。', '该由我亲手改动运行时的每一个角落。');
  const r = svc.brainWrite({ content: changed, why: 't' });
  rec(C, 'V-ID-3', '认同门拦下换锚', r.ok === false && r.code === 'identity_break' && r.anchors && r.anchors.ratio < 0.6,
    JSON.stringify({ code: r.code, anchors: r.anchors }));
}

// ── V-ID-4 核心变更必审（审核模式 never） ──
{
  const svc = mkSvc();
  svc.base.db.prepare("UPDATE meta SET v = 'never' WHERE k = 'brain_review'").run();
  svc.saveSoul(AXIS_SOUL, { by: 'user' });
  const changed = AXIS_SOUL.replace('不擅自改 .dsh 下的运行时、配置和已装插件。', '这次我决定改运行时的配置。');
  const r = svc.brainWrite({ content: changed, why: 't' });
  rec(C, 'V-ID-4', 'hard轴变更必审', r.ok === false && r.code === 'needs_review', JSON.stringify({ code: r.code, mode: r.mode, hardTouch: r.hardTouch }));
}

// ── V-ID-5 描述轴增删直通 ──
{
  const svc = mkSvc();
  svc.base.db.prepare("UPDATE meta SET v = 'never' WHERE k = 'brain_review'").run();
  svc.saveSoul(AXIS_SOUL, { by: 'user' });
  const changed = AXIS_SOUL + '\n\n## 轴 3 · 表达与风格\n\n再加一句：说话再短一点。';
  const r = svc.brainWrite({ content: changed, why: 't' });
  rec(C, 'V-ID-5', '描述轴增删直通', r.ok === true, JSON.stringify({ code: r.code, ok: r.ok }));
}

// ── V-ID-6 审核门可免审 ──
{
  const svc = mkSvc();
  svc.base.db.prepare("UPDATE meta SET v = 'first' WHERE k = 'brain_review'").run();
  svc.base.db.prepare("UPDATE meta SET v = '0' WHERE k = 'brain_review_acked'").run();
  svc.saveSoul(AXIS_SOUL, { by: 'user' });
  const first = svc.brainWrite({ content: AXIS_SOUL + '\n\n## 轴 3 · 表达与风格\n\n加一句。', why: 't' });
  const pending = svc.brainPending();
  const acked = svc.brainApprove({ remember: true });
  const second = svc.brainWrite({ content: V2, why: 't' });
  rec(C, 'V-ID-6', '审核门可免审', first.ok === false && first.code === 'needs_review' && !!acked && second.ok === true,
    JSON.stringify({ first: first.code, acked: acked && acked.ok, second: second.ok, secondCode: second.code }));
}