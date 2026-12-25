/* 验收套件 N：召回与注入闸门 B7 批（O13 阈值单一来源 + O24 硬边界自检 + O2 第 4 闸双绑） */
import fs from 'node:fs';
import path from 'node:path';
import { mkSvc, rec, ROOT } from './_lib.mjs';
import * as engine from '../../lib/engine.js';
import {
  DEFAULTS,
  resolveConfig,
  THRESHOLD_DEFAULTS,
  FALLBACK_MIN_COS,
  FALLBACK_MIN_STRENGTH
} from '../../lib/config.js';

/* V-B7-1 阈值九键齐全，且与消费端口径一致（单一来源） */
{
  const cfg = resolveConfig({}, ROOT);
  const th = cfg.thresholds || {};
  const keys = Object.keys(THRESHOLD_DEFAULTS);
  const missing = keys.filter((k) => !(k in th) || !Number.isFinite(Number(th[k])));
  const eff = engine.effectiveThresholds(cfg);
  const drift = keys.filter((k) => Number(eff[k]) !== Number(th[k]));
  // 阈值键数随回放模块扩到 22 —— 断言不再写死数字，改判「默认表 = 消费端口径」且无缺漏无漂移
  // 阈值键数随回放模块扩到 22 —— 断言不再写死数字，改判「默认表 = 消费端口径」且无缺漏无漂移
  // （__legacyApplied / __legacyConflicts 是旧键映射的记名键，不算阈值）
  const thKeys = Object.keys(th).filter((k) => !k.startsWith('__'));
  rec('N', 'V-B7-1', '阈值键齐全且与消费端口径一致（单一来源）',
    keys.length > 0 && !missing.length && !drift.length && thKeys.length === keys.length,
    JSON.stringify({ keyCount: keys.length, thKeyCount: thKeys.length, missing, drift, thresholds: th }));
}

/* V-B7-2 lib/ 下不再出现 0.62 / 0.34 字面量（config.js 真值表除外） */
{
  const bad = [];
  const scan = (dir) => {
    for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
      if (d.name === 'node_modules' || d.name === 'config.js') continue;
      const full = path.join(dir, d.name);
      if (d.isDirectory()) { scan(full); continue; }
      if (!d.name.endsWith('.js')) continue;
      const txt = fs.readFileSync(full, 'utf8');
      const m = txt.match(/0\.62|0\.34/g);
      if (m) bad.push(d.name + '×' + m.length);
    }
  };
  scan(path.join(ROOT, 'lib'));
  rec('N', 'V-B7-2', 'lib/ 下 0.62 / 0.34 字面量零命中（config.js 除外）', bad.length === 0, JSON.stringify({ bad }));
}

/* V-B7-3 旧键映射：raw 给旧键 → 映射进 thresholds 并记名（旧键保留一个版本周期） */
{
  const cfg = resolveConfig({ recall: { minCos: 0.61 }, inject: { minCosPure: 0.53 } }, ROOT);
  const th = cfg.thresholds;
  const applied = th.__legacyApplied || [];
  rec('N', 'V-B7-3', '旧键映射生效并记名（旧键保留一个版本周期）',
    Number(th.recallMinCos) === 0.61 && Number(th.injectPure) === 0.53
      && applied.includes('recallMinCos') && applied.includes('injectPure'),
    JSON.stringify({ recallMinCos: th.recallMinCos, injectPure: th.injectPure, applied }));
}

/* V-B7-4 新旧键同给 → 新键优先，旧键无权覆盖（threshold_legacy_override） */
{
  const cfg = resolveConfig({ thresholds: { recallMinCos: 0.47 }, recall: { minCos: 0.61 } }, ROOT);
  const th = cfg.thresholds;
  const conflicts = th.__legacyConflicts || [];
  rec('N', 'V-B7-4', '新旧键同给时新键优先，旧键无权覆盖（threshold_legacy_override）',
    Number(th.recallMinCos) === 0.47 && conflicts.includes('recallMinCos'),
    JSON.stringify({ recallMinCos: th.recallMinCos, conflicts }));
}

/* V-B7-5 自检新增四条断言全绿（阈值单源 + R18/R19/R20 硬边界） */
{
  const svc = mkSvc();
  const self = svc.selfCheck();
  const want = ['threshold-single-source', 'persona-not-in-recall-pool', 'persona-pool-isolated', 'axis-label-not-lexical'];
  const ids = (self.checks || []).map((c) => c.id);
  const missing = want.filter((id) => !ids.includes(id));
  const bad = (self.checks || []).filter((c) => want.includes(c.id) && !c.ok);
  rec('N', 'V-B7-5', '自检新增四条断言全绿（阈值单源 + R18/R19/R20 硬边界）',
    !missing.length && !bad.length,
    JSON.stringify({
      missing,
      bad: bad.map((c) => c.id + ' → ' + c.detail),
      detail: (self.checks || []).filter((c) => want.includes(c.id)).map((c) => c.id + ' = ' + c.detail)
    }));
}

/* V-B7-6 O2：第 4 闸兜底改双绑（cos ≥ 0.35 且 strength ≥ 0.9），并已接线 */
{
  const cfg = resolveConfig({}, ROOT);
  const pass = engine.fallbackPass({ cos: 0.9, strength: 0.95 }, cfg);
  const weakCos = engine.fallbackPass({ cos: 0.2, strength: 0.95 }, cfg);
  const weakStrength = engine.fallbackPass({ cos: 0.9, strength: 0.5 }, cfg);
  const src = fs.readFileSync(path.join(ROOT, 'lib', 'engine.js'), 'utf8');
  const wired = /strongEnough\s*=\s*\(h\)\s*=>\s*fallbackPass\(h,\s*cfg\)/.test(src);
  rec('N', 'V-B7-6', '第 4 闸兜底改双绑（cos ≥ 0.35 且 strength ≥ 0.9）并已接线',
    pass && !weakCos && !weakStrength && wired,
    JSON.stringify({ pass, weakCos, weakStrength, wired, minCos: FALLBACK_MIN_COS, minStrength: FALLBACK_MIN_STRENGTH }));
}
