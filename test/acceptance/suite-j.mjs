/* 验收套件 J：召回与注入闸门 B3 批（O3 冲突判据换共用件 + O22 阈值） */
import { mkSvc, rec } from './_lib.mjs';

/* 造一条带向量的记忆（测试库向量维度固定 8，避开真库 1024 维） */
function addVec(svc, claim, body, vec) {
  const id = 'u_b3_' + Math.random().toString(36).slice(2, 10);
  svc.store.insertUnit({
    id,
    space_id: 'default',
    claim,
    body,
    body_sha: 'sha_b3_' + id,
    strength: 0.9,
    emotion: 0,
    status: 'live'
  });
  svc.store.setVector(id, vec);
  return id;
}
const VEC_A = [1, 0, 0, 0, 0, 0, 0, 0];
const VEC_B = [0.99, 0.1, 0, 0, 0, 0, 0, 0];
const VEC_SOFT = [0.95, 0.2, 0.1, 0, 0, 0, 0, 0];

/* V-B3-1 阈值来自 cfg.thresholds（不再用 0.62 这个字面量） */
{
  const svc = mkSvc();
  const out = svc.markConflicts({ limit: 20 });
  const th = out && out.thresholds ? out.thresholds : {};
  const ok = Number(th.conflictMinCos) === 0.75 && Number(th.conflictHardMinCos) === 0.85;
  rec('J', 'V-B3-1', '冲突阈值来自 cfg.thresholds（0.75 / 0.85）', ok,
    JSON.stringify({ thresholds: th, cfg: svc.cfg.thresholds }));
}

/* V-B3-2 阈值可配置覆盖（cfg 是唯一来源） */
{
  const svc = mkSvc({ thresholds: { conflictMinCos: 0.9, conflictHardMinCos: 0.95 } });
  const out = svc.markConflicts({ limit: 20 });
  const th = out && out.thresholds ? out.thresholds : {};
  const ok = Number(th.conflictMinCos) === 0.9 && Number(th.conflictHardMinCos) === 0.95;
  rec('J', 'V-B3-2', '冲突阈值可被 cfg 覆盖', ok, JSON.stringify({ thresholds: th }));
}

/* V-B3-3 硬冲突写入 conflicts 表，且记录里带共享取值（R8 实体门 + R9 取值门） */
{
  const svc = mkSvc();
  const ca = '我不改 .dsh 下的运行时配置';
  const cb = '我改了 .dsh 下的运行时配置';
  const ia = addVec(svc, ca, ca, VEC_A);
  const ib = addVec(svc, cb, cb, VEC_B);
  const out = svc.markConflicts({ apply: true, maxWrites: 50 });
  const items = (out && out.items) || [];
  const mine = items.find((x) => x.a === ia && x.b === ib) || items.find((x) => (x.a === ia && x.b === ib) || (x.a === ib && x.b === ia));
  const lo = ia < ib ? ia : ib;
  const hi = ia < ib ? ib : ia;
  const row = svc.base.db.prepare('SELECT * FROM conflicts WHERE a_unit = ? AND b_unit = ?').get(lo, hi);
  const sharedOk = !!(mine && Array.isArray(mine.shared) && mine.shared.length > 0);
  const typesOk = !!(mine && Array.isArray(mine.types) && mine.types.length > 0);
  rec('J', 'V-B3-3', '硬冲突写入 conflicts 表 + 共享取值入账', !!row && sharedOk && typesOk && mine.hard === true,
    JSON.stringify({ ia, ib, row: row || null, mine: mine || null, sharedOk, typesOk }));
}

/* V-B3-4 追加关系（详略差异）不判冲突、不写表（R8） */
{
  const svc = mkSvc();
  const ca = '我不改配置';
  const cb = '我不改配置，也不改插件';
  const ia = addVec(svc, ca, ca, VEC_SOFT);
  const ib = addVec(svc, cb, cb, VEC_SOFT);
  const out = svc.markConflicts({ apply: true, maxWrites: 50 });
  const items = (out && out.items) || [];
  const mine = items.find((x) => (x.a === ia && x.b === ib) || (x.a === ib && x.b === ia));
  const lo = ia < ib ? ia : ib;
  const hi = ia < ib ? ib : ia;
  const row = svc.base.db.prepare('SELECT * FROM conflicts WHERE a_unit = ? AND b_unit = ?').get(lo, hi);
  rec('J', 'V-B3-4', '追加关系不判冲突、不写 conflicts 表', !mine && !row,
    JSON.stringify({ ia, ib, row: row || null, mine: mine || null, conflicts: out.conflicts }));
}

/* V-B3-5 判据同源（R17）：自检 conflict-criteria 绿 */
{
  const svc = mkSvc();
  const sc = svc.selfCheck();
  const hit = (sc.checks || []).find((c) => c.id === 'conflict-criteria');
  rec('J', 'V-B3-5', '记忆层与人格层判据同源（自检 conflict-criteria）', !!(hit && hit.ok),
    JSON.stringify({ ok: sc.ok, hit: hit || null }));
}

/* V-B3-6 失败码通道存在（R8 / R9 计数） */
{
  const svc = mkSvc();
  const out = svc.markConflicts({ limit: 30 });
  const iss = (out && out.issues) || {};
  const ok = Object.prototype.hasOwnProperty.call(iss, 'conflict_without_entity') &&
    Object.prototype.hasOwnProperty.call(iss, 'conflict_missing_shared_value');
  rec('J', 'V-B3-6', '冲突闸门失败码通道存在（conflict_without_entity / conflict_missing_shared_value）', ok,
    JSON.stringify({ issues: iss }));
}
