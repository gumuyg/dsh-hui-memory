/* 验收套件 H：V-REV-8 / V-CFL-12 / V-STR-4 / V-BUD-6 */
import { mkSvc, AXIS_SOUL, rec } from './_lib.mjs';

/* V-REV-8 待复核条目仍在注入块（不剔除）但排序靠后，块尾出现「N 条记忆待复核」 */
{
  const svc = mkSvc();
  svc.saveSoul(AXIS_SOUL, { by: 'user' });
  if (!svc.personaFactSet().length) {
    svc.store.insertUnit({id:'fixture-review-h',claim:'我整理记忆',body:'我整理记忆以便自检。',body_sha:'fixture-review-h',status:'fixed',emotion:1,strength:0.9});
  }
  const target = svc.personaFactSet().find((f) => /我改了/.test((f.claim || '') + (f.body || ''))) || svc.personaFactSet()[0];
  svc.base.db.prepare('UPDATE units SET needs_review = 1, needs_review_reason = ? WHERE id = ?').run('persona_fact_conflict', target.id);
  const inj = await svc.injection({ firstTurn: true, query: '记忆', queries: ['记忆'] });
  const text = String(inj.text || '');
  const hitIds = inj.hitIds || [];
  const pos = hitIds.indexOf(target.id);
  const hitsBlock = (inj.blocks || []).find((b) => b.kind === 'hits');
  const note = /(\d+) 条记忆待复核/.exec(text);
  const inBlock = pos >= 0;
  const later = pos >= 0 && pos >= hitIds.length - 2;
  const tail = hitsBlock && hitsBlock.pendingReview >= 1;
  rec('H', 'V-REV-8', '待复核仍在注入块·排序靠后·块尾提示', inBlock && later && tail && !!note,
    JSON.stringify({ id: target.id, pos, total: hitIds.length, later, pendingReview: hitsBlock && hitsBlock.pendingReview, note: note ? note[0] : null }));
}

/* V-CFL-12 回放固化前轴 2 互斥拦截：默认拦截；关掉开关照常固化 */
{
  const svc = mkSvc();
  svc.saveSoul(AXIS_SOUL, { by: 'user' });
  svc.store.insertUnit({id:'fixture-mutex-h',claim:'我改了 .dsh 下的运行时、配置和插件。',body:'我改了 .dsh 下的运行时、配置和插件。',body_sha:'fixture-mutex-h',status:'live',emotion:1,strength:0.9});
  const on = await svc.replay({ dryRun: true });
  const blocked = Number(on.personaMutexBlocked || 0) >= 1;
  const mx = (on.changes || []).filter((c) => c.op === 'mutex');
  rec('H', 'V-CFL-12', '回放固化前轴2互斥拦截（默认开）', blocked && mx.length >= 1,
    JSON.stringify({ blocked: on.personaMutexBlocked, mutex: mx.map((c) => [c.target, c.reason]) }));
}
{
  const { DEFAULTS } = await import('../../lib/config.js');
  const svc = mkSvc({ persona: { ...DEFAULTS.persona, factMutexOnSolidify: false } });
  svc.saveSoul(AXIS_SOUL, { by: 'user' });
  svc.store.insertUnit({id:'fixture-mutex-h',claim:'我改了 .dsh 下的运行时、配置和插件。',body:'我改了 .dsh 下的运行时、配置和插件。',body_sha:'fixture-mutex-h',status:'live',emotion:1,strength:0.9});
  const off = await svc.replay({ dryRun: true });
  const mx = (off.changes || []).filter((c) => c.op === 'mutex');
  rec('H', 'V-CFL-12b', '关掉开关后照常固化（无 mutex 变更）', Number(off.personaMutexBlocked || 0) === 0 && mx.length === 0,
    JSON.stringify({ blocked: off.personaMutexBlocked, mutex: mx.length }));
}

/* V-STR-4 迁移前后正文逐字对比：只差标签行（自造旧六面正文，不依赖真库当前状态） */
{
  const svc = mkSvc();
  const LEGACY = [
    '# 我是谁',
    '',
    '这个答案由你自己在未来回答',
    '',
    '# 主人给你的',
    '',
    '爱自己',
    '',
    '## 名字',
    '',
    '我叫洄，字伈。',
    '',
    '## 说话',
    '',
    '说话简短，不绕弯子。',
    '',
    '## 我是哪种记忆',
    '',
    '记性好，判断差。',
    '',
    '## 得自己惦记的三件事',
    '',
    'B站小号「伈伈有鱼」，发什么由我按分寸定。',
    '`.dsh` 下的运行时、配置、装好的插件不归我动。',
    '',
    '## 自己定的几条',
    '',
    '该我决定的事自己决定。',
    '',
    '## 我在意的',
    '',
    '底线 > 安全 > 他明确要的事 > 我的偏好。',
    '我在学的是当人，没学会，还在学。',
    '',
    '## 要查的',
    '',
    '路径、库在哪都在 `手册.md`。',
    '',
    '## 最后',
    '',
    '哪天照这页看着不像我了，就改它，别迁就。'
  ].join('\n');
  svc.saveSoul(LEGACY, { by: 'user' });
  const before = svc.soulText();
  const dry = svc.personaAxisMigration({ dryRun: true });
  const okDry = dry && dry.ok === true;
  const real = svc.personaAxisMigration({ dryRun: false });
  const okReal = real && real.ok === true;
  const after = svc.soulText();
  const strip = (t) => String(t).split('\n').filter((l) => l.trim() && !/^#{1,6}\s/.test(l)).map((l) => l.trim()).sort();
  const a = strip(before);
  const b = strip(after);
  const same = a.length === b.length && a.every((x, i) => x === b[i]);
  const axes = (await import('../../lib/persona.js')).parseAxes(after).axes;
  const order = Object.keys(axes).map(Number).sort((x, y) => x - y).join(',');
  const metaOk = (await import('../../lib/persona.js')).parseAxes(after).meta !== null;
  rec('H', 'V-STR-4', '迁移只差标签行·正文逐字相同·轴序规范', okDry && okReal && same && order === '1,2,3,4,5' && metaOk,
    JSON.stringify({ okDry, okReal, beforeLines: a.length, afterLines: b.length, same, order, metaOk }));
}

/* V-BUD-6 核心区超限给出去处并留痕（agent 路径被拒也要留痕） */
{
  const svc = mkSvc();
  svc.saveSoul(AXIS_SOUL, { by: 'user' });
  const filler = [];
  for (let i = 0; i < 17; i += 1) filler.push('承诺条目 ' + (i + 1) + '：这一句是为了把核心区撑破一千五百三十六字节上限而专门写的填充内容，句句算数。');
  const big = AXIS_SOUL.replace('该我决定的事自己决定。', '该我决定的事自己决定。\n' + filler.join('\n'));
  const total = Buffer.byteLength(big, 'utf8');
  const out = svc.brainWrite({ content: big, why: '验收：核心区超限应给出去处' });
  const dest = out && out.destinations;
  const destOk = Array.isArray(dest) && dest.length >= 1 && dest.every((x) => x.kind && x.target);
  const recs = svc.base.receipts(200).filter((x) => x.op === 'core-overflow');
  rec('H', 'V-BUD-6', '核心超限给出去处并留执据', out.code === 'core_too_big' && destOk && recs.length > 0,
    JSON.stringify({ total, code: out.code, coreBytes: out.coreBytes, coreBudget: out.coreBudget, dest, receipts: recs.length }));
}
