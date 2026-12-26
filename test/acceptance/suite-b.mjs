import { rec, mkSvc, AXIS_SOUL } from './_lib.mjs';

const B = 'B';
const V2 = AXIS_SOUL + '\n\n## 轴 3 · 表达与风格\n\n补充：说话再短一点。';

// ── V-VER-1 写入必快照：4 次写入后恰好 1 visible + 1 archived ──
{
  const svc = mkSvc();
  svc.saveSoul(AXIS_SOUL, { by: 'user' });
  svc.saveSoul(V2, { by: 'user' });
  svc.saveSoul(AXIS_SOUL + '\n\n（第三版）', { by: 'user' });
  svc.saveSoul(V2 + '\n\n（第四版）', { by: 'user' });
  const vs = svc.soulVersions(50);
  const visible = vs.filter((v) => v.state === 'visible');
  const archived = vs.filter((v) => v.state === 'archived');
  rec(B, 'V-VER-1', '写入必快照·窗口1+1', visible.length === 1 && archived.length === 1,
    JSON.stringify({ total: vs.length, visible: visible.length, archived: archived.length }));
}

// ── V-VER-2 快照内容正确：最新一条 soul 等于该次写入前的正文 ──
{
  const svc = mkSvc();
  svc.saveSoul(AXIS_SOUL, { by: 'user' });
  svc.saveSoul(V2, { by: 'user' });
  const rows = svc.base.db.prepare('SELECT version, soul, sha, state FROM soul_versions WHERE space_id = ? ORDER BY version DESC').all('default');
  const latest = rows[0];
  const ok = latest && String(latest.soul).trim() === AXIS_SOUL.trim() && !!latest.sha;
  rec(B, 'V-VER-2', '快照内容=写入前正文', ok, JSON.stringify({ version: latest && latest.version, state: latest && latest.state, head: String(latest && latest.soul).slice(0, 40) }));
}

// ── V-VER-3 无快照拒写 → 自检报 version_snapshot_missing ──
{
  const svc = mkSvc();
  svc.saveSoul(AXIS_SOUL, { by: 'user' });
  // 绕过 saveSoul 直接改 spaces.soul，并把可见版本删掉
  svc.base.db.prepare('DELETE FROM soul_versions WHERE space_id = ?').run('default');
  svc.base.db.prepare('UPDATE spaces SET soul = ? WHERE id = ?').run('绕过后直接写入的自述', 'default');
  const sc = svc.selfCheck();
  const hit = sc.checks.find((c) => c.id === 'persona-snapshot');
  rec(B, 'V-VER-3', '绕过写入被自检发现', !!(hit && !hit.ok && /version_snapshot_missing/.test(hit.detail)),
    JSON.stringify({ ok: sc.ok, detail: hit && hit.detail }));
}

// ── V-VER-4 还原走全闸门：还原超核心预算的旧版 → restore_gate_failed ──
{
  const svc = mkSvc();
  // 现行自述带自称（轴表模式 → 每个轴首句都是锚点）
  svc.saveSoul(AXIS_SOUL, { by: 'user' });
  const before = svc.soulText();
  // 造一个 visible 版本：正文里没有任何自称 → 还原时锚点归零，必须被 G18 拦下
  const maxV = svc.base.db.prepare('SELECT MAX(version) AS v FROM soul_versions WHERE space_id = ?').get('default');
  const ver = Number((maxV && maxV.v) || 0) + 1;
  const soul = '纯陈述：这一版通篇没有自称，用来验证还原会被零锚点守卫拦下。';
  svc.base.db.prepare(
    'INSERT INTO soul_versions (space_id, version, soul, axes_json, bytes, sha, state, reason, op, created_at)'
    + ' VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, ?)'
  ).run('default', ver, soul, Buffer.byteLength(soul, 'utf8'), 'x', 'visible', 'test-fixture', 'test', Date.now());
  const r = svc.restoreVersion(ver, { by: 'human' });
  const same = String(svc.soulText()) === String(before);
  rec(B, 'V-VER-4', '还原被闸门拦→restore_gate_failed', r.ok === false && r.code === 'restore_gate_failed' && same,
    JSON.stringify({ code: r.code, gateCode: r.gateCode, soulUnchanged: same }));
}

// ── V-VER-5 还原产生新版本（reason=restore:<v>） ──
{
  const svc = mkSvc();
  svc.saveSoul(AXIS_SOUL, { by: 'user' });
  svc.saveSoul(V2, { by: 'user' });
  const visible = svc.soulVersions(50).find((v) => v.state === 'visible');
  const r = svc.restoreVersion(visible.version, { by: 'human' });
  const rows = svc.base.db.prepare('SELECT version, reason FROM soul_versions WHERE space_id = ? ORDER BY version DESC').all('default');
  const rest = rows.find((x) => /^restore:\d+$/.test(String(x.reason || '')));
  rec(B, 'V-VER-5', '还原产生新版本', r.ok === true && !!rest, JSON.stringify({ ok: r.ok, restoredFrom: r.restoredFrom, newReason: rest && rest.reason }));
}

// ── V-VER-6 保留位清理 + soul-version-purge 执据 ──
{
  const svc = mkSvc();
  svc.saveSoul(AXIS_SOUL, { by: 'user' });
  svc.saveSoul(V2, { by: 'user' });
  svc.saveSoul(AXIS_SOUL + '\n\n（三）', { by: 'user' });
  svc.saveSoul(V2 + '\n\n（四）', { by: 'user' });
  const purges = svc.base.db.prepare('SELECT after_json FROM receipts WHERE op = ?').all('soul-version-purge');
  const last = purges[purges.length - 1];
  let hasRange = false;
  try {
    const a = JSON.parse(String(last && last.after_json || '{}'));
    const b = JSON.parse(String(last && last.before_json || '{}'));
    hasRange = (a.from !== undefined || b.from !== undefined) && Number(a.bytes || b.bytes || 0) > 0;
  } catch { hasRange = false; }
  rec(B, 'V-VER-6', '保留位清理留purge执据', purges.length > 0 && hasRange, JSON.stringify({ purges: purges.length, after: last && last.after_json }));
}

// ── V-VER-7 归档版不可还原 → restore_gate_failed ──
{
  const svc = mkSvc();
  svc.saveSoul(AXIS_SOUL, { by: 'user' });
  svc.saveSoul(V2, { by: 'user' });
  svc.saveSoul(AXIS_SOUL + '\n\n（三）', { by: 'user' });
  const vs = svc.soulVersions(50);
  const arch = vs.find((v) => v.state === 'archived');
  const r = arch ? svc.restoreVersion(arch.version, { by: 'human' }) : { ok: false, code: 'no_archived' };
  rec(B, 'V-VER-7', '归档版不可还原', r.ok === false && r.code === 'restore_gate_failed', JSON.stringify({ code: r.code, gateCode: r.gateCode }));
}

// ── V-VER-9 执据含正文全文 ──
{
  const svc = mkSvc();
  svc.saveSoul(AXIS_SOUL, { by: 'user' });
  svc.setSettings({brainReview:'never'});
  const write = svc.brainWrite({ content: V2, why: 'test' });
  const rows = svc.base.db.prepare('SELECT op, before_json, after_json FROM receipts WHERE op = ? ORDER BY id DESC').all('brain-write');
  const r0 = rows[0];
  let after = null; try { after = JSON.parse(String(r0 && r0.after_json || '{}')); } catch {}
  const hasText = write.ok === true && after && typeof after.text === 'string' && after.text.length > 20;
  rec(B, 'V-VER-9', '执据存正文全文', !!hasText, JSON.stringify({ keys: after ? Object.keys(after) : [], textLen: after && after.text ? after.text.length : 0 }));
}