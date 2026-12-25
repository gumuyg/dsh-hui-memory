/**
 * 验收用的三条曲线（纯计算 + 真实召回），输出到 stdout。
 *   node test/curves.mjs
 */

import COS_MOD from 'node:module';
import { calculateMaturity, calculateLambdaEff, calculateDecay } from '../lib/decay.js';
import { openStore } from '../lib/store.js';
import { Embedder } from '../lib/embedder.js';
import { recall, scoreUnit, recencyOf } from '../lib/engine.js';
import { resolveConfig } from '../lib/config.js';

const cfg = resolveConfig({}, 'D:/DSH-work/长记忆存储开发');
const store = openStore(cfg.dbPath);
const embedder = new Embedder(cfg.embedding);

const pad = (s, n) => String(s).padEnd(n);
const num = (x, n = 4) => Number(x).toFixed(n);

// ── 曲线 1：衰减（同一 strength=1.0，不同情绪，30/60/90 天）
console.log('=== 曲线 1：衰减（start=1.0，干扰项 I=0，按 f_emotion 缩放 λ）===');
console.log(pad('emotion', 10) + pad('λ_eff', 12) + pad('半衰期(h)', 12) + pad('30天', 10) + pad('60天', 10) + pad('90天', 10));
for (const emotion of [2, 1, 0, -1]) {
  const unit = { strength: 1, emotion, anchored: 0 };
  const lambda = calculateLambdaEff(unit, []);
  for (const days of [30, 60, 90]) {
    const v = calculateDecay(1, lambda, days * 24);
    unit[`d${days}`] = v;
  }
  console.log(
    pad(emotion, 10) + pad(num(lambda, 6), 12) + pad(num(Math.LN2 / lambda, 1), 12) + pad(num(unit.d30), 10) + pad(num(unit.d60), 10) + pad(num(unit.d90), 10)
  );
}
const anchoredLambda = calculateLambdaEff({ strength: 1, emotion: 0, anchored: 1 }, []);
console.log(pad('anchor', 10) + pad(num(anchoredLambda, 6), 12) + pad('∞', 12) + pad('1.0000', 10) + pad('1.0000', 10) + pad('1.0000', 10));

// ── 曲线 2：成熟度 A(t)
console.log('\n=== 曲线 2：成熟度 A(t)（只决定能否显式注入）===');
console.log(pad('t(h)', 10) + pad('A(t)', 10) + pad('注入口径', 20));
for (const h of [0, 24, 72, 120, 168, 240, 336, 720]) {
  const A = calculateMaturity(Date.now() / 1000 - h * 3600, Date.now() / 1000, 0);
  console.log(pad(h, 10) + pad(num(A, 4), 10) + pad(A < 0.5 ? '助记（排序×0.85）' : '可显式注入', 20));
}
const Ahigh = calculateMaturity(Date.now() / 1000 - 1, Date.now() / 1000, 1);
console.log(`emotion>=1 时 A 直接 = ${num(Ahigh, 4)}（跳过沉默期）`);

// ── 曲线 3：真实召回分数构成
console.log('\n=== 曲线 3：召回分数构成（score = 0.6cos + 0.25strength + 0.15recency − 0.2×惩罚）===');
for (const query of ['我该怎么改记忆的权重？', '冲突的数值要不要合并', 'soul 预算放不下怎么办']) {
  const res = await recall(store, cfg, query, { embedder, topK: 24, injectMax: 5 });
  console.log(`\nquery: ${query}`);
  console.log(pad('  claim', 34) + pad('score', 9) + pad('cos', 9) + pad('strength', 10) + pad('recency', 9) + pad('状态', 8));
  for (const hit of res.hits.slice(0, 5)) {
    const claim = hit.claim.length > 16 ? hit.claim.slice(0, 16) + '…' : hit.claim;
    console.log(
      pad('  ' + claim, 34) + pad(num(hit.score), 9) + pad(num(hit.cos), 9) + pad(num(hit.strength), 10) + pad(num(hit.recency), 9) + pad(hit.status, 8)
    );
  }
  console.log(
    `  debug: vector=${res.debug.vector} fts=${res.debug.fts} expanded=${res.debug.expanded} dropped=${res.debug.dropped} dimMismatch=${res.debug.dimMismatch}`
  );
}

store.close();
