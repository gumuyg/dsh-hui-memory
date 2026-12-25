/**
 * 回放第 8/9 步的共享实现：孤岛补边 + 冲突标记。
 *
 * 为什么单独成文件：O16「冲突写入口唯一」——直调 engine.replay 与走 service.replay
 * 必须得到同一结果。原先 autoLink / markConflicts 住在 service 层，只有真落库才跑，
 * 试算看不到、两条入口还会分叉。现在两条入口都调这里。
 *
 * 依赖方向：只依赖 embedder / config / conflict，不依赖 engine / service（无环）。
 */
import { cosine } from './embedder.js';
import { THRESHOLD_DEFAULTS } from './config.js';
import { factValueConflict, sharedValue, polarityConflicts, judgePair } from './conflict.js';

function num(v, d) {
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
}

/**
 * 共现边种子权重（Q2 / Q3）：
 *   base + min(bonusMax, step × (共同出现次数 - 1))，再封顶 wMax。
 * 一次共现 = base（高于剪枝阈值），五次共现 = base + 4×step。
 * 关键点：种子权重必须永远高于 pruneMinW，否则同轮建边即被剪。
 */
export function linkSeedWeight(sharedCount, th = {}) {
  const base = num(th.linkSeedW, THRESHOLD_DEFAULTS.linkSeedW);
  const step = num(th.linkSeedBonusStep, THRESHOLD_DEFAULTS.linkSeedBonusStep);
  const bonusMax = num(th.linkSeedBonusMax, THRESHOLD_DEFAULTS.linkSeedBonusMax);
  const wMax = num(th.linkSeedWMax, THRESHOLD_DEFAULTS.linkSeedWMax);
  const bonus = Math.min(bonusMax, step * Math.max(0, Number(sharedCount || 0) - 1));
  return Math.min(wMax, base + bonus);
}

/**
 * R9：干扰项系数按 links.kind 取（原先一律 sim=0.5 / bias=1，等于没有区分）。
 * 现只有 cooccur / auto 两档；结构写成 kind → 系数表，将来加通道只改这张表。
 * cooccur 是同会话共现（弱干扰），auto 是语义自动补边（强干扰）。
 */
export function interferenceByKind(kind, th = {}) {
  const sim = num(th.interferenceSim, THRESHOLD_DEFAULTS.interferenceSim);
  const bias = num(th.interferenceBias, THRESHOLD_DEFAULTS.interferenceBias);
  const table = {
    cooccur: { simMul: 1, biasMul: 1 },
    auto: { simMul: 1.5, biasMul: 1 }
  };
  const row = table[kind] || { simMul: 1, biasMul: 1 };
  return { sim: sim * row.simMul, bias: bias * row.biasMul };
}

/** 边衰减 lambda：单一来源在 cfg.thresholds.linkLambda */
export function linkLambdaOf(cfg) {
  const th = (cfg && cfg.thresholds) || {};
  return num(th.linkLambda, num((cfg && cfg.replay && cfg.replay.linkLambda), THRESHOLD_DEFAULTS.linkLambda));
}

/**
 * 第 8 步：给孤岛单元（度数 ≤ 1）补语义最近邻，kind='auto'。
 * 只写边，不改 strength、不写单元 —— 符合「权重只在回放里改」。
 */
export function scanAutoLink(store, cfg, { apply = false, minCos = null, maxPerUnit = 2, limit = 200, maxLinks = 40, extraLinks = [] } = {}) {
  const th = (cfg && cfg.thresholds) || {};
  const cosFloor = num(minCos != null ? minCos : th.autoLinkMinCos, THRESHOLD_DEFAULTS.autoLinkMinCos);
  const units = store.allUnits().filter((u) => u.status !== 'tombstone');
  const links = store.allLinks();
  const degree = new Map();
  for (const l of links) {
    degree.set(l.src, (degree.get(l.src) || 0) + 1);
    degree.set(l.dst, (degree.get(l.dst) || 0) + 1);
  }
  // 干跑等价（V-R13）：第 3 步的共现边在落库模式下已经写进 links，
  // 干跑时它们还不在库里 —— 必须把「将会写进去的边」先算进度数，
  // 否则孤岛判定两边不一样，补边计划就会分叉。
  for (const l of extraLinks || []) {
    degree.set(l.src, (degree.get(l.src) || 0) + 1);
    degree.set(l.dst, (degree.get(l.dst) || 0) + 1);
  }
  const lonely = units.filter((u) => (degree.get(u.id) || 0) <= 1);
  const vectors = store.allVectors();
  const byId = new Map(vectors.map((v) => [v.unit_id || v.id, v.vector || v.vec]));
  const ids = units.map((u) => u.id);
  const plan = [];
  for (const u of lonely.slice(0, limit)) {
    const uv = byId.get(u.id);
    if (!uv || !uv.length) continue;
    const scored = [];
    for (const other of ids) {
      if (other === u.id) continue;
      const ov = byId.get(other);
      if (!ov || !ov.length || ov.length !== uv.length) continue;
      const c = cosine(uv, ov);
      if (c >= cosFloor) scored.push([other, c]);
    }
    scored.sort((a, b) => b[1] - a[1]);
    for (const [other, c] of scored.slice(0, maxPerUnit)) {
      if (plan.length >= maxLinks) break;
      plan.push({ src: u.id, dst: other, w: Number(Math.min(0.9, c).toFixed(3)) });
    }
  }
  let written = 0;
  if (apply) {
    for (const p of plan) {
      store.linkUpsert(p.src, p.dst, p.w, 'auto');
      written += 1;
    }
  }
  return { lonely: lonely.length, candidates: plan.length, written, apply, plan, sample: plan.slice(0, 5) };
}

/**
 * 第 9 步：标冲突（不合并不覆盖，人裁决）。
 *   候选：向量 topK 近邻（cfg.thresholds.conflictTopK），不再 O(n²) 全对扫描
 *   判定：lib/conflict.js 的 factValueConflict（共享实体 → 排除追加 → 极性互斥）
 *   精排：judgePair（与人格层同一把尺）
 */
export function scanConflicts(store, cfg, { apply = false, maxWrites = 3, topK = null, onConflict = null } = {}) {
  const th = (cfg && cfg.thresholds) || {};
  const candMin = num(th.conflictMinCos, THRESHOLD_DEFAULTS.conflictMinCos);
  const hardMin = num(th.conflictHardMinCos, THRESHOLD_DEFAULTS.conflictHardMinCos);
  const k = num(topK != null ? topK : th.conflictTopK, THRESHOLD_DEFAULTS.conflictTopK);
  const units = store.allUnits().filter((u) => u.status !== 'tombstone');
  const vecs = new Map(store.allVectors().map((r) => [r.id, r.vec]));
  const pool = units.filter((u) => vecs.has(u.id));
  const issues = { conflict_without_entity: 0, conflict_missing_shared_value: 0 };
  const seen = new Set();
  const items = [];
  let writes = 0;
  for (const u of pool) {
    const uv = vecs.get(u.id);
    if (!uv || !uv.length) continue;
    const scored = [];
    for (const o of pool) {
      if (o.id === u.id) continue;
      const ov = vecs.get(o.id);
      if (!ov || !ov.length || ov.length !== uv.length) continue;
      const c = cosine(uv, ov);
      if (c >= candMin) scored.push([o, c]);
    }
    if (!scored.length) continue;
    scored.sort((a, b) => b[1] - a[1]);
    for (const [o, c] of scored.slice(0, k)) {
      const key = u.id < o.id ? u.id + '|' + o.id : o.id + '|' + u.id;
      if (seen.has(key)) continue;
      seen.add(key);
      const atext = String(u.claim || '') + '\n' + String(u.body || '');
      const btext = String(o.claim || '') + '\n' + String(o.body || '');
      const v = factValueConflict({ claim: u.claim, body: u.body }, { claim: o.claim, body: o.body });
      if (!v || !v.conflict) {
        const pol = polarityConflicts(atext, btext);
        if (pol.length && !sharedValue(atext, btext).has) issues.conflict_without_entity += 1;
        continue;
      }
      const shared = sharedValue(atext, btext);
      if (!shared.has) {
        issues.conflict_missing_shared_value += 1;
        continue;
      }
      const pair = judgePair(atext, btext);
      const hard = c >= hardMin;
      const item = {
        a: u.id,
        b: o.id,
        cos: Number(c.toFixed(3)),
        a_claim: u.claim,
        b_claim: o.claim,
        types: (pair.types && pair.types.length ? pair.types : v.types) || [],
        shared: shared.labels || [],
        hard,
        written: false
      };
      if (hard && apply && writes < maxWrites) {
        try {
          const mk = store.markConflict(u.id, o.id, c);
          if (mk && mk.marked) {
            item.written = true;
            writes += 1;
          }
        } catch {
          /* 写表失败不阻断回放 */
        }
      }
      items.push(item);
      // 只有真落库才记 open_loops —— 试算不该产生副作用
      if (onConflict && apply) {
        try {
          onConflict(item);
        } catch {
          /* loop 创建失败不阻断 */
        }
      }
    }
  }
  return {
    applied: !!apply,
    scanned: pool.length,
    conflicts: items.length,
    thresholds: { conflictMinCos: candMin, conflictHardMinCos: hardMin, conflictTopK: k },
    items,
    issues
  };
}
