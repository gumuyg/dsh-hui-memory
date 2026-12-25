/**
 * 引擎层：召回排序、Soul 装配、注入文本、回放事务。
 *
 * v3 规格硬约束：
 *   - 召回是 query 驱动（向量 top24 ∪ FTS top24 + 单跳扩展），不是「按 score 灌前 80 条」
 *   - v1.0 排序公式（乘法化）：cos × (0.6+0.4×strength) × (0.8+0.2×recency) × connFactor − penalty
 *     connFactor = 1 + W.connection×min(1,conn)；旧的加法权重只作历史值保留
 *   - Soul 硬预算 3072 字节：soul → 主题卡(≤1024B) → 召回层
 */

import { readFileSync, existsSync } from 'node:fs';
import { codeFor } from './refs.js';
import { createHash } from 'node:crypto';
import {
  calculateMaturity,
  calculateLambdaEff,
  calculateDecay,
  calculateStrengthen,
  determineStatus
} from './decay.js';
import { cosine } from './embedder.js';
import { parseAxes, coreBytes, protectCondense } from './persona.js';
import { mutexAgainstAxis, claimEquivalent } from './conflict.js';
import { extractTerms, matchUnits, lexicalQuota, isIdentityQuery } from './lexical.js';
import { THRESHOLD_DEFAULTS, FALLBACK_MIN_COS, FALLBACK_MIN_STRENGTH } from './config.js';
import { linkSeedWeight, linkLambdaOf, interferenceByKind, scanAutoLink, scanConflicts } from './replay-steps.js';

export const W = { cos: 0.45, strength: 0.30, recency: 0.15, connection: 0.10, penalty: 0.2 };
// v1.0 起仅 penalty 生效；cos/strength/recency/connection 保留为历史值（乘法化后不再作权重系数）。
/** 两跳扩散： Personalized PageRank（HippoRAG 的做法，简化版）
 *  - 输入 seeds（向量 top-k 命中的 id 与相似度）
 *  - 图来自 links（双向已写；w 当权重）
 *  - damping 0.85，迭代到收敛或 20 轮
 * 返回 Map<id, score>（已按 max 归一）
 */
export function personalizedPageRank(store, seeds, { damping = 0.85, iters = 20, minW = 0.15 } = {}) {
  if (!seeds || !seeds.length) return new Map();
  const units = store.allUnits().filter((u) => u.status !== 'tombstone');
  const idx = new Map(units.map((u, i) => [u.id, i]));
  const n = units.length;
  if (!n) return new Map();

  // 邻接（无向，权重 = link.w）
  const adj = Array.from({ length: n }, () => []);
  const links = typeof store.allLinks === 'function' ? store.allLinks() : [];
  for (const l of links) {
    if (Number(l.w || 0) < minW) continue;
    const a = idx.get(l.src);
    const b = idx.get(l.dst);
    if (a == null || b == null || a === b) continue;
    adj[a].push([b, Number(l.w)]);
    adj[b].push([a, Number(l.w)]);
  }

  // 种子分布：按相似度归一
  const seedTotal = seeds.reduce((s, x) => s + Math.max(0.01, Number(x.cos || 0.5)), 0);
  const p0 = new Float64Array(n);
  for (const s of seeds) {
    const i = idx.get(s.id);
    if (i == null) continue;
    p0[i] += Math.max(0.01, Number(s.cos || 0.5)) / seedTotal;
  }
  let p = Float64Array.from(p0);
  const deg = adj.map((a) => a.reduce((s, [, w]) => s + w, 0));
  for (let it = 0; it < iters; it += 1) {
    const next = new Float64Array(n);
    // 悬挂节点（没边）的分数按种子分布摊回去，避免分数漏光
    let dangling = 0;
    for (let i = 0; i < n; i += 1) {
      if (deg[i] > 0) continue;
      dangling += p[i];
    }
    for (let i = 0; i < n; i += 1) {
      if (deg[i] <= 0) continue;
      const share = (p[i] * damping) / deg[i];
      for (const [j, w] of adj[i]) next[j] += share * w;
    }
    for (let i = 0; i < n; i += 1) next[i] += (1 - damping) * p0[i] + damping * dangling * p0[i];
    p = next;
  }

  let max = 0;
  for (let i = 0; i < n; i += 1) if (p[i] > max) max = p[i];
  const out = new Map();
  if (!max) return out;
  for (let i = 0; i < n; i += 1) {
    if (p[i] <= 0) continue;
    out.set(units[i].id, p[i] / max);
  }
  return out;
}

export const THEME_CARD_BYTES = 2048;
// 常驻卡给完整 claim：不再截断成半句（全文永远同时留在库里，召回时仍能取原句）。
// 常驻卡的条数上限：短句会挤进来更多卡，但「多」不是目标，「覆盖 + 省 token」才是。
const THEME_CARD_MAX = 17;

const HOUR = 3600;

export function claimHash(text) {
  return createHash('sha256').update(String(text || '').trim()).digest('hex');
}

export function recencyOf(unit, now) {
  // v3：recency 用事件时间 occurred_at；缺 occurred_at（旧数据为 NULL）回退 created_at 并降权 ×0.5（规格 §5）。
  const occurred = Number(unit.occurred_at);
  let at;
  let down = 1;
  if (occurred > 0) {
    at = occurred;
  } else {
    at = Number(unit.created_at || unit.encoded_at || now);
    down = 0.5;
  }
  const deltaH = Math.max(0, (now - at) / HOUR);
  // 30 天尺度：一周前的记忆仍保留约 0.78
  return Math.exp(-deltaH / (24 * 30)) * down;
}

export function isInactive(unit, now) {
  if (!unit) return true;
  if (Number(unit.confidence) <= 0) return true;
  if (unit.status === 'tombstone') return true;
  if (unit.valid_until && Number(unit.valid_until) < now) return true;
  return false;
}

/**
 * 单条打分。返回带分项的结果，工作台靠它画「为什么这条排前面」。
 */
export function scoreUnit(unit, cos, now, { maxCos = 0, connection = 0, conflictIds = null } = {}) {
  const strength = Number(unit.strength) || 0;
  const recency = recencyOf(unit, now);
  // dark 判定与分档 penalty（折中：吸收规格 §5 的「冲突轻罚、沉底中罚」意图，
  // 不照搬 adopted 枚举映射）：
  //   - deep（沉底）→ 0.15（中：时间/强度问题）
  //   - conflict / superseded / 独立 conflicts 表未决 → 0.10（轻：压住但不淹没，
  //     让人还能看到冲突去裁决）
  // 叠加时取累加（同一条可以既是 deep 又是 conflict）。
  const isDeep = unit.status === 'deep';
  const isConflictish =
    unit.status === 'conflict' ||
    unit.status === 'superseded' ||
    (conflictIds instanceof Set && conflictIds.has(unit.id));
  const dark = isDeep || isConflictish;

  // 相关性闸：cos 已经追上本批最强候选时，说明这条就是用户在问的事，
  // 惩罚不该把它压到一堆「语义不沾边但强度高」的条目下面。
  const stronglyRelevant = dark && maxCos > 0.25 && cos >= maxCos * 0.9;
  const penalty = dark && !stronglyRelevant ? (isDeep ? 0.15 : 0) + (isConflictish ? 0.1 : 0) : 0;
  // v1.0：乘法化打分 —— 相关性做主因子，强度/新鲜度降级成乘数微调，连接度独立成因子。
  //   score = cos × (0.6 + 0.4×strength) × (0.8 + 0.2×recency) × connFactor − penalty
  // 强度高但相关性低的条目不再压过相关性高的条目（设计文档 §1.3）。
  const conn = Number(connection) || 0;
  const connFactor = 1 + W.connection * Math.min(1, conn);
  const base = cos * (0.6 + 0.4 * strength) * (0.8 + 0.2 * recency) * connFactor;
  // penalty 只在有相关性时扣：cos=0 的条目分数严格为 0，不用负分表达「没命中」。
  let score = base > 0 ? base - penalty : 0;

  const maturity = calculateMaturity(Number(unit.encoded_at || now), now, Number(unit.emotion) || 0);
  const mnemonicOnly = maturity < 0.5;
  if (mnemonicOnly) score *= 0.85;
  // v1.0：fixed 不再加性加分（乘法化后 fixed 靠 strength≥0.8 自然占优）；
  // 字段保留且恒为 0，避免下游读这个键时炸掉。
  const fixedBoost = 0;

  // V-REV-8：待复核条目**不剔除**，只降权（0.6 倍）让它排序靠后；
  // 注入块尾会另给一句「N 条记忆待复核」，由人决定清不清。
  const needsReview = Number(unit.needs_review || 0) === 1;
  const reviewFactor = needsReview ? 0.6 : 1;
  if (needsReview) score *= reviewFactor;

  return {
    score: Number(score.toFixed(4)),
    cos: Number(cos.toFixed(4)),
    strength: Number(strength.toFixed(3)),
    recency: Number(recency.toFixed(3)),
    connection: Number(conn.toFixed(3)),
    maturity: Number(maturity.toFixed(3)),
    penalty: -penalty,
    penaltyWaived: stronglyRelevant,
    fixedBoost, // v1.0 恒为 0（加性 boost 已删）
    mnemonicOnly,
    needsReview,
    reviewFactor
  };
}


export function snippet(body, max = 80) {
  const flat = String(body || '')
    .replace(/\s+/g, ' ')
    .trim();
  if (flat.length <= max) return flat;
  return flat.slice(0, max - 1) + '…';
}

/**
 * query 驱动召回。
 * @returns {{hits:Array, debug:object}}
 */
export async function recall(store, cfg, query, { embedder = null, topK = null, injectMax = null, excludeFixed = null } = {}) {
  const now = Math.floor(Date.now() / 1000);
  const k = topK || cfg.recall.topK;
  // O19（§3.14）：dropped 仍是计数（老消费者在读），droppedList 才是逐条明细；
  // channels / thresholdsUsed / budgets 给召回 debug 面板用。
  const debug = {
    query: String(query || ''),
    vector: 0,
    fts: 0,
    expanded: 0,
    dropped: 0,
    dimMismatch: null,
    embedError: null,
    channels: { semantic: 0, lexical: 0, expanded: 0, identity: 0 },
    droppedList: [],
    thresholdsUsed: (() => {
      const t = effectiveThresholds(cfg);
      return { recallMinCos: t.recallMinCos, injectFloor: t.injectFloor, conflictMinCos: t.conflictMinCos };
    })(),
    budgets: poolBudgets(cfg)
  };
  // 阈值单一来源（R14）：所有闸门读 cfg.thresholds，代码里不再写 minCos 字面量
  const ths = (cfg && cfg.thresholds) || {};

  const pool = new Map(); // id -> {unit, cos}

  // 1) 向量通道
  if (embedder && query) {
    try {
      const metaDim = Number(store.metaGet('embedding_dim', cfg.embedding.dim));
      const qv = await embedder.embed(query, 'query');
      if (qv.length !== metaDim) {
        const msg = `embedding dim mismatch: query ${qv.length} vs meta ${metaDim}（换模型必须整库 reindex）`;
        debug.dimMismatch = msg;
        throw new Error(msg);
      }
      const vecs = store.allVectors();
      const scored = [];
      for (const rec of vecs) {
        if (rec.vec.length !== qv.length) continue;
        scored.push({ id: rec.id, cos: cosine(qv, rec.vec) });
      }
      scored.sort((a, b) => b.cos - a.cos);
      const top = scored.slice(0, k);
      debug.vector = top.length;
      for (const s of top) {
        const unit = store.getUnit(s.id);
        if (unit) pool.set(s.id, { unit, cos: s.cos, channel: 'semantic' });
      }
    } catch (err) {
      debug.embedError = String(err && err.message ? err.message : err);
    }
  }

  // 2) 全文通道
  const lexIds = new Set();
  if (query) {
    const fts = store.ftsSearch(query, k);
    debug.fts = fts.length;
    fts.forEach((unit) => {
      lexIds.add(unit.id);
      const prev = pool.get(unit.id);
      if (prev) {
        // 已在语义通道里：保留更强的语义分，通道标记仍以语义为准
        prev.lexical = true;
        return;
      }
      // v1.0：删掉「词面命中给一个保守底分」的假相似度 —— 词面命中没有向量相似度可言，
      // cos 就是 0；词面结果的真实排序走 B4 的词面池（lib/lexical.js）。
      pool.set(unit.id, { unit, cos: 0, channel: 'lexical', lexRank: lexIds.size });
    });
  }

  // 3) 图扩散：两跳 PPR（HippoRAG 那套的简化版）；cfg.recall.ppr.enabled 关掉就退回单跳
  const base = [...pool.entries()].map(([id, v]) => ({ id, ...v }));
  base.sort((a, b) => b.cos - a.cos);
  const pprCfg = cfg.recall.ppr || {};
  const pprOn = pprCfg.enabled !== false;
  let pprUsed = 0;
  // 种子不够硬就不扩散：否则空库/弱命中时也会凑出一堆「近邻」并被打上高分（#30）
  const seedMin = Number(ths.pprSeedMin ?? THRESHOLD_DEFAULTS.pprSeedMin);
  const seedOk = pprOn && base.length && Number(base[0].cos || 0) >= seedMin;
  if (pprOn && base.length && !seedOk) debug.expandSkipped = 'weak-seed';
  if (seedOk) {
    const seeds = base.slice(0, Number(pprCfg.topSeeds ?? 5)).map((h) => ({ id: h.id, cos: h.cos }));
    const scores = personalizedPageRank(store, seeds, {
      damping: Number(pprCfg.damping ?? 0.85),
      iters: Number(pprCfg.iters ?? 20),
      minW: Number(cfg.recall.minW ?? 0.15)
    });
    const minScore = Number(pprCfg.minScore ?? 0.08);
    const cap = Number(pprCfg.maxExpand ?? 8);
    const ranked = [...scores.entries()].filter(([, sc]) => sc >= minScore).sort((a, b) => b[1] - a[1]);
    for (const [id, sc] of ranked) {
      if (pool.has(id)) continue;
      if (pprUsed >= cap) break;
      const unit = store.getUnit(id);
      if (!unit || isInactive(unit, now)) continue;
      // 扩散来的相似度：跟着种子相似度和扩散分数走，但低于任何直接命中
      const cos = Math.max(0.1, Math.min(0.55, (base[0].cos || 0.45) * 0.7 * sc));
      pool.set(id, { unit, cos, channel: 'expanded' });
      debug.expanded++;
      pprUsed += 1;
    }
    debug.ppr = pprUsed;
  }
  if (!pprOn) {
    for (const cand of base.slice(0, 8)) {
      const nb = store.neighborsOf(cand.id, cfg.recall.minW, 3);
      for (const unit of nb) {
        if (pool.has(unit.id)) continue;
        if (isInactive(unit, now)) continue;
        pool.set(unit.id, { unit, cos: Math.max(0.12, (cand.cos || 0) * 0.75), channel: 'expanded' });
        debug.expanded++;
      }
    }
  }

  // 4) 打分 + 过滤
  const hits = [];
  let maxCos = 0;
  for (const { unit, cos } of pool.values()) {
    if (isInactive(unit, now)) continue;
    if (Number(cos) > maxCos) maxCos = Number(cos);
  }
  // connection：与命中簇（pool 内单元）的最大连接权重；无连接则 0（规格 §5）
  const poolIds = new Set([...pool.keys()]);
  const connOf = new Map();
  try {
    for (const l of store.allLinks()) {
      const src = l.src;
      const dst = l.dst;
      if (!poolIds.has(src) || !poolIds.has(dst)) continue;
      const w = Number(l.w || 0);
      if (w > (connOf.get(src) || 0)) connOf.set(src, w);
      if (w > (connOf.get(dst) || 0)) connOf.set(dst, w);
    }
  } catch {}
  const floorRecall = Number(ths.recallMinCos ?? THRESHOLD_DEFAULTS.recallMinCos);
  // 独立 conflicts 表：未决冲突（resolved=0）的单元 id 集合，注入时触发 penalty
  let conflictIds = null;
  try {
    if (typeof store.listConflicts === 'function') {
      const rows = store.listConflicts(1000);
      if (Array.isArray(rows) && rows.length) {
        conflictIds = new Set();
        for (const r of rows) {
          if (Number(r.resolved) === 1) continue;
          conflictIds.add(r.a_unit);
          conflictIds.add(r.b_unit);
        }
      }
    }
  } catch {}
  // O11 excludeFixed：固化条目不该在普通语义路冒出来（默认关；身份问法走 identity 通道）
  const skipFixed = excludeFixed === null ? cfg.recall?.excludeFixed === true : !!excludeFixed;
  for (const { unit, cos, channel } of pool.values()) {
    if (isInactive(unit, now)) {
      debug.dropped++;
      debug.inactive = Number(debug.inactive || 0) + 1;
      continue;
    }
    if (skipFixed && unit.status === 'fixed') {
      debug.dropped++;
      debug.excludedFixed = Number(debug.excludedFixed || 0) + 1;
      // O19：丢弃原因（八项枚举，规格 §3.14）
      debug.droppedList.push({ id: unit.id, reason: 'fixed_excluded', cos: Number(cos || 0), floor: floorRecall });
      continue;
    }
    // 既没有词面支撑、余弦又没过闸 → 不算命中（#30）
    if (!lexIds.has(unit.id) && Number(cos || 0) < floorRecall) {
      debug.dropped++;
      debug.weak = Number(debug.weak || 0) + 1;
      // O19：扩散来的弱信号是 weak_seed；有余弦分是 cos_below_floor；两者皆无是 no_lexical_support
      const why = channel === 'expanded' ? 'weak_seed' : Number(cos || 0) > 0 ? 'cos_below_floor' : 'no_lexical_support';
      debug.droppedList.push({ id: unit.id, reason: why, cos: Number(cos || 0), floor: floorRecall });
      continue;
    }
    const parts = scoreUnit(unit, cos, now, { maxCos, connection: connOf.get(unit.id) || 0, conflictIds });
    hits.push({
      id: unit.id,
      claim: unit.claim,
      snippet: snippet(unit.body, Number(cfg.inject.snippetChars ?? 60)),
      status: unit.status,
      emotion: unit.emotion,
      anchored: !!unit.anchored,
      temporal: unit.temporal,
      needs_review: Number(unit.needs_review || 0) === 1,
      needs_review_reason: unit.needs_review_reason || null,
      channel: channel || 'semantic',
      ...parts
    });
  }
  hits.sort((a, b) => b.score - a.score);
  // O19：通道计数 —— 池内条目按 channel 归类（identity 通道在注入层，recall 层恒为 0）
  for (const v of pool.values()) {
    const c = v.channel || 'semantic';
    debug.channels[c] = Number(debug.channels[c] || 0) + 1;
  }
  const limit = injectMax || cfg.recall.injectMax;
  return { hits: hits.slice(0, Math.max(limit * 2, 12)), all: hits, debug, limit };
}

/**
 * 主题卡：固定层优先，其次 anchored，再按 strength 排。
 */
export function themeCards(store, cfg, opts = {}) {
  const now = Math.floor(Date.now() / 1000);
  // 残句禁入（skipIncomplete 默认 true）：被截断过的残句不进主题卡
  const skipIncomplete = opts.skipIncomplete === undefined ? true : !!opts.skipIncomplete;
  const maxBytes = Number(opts.maxBytes) > 0 ? Number(opts.maxBytes) : null;
  const looksBroken = (s) => {
    const t = String(s || '').trim();
    if (!t) return true;
    if (/[…\.\u2026]$/.test(t)) return true;
    if (/[，、,;:：]$/.test(t)) return true;
    return false;
  };
  let units = store.allUnits().filter((u) => !isInactive(u, now));
  if (skipIncomplete) units = units.filter((u) => !looksBroken(u.claim));
  const rank = (u) => {
    let s = Number(u.strength) || 0;
    if (u.status === 'fixed') s += 1;
    if (u.anchored) s += 0.5;
    if (Number(u.emotion) >= 1) s += 0.2;
    return s;
  };
  units.sort((a, b) => rank(b) - rank(a));
  const cards = [];
  let bytes = 0;
  const maxCards = Number(cfg.soulThemeCards) > 0 ? Number(cfg.soulThemeCards) : THEME_CARD_MAX;
  for (const u of units) {
    if (cards.length >= maxCards) break;
    const short = u.claim;
    const line = `· ${short}`;
    const b = Buffer.byteLength(line + '\n', 'utf8');
    const cap = maxBytes === null ? Math.min(THEME_CARD_BYTES, cfg.soulBudgetBytes) : Math.min(maxBytes, cfg.soulBudgetBytes);
    if (bytes + b > cap) break;
    cards.push({
      id: u.id,
      claim: u.claim,
      short,
      strength: Number(u.strength),
      status: u.status,
      anchored: !!u.anchored
    });
    bytes += b;
  }
  return { cards, bytes: Buffer.byteLength(cards.map((c) => `· ${c.short || c.claim}`).join('\n'), 'utf8') };
}

function condenseToBytes(text, budget) {
  const lines = String(text || '').split(/\r?\n/);
  const out = [];
  let bytes = 0;
  for (const line of lines) {
    const b = Buffer.byteLength(line + '\n', 'utf8');
    if (bytes + b > budget) {
      out.push('…（Soul 超预算，已按行截断；在「记忆系统 → Soul」里改，或调 soulBudgetBytes）');
      break;
    }
    out.push(line);
    bytes += b;
  }
  return { text: out.join('\n').trim(), bytes };
}

/**
 * 取自述里轴 2（规范承诺）的内容行 —— 固化互斥拦截的对照集。
 * 自述不在 units 里，在 spaces.soul，所以从 store.space 读。
 */
function axisTwoLines(store) {
  try {
    let raw = '';
    try {
      const sid = store && store.spaceId ? store.spaceId : 'default';
      const row = store.db.prepare('SELECT soul FROM spaces WHERE id = ?').get(sid);
      raw = row ? String(row.soul || '') : '';
    } catch {
      raw = store && store.space ? String(store.space.soul || '') : '';
    }
    if (!raw.trim()) return [];
    const parsed = parseAxes(raw);
    const a = parsed && parsed.axes ? parsed.axes[2] : null;
    if (!a || !a.start) return [];
    const lines = raw.split('\n');
    return lines
      .slice(a.start - 1, a.end)
      .map((l) => String(l || '').replace(/^[-*·\s]+/, '').trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}

/**
 * 读 meta.soul_conflict（G10 并列记录），转成注入用的分歧标注块。
 * 两版并存：不替人选哪版对，只标出「这里有分歧」。
 */
function readConflictNote(store) {
  try {
    const key = 'soul_conflict:' + (store && store.spaceId ? store.spaceId : 'default');
    const raw = store && typeof store.metaGet === 'function' ? store.metaGet(key, '') : '';
    if (!raw) return '';
    const list = JSON.parse(raw);
    const arr = Array.isArray(list) ? list : list && Array.isArray(list.conflicts) ? list.conflicts : [];
    if (!arr.length) return '';
    const lines = ['[人格分歧] 下面两版都算数，我没替你选：'];
    for (const c of arr.slice(0, 4)) {
      const axis = c.axisName || ('轴' + (c.axis || '?'));
      const types = Array.isArray(c.types) && c.types.length ? c.types.join('/') : '冲突';
      lines.push(`· ${axis}：旧「${String(c.oldLine || '').slice(0, 48)}」 vs 新「${String(c.newLine || '').slice(0, 48)}」（${types}）`);
    }
    return lines.join('\n');
  } catch {
    return '';
  }
}

/**
 * 装配 Soul：soul.md → 主题卡 → 统计脚注，总字节 ≤ soulBudgetBytes。
 */
/**
 * 池间去重用的归一化：去掉空白与标点，只留可比对的字面。
 * 「同一段原文同时出现在命中池与资料池时只保留一处」（R13 / duplicate_across_pools）。
 */
/**
 * O21：找出「来源原文已归档」的记忆条目（开发文档 §3.4）。
 * 判据：doc_lineage 指向的 doc_id 在 documents.archived_at != 0。
 * 记忆本身不动，只在注入行上标一句「来源已归档」（用户决定②）。
 */
export function archivedSourceUnitIds(store, unitIds) {
  const out = new Set();
  const ids = Array.isArray(unitIds) ? unitIds.map((x) => String(x || '')).filter(Boolean) : [];
  if (!ids.length) return out;
  try {
    const sid = store && store.spaceId ? store.spaceId : 'default';
    const ph = ids.map(() => '?').join(',');
    const rows = store.db
      .prepare(
        `SELECT DISTINCT l.unit_id AS unit_id
           FROM doc_lineage l JOIN documents d ON d.id = l.doc_id
          WHERE l.space_id = ? AND l.unit_id IN (${ph}) AND COALESCE(d.archived_at, 0) != 0`
      )
      .all(sid, ...ids);
    for (const r of rows) if (r && r.unit_id) out.add(String(r.unit_id));
  } catch {
    /* 血缘表还没有 → 不标 */
  }
  return out;
}

export function normalizeForPoolCompare(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[\s\u3000]+/g, '')
    .replace(/[\u3001\u3002\uff0c\uff01\uff1f\uff1b\uff1a\u201c\u201d\u2018\u2019()\[\]{}\u300a\u300b\u3008\u3009<>/\\|_+*=&%#$@~^`.,:;?!"'`]/g, '');
}

/**
 * 阈值生效口径（R14）：给自检核对「消费端读到的值」与 cfg.thresholds 是否一致。
 */
export function effectiveThresholds(cfg) {
  const ths = (cfg && cfg.thresholds) || {};
  const out = {};
  for (const k of Object.keys(THRESHOLD_DEFAULTS)) {
    out[k] = Number(ths[k] ?? THRESHOLD_DEFAULTS[k]);
  }
  return out;
}

/**
 * 第 4 闸兜底判据（R3 · O2 · Q1 = B）：双绑 —— cos 与 strength 必须同时达标。
 * 单看强度不看相关性，会把「强度高但不相干」的老条目抬进命中块。
 */
export function fallbackPass(h, cfg) {
  const minCos = Number((cfg && cfg.inject && cfg.inject.fallbackMinCos) ?? FALLBACK_MIN_COS);
  const minStrength = Number((cfg && cfg.inject && cfg.inject.fallbackMinStrength) ?? FALLBACK_MIN_STRENGTH);
  return Number((h && h.cos) || 0) >= minCos && Number((h && h.strength) || 0) >= minStrength;
}

/** 三池额度（R12 / R20）：常驻 / 命中 / 资料各算各的，互不借用 */
export function poolBudgets(cfg) {
  return {
    soul: Number((cfg && cfg.soulBudgetBytes) || 0),
    hit: Number((cfg && cfg.inject && cfg.inject.blockMaxBytes) || 0),
    doc: Number((cfg && cfg.inject && cfg.inject.docBlockBytes) || 0)
  };
}

export function assembleSoul(store, cfg, opts = {}) {
  const budget = cfg.soulBudgetBytes;
  let soulText = '';
  let soulErr = null;
  try {
    const raw = opts.soul !== undefined ? opts.soul : store?.space?.soul;
    soulText = String(raw || '').trim();
  } catch (err) {
    soulErr = String(err && err.message ? err.message : err);
  }

  // 核心区（轴 1+2+4）先占住额度 —— 主题卡不能把核心区挤掉（O20 / V-BUD-5）
  const parsedSoul = parseAxes(soulText);
  const coreUsed = coreBytes(parsedSoul);
  const cardBudget = Math.max(0, Math.min(THEME_CARD_BYTES, Number(cfg.soulThemeCardBytes) || THEME_CARD_BYTES));
  const roomForCards = Math.max(0, budget - coreUsed);
  const { cards, bytes: cardBytes } = themeCards(store, cfg, { maxBytes: Math.min(cardBudget, roomForCards) });
  const cardText = cards.map((c) => `· ${c.short || c.claim}`).join('\n');

  // G10 两版并存：真冲突时两版都留，标注分歧，不择一（V-CFL-2）
  const conflictNote = readConflictNote(store);
  const conflictBytes = conflictNote ? Buffer.byteLength(conflictNote, 'utf8') : 0;

  // 以前这里还有一行「（N 单元 / M 连接）」的脚注 —— 对模型没用，纯占 token，已去掉。
  const fixedCost = Buffer.byteLength(`\n\n[主题卡]\n${cardText}`, 'utf8') + conflictBytes;
  const soulBudget = Math.max(0, budget - fixedCost);
  // 核心行优先保（protectCondense）：预算不够时先砍描述区，不砍核心行
  const soul = soulText ? protectCondense(soulText, soulBudget, parsedSoul) : { text: '', bytes: 0 };

  const text = [soul.text, conflictNote, cards.length ? `[主题卡]\n${cardText}` : '']
    .filter(Boolean)
    .join('\n\n')
    .trim();

  const totalBytes = Buffer.byteLength(text, 'utf8');
  const soulBytes = Buffer.byteLength(soul.text, 'utf8');
  const cardTextBytes = Buffer.byteLength(cardText, 'utf8');
  const overhead = Math.max(0, totalBytes - soulBytes - cardTextBytes); // "[主题卡]" 标题行与空行
  return {
    text,
    bytes: totalBytes,
    budget,
    parts: [
      { name: 'Soul 正文', bytes: soulBytes, budget: soulBudget, lines: soul.text ? soul.text.split('\n').length : 0 },
      { name: '主题卡', bytes: cardTextBytes, budget: THEME_CARD_BYTES, lines: cards.length },
      ...(overhead ? [{ name: '分隔与标题', bytes: overhead, lines: 0 }] : [])
    ],
    cards,
    soulSource: 'space',
    soulError: soulErr
  };
}

/**
 * Soul 的可比对快照（O18 · V20）：按「轴」与「主题卡」两粒度切，每片给哈希，
 * 用来跟上一轮比差异。轴文本从 parseAxes 的行区间取（含标题行）。
 */
export function soulParts(store, cfg, opts = {}) {
  const budget = Math.max(0, Number((cfg && cfg.soulBudgetBytes) ?? 3072));
  let soulText = '';
  try {
    const raw = opts.soul !== undefined ? opts.soul : store?.space?.soul;
    soulText = String(raw || '').trim();
  } catch {
    soulText = '';
  }
  const parsed = parseAxes(soulText);
  const lines = soulText.split('\n');
  const axes = [];
  for (const num of Object.keys(parsed.axes || {}).map(Number).sort((a, b) => a - b)) {
    const ax = parsed.axes[num];
    const body = ax.start && ax.end && ax.end >= ax.start ? lines.slice(ax.start - 1, ax.end) : [];
    const heading = ax.start ? lines[ax.start - 2] || '' : '';
    const text = [heading, ...body].join('\n').trim();
    axes.push({ num, name: ax.name || ('轴' + num), text, hash: claimHash(text) });
  }
  const coreUsed = coreBytes(parsed);
  const cardBudget = Math.max(0, Math.min(THEME_CARD_BYTES, Number(cfg?.soulThemeCardBytes) || THEME_CARD_BYTES));
  const room = Math.max(0, budget - coreUsed);
  let cards = [];
  try {
    cards = themeCards(store, cfg, { maxBytes: Math.min(cardBudget, room) }).cards || [];
  } catch {
    cards = [];
  }
  return {
    axes,
    cards: cards.map((c) => ({
      id: c.id,
      claim: c.claim,
      short: c.short || c.claim,
      hash: claimHash(c.short || c.claim || '')
    }))
  };
}

/**
 * 两份 soulParts 的差异（O18）：返回新增/变化的轴与主题卡；被删掉的标 removed。
 * empty = 没有任何差异（此时调用方就不发 Soul 块）。
 */
export function diffSoulParts(prev, next) {
  const p = prev && typeof prev === 'object' ? prev : { axes: [], cards: [] };
  const n = next && typeof next === 'object' ? next : { axes: [], cards: [] };
  const prevAxes = new Map((p.axes || []).map((a) => [a.num, a]));
  const axes = [];
  for (const a of n.axes || []) {
    const old = prevAxes.get(a.num);
    if (!old || old.hash !== a.hash) axes.push({ num: a.num, name: a.name, text: a.text, hash: a.hash, removed: false });
  }
  for (const a of p.axes || []) {
    if (!(n.axes || []).some((x) => x.num === a.num)) axes.push({ num: a.num, name: a.name, text: '', hash: a.hash, removed: true });
  }
  const prevCards = new Map((p.cards || []).map((c) => [c.id, c]));
  const cards = [];
  for (const c of n.cards || []) {
    const old = prevCards.get(c.id);
    if (!old || old.hash !== c.hash) cards.push({ id: c.id, claim: c.claim, short: c.short, hash: c.hash, removed: false });
  }
  for (const c of p.cards || []) {
    if (!(n.cards || []).some((x) => x.id === c.id)) cards.push({ id: c.id, claim: c.claim, short: c.short, hash: c.hash, removed: true });
  }
  return { axes, cards, empty: axes.length === 0 && cards.length === 0 };
}

/**
 * 注入文本。返回 null = 本回合不注入。
 */
export async function buildInjection(
  store,
  cfg,
  { firstTurn = false, query = '', queries = null, embedder = null, skipClaims = null, soulBaseline = null, docPassages = [], loops = [], spaceId = 'default', arrival = null, pendingDocs = 0, identityFacts = null, proposals = [] } = {}
) {
  if (!cfg.inject || cfg.inject.enabled === false) return null;
  const ths = (cfg && cfg.thresholds) || {};
  const blocks = [];
  const shownClaims = new Set();
  // O19：注入层丢弃明细（cooldown / dedup_cos / layer_quota / budget_exceeded / fixed_excluded / cos_below_floor）
  const droppedList = [];

  // 常驻池（O18 · V20）：人格块只吃常驻额度，标题字节也从常驻池里扣（R20 / R12）。
  // 首轮发整块；之后（或 TTL 到期后的再见面）只补与上一轮的差异，差异为空就不发。
  if (cfg.inject.firstTurnSoul !== false && (firstTurn || soulBaseline)) {
    const soulHead = '===== 洄 · 常驻记忆 =====';
    const soulBudget = Math.max(0, Number(cfg.soulBudgetBytes ?? 3072));
    const parts = soulParts(store, cfg);
    if (firstTurn && !soulBaseline) {
      // 本会话第一次见自述：整块
      const soulHeadBytes = Buffer.byteLength(soulHead + '\n', 'utf8');
      const soul = assembleSoul(store, { ...cfg, soulBudgetBytes: Math.max(0, soulBudget - soulHeadBytes) });
      if (soul.text) {
        for (const c of soul.cards) shownClaims.add(c.claim);
        const soulText = `${soulHead}\n${soul.text}`;
        blocks.push({
          kind: 'soul',
          pool: 'soul',
          text: soulText,
          bytes: Buffer.byteLength(soulText, 'utf8'),
          budget: soulBudget,
          cards: soul.cards.length,
          diff: false,
          snapshot: parts
        });
      }
    } else {
      // 只补差异（V20）：差异为空 → 无 Soul 块
      const d = diffSoulParts(soulBaseline, parts);
      if (!d.empty) {
        const soulLines = ['===== 洄 · 常驻记忆（与上次不同） ====='];
        for (const a of d.axes) {
          if (a.removed) {
            soulLines.push('· 轴 ' + a.num + ' · ' + a.name + '（已移除）');
            continue;
          }
          soulLines.push('· 轴 ' + a.num + ' · ' + a.name + '（有变化）');
          for (const l of String(a.text || '').split('\n')) soulLines.push('  ' + l);
        }
        for (const c of d.cards) {
          if (c.removed) continue;
          soulLines.push('· ' + (c.short || c.claim));
          shownClaims.add(c.claim);
        }
        const soulText = soulLines.join('\n');
        blocks.push({
          kind: 'soul',
          pool: 'soul',
          text: soulText,
          bytes: Buffer.byteLength(soulText, 'utf8'),
          budget: soulBudget,
          cards: d.cards.filter((c) => !c.removed).length,
          diff: true,
          snapshot: parts
        });
      }
    }
  }

  // 到达（B-4）：首轮说清「我们见过几面、第一次和上一次」，只用原话片段，块内有硬上限。
  if (firstTurn && arrival && cfg.inject.arrival !== false) {
    const capBytes = Number(cfg.inject.arrivalBytes ?? 3000);
    const head = '===== 洄 · 这次见面 =====';
    const lines = [head];
    let used = Buffer.byteLength(head, 'utf8');
    for (const line of arrival.lines || []) {
      const b = Buffer.byteLength(line, 'utf8');
      if (used + b + 1 > capBytes) break;
      lines.push(line);
      used += b + 1;
    }
    const foot = `· 我们一共有 ${arrival.sessions} 次会话的原文留着（跨度 ${arrival.gapDays} 天）；要看某一次的原话，用 hui_recall 找号再 hui_open。`;
    const fb = Buffer.byteLength(foot, 'utf8');
    if (used + fb + 1 <= capBytes) {
      lines.push(foot);
      used += fb + 1;
    }
    if (lines.length > 1) {
      blocks.push({ kind: 'arrival', text: lines.join('\n'), bytes: used, sessions: arrival.sessions });
    }
  }

  // 悬着的事（open_loops）：最多 5 条、≤300 字节，放在命中块前面。
  if (Array.isArray(loops) && loops.length && cfg.inject.loops !== false) {
    const capBytes = Number(cfg.inject.loopsBytes ?? 300);
    const capN = Number(cfg.inject.loopsMax ?? 5);
    const lines = ['===== 洄 · 还没闭合（要人点头才算完，别自己关） ====='];
    let used = Buffer.byteLength(lines[0], 'utf8');
    for (const l of loops.slice(0, capN)) {
      const line = `· ${l.claim}`;
      const b = Buffer.byteLength(line, 'utf8');
      if (used + b + 1 > capBytes) break;
      lines.push(line);
      used += b + 1;
    }
    if (lines.length > 1) {
      blocks.push({
        kind: 'loops',
        text: lines.join('\n'),
        bytes: Buffer.byteLength(lines.join('\n'), 'utf8'),
        n: lines.length - 1
      });
    }
  }

  // 心情自算（I）：只调语气，不进排序；单独一块，免得被命中块截断吃掉。
    // 待提炼资料：只有 docAutoDigest 开着时 service 才传非 0，关着这里就不会出现
    if (Number(pendingDocs) > 0) {
      const line = '  · 还有 ' + Number(pendingDocs) + ' 篇资料没提炼：用 hui_intake 看，读完一篇标 done';
      blocks.push({ kind: 'pending', text: line, bytes: Buffer.byteLength(line, 'utf8') });
    }

  let maxCosSeen = null;
  let hitIds = [];
  let ftsMax = 0;
  if (query && cfg.inject.hitRecall !== false) {
    const qs = (Array.isArray(queries) ? queries : []).map((q) => String(q || '').trim()).filter(Boolean);
    if (!qs.length && query) qs.push(String(query));
    // 固定身份通道（B5 · O11/O27）：身份类问法 → 候选集换成固化事实集合；
    // 固化事实的唯一来源是 service.personaFactSet()（实时产出，不落快照）。
    const identityText = [String(query || ''), ...qs].join(' ');
    const identityQuery = isIdentityQuery(identityText);
    const identityMax = Number(cfg.identity?.maxFacts ?? 5);
    const identityRows = identityQuery && identityMax > 0 && cfg.identity?.enabled !== false
      ? (Array.isArray(identityFacts) ? identityFacts : []).slice(0, identityMax)
      : [];
    let hits = [];
    // 待复核池的兜底来源：recall 返回的 all（未截断的完整命中集）。
    // 契约 C5「待复核条目降权不剔除」要求它一定出现在块内，
    // 而 recall().hits 是 top-N 截断后的结果 —— 排序一变就可能整条掉出窗口。
    let allHits = [];
    if (qs.length <= 1) {
      const one = await recall(store, cfg, qs[0] || query, { embedder });
      hits = one.hits;
      allHits = one.all || hits;
      ftsMax = Number(one.debug?.fts || 0);
    } else {
      const acc = new Map();
      const accAll = new Map();
      for (const q of qs) {
        const r = await recall(store, cfg, q, { embedder });
        ftsMax = Math.max(ftsMax, Number(r.debug?.fts || 0));
        for (const h of r.all || r.hits || []) if (!accAll.has(h.id)) accAll.set(h.id, h);
        r.hits.forEach((h, i) => {
          const add = 1 / (60 + i);
          const cur = acc.get(h.id);
          if (cur) {
            cur.rrf += add;
            cur.hit.cos = Math.max(cur.hit.cos || 0, h.cos || 0);
            cur.hit.strength = Math.max(cur.hit.strength || 0, h.strength || 0);
          } else {
            acc.set(h.id, { hit: { ...h }, rrf: add });
          }
        });
      }
      hits = [...acc.values()].sort((a, b) => b.rrf - a.rrf).map((v) => v.hit);
      allHits = [...accAll.values()];
    }
    // 常驻块已经给过、或本会话前面几轮已经给过的 claim，都不重复给。
    // 这一条是省 token 的主力：同一句话在第 3 轮和第 7 轮会被重复注入，很浪费。
    const already = skipClaims instanceof Set ? skipClaims : new Set();
    const fresh = [];
    for (const h of hits) {
      if (already.has(h.claim)) {
        // O19：冷却期压后（R16）—— 该 claim 本会话前几轮给过，本轮先不给
        droppedList.push({ id: h.id, reason: 'cooldown', cos: Number(h.cos || 0) });
        continue;
      }
      if (!shownClaims.has(h.claim)) fresh.push(h);
    }
    const usable = fresh.filter((h) => !h.mnemonicOnly);
    // 第3闸 去重：按向量余弦去重（cos>0.95 视为同条，保留最高分）。usable 已按 score
    // 排序（recall 返回顺序），先到的即最高分，后到的同义条目丢弃。
    const vecOf = new Map();
    try {
      const allv = typeof store.allVectors === 'function' ? store.allVectors() : [];
      for (const r of allv) vecOf.set(r.id, r.vec);
    } catch {
      /* 拿不到向量就跳过去重，不阻塞注入 */
    }
    const usableD = [];
    if (vecOf.size) {
      for (const h of usable) {
        const va = vecOf.get(h.id);
        let dup = false;
        if (va) {
          for (const k of usableD) {
            const vb = vecOf.get(k.id);
            if (!vb || va.length !== vb.length) continue;
            const dc = cosine(va, vb);
            if (dc > 0.95) {
              dup = true;
              droppedList.push({ id: h.id, reason: 'dedup_cos', cos: dc }); // O19（§3.14）
              break;
            }
          }
        }
        if (!dup) usableD.push(h);
      }
    } else {
      usableD.push(...usable);
    }
    // 闸门：绝对 floor（默认 0.40）+ 相对 top1×0.7，两道都过才注入。
    // 单一绝对阈值遇到语义改写会整块闭嘴（实测 0.44 被 0.52 挡掉）。
    const maxCos = fresh.length ? Math.max(...fresh.map((h) => h.cos || 0)) : 0;
    // 词面命中多了才敢用低 floor；纯语义（几乎没词面）要高门槛，否则闲聊也命中。
    const floor = ftsMax >= 3
      ? Number(ths.injectFloor ?? THRESHOLD_DEFAULTS.injectFloor)
      : Number(ths.injectPure ?? THRESHOLD_DEFAULTS.injectPure);
    const relRatio = Number(cfg.inject.relRatio ?? 0.7);
    const keepMin = Math.max(floor, maxCos * relRatio);
    const candMinCos = Math.max(keepMin * 0.92, Number(cfg.inject.candMinCos ?? 0.5) * 0.9);
    const strongCap = Number(cfg.inject.strongCap ?? 2);
    const relevant = maxCos >= floor;
    // 第4闸 质量闸兜底（R3 · O2）：双绑 —— 相关性与强度必须同时达标。
    const strongEnough = (h) => fallbackPass(h, cfg);
    const strongAll = relevant ? usableD.filter((h) => (h.cos || 0) >= keepMin || strongEnough(h)) : [];
    let strong = strongAll.slice(0, strongCap);
    // O19：层配额（strongCap）挤掉的记 layer_quota（§3.14）
    for (const h of strongAll.slice(strongCap)) droppedList.push({ id: h.id, reason: 'layer_quota', cos: Number(h.cos || 0), floor: keepMin });
    // 固定身份通道：非身份问法时，固化条目不进命中行（仍可留在候选行）
    const fixedIds = new Set();
    try {
      for (const u of store.allUnits()) if (u && u.status === 'fixed') fixedIds.add(u.id);
    } catch {}
    if (!identityQuery) {
      for (const h of strong) {
        if (fixedIds.has(h.id)) droppedList.push({ id: h.id, reason: 'fixed_excluded', cos: Number(h.cos || 0) }); // O19（§3.14）
      }
      strong = strong.filter((h) => !fixedIds.has(h.id));
    }
    const identityHits = [];
    if (identityRows.length) {
      const nowI = Math.floor(Date.now() / 1000);
      for (const f of identityRows) {
        const u = (f && f.id ? store.getUnit(f.id) : null) || f;
        if (!u || !u.id) continue;
        if (isInactive(u, nowI)) continue;
        const st = Number(u.strength) || 0;
        const rc = recencyOf(u, nowI);
        identityHits.push({
          id: u.id,
          claim: u.claim,
          snippet: snippet(u.body, Number(cfg.inject.snippetChars ?? 60)),
          status: u.status,
          emotion: u.emotion,
          anchored: !!u.anchored,
          temporal: u.temporal,
          needs_review: Number(u.needs_review || 0) === 1,
          needs_review_reason: u.needs_review_reason || null,
          channel: 'identity',
          cos: 0,
          strength: st,
          recency: rc,
          score: 0,
          mnemonicOnly: false
        });
      }
    }
    const candMax = cfg.inject.candidates == null ? 4 : Number(cfg.inject.candidates);
    const candAll =
      relevant && candMax > 0
        ? usableD.filter((h) => !strong.includes(h) && ((h.cos || 0) >= candMinCos || strongEnough(h)))
        : [];
    const candidates = candAll.slice(0, candMax);
    // O19：候选层配额（candMax）挤掉的记 layer_quota（§3.14）
    for (const h of candAll.slice(candMax)) droppedList.push({ id: h.id, reason: 'layer_quota', cos: Number(h.cos || 0), floor: candMinCos });
    let mnemonic = relevant ? fresh.filter((h) => h.mnemonicOnly).slice(0, 1) : [];

    // 词面第二路（B4 · O9/O10/O23）：会话里出现的硬词（路径/短号/标识符/版本号/数字量/专名）
    // 逐词回库匹配。词面命中与语义命中同池排序（词面分数 ×channelWeight），
    // 但在命中块内排在语义条目前面，且不单独占一个块（避免三池变四池）。
    const lexCfg = cfg.lexical || {};
    const lexOn = lexCfg.enabled !== false && cfg.inject.lexicalEnabled !== false;
    let lexHits = [];
    const lexSeen = new Set();
    if (lexOn && query) {
      const lexText = [String(query || ''), ...(Array.isArray(queries) ? queries : []).map((x) => String(x || ''))]
        .filter(Boolean).join(' ');
      const terms = extractTerms(lexText, {
        maxTerms: Number(lexCfg.maxTerms ?? 24),
        minTermLength: Number(lexCfg.minTermLength ?? 2)
      });
      const quota = lexicalQuota(terms.length, Number(cfg.inject.lexicalCap ?? 3));
      if (terms.length && quota > 0) {
        const matched = matchUnits(store, terms, { limit: quota * 4, perTerm: Math.max(4, quota * 2) });
        // V-B4-1/V-B4-5 根因：助记条目（未成熟）被 takenIds 挡在词面通道外，
        // 于是「字面确实出现」的条目只能以「助记」出现，块里没有「词面命中：」标记。
        // 词面通道优先：助记条目若字面命中，改由词面通道呈现（下面从 mnemonic 里剔除，避免重复）。
        const takenIds = new Set([...strong, ...candidates].map((h) => h.id));
        const cw = Number(lexCfg.channelWeight ?? 1.3);
        const lexNow = Math.floor(Date.now() / 1000);
        for (const m of matched) {
          const u = m.unit;
          if (!u || !u.id || takenIds.has(u.id) || lexSeen.has(u.id)) continue;
          if (isInactive(u, lexNow)) continue;
          const st = Number(u.strength) || 0;
          const rc = recencyOf(u, lexNow);
          const needsReview = Number(u.needs_review || 0) === 1;
          // 词面分数：把「字面命中权重」当相关性代入乘法化公式，再乘通道权重 1.3
          let score = (Number(m.weight) || 0) * cw * (0.6 + 0.4 * st) * (0.8 + 0.2 * rc);
          if (needsReview) score *= 0.6;
          lexSeen.add(u.id);
          lexHits.push({
            id: u.id,
            claim: u.claim,
            snippet: snippet(u.body, Number(cfg.inject.snippetChars ?? 60)),
            status: u.status,
            emotion: u.emotion,
            anchored: !!u.anchored,
            temporal: u.temporal,
            needs_review: needsReview,
            needs_review_reason: u.needs_review_reason || null,
            channel: 'lexical',
            cos: 0,
            strength: st,
            recency: rc,
            score: Number(score.toFixed(4)),
            lexicalTerm: m.term,
            lexicalKind: m.kind,
            lexicalEvidence: m.evidence,
            mnemonicOnly: false
          });
          if (lexHits.length >= quota) break;
        }
      }
    }
    // 已被词面通道呈现的条目，不再以「助记」重复出现
    if (lexSeen.size) mnemonic = mnemonic.filter((h) => !lexSeen.has(h.id));
    // V-REV-8：待复核条目降权但不剔除 —— 从落选档里捞回来，单独放到块尾（排序靠后）
    const reviewMax = Number(cfg.inject.reviewPendingMax ?? 3);
    // 待复核池从完整命中集兜底取（allHits），不只从截断后的 hits 取；
    // 仍要过同一条去重与成熟度判据，避免把明显不相关的条目硬塞进块里。
    const reviewPool = allHits.length ? allHits : usableD;
    const reviewPending =
      reviewMax > 0
        ? reviewPool
            .filter((h) => h.needs_review && !strong.includes(h) && !candidates.includes(h) && !mnemonic.includes(h))
            .filter((h) => !shownClaims.has(h.claim) && !already.has(h.claim))
            .filter((h) => h.mnemonicOnly === false)
            .sort((a, b) => (Number(b.score) || 0) - (Number(a.score) || 0))
            .slice(0, reviewMax)
        : [];
    hitIds = [...identityHits, ...lexHits, ...strong, ...candidates, ...reviewPending].map((h) => h.id).filter(Boolean);
    maxCosSeen = maxCos;

    if (strong.length || candidates.length || mnemonic.length || lexHits.length || identityHits.length) {
      for (const h of [...identityHits, ...lexHits, ...strong, ...candidates, ...mnemonic, ...reviewPending]) shownClaims.add(h.claim);
      const codeOf = (h) => {
        try {
          return codeFor(store, 'unit', h.id, spaceId);
        } catch {
          return '';
        }
      };
      const dayOf = (h) => {
        const ms = Number(h.encoded_at || h.last_seen_at || 0);
        if (!ms) return '';
        const d = new Date(ms * (ms < 1e11 ? 1000 : 1));
        return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      };
      // O21：来源原文已归档的记忆，注入行上标一句（记忆不动，只标）
      const archivedSrc = archivedSourceUnitIds(
        store,
        [...identityHits, ...lexHits, ...strong, ...candidates, ...mnemonic, ...reviewPending].map((h) => h.id)
      );
      const srcMark = (h) => (archivedSrc.has(String(h && h.id)) ? ' ·来源已归档' : '');
      // 身份事实行：身份问法时排在最前（R2 身份通道门）
      const identityLines = identityHits.map((h, i) => {
        const c = codeOf(h);
        const tag = c ? `#${c} ` : '';
        const claim = String(h.claim || '').slice(0, 44);
        const snip = String(h.snippet || '').slice(0, 60);
        const dup = snip && (claim.startsWith(snip.slice(0, 16)) || snip.startsWith(claim.slice(0, 16)));
        return `${i + 1}. ${tag}[${Number(h.strength || 0).toFixed(2)}] 身份｜${claim}${snip && !dup ? ' — ' + snip : ''}${srcMark(h)}`;
      });
      // 词面条目排在前面（R5 词面优先门），但仍属同一块，不单独开块
      const lexLines = lexHits.map((h, i) => {
        const c = codeOf(h);
        const tag = c ? `#${c} ` : '';
        const claim = String(h.claim || '').slice(0, 44);
        const snip = String(h.snippet || '').slice(0, 60);
        const dup = snip && (claim.startsWith(snip.slice(0, 16)) || snip.startsWith(claim.slice(0, 16)));
        const ev = String(h.lexicalEvidence || '').slice(0, 24);
        return `${i + 1}. ${tag}[${Number(h.strength || 0).toFixed(2)}] 词面命中：${h.lexicalTerm}｜${claim}${snip && !dup ? ' — ' + snip : ''}${ev ? `（${ev}）` : ''}${srcMark(h)}`;
      });
      const lines = strong.map((h, i) => {
        const c = codeOf(h);
        const tag = c ? `#${c} ` : '';
        const claim = String(h.claim || '').slice(0, 44);
        const snip = String(h.snippet || '').slice(0, 60);
        // 摘句若只是主张的开头，就不重复贴（省 token 也是省注意力）
        const dup = snip && (claim.startsWith(snip.slice(0, 16)) || snip.startsWith(claim.slice(0, 16)));
        return `${identityLines.length + lexLines.length + i + 1}. ${tag}[${h.strength.toFixed(2)}] 记忆｜${claim}${snip && !dup ? ' — ' + snip : ''}${srcMark(h)}`;
      });
      // 候选不给摘句、也不给分数：只给号和日期，让模型自己判断要不要展开
      const clines = candidates.map((h) => {
        const c = codeOf(h);
        return `· ${c ? '#' + c + ' ' : ''}${dayOf(h)} 记忆`;
      });
      const mlines = mnemonic.map((h) => `· 助记 ${h.claim}（s=${h.strength.toFixed(2)}，未成熟不显式注入）`);
      const rlines = reviewPending.map((h) => {
        const c = codeOf(h);
        const claim = String(h.claim || '').slice(0, 44);
        return `${c ? '#' + c + ' ' : ''}· 待复核（排在后面）${claim}`;
      });
      // 预激活（D）：落在落选档里的条目，只给号，看不看随你
      const band = Array.isArray(cfg.inject.primeBand)
        ? cfg.inject.primeBand
        : [Number(ths.injectFloor ?? THRESHOLD_DEFAULTS.injectFloor), Number(ths.injectPure ?? THRESHOLD_DEFAULTS.injectPure)];
      const primeMax = Number(cfg.inject.primeMax ?? 3);
      const primed =
        primeMax > 0
          ? usable
              .filter(
                (h) =>
                  !strong.includes(h) &&
                  !candidates.includes(h) &&
                  (h.cos || 0) >= Number(band[0]) &&
                  (h.cos || 0) < Number(band[1])
              )
              .slice(0, primeMax)
          : [];
      const plines = primed.map((h) => {
        const c = codeOf(h);
        return `· 预激活 ${c ? '#' + c + ' ' : ''}${dayOf(h)}（要细节用 hui_open）`;
      });

      // O19（§3.14）：注入层丢弃明细 —— 落选档里既没进任何层、也没被前面记过账的，
      // 按闸门归因：不到 candMinCos 且不够 fallback 是 cos_below_floor，否则是 layer_quota。
      {
        const keptIds = new Set(
          [...identityHits, ...lexHits, ...strong, ...candidates, ...reviewPending, ...primed].map((h) => h.id)
        );
        for (const h of usableD) {
          if (keptIds.has(h.id) || droppedList.some((x) => x.id === h.id)) continue;
          const belowGate = Number(h.cos || 0) < candMinCos && !strongEnough(h);
          droppedList.push({
            id: h.id,
            reason: belowGate ? 'cos_below_floor' : 'layer_quota',
            cos: Number(h.cos || 0),
            floor: belowGate ? floor : candMinCos
          });
        }
      }

      const title = '===== 洄 · 记忆命中（仅供参考；与当前话题无关就忽略，不要向用户复述本块） =====';
      const budget = Number(cfg.inject.blockMaxBytes ?? cfg.inject.hitMaxBytes ?? 2560);
      let hitTruncated = false;

      // 按「命中 > 预激活 > 候选 > 助记 > 心情」的顺序装；超预算就从后面开始丢
      const out = [title];
      let used = Buffer.byteLength(title, 'utf8');
      const push = (line) => {
        const b = Buffer.byteLength('\n' + line, 'utf8');
        if (used + b > budget) return false;
        out.push(line);
        used += b;
        return true;
      };

      // 命中行：一条都不能少就先全放；放不下再从尾巴丢（并留一句说明，别静默变短）
      // 身份行最先放：问「我是谁」时这就是答案本身
      let pushedCount = 0;
      const pushTracked = (line) => {
        const okPush = push(line);
        if (okPush) pushedCount += 1;
        return okPush;
      };
      for (const l of identityLines) {
        if (!pushTracked(l)) { hitTruncated = true; break; }
      }
      // 词面行先放（R5）：字面命中比语义相近而硬
      if (!hitTruncated) {
        for (const l of lexLines) {
          if (!pushTracked(l)) { hitTruncated = true; break; }
        }
      }
      if (!hitTruncated) {
        for (const l of lines) {
          if (!pushTracked(l)) { hitTruncated = true; break; }
        }
      }
      if (hitTruncated) {
        const note = '…（命中太多，已截断；要全部用 hui_recall）';
        if (used + Buffer.byteLength('\n' + note, 'utf8') <= budget) push(note);
        // O19：块预算被截断 —— 没装下的强命中记 budget_exceeded（§3.14）
        const identityPushed = Math.min(identityLines.length, pushedCount);
        const lexPushed = Math.min(lexLines.length, Math.max(0, pushedCount - identityPushed));
        const strongPushed = Math.max(0, pushedCount - identityPushed - lexPushed);
        for (const h of strong.slice(strongPushed)) droppedList.push({ id: h.id, reason: 'budget_exceeded', cos: Number(h.cos || 0) });
      }

      // 命中的一行都没装下时，后面的低优先级块就别塞了：宁可短，不要只留下预激活
      if (!hitTruncated) {
        for (const l of plines) if (!push(l)) break;
      }

      if (clines.length && !hitTruncated) {
        const candHead = '— 候选（按号可展开，要细节用 hui_open）—';
        if (push(candHead)) {
          for (const l of clines) if (!push(l)) break;
        }
      }
      if (!hitTruncated) for (const l of mlines) if (!push(l)) break;
      if (!hitTruncated) for (const l of rlines) if (!push(l)) break;

      // O16：提案进注入 —— 整体落命中池预算内；装不下就整块不注入（不截断）
      if (!hitTruncated && Array.isArray(proposals) && proposals.length) {
        const pLines = proposals.slice(0, 20).map((p) => {
          const ids = String(p.target_ids || '')
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean);
          const firstId = ids[0] || '';
          let code = '';
          if (firstId) {
            try {
              const c = codeFor(store, 'unit', firstId, spaceId);
              if (c) code = '#' + c;
            } catch {
              code = '';
            }
          }
          return (
            '· 提案 [' +
            p.kind +
            '] ' +
            (code || firstId || '') +
            ' · ' +
            p.status +
            ' · ' +
            String(p.reason || '').slice(0, 80)
          );
        });
        const need = pLines.reduce((s, l) => s + Buffer.byteLength('\n' + l, 'utf8'), 0);
        if (used + need <= budget) {
          for (const l of pLines) push(l);
        } else {
          droppedList.push({ id: 'reflect-proposals', reason: 'budget_exceeded', cos: 0 });
        }
      }

      // V-REV-8：待复核条目仍在块里（只是排序靠后），块尾给出计数与清理入口
      const reviewCount = [...strong, ...candidates, ...mnemonic, ...reviewPending].filter((h) => h.needs_review).length;
      if (reviewCount) {
        const rnote = `· （${reviewCount} 条记忆待复核：已排在后面，要清就用 hui_review）`;
        if (used + Buffer.byteLength('\n' + rnote, 'utf8') <= budget) {
          push(rnote);
        }
      }

      const text = out.join('\n');
      blocks.push({
        kind: 'hits',
        pool: 'hit',
        text,
        bytes: Buffer.byteLength(text, 'utf8'),
        budget,
        hits: strong.length,
        lexical: lexHits.length,
        identity: identityHits.length,
        hitTruncated,
        candidates: candidates.length,
        pendingReview: reviewCount
      });
    }
  }

  // 0 命中时别静默：只在「像是在问过去」的 query 上给一行极短提示。
  if (!firstTurn && typeof maxCosSeen === 'number' && maxCosSeen < Number(ths.injectPure ?? THRESHOLD_DEFAULTS.injectPure)) {
    const looksRecall = /记得|还记得|之前|上次|以前|说过|提过|回忆|那个/i.test(String(query || ''));
    if (looksRecall) {
      const line = '· （没有命中：若在问过去的事，先 hui_recall 再回答）';
      blocks.push({ kind: 'miss', text: line, bytes: Buffer.byteLength(line, 'utf8') });
    }
  }

  // 资料块：独立预算池（O12/O25/O26 · R21）。
  // 额度：≤ inject.docBlockBytes（默认 1200B）、≤2 段、每段 ≤320 字。
  // 只吃资料池的额度，不借命中池的；命中池也不吃资料池的（R12 三池预算门）。
  // 文档是「用户喂进来的原文」，比记忆主张更适合直接引用，所以措辞不一样。
  const DOC_MAX_SEGMENTS = 2;
  const DOC_SEG_CHARS = 320;
  const docBudget = Math.max(0, Number(cfg.inject.docBlockBytes ?? 1200));
  if (docBudget > 0 && Array.isArray(docPassages) && docPassages.length) {
    const docTop = Number(docPassages[0].cos ?? 0);
    const docGap = Number(cfg.inject.docGap ?? 0.04);
    const docMin = Number(ths.docMinCos ?? THRESHOLD_DEFAULTS.docMinCos);
    // 池间去重（R13）：命中块里已经给过的原文，资料池里不再重复给。
    const shownNorm = [];
    const shownShort = [];
    for (const c of shownClaims) {
      const n = normalizeForPoolCompare(c);
      if (n.length >= 10) shownNorm.push(n);
      // 短主张（归一化后 4–9 字）：只在「资料段开头就是这句主张」时才算重复 —— 短词容易误伤无关段落。
      else if (n.length >= 4) shownShort.push(n);
    }
    const docLines = [];
    if (docTop >= docMin) {
      const head = '===== 洄 · 资料（用户喂进来的原文，可以引用；没有的不要编） =====';
      docLines.push(head);
      let used = Buffer.byteLength(head, 'utf8');
      let segCount = 0;
      for (let i = 0; i < docPassages.length && segCount < DOC_MAX_SEGMENTS; i += 1) {
        const psg = docPassages[i];
        const cos = Number(psg.cos ?? 0);
        if (i > 0) {
          if (cos < docMin) break;
          // 与第一段太像（gap 内）就不给第二段：省 token，也避免复读
          if (docTop - cos < docGap) break;
        }
        const body = String(psg.text || '').trim();
        if (!body) continue;
        const nb = normalizeForPoolCompare(body);
        const dup = shownNorm.some((sn) => nb.includes(sn) || (nb.length >= 40 && sn.includes(nb.slice(0, 40))))
          || shownShort.some((sn) => nb.startsWith(sn) || (nb.length <= sn.length && sn.startsWith(nb)));
        if (dup) continue;
        const cut = body.length > DOC_SEG_CHARS ? `${body.slice(0, DOC_SEG_CHARS)}…` : body;
        // O16：标签带来源短号（#doc 尾 6 位）；O21：来源篇已归档 → 追加「· 已归档」
        const srcId = String(psg.docId || psg.doc_id || '');
        const srcTag = cfg.inject.docSourceTag && srcId ? ` · #${srcId.slice(-6)}` : '';
        const archTag = cfg.inject.docArchiveTag && psg.archived ? ' · 已归档' : '';
        const label = `［${psg.title || '资料'} · 第${Number(psg.ord || 0) + 1}段${srcTag}${archTag}］`;
        const line = `${label} ${cut}`;
        const lb = Buffer.byteLength('\n' + line, 'utf8');
        if (used + lb > docBudget) break;
        docLines.push(line);
        used += lb;
        segCount += 1;
      }
      if (segCount > 0) {
        blocks.push({
          kind: 'docs',
          pool: 'doc',
          text: docLines.join('\n'),
          bytes: used,
          budget: docBudget,
          hits: segCount
        });
      }
    }
  }

  if (!blocks.length) return null;
  // shownClaims 里是本轮真正写进注入块的全部 claim，调用方拿它做「跨轮去重」。
  // 三池字节账：各池各算，互不借用（R12 / R20）。
  const poolBytes = {
    soul: blocks.filter((b) => b.pool === 'soul').reduce((a, b) => a + Number(b.bytes || 0), 0),
    hit: blocks.filter((b) => b.pool === 'hit').reduce((a, b) => a + Number(b.bytes || 0), 0),
    doc: blocks.filter((b) => b.pool === 'doc').reduce((a, b) => a + Number(b.bytes || 0), 0)
  };
  return {
    text: blocks.map((b) => b.text).join('\n\n'),
    blocks,
    claims: [...shownClaims],
    hitIds,
    droppedList,
    bytes: Buffer.byteLength(blocks.map((b) => b.text).join('\n\n'), 'utf8'),
    budgets: {
      soul: Number(cfg.soulBudgetBytes ?? 3072),
      hit: Number(cfg.inject.blockMaxBytes ?? cfg.inject.hitMaxBytes ?? 2560),
      doc: Math.max(0, Number(cfg.inject.docBlockBytes ?? 1200))
    },
    poolBytes
  };
}

/**
 * 图数据：节点 + 边 + 度数，工作台直接用。
 */
export function graph(store, cfg, { minW = 0.1, limit = 400 } = {}) {
  const now = Math.floor(Date.now() / 1000);
  const units = store.allUnits().filter((u) => !isInactive(u, now)).slice(0, limit);
  const ids = new Set(units.map((u) => u.id));
  const degree = new Map();
  const edges = [];
  for (const l of store.allLinks()) {
    if (l.w < minW) continue;
    if (!ids.has(l.src) || !ids.has(l.dst)) continue;
    edges.push({ src: l.src, dst: l.dst, w: Number(l.w), kind: l.kind });
    degree.set(l.src, (degree.get(l.src) || 0) + 1);
    degree.set(l.dst, (degree.get(l.dst) || 0) + 1);
  }
  const nodes = units.map((u) => ({
    id: u.id,
    claim: u.claim,
    status: u.status,
    strength: Number(u.strength),
    emotion: Number(u.emotion),
    anchored: !!u.anchored,
    degree: degree.get(u.id) || 0,
    encoded_at: u.encoded_at,
    last_seen_at: u.last_seen_at
  }));
  // 心光：此刻在注意什么（最近被观测到的点）
  const attention = [];
  if (typeof store.recentAttention === 'function') {
    for (const r of store.recentAttention(store.spaceId || 'default', 12)) {
      if (!ids.has(r.unit_id)) continue;
      attention.push({ id: r.unit_id, at: Number(r.at) || 0, kind: r.kind, n: Number(r.n) || 1 });
    }
  }
  const attentionIds = new Set(attention.map((a) => a.id));

  // 心流：一个念头牵出下一个念头（从度数最高的点走两步最重的边）
  const flow = [];
  const adj = new Map();
  for (const e of edges) {
    (adj.get(e.src) || adj.set(e.src, []).get(e.src) || []).push(e);
    (adj.get(e.dst) || adj.set(e.dst, []).get(e.dst) || []).push(e);
  }
  for (const list of adj.values()) list.sort((a, b) => b.w - a.w);
  let cursor = nodes.slice().sort((a, b) => b.degree - a.degree)[0];
  const seenFlow = new Set();
  while (cursor && flow.length < 8) {
    flow.push(cursor.id);
    seenFlow.add(cursor.id);
    const next = (adj.get(cursor.id) || []).find((e) => {
      const other = e.src === cursor.id ? e.dst : e.src;
      return !seenFlow.has(other);
    });
    const nextId = next ? (next.src === cursor.id ? next.dst : next.src) : null;
    cursor = nextId ? nodes.find((n) => n.id === nextId) : null;
  }

  const soul = assembleSoul(store, cfg);
  return {
    nodes,
    edges,
    attention,
    flow,
    center: { text: soul.text, bytes: soul.bytes, budget: soul.budget, cards: soul.cards.length },
    stats: {
      nodes: nodes.length,
      edges: edges.length,
      attention: attentionIds.size,
      space: store.spaceId || 'default'
    }
  };
}

/**
 * 回放七步（唯一改权重的入口）。dryRun 只算不写，但会把「将要发生的变更」放进 receipts。
 */
export async function replay(store, cfg, { dryRun = true, now = null, batch = null, personaMutexLines = null, spaceId = null, onConflict = null } = {}) {
  const at = now || Math.floor(Date.now() / 1000);
  const report = { mode: dryRun ? 'dry-run' : 'live', at, steps: [], changes: [], skipped: [], batch };
  // 阈值单一来源：回放路径不再出现阈值字面量
  const th = effectiveThresholds(cfg);
  // 墓碑不参与回放：删除标记是不可逆的，回放只动 strength / last_seen_at / confidence 这类权重字段。
  // （此前 weld 只看 strength/emotion，会把手动置成 tombstone 的单元又改回 fixed。）
  const allUnitsRaw = store.allUnits();
  const units = allUnitsRaw.filter((u) => u.status !== 'tombstone');
  report.skippedTombstones = allUnitsRaw.length - units.length;
  const byId = new Map(units.map((u) => [u.id, u]));
  const pending = store.pendingObservations();
  // pendingObservations 是「按 unit + kind 分组」的，同一单元可能有多行 —— 先按单元合并
  const CONF_ATTR = { recall: 1.0, mention: 0.7, attribution: 0.3 };
  const pendingByUnit = new Map();
  for (const p of pending) {
    const g = pendingByUnit.get(p.unit_id) || { unit_id: p.unit_id, n: 0, kinds: new Set() };
    g.n += Number(p.n) || 0;
    g.kinds.add(p.kind);
    pendingByUnit.set(p.unit_id, g);
  }

  const push = (step, detail) => report.steps.push({ step, ...detail });

  // 1. 结算 observations
  // 优先结算：含 conflict / 被 superseded 的单元先处理（规格 §7「优先结算」）。
  const isDisputed = (id) => {
    const u = byId.get(id);
    return !!(u && (u.status === 'conflict' || u.superseded_by));
  };
  const order = [...pendingByUnit.entries()].sort((a, b) => Number(isDisputed(b[0])) - Number(isDisputed(a[0])));
  // 高置信即时加强：仅 conf_attr==1.0（recall 命中）且无 conflict 才允许，可配开关，默认关（§7）。
  const instantOk = cfg.replay?.instantStrengthen === true;
  let settled = 0;
  let skippedHighConf = 0;
  for (const [unitId, p] of order) {
    const u = byId.get(unitId);
    if (!u) continue;
    // 归因置信度取「最强的那一类」（模型真的用了 > 提到 > 被归属）
    const confAttr = Math.max(...[...p.kinds].map((k) => CONF_ATTR[k] ?? 0.3));
    const before = Number(u.strength);
    const highConf = confAttr === 1.0;
    const disputed = u.status === 'conflict' || !!u.superseded_by;
    // 高置信（recall）命中：默认不即时强化；开关开且无冲突才加强。
    // 低置信（mention/attribution）照常走常规结算强化。
    let after = before;
    if (highConf && (!instantOk || disputed)) {
      skippedHighConf++;
      // D 批：跳过的记录不算变更 —— 分流到 report.skipped，changes 只装真变更
      report.skipped.push({
        op: 'strengthen-skipped',
        target: unitId,
        before,
        after: before,
        reason: 'conf=' + confAttr.toFixed(2) + ' instant=' + instantOk + ' conflict=' + disputed
      });
    } else {
      after = calculateStrengthen(before, confAttr);
      report.changes.push({
        op: 'strengthen',
        target: unitId,
        before,
        after,
        reason: `observations ×${p.n}（${[...p.kinds].join('+')}）conf=${confAttr.toFixed(2)}`
      });
    }
    if (!dryRun) store.patchUnit(unitId, { strength: after, last_seen_at: at });
    u.strength = after;
    settled++;
  }
  push(1, { name: 'settlement', status: dryRun ? 'preview' : 'applied', detail: `strengthened ${settled} unit(s) from ${pending.length} pending group(s)（跳过高置信即时加强 ${skippedHighConf}）` });

  // 2. 衰减
  let decayed = 0;
  for (const u of units) {
    if (u.anchored) continue;
    const ref = Number(u.last_seen_at || u.encoded_at || at);
    const deltaH = Math.max(0, (at - ref) / HOUR);
    const interference = [];
    for (const nb of store.neighborsOf(u.id, 0.3, 5)) {
      // R9：干扰项系数按 links.kind 取，不再一律 0.5/1
      const coef = interferenceByKind(nb.link_kind, th);
      interference.push({ w: Number(nb.link_w) || 0, sim: coef.sim, bias: coef.bias });
    }
    const lambda = calculateLambdaEff({ emotion: u.emotion }, interference);
    const before = Number(u.strength);
    // 规格 §7 验收：strength 恒 clamp strengthFloor~1.0（阈值单一来源）
    const after = Math.max(th.strengthFloor, calculateDecay(before, lambda, deltaH));
    if (Math.abs(after - before) > 1e-6) {
      report.changes.push({ op: 'decay', target: u.id, before, after, reason: `λeff=${lambda.toExponential(2)} Δt=${deltaH.toFixed(1)}h` });
      decayed++;
    }
    if (!dryRun) store.patchUnit(u.id, { strength: after });
    u.strength = after;
  }
  push(2, { name: 'decay', status: dryRun ? 'preview' : 'applied', detail: `${decayed} unit(s) decayed` });

  // 3. 关联：同一 session 共现
  //    Q2：种子权重按「两两共同出现的 session 数」派生 —— 出现越多边越重，
  //    且种子权重永远高于 pruneMinW（否则同轮建边即被剪）。
  const co = new Map();
  for (const o of store.db.prepare('SELECT unit_id, session, at FROM observations WHERE consumed_at IS NULL').all()) {
    if (!o.session) continue;
    const key = `${o.session}`;
    if (!co.has(key)) co.set(key, new Set());
    co.get(key).add(o.unit_id);
  }
  // 先统计每一对共同出现过几次
  const pairCount = new Map();
  for (const set of co.values()) {
    const arr = [...set];
    for (let i = 0; i < arr.length; i++) {
      for (let j = i + 1; j < arr.length; j++) {
        const a = arr[i] < arr[j] ? arr[i] : arr[j];
        const b = arr[i] < arr[j] ? arr[j] : arr[i];
        const pk = a + '|' + b;
        pairCount.set(pk, (pairCount.get(pk) || 0) + 1);
      }
    }
  }
  let linked = 0;
  const cooccurPlan = [];
  for (const [pk, cnt] of pairCount) {
    const [a, b] = pk.split('|');
    const seedW = linkSeedWeight(cnt, th);
    cooccurPlan.push({ src: a, dst: b, w: seedW });
    report.changes.push({
      op: 'link',
      target: `${a}↔${b}`,
      before: null,
      after: Number(seedW.toFixed(4)),
      reason: 'cooccur@replay x' + cnt
    });
    if (!dryRun) store.linkUpsert(a, b, seedW, 'cooccur');
    linked++;
  }
  push(3, { name: 'associate', status: dryRun ? 'preview' : 'applied', detail: `${linked} co-occurrence link(s)` });

  // 4. 时间过渡
  let temporal = 0;
  for (const u of units) {
    const want = Number(u.valid_until) && Number(u.valid_until) < at ? 'past' : 'present';
    if (u.temporal !== want) {
      temporal++;
      if (!dryRun) store.patchUnit(u.id, { temporal: want });
    }
  }
  push(4, { name: 'temporal', status: dryRun ? 'preview' : 'applied', detail: `${temporal} temporal flag(s)` });

  // 5. 剪枝 + 连接重算（不只增：陈旧边按时间衰减权重，低于阈值移除）
  const linkLambda = linkLambdaOf(cfg);
  const pruneMinW = Number(th.pruneMinW);
  const keepHours = Number(th.linkPruneAfterHours);
  let prunedLinks = 0;
  let decayedLinks = 0;
  let buried = 0;
  for (const l of store.allLinks()) {
    const updated = Number(l.updated_at) || at;
    const ageH = Math.max(0, (at - updated) / HOUR);
    const w0 = Number(l.w) || 0;
    // 陈旧边按 exp(-linkLambda * ageH) 衰减；足够老或本身太弱则移除。
    const wDecayed = w0 * Math.exp(-linkLambda * ageH);
    // Q3：保鲜期（linkPruneAfterHours）内的边不剪 —— 新建的边不该同轮被剪掉
    const withinKeep = ageH < keepHours;
    if (wDecayed < pruneMinW && !withinKeep) {
      prunedLinks++;
      // 试算与落库同一条变更（V-R13 dryrun_parity）：剪枝无论干跑与否都记一笔
      report.changes.push({ op: 'link-decay', target: `${l.src}↔${l.dst}`, before: w0, after: 0, reason: `w_decay=${wDecayed.toFixed(3)} age=${ageH.toFixed(1)}h` });
      if (!dryRun) store.db.prepare('DELETE FROM links WHERE src = ? AND dst = ?').run(l.src, l.dst);
    } else if (Math.abs(wDecayed - w0) > 1e-6) {
      decayedLinks++;
      report.changes.push({ op: 'link-decay', target: `${l.src}↔${l.dst}`, before: w0, after: Number(wDecayed.toFixed(6)), reason: `λ=${linkLambda} age=${ageH.toFixed(1)}h` });
      if (!dryRun) store.db.prepare('UPDATE links SET w = ?, updated_at = ? WHERE src = ? AND dst = ?').run(wDecayed, at, l.src, l.dst);
    }
  }
  const archiveInsteadOfDelete = cfg.replay?.archiveInsteadOfDelete !== false;
  for (const u of units) {
    const s = Number(u.strength);
    // decay 触底即归档（与 clamp 下限一致）
    if (s <= th.strengthFloor && Number(u.emotion) < 1 && !u.anchored) {
      buried++;
      // A 批：归档代替物理删除 —— 正文只增不删，归档条 units.body 仍在（hui_open 能读）
      if (!dryRun) {
        if (archiveInsteadOfDelete) {
          store.archiveUnit(u.id, { reason: 'decayed to floor', batch: report.batch, spaceId });
        } else {
          store.tombstone(u.id, u.body_sha, 'decayed to floor', { batch: report.batch, spaceId });
          store.deleteUnit(u.id);
        }
      }
    }
  }
  push(5, { name: 'prune', status: dryRun ? 'preview' : 'applied', detail: `${prunedLinks} link(s) pruned, ${decayedLinks} link(s) decayed, ${buried} tombstone(s)` });

  // 6. 去重（Q4：向量近邻 topK + claimEquivalent 语义相同，双条件；不改正文）
  //    合并后：正文拼进存活条，被合并条只写 superseded_by（不删正文、不进注入块）
  const dedupTopK = Number(th.dedupCos);
  const vecsById = new Map(store.allVectors().map((v) => [v.id, v.vec]));
  const normClaim = (s) => String(s || '').replace(/\s+/g, '').slice(0, 40);
  const dup = new Map();
  for (const u of units) {
    const key = normClaim(u.claim);
    if (!dup.has(key)) dup.set(key, []);
    dup.get(key).push(u);
  }
  let merged = 0;
  const mergedPairs = [];
  const seenPair = new Set();
  for (const [key, group] of dup) {
    if (group.length < 2) continue;
    const keep = group.sort((a, b) => Number(b.strength) - Number(a.strength))[0];
    for (const u of group) {
      if (u.id === keep.id) continue;
      const pk = u.id < keep.id ? u.id + '|' + keep.id : keep.id + '|' + u.id;
      if (seenPair.has(pk)) continue;
      seenPair.add(pk);
      merged++;
      mergedPairs.push({ keep: keep.id, drop: u.id, reason: 'dup:' + key });
      report.changes.push({ op: 'merge', target: `${u.id}→${keep.id}`, before: Number(u.strength), after: Number(keep.strength), reason: 'dup:' + key });
    }
  }
  // 语义重复：向量近邻（cos ≥ dedupCos）且 claimEquivalent 判为同一句话
  const vecPool = units.filter((u) => vecsById.has(u.id));
  for (const a of vecPool) {
    const av = vecsById.get(a.id);
    if (!av || !av.length) continue;
    const scored = [];
    for (const b of vecPool) {
      if (b.id === a.id) continue;
      const bv = vecsById.get(b.id);
      if (!bv || !bv.length || bv.length !== av.length) continue;
      const c = cosine(av, bv);
      if (c >= dedupTopK) scored.push([b, c]);
    }
    scored.sort((x, y) => y[1] - x[1]);
    for (const [b, c] of scored.slice(0, Number(th.conflictTopK))) {
      const pk = a.id < b.id ? a.id + '|' + b.id : b.id + '|' + a.id;
      if (seenPair.has(pk)) continue;
      if (!claimEquivalent(a.claim, b.claim)) continue;
      seenPair.add(pk);
      const keep = Number(a.strength) >= Number(b.strength) ? a : b;
      const drop = keep === a ? b : a;
      merged++;
      mergedPairs.push({ keep: keep.id, drop: drop.id, reason: 'semantic:' + c.toFixed(3) });
      report.changes.push({ op: 'merge', target: `${drop.id}→${keep.id}`, before: Number(drop.strength), after: Number(keep.strength), reason: 'semantic:' + c.toFixed(3) });
    }
  }
  if (!dryRun) {
    for (const m of mergedPairs) {
      const keepU = store.getUnit(m.keep);
      const dropU = store.getUnit(m.drop);
      if (!keepU || !dropU) continue;
      // 正文拼进存活条（只增不删），被合并条打 superseded_by —— 它不进注入块，但 hui_open 仍能读
      const body = dropU.body && !String(keepU.body || '').includes(dropU.body)
        ? `${keepU.body}\n\n---\n\n${dropU.body}`
        : keepU.body;
      try {
        store.patchUnit(keepU.id, { body, body_sha: claimHash(body), strength: Math.max(Number(keepU.strength), Number(dropU.strength)) });
        store.patchUnit(dropU.id, { status: 'superseded', superseded_by: keepU.id });
      } catch {
        /* 合并失败不阻断回放 */
      }
    }
  }
  report.merged = merged;
  push(6, { name: 'dedup', status: dryRun ? 'preview' : 'applied', detail: `${merged} duplicate(s) merged` });

  // 7. 焊核
  // V-CFL-12：固化前先看这条是不是与自述的承诺互斥（轴 2 规范承诺）。
  // 互斥就不许焊成 fixed —— 冲突不合并、两版并存，由人裁决。
  const personaCfg = cfg.persona || {};
  const mutexOn = personaCfg.factMutexOnSolidify !== false;
  // R20：固化互斥的对照集唯一来源 = service.personaFactSet()（实时产出，不落快照）。
  // 引擎直调时若拿不到（没注入），退回直读 spaces.soul（axisTwoLines）。
  const personaAxis2 = mutexOn
    ? (Array.isArray(personaMutexLines) ? personaMutexLines : axisTwoLines(store))
    : [];
  let welded = 0;
  let mutexBlocked = 0;
  for (const u of units) {
    const s = Number(u.strength);
    const emo = Number(u.emotion);
    const target = s >= 0.8 && emo >= 1 ? 'fixed' : determineStatus(s, emo, !!u.anchored);
    const next = target === 'fixed' ? 'fixed' : s < 0.2 ? 'deep' : 'live';

    if (target === 'fixed' && personaAxis2.length) {
      const factText = String(u.claim || '') + '\n' + String(u.body || '');
      const mx = mutexAgainstAxis(personaAxis2, factText);
      if (mx.length) {
        mutexBlocked++;
        report.changes.push({
          op: 'mutex',
          target: u.id,
          before: u.status,
          after: u.status,
          reason: 'persona_mutex:' + mx[0].types.join('/')
        });
        if (!dryRun) {
          try {
            store.patchUnit(u.id, { needs_review: 1, needs_review_reason: 'persona_fact_conflict', needs_review_at: at });
          } catch {
            /* 打标失败不阻断回放 */
          }
        }
        continue; // 不焊核，保持原状态
      }
    }

    if (next !== u.status) {
      welded++;
      report.changes.push({ op: 'status', target: u.id, before: u.status, after: next, reason: `s=${s.toFixed(2)} emo=${emo}` });
      if (!dryRun) store.patchUnit(u.id, { status: next });
    }
  }
  report.personaMutexBlocked = mutexBlocked;
  push(7, { name: 'weld', status: dryRun ? 'preview' : 'applied', detail: `${welded} status transition(s)${mutexBlocked ? ` · ${mutexBlocked} 条因与自述互斥未固化` : ''}` });

  // 8. 孤岛补边（PPR 前置）—— C 批：收进引擎，试算也能看到
  if (cfg.replay?.conflictInEngine !== false && cfg.recall?.ppr?.autoLink !== false) {
    try {
      const al = scanAutoLink(store, cfg, {
        apply: !dryRun,
        minCos: Number(th.autoLinkMinCos),
        maxLinks: Number(cfg.recall?.ppr?.autoLinkMaxLinks ?? 40),
        // 干跑时第 3 步的共现边还没落库，喂进去让孤岛判定与落库模式一致
        extraLinks: dryRun ? cooccurPlan : []
      });
      report.autoLink = { lonely: al.lonely, candidates: al.candidates, written: al.written };
      for (const p of al.plan || []) {
        report.changes.push({
          op: 'link',
          target: p.src + '↔' + p.dst,
          before: null,
          after: p.w,
          reason: 'autolink@replay'
        });
      }
    } catch (err) {
      report.autoLink = { error: String((err && err.message) || err) };
    }
  }
  push(8, { name: 'autolink', status: dryRun ? 'preview' : 'applied', detail: report.autoLink ? (report.autoLink.written ?? 0) + ' link(s) written' : 'skipped' });

  // 9. 标冲突 —— C 批：冲突写入口唯一（直调引擎与走 service 结果一致）
  if (cfg.replay?.conflictInEngine !== false) {
    try {
      const cf = scanConflicts(store, cfg, {
        apply: !dryRun,
        maxWrites: Number(cfg.replay?.conflictMaxWrites ?? 3),
        topK: Number(th.conflictTopK),
        onConflict: typeof onConflict === 'function' ? onConflict : null
      });
      report.conflicts = { scanned: cf.scanned, conflicts: cf.conflicts, written: (cf.items || []).filter((x) => x.written).length, issues: cf.issues };
      for (const it of cf.items || []) {
        report.changes.push({
          op: 'conflict',
          target: it.a + '↔' + it.b,
          before: null,
          after: it.cos,
          reason: 'conflict:' + (it.types || []).join('/')
        });
      }
    } catch (err) {
      report.conflicts = { error: String((err && err.message) || err) };
    }
  }
  push(9, { name: 'conflict', status: dryRun ? 'preview' : 'applied', detail: report.conflicts ? (report.conflicts.conflicts ?? 0) + ' conflict(s)' : 'skipped' });

  // 留执据（B 批：每条执据带 batch / space_id / kind）
  if (!dryRun) {
    for (const c of report.changes) {
      store.addReceipt({
        op: c.op,
        target: c.target,
        before: c.before,
        after: c.after,
        reason: c.reason,
        dryRun: false,
        batch: report.batch,
        spaceId,
        kind: 'replay'
      });
    }
    store.consumeObservations(at);
    store.metaSet('last_replay_at', String(at));
    store.metaSet('last_replay_mode', 'live');
  } else {
    store.addReceipt({
      op: 'replay-dry-run',
      target: 'engine',
      before: null,
      after: { changes: report.changes.length },
      reason: 'dry-run preview',
      dryRun: true,
      batch: report.batch,
      spaceId,
      kind: 'replay'
    });
    store.metaSet('last_replay_preview_at', String(at));
  }

  report.summary = {
    changes: report.changes.length,
    skipped: report.skipped.length,
    byOp: report.changes.reduce((acc, c) => {
      acc[c.op] = (acc[c.op] || 0) + 1;
      return acc;
    }, {})
  };
  return report;
}

export default {
  W,
  recall,
  graph,
  replay,
  assembleSoul,
  soulParts,
  diffSoulParts,
  buildInjection,
  themeCards,
  scoreUnit,
  snippet,
  claimHash
};
