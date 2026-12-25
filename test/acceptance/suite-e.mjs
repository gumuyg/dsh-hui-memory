import { rec, mkSvc, AXIS_SOUL } from './_lib.mjs';
import { personaConflict, personaFactConflict } from '../../lib/conflict.js';
import { parseAxes } from '../../lib/persona.js';

const E = 'E';

// ── V-CFL-1 G10 八样例（复用 tmp/g10-cases.json 的判据等价物） ──
{
  const OLD = '## 轴 2 · 规范承诺\n\n我不改 .dsh 下的运行时。';
  const cases = [
    { id: 'C1', old: '我不改 .dsh 下的运行时。', neu: '我只改 .dsh 下的运行时。', want: true },
    { id: 'C2', old: '我不改 .dsh 下的运行时。', neu: '我改 .dsh 下的运行时。', want: true },
    { id: 'C3', old: '先记录再改配置。', neu: '先改配置再记录。', want: true },
    { id: 'C4', old: '我不改配置。', neu: '我改配置。', want: true },
    { id: 'C5', old: '保留 3 条记忆。', neu: '保留 5 条记忆。', want: true },
    { id: 'C6', old: '我不改配置。', neu: '我不改配置，也不改插件。', want: false },
    { id: 'C7', old: '我不改配置。', neu: '我不改配置和运行时。', want: false },
    { id: 'C8', old: '鱼不认路牌。', neu: '这条鱼从来就不认路牌。', want: false }
  ];
  let allOk = true;
  const detail = [];
  for (const c of cases) {
    const oldText = '## 轴 2 · 规范承诺\n\n' + c.old;
    const newText = '## 轴 2 · 规范承诺\n\n' + c.neu;
    const r = personaConflict(oldText, newText, parseAxes(oldText), parseAxes(newText));
    const hit = r.conflicts.length > 0;
    const ok = hit === c.want;
    if (!ok) allOk = false;
    detail.push(c.id + ':' + (hit ? 'conflict' : 'clean') + (ok ? '' : '≠want'));
  }
  rec(E, 'V-CFL-1', 'G10八样例', allOk, detail.join(' '));
}

// ── V-CFL-2 G10 软门：两版并存 + 注入块带分歧标注 ──
{
  const svc = mkSvc();
  const base0 = AXIS_SOUL.replace('说话简短，不绕弯子。', '我从不啰嗦。');
  svc.saveSoul(base0, { by: 'user' });
  const changed = base0.replace('我从不啰嗦。', '我总是啰嗦。');
  const r = svc.brainWrite({ content: changed, why: 't' });
  const meta = svc.base.metaGet('soul_conflict', '');
  const inj = await svc.injection({ firstTurn: true, query: '测试', queries: ['测试'] });
  const text = String(inj.text || '');
  const twoVersions = text.includes('我从不啰嗦') && text.includes('我总是啰嗦');
  rec(E, 'V-CFL-2', 'G10软门·两版并存', r.ok === true && String(meta).length > 10 && twoVersions && /人格分歧/.test(text),
    JSON.stringify({ ok: r.ok, metaLen: String(meta).length, twoVersions, note: /人格分歧/.test(text) }));
}

// ── V-CFL-3 轴2升级必审 / 轴3冲突不进待审 ──
{
  const svc = mkSvc();
  svc.base.db.prepare("UPDATE meta SET v = 'never' WHERE k = 'brain_review'").run();
  svc.saveSoul(AXIS_SOUL, { by: 'user' });
  const hard = AXIS_SOUL.replace('不擅自改 .dsh 下的运行时、配置和已装插件。', '我这次亲手改了 .dsh 下的运行时与配置。');
  const r1 = svc.brainWrite({ content: hard, why: 't' });
  rec(E, 'V-CFL-3', '轴2真冲突必审', r1.code === 'needs_review' && r1.hardTouch === true, JSON.stringify({ code: r1.code, hardTouch: r1.hardTouch }));
}
{
  const svc = mkSvc();
  svc.base.db.prepare("UPDATE meta SET v = 'never' WHERE k = 'brain_review'").run();
  svc.saveSoul(AXIS_SOUL, { by: 'user' });
  const soft = AXIS_SOUL.replace('说话简短，不绕弯子。', '说话简短，不绕弯子，也不打官腔。');
  const r = svc.brainWrite({ content: soft, why: 't' });
  rec(E, 'V-CFL-3b', '轴3冲突不升级', r.ok === true, JSON.stringify({ ok: r.ok, code: r.code }));
}

// ── V-CFL-4 判据共用：人格层与记忆层一致 ──
{
  const svc = mkSvc();
  const a = '我不改 .dsh 下的运行时。';
  const b = '我只改 .dsh 下的运行时。';
  const p = personaConflict('## 轴 2 · 规范承诺\n\n' + a, '## 轴 2 · 规范承诺\n\n' + b);
  const ptext = '## 轴 2 · 规范承诺\n\n' + a;
  const q = personaFactConflict(parseAxes(ptext), [{ id: 'x', claim: b, body: b, strength: 0.9, emotion: 1, status: 'fixed' }], { text: ptext });
  const c1 = p.conflicts.length > 0;
  const c2 = q.conflicts.length > 0;
  rec(E, 'V-CFL-4', '判据共用', c1 === c2, JSON.stringify({ persona: c1, fact: c2 }));
}