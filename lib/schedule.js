/**
 * 调度判定：把「该不该跑」从 setInterval 里拆出来，纯函数、可测。
 * 两条规则：
 *   1) 到点反思：命中那一分钟，或错过但没超过 catchUpHours（补跑）
 *   2) 空闲回放：距上次落库回放 ≥ idleMinutes，且今天没超过 maxPerDay
 */

export function todayKey(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * @returns {{due:boolean, reason:'on-time'|'catch-up'|'already'|'not-yet'|'bad-time', lateHours:number}}
 */
export function reflectDue({ now = new Date(), at = '03:30', lastDay = '', catchUpHours = 12 } = {}) {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(at || ''));
  if (!m) return { due: false, reason: 'bad-time', lateHours: 0 };
  const today = todayKey(now);
  if (lastDay === today) return { due: false, reason: 'already', lateHours: 0 };

  const due = new Date(now);
  due.setHours(Number(m[1]), Number(m[2]), 0, 0);
  const lateHours = (now.getTime() - due.getTime()) / 3600000;
  const sameMinute =
    now.getHours() === Number(m[1]) && now.getMinutes() === Number(m[2]);

  if (sameMinute) return { due: true, reason: 'on-time', lateHours };
  if (lateHours > 0 && lateHours <= Number(catchUpHours || 0) + 1 / 60) {
    return { due: true, reason: 'catch-up', lateHours };
  }
  // O14 跨天补跑：昨天（更早）跑过、今天没跑，隔天启动也补一次
  if (lateHours > 0 && lastDay && lastDay !== today) {
    const gap = dayGap(lastDay, today);
    if (gap >= 1 && gap <= 2) {
      return { due: true, reason: 'catch-up', lateHours, crossDay: true, gapDays: gap };
    }
  }
  return { due: false, reason: lateHours > 0 ? 'not-yet' : 'already', lateHours };
}

/** 两个 'YYYY-MM-DD' 之间差几天（差值取正；解析不了返回 0） */
function dayGap(a, b) {
  const pa = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(a || ''));
  const pb = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(b || ''));
  if (!pa || !pb) return 0;
  const da = Date.UTC(Number(pa[1]), Number(pa[2]) - 1, Number(pa[3]));
  const db = Date.UTC(Number(pb[1]), Number(pb[2]) - 1, Number(pb[3]));
  return Math.round((db - da) / 86400000);
}

/**
 * 空闲回放该不该跑。
 * @returns {{due:boolean, idleMinutes:number, reason:string}}
 */
export function idleReplayDue({
  now = Date.now(),
  lastAt = 0,
  idleMinutes = 30,
  todayCount = 0,
  maxPerDay = 6,
  dryRun = false,
  enabled = true
} = {}) {
  const idle = lastAt ? (now - Number(lastAt)) / 60000 : Infinity;
  if (!enabled) return { due: false, idleMinutes: idle, reason: 'disabled' };
  // 问题3=C2：dry-run 下不再静默不跑 —— 照样跑引擎，但只试算（due=true + reason 区分）
  if (dryRun) return { due: true, idleMinutes: idle, reason: 'dry-run-preview' };
  if (todayCount >= Number(maxPerDay || 0)) return { due: false, idleMinutes: idle, reason: 'quota' };
  if (lastAt && idle < Number(idleMinutes || 0)) return { due: false, idleMinutes: idle, reason: 'not-idle' };
  return { due: true, idleMinutes: idle, reason: 'idle' };
}
