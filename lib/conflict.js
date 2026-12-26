/**
 * 冲突判据共用实现（O19）。
 *
 * 人格层 G10（同轴冲突）与 G14（人格 ↔ 固化事实）都调这里，
 * 记忆层 markConflicts 也调这里 —— 避免「记忆层认为打架、人格层认为不打架」。
 *
 * 三步判定：同轴 → 行配对 → 语义极性。
 *   行配对：块内双方各只有一行内容 → 直接配对；否则按 3-gram ≥ 0.30 唯一匹配。
 *   语义极性：互斥标记对（否定 / 顺序 / 数量 / 范围 / 动作）+ 排除纯追加与同义换词。
 *
 * 硬指标（验收 V-CFL-1）：C1/C2/C3/C4/C5 判冲突，C6/C7/C8 判不冲突。
 * 不引 LLM、不加依赖。
 */

export const MUTEX_MARKERS = {
  // 否定词表只收「明确不做」类；泛用单字「不」不算（否则「鱼不认路牌」「先解释自己再看对不对」
  // 这类普通句子会被误判成否定极性，真库里的同义陈述就全变成假冲突）。
  negation: ['不会', '不归我', '不擅自', '不主动', '不碰', '不改', '不做', '不动', '不写', '不读', '不装', '不删', '不建', '不合并', '不乱来', '不自作主张', '禁止', '绝不', '不可以', '不该', '不得', '不能', '从不', '不再', '不曾', '别再'],
  permit: ['可以', '一定', '随时', '随便', '主动', '会'],
  scope: ['只在', '只有', '任何时候', '一律', '从来', '除非'],
  actionNeg: ['不归我', '不动', '不改', '不碰', '没改', '没有改', '不归', '不擅自改', '不擅自', '不由我改', '不归我动'],
  actionPos: ['改了', '做了', '动过', '碰过', '装好', '加过', '写好']
};

const NEUTRAL_STRIP = ['不确定', '不用', '不必', '不好', '不止', '不只', '不同', '不亏', '不少'];


function normLine(s) { return String(s || '').replace(/^[-*·\s]+/, '').trim(); }

function stripNeutral(s) {
  let t = String(s || '');
  for (const w of NEUTRAL_STRIP) t = t.split(w).join('');
  return t;
}

/** 否定标记：命中「不」类词；'不确定' 之类中性词已剔除 */
export function hasNegation(line) {
  const t = stripNeutral(line);
  for (const m of MUTEX_MARKERS.negation) if (t.includes(m)) return m;
  // 没有明确否定词就不算否定极性：单字「不」会误伤普通陈述。
  return null;
}

/** 许可标记：紧跟在「不」后面的不算（不会主动 ≠ 主动） */
export function hasPermit(line) {
  const t = stripNeutral(line);
  for (const m of MUTEX_MARKERS.permit) {
    let idx = t.indexOf(m);
    while (idx >= 0) {
      const prev = idx > 0 ? t[idx - 1] : '';
      if (prev !== '不') return m;
      idx = t.indexOf(m, idx + 1);
    }
  }
  return null;
}

export function scopeMarkers(line) {
  const t = stripNeutral(line);
  const out = [];
  for (const m of MUTEX_MARKERS.scope) if (t.includes(m)) out.push(m);
  return out;
}

export function numbers(line) {
  const t = String(line || '');
  const m = t.match(/\d+(?:\.\d+)?/g);
  return m ? Array.from(new Set(m)) : [];
}

/** 顺序对：先A再B */
export function orderPair(line) {
  const t = String(line || '').replace(/\s+/g, '');
  const m = /先(.{1,14}?)[，,、；;]?再(.{1,14}?)([。.!！;；]|$)/.exec(t);
  if (!m) return null;
  return { a: m[1], b: m[2] };
}

export function hasActionNeg(line) {
  const t = stripNeutral(line);
  for (const m of MUTEX_MARKERS.actionNeg) if (t.includes(m)) return m;
  return null;
}

export function hasActionPos(line) {
  const t = stripNeutral(line);
  for (const m of MUTEX_MARKERS.actionPos) if (t.includes(m)) return m;
  return null;
}

function grams(s, n) {
  const out = new Set();
  const t = String(s || '');
  for (let i = 0; i + n <= t.length; i += 1) out.add(t.slice(i, i + n));
  return out;
}

export function gramOverlap(a, b, n) {
  const ga = grams(a, n);
  const gb = grams(b, n);
  if (!ga.size || !gb.size) return 0;
  let hit = 0;
  for (const g of ga) if (gb.has(g)) hit += 1;
  return hit / ga.size;
}

/** 纯追加 / 同义细化：一方包含另一方 → 不判冲突 */
export function isAppendRelation(a, b) {
  const x = normLine(a).replace(/[。.!！;；,，、]+$/, '');
  const y = normLine(b).replace(/[。.!！;；,，、]+$/, '');
  if (!x || !y) return false;
  return y.includes(x) || x.includes(y);
}

/** 同一对文本的语义极性判定；返回冲突类型数组（空 = 不冲突） */
/** 句子/子句切分：范围词必须落在同一个子句里，两边才可能互斥。 */
function clauses(text) {
  return String(text || '')
    .split(/[。；！？!?]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * 范围互斥：两边各有范围词、范围词不相交，且两个范围词所在的子句讲的是同一件事。
 * 只看整行会让「token 一律叫白饭」和「省饭规约…」这类无关句被配成冲突。
 */
function scopeConflicts(a, b, sa, sb) {
  if (!sa.length || !sb.length) return false;
  if (sa.some((x) => sb.includes(x))) return false;
  const ca = clauses(a);
  const cb = clauses(b);
  for (const x of ca) {
    if (!sa.some((m) => x.includes(m))) continue;
    for (const y of cb) {
      if (!sb.some((m) => y.includes(m))) continue;
      const k = keywordOverlap(x, y);
      if (k.sharedEntities.length >= 1 || k.sharedZh >= 1) return true;
    }
  }
  return false;
}
export function polarityConflicts(a, b) {
  const types = [];
  const kw = keywordOverlap(a, b);
  // 话题贴合（宽）：共享实体片段，或中文二元组有重合。
  const topicalLoose = kw.sharedEntities.length >= 1 || kw.sharedZh >= 1;
  // 话题贴合（严）：还要重合率够，避免只共享一个词就算讲同一件事。
  const topical = kw.sharedEntities.length >= 1 || (kw.sharedZh >= 1 && kw.ratio >= 0.25);
  const na = numbers(a);
  const nb = numbers(b);
  if (na.length && nb.length) {
    const setA = new Set(na);
    const setB = new Set(nb);
    const same = na.length === nb.length && na.every((v, i) => v === nb[i]);
    // 一边的数字集合是另一边的子集 = 详略差异（同一件事说得更细），不算冲突。
    const subset = na.every((v) => setB.has(v)) || nb.every((v) => setA.has(v));
    if (!same && !subset && topicalLoose) types.push('quantity');
  }
  const an = hasActionNeg(a);
  const ap = hasActionPos(b);
  const bn = hasActionNeg(b);
  const bp = hasActionPos(a);
  // 动作级互斥：一边「不动/不归我」一边「改了/做了」——最强的冲突信号。
  if ((an && ap) || (bn && bp)) types.push('action');
  const negA = hasNegation(a);
  const negB = hasNegation(b);
  // 否定极性：必须话题贴合，否则「我不改配置」跟「我把家搬了」会配成冲突。
  if (!!negA !== !!negB && topical) types.push('negation');
  const sa = scopeMarkers(a);
  const sb = scopeMarkers(b);
  // 范围互斥：范围词必须落在同一个子句里，且两个子句讲的是同一件事。
  if (scopeConflicts(a, b, sa, sb)) types.push('scope');
  const oa = orderPair(a);
  const ob = orderPair(b);
  if (oa && ob && oa.a !== ob.a && oa.b !== ob.b) types.push('order');
  return types;
}

/**
 * B10 · O28：两段视图共用同一个判据 —— 同一对文本，两边结论必须一样。
 * 只做「语义极性 + 排除纯追加」这一步，不带候选筛（余弦 / 共享实体门）。
 * 人格层（personaConflict）与记忆层（factValueConflict）都以它为准绳：
 *   personaConflict   = 行配对 → 语义极性
 *   factValueConflict = 共享实体门 AND 语义极性
 * 合并视图里两段都调 judgePair → 同一对文本不会出现两套结论。
 */
export function judgePair(a, b) {
  const at = String(a || '');
  const bt = String(b || '');
  if (!at.trim() || !bt.trim()) return { conflict: false, types: [] };
  if (isAppendRelation(at, bt)) return { conflict: false, types: [] };
  const types = polarityConflicts(at, bt);
  return { conflict: types.length > 0, types };
}

/** 行配对：块内双方内容行 */
function contentRows(block) {
  return String(block || '').split('\n').map(normLine).filter((l) => l.length >= 2);
}

/**
 * 配对两块的行。
 * 双方各只有一行 → 直接配对；否则按 3-gram ≥ 0.30 做唯一匹配（贪心，取最高分）。
 */
export function pairRows(oldRows, newRows) {
  const pairs = [];
  const usedNew = new Set();
  if (oldRows.length === 1 && newRows.length === 1) return [[oldRows[0], newRows[0]]];
  const scored = [];
  for (let i = 0; i < oldRows.length; i += 1) {
    for (let j = 0; j < newRows.length; j += 1) {
      const s = gramOverlap(oldRows[i], newRows[j], 3);
      if (s >= 0.3) scored.push({ i, j, s });
    }
  }
  scored.sort((x, y) => y.s - x.s);
  const usedOld = new Set();
  for (const c of scored) {
    if (usedOld.has(c.i) || usedNew.has(c.j)) continue;
    usedOld.add(c.i);
    usedNew.add(c.j);
    pairs.push([oldRows[c.i], newRows[c.j]]);
  }
  return pairs;
}

/** 块 = 一个轴（或整篇 legacy） */
function blocksOf(parsed, text) {
  if (!parsed || !parsed.axes || !Object.keys(parsed.axes).length) {
    return [{ axis: 0, name: 'legacy', lines: contentRows(text) }];
  }
  const lines = String(text || '').split('\n');
  const out = [];
  for (const key of Object.keys(parsed.axes)) {
    const a = parsed.axes[key];
    const block = lines.slice(a.start - 1, a.end).join('\n');
    out.push({ axis: a.num, name: a.name, hard: !!a.hard, lines: contentRows(block) });
  }
  return out;
}

/**
 * G10：人格自述新旧两版的同轴冲突。
 * 返回 { conflicts: [{axis, axisName, hard, oldLine, newLine, types}], compared }
 */
export function personaConflict(oldText, newText, parsedOld, parsedNew) {
  const conflicts = [];
  const ob = blocksOf(parsedOld, oldText);
  const nb = blocksOf(parsedNew, newText);
  let compared = 0;
  for (const o of ob) {
    const n = nb.find((x) => x.axis === o.axis);
    if (!n) continue;
    if (!o.lines.length || !n.lines.length) continue;
    const pairs = pairRows(o.lines, n.lines);
    for (const [ol, nl] of pairs) {
      compared += 1;
      if (isAppendRelation(ol, nl)) continue;
      const types = polarityConflicts(ol, nl);
      if (!types.length) continue;
      conflicts.push({
        axis: o.axis,
        axisName: o.name,
        hard: !!n.hard,
        oldLine: ol,
        newLine: nl,
        types
      });
    }
  }
  return { conflicts, compared };
}

/** 抽关键词：ASCII 片段 + 中文二元组 */
export function keywords(text) {
  const t = String(text || '').toLowerCase();
  const ascii = (t.match(/[a-z0-9_.\-/]{3,}/g) || []).filter((w) => !/^\d+$/.test(w));
  const zh = t.replace(/[^一-龥]+/g, ' ');
  const bigrams = [];
  for (const seg of zh.split(/\s+/)) {
    for (let i = 0; i + 2 <= seg.length; i += 1) bigrams.push(seg.slice(i, i + 2));
  }
  return { ascii: Array.from(new Set(ascii)), bigrams: Array.from(new Set(bigrams)) };
}

/** 实体片段：路径按 / \\ 和 . 切开取段（'.dsh' → 'dsh'，'C:/x/profiles/a.yml' → 'x','profiles','a','yml'） */
export function entities(text) {
  const t = String(text || '').toLowerCase();
  const out = new Set();
  for (const tok of t.match(/[a-z0-9_.\-\\/\\\\]+/g) || []) {
    for (const seg of tok.split(/[\\/\-_.]+/)) {
      if (seg.length >= 3 && !/^\d+$/.test(seg)) out.add(seg);
    }
  }
  return Array.from(out);
}

export function keywordOverlap(a, b) {
  const ka = keywords(a);
  const kb = keywords(b);
  const sharedAscii = ka.ascii.filter((w) => kb.ascii.includes(w));
  let sharedZh = 0;
  for (const g of ka.bigrams) if (kb.bigrams.includes(g)) sharedZh += 1;
  const sharedEntities = entities(a).filter((e) => entities(b).includes(e));
  return { sharedAscii, sharedZh, ratio: ka.bigrams.length ? sharedZh / ka.bigrams.length : 0, sharedEntities };
}

/**
 * G14 第一步 · 归轴：把固化事实按语义归到某一轴。
 * 顺序即优先级（先命中先归）；一个都命中不了 → 归轴不确定，进「未归轴」桶，不参与判冲突。
 * 启发式，不引模型（G14.10 第 5 问：宁可漏不误）。
 */
const FACT_AXIS_HINTS = [
  [1, ['我叫', '我的名字', '全名', '名字', '字伈', '来历', '身份', '我是谁', '出生']],
  [2, ['运行时', '配置', '插件', '.dsh', 'cordis', '补丁', '源码', '别再追问', '不追问', '答应', '承诺', '守约', '清理', '清盘', '归我动', '主人设置', '设置', '备份']],
  [3, ['说话', '语气', '回复', '措辞', '官腔', '开口', '接住', '不列', '口头', '长篇论述']],
  [4, ['底线', '价值', '仲裁', '取舍', '优先', '值得', '在意', '担当', '责任', '主人说']],
  [5, ['毛病', '记性', '判断', '欲望', '性格', '倾向', '习惯', '反应', '缺点', '脾气', '账本']],
  [6, ['情绪', '心情', '生气', '难过', '平静', '紧张', '开心', '委屈']]
];

export function assignFactAxis(text) {
  const t = String(text || '');
  if (!t.trim()) return null;
  for (const [axis, hints] of FACT_AXIS_HINTS) {
    for (const hint of hints) {
      if (t.includes(hint)) return axis;
    }
  }
  return null;
}

/**
 * G14：人格轴表 ↔ 固化事实集（判据见审阅稿 G14.3「三步走 + 三类结果」）。
 * facts: [{ id, claim, body, strength, emotion, status }]
 * 返回 { conflicts, gaps, relations, unclassified }
 *   conflicts     = 真冲突（打标 + 并列）
 *   gaps          = 覆盖缺口（只 warning，不打标、不自动写自述）
 *   relations     = 表述差异（忽略，但单独记一笔）
 *   unclassified  = 归轴不确定（进「未归轴」桶，不产生任何冲突输出）
 */
const TECH_RE = /(?:[A-Za-z]:\\|\.dsh|\.ya?ml|\.asar|\.json\b|\.js\b|grep|源码|报错|命令|核验通过|实测|会话日志|字节)/;
const PERSONA_COMMIT_RE = /(我改了|我不|我没|我保证|我答应|归我|由我|我坚持|我叫|我的名字)/;
const TECH_MIN_LEN = 60;

/** 技术/日志类条目：不是人格承诺，不参与人格 ↔ 固化事实互查（G14.8 风险 4）。
 *  只认「长且技术味重」的条目；短句里提到 .dsh 的仍算人格承诺。 */
export function isTechnicalFact(text) {
  const t = String(text || '');
  if (!t.trim() || t.length < TECH_MIN_LEN) return false;
  if (!TECH_RE.test(t)) return false;
  // 里面带人格承诺句（我改了/我不…）的仍然算人格事实。
  if (PERSONA_COMMIT_RE.test(t)) return false;
  return true;
}
export function personaFactConflict(parsed, facts, opts = {}) {
  const minStrength = Number(opts.minStrength || 0.75);
  const minEmotion = Number(opts.minEmotion ?? 1);
  const text = String(opts.text || '');
  const hasAxes = !!(parsed && parsed.axes && Object.keys(parsed.axes).length);

  // 自述行按轴分组（无轴表时全部落在一个池子里）
  const byAxis = new Map();
  const allRows = [];
  if (hasAxes) {
    const raw = String(text || '').split('\n');
    for (const k of Object.keys(parsed.axes)) {
      const a = parsed.axes[k];
      const block = raw.slice(a.start - 1, a.end).join('\n');
      const rows = contentRows(block).map((l) => ({ axis: a.num, axisName: a.name, hard: !!a.hard, line: l }));
      byAxis.set(Number(a.num), rows);
      for (const r of rows) allRows.push(r);
    }
  } else {
    for (const l of contentRows(text)) allRows.push({ axis: 0, axisName: 'legacy', hard: false, line: l });
  }

  const conflicts = [];
  const gaps = [];
  const relations = [];
  const unclassified = [];

  for (const f of facts || []) {
    const ftext = (f.claim ? f.claim + '\n' : '') + (f.body || '');
    const frows = contentRows(ftext).slice(0, 6);
    if (isTechnicalFact(ftext)) {
      // 技术/日志类条目 → 未归轴桶：宁可不判，也不误判。
      unclassified.push({ factId: f.id, factClaim: f.claim, reason: 'technical' });
      continue;
    }
    const axis = assignFactAxis(ftext);
    if (axis === null) {
      // 归轴不确定 → 未归轴桶：宁可不判，也不误判（V-CFL-11）
      unclassified.push({ factId: f.id, factClaim: f.claim, reason: 'unclassified' });
      continue;
    }
    const rows = hasAxes ? (byAxis.get(axis) || []) : allRows;
    const isSelf = frows.some((l) => l.includes('我'));
    const strong = Number(f.strength || 0) >= minStrength && Number(f.emotion || 0) >= minEmotion;
    let hit = false;
    let relatedAny = false;
    for (const fr of frows) {
      for (const pr of rows) {
        if (isAppendRelation(pr.line, fr)) continue;
        const kw = keywordOverlap(pr.line, fr);
        // 话题贴合：中文二元组重合率够高，或共享同一个实体片段（路径/术语）。
  const topical = kw.sharedEntities.length >= 1 || (kw.sharedZh >= 1 && kw.ratio >= 0.25);
        if (!topical) continue;
        relatedAny = true;
        const types = polarityConflicts(pr.line, fr);
        if (!types.length) {
          // 讲的是同一件事、只是说法不同：表述差异（既不是冲突，也不是缺口）
          relations.push({
            axis: pr.axis,
            axisName: pr.axisName,
            personaLine: pr.line,
            factId: f.id,
            factLine: fr,
            factClaim: f.claim,
            reason: 'persona_fact_relation'
          });
          continue;
        }
        conflicts.push({
          axis: pr.axis,
          axisName: pr.axisName,
          hard: pr.hard,
          personaLine: pr.line,
          factId: f.id,
          factLine: fr,
          factClaim: f.claim,
          types
        });
        hit = true;
        break;
      }
      if (hit) break;
    }
    if (hit) continue;
    if (relatedAny) continue;
    // 该轴上一行都对不上 → 覆盖缺口（自述没写，不是写反）
    if (isSelf && strong) {
      gaps.push({
        factId: f.id,
        factClaim: f.claim,
        axis,
        strength: f.strength,
        emotion: f.emotion,
        reason: 'persona_fact_gap'
      });
    }
  }
  return { conflicts, gaps, relations, unclassified };
}
/**
 * 记忆层：共享实体 + 互斥值。
 * 相似度只做候选筛，判定靠 polarityConflicts。
 */
export function factValueConflict(a, b) {
  const at = (a.claim || '') + '\n' + (a.body || '');
  const bt = (b.claim || '') + '\n' + (b.body || '');
  const kw = keywordOverlap(at, bt);
  const shared = kw.sharedAscii.length > 0 || kw.ratio >= 0.3;
  if (!shared) return { conflict: false, types: [] };
  if (isAppendRelation(at, bt)) return { conflict: false, types: [] };
  const types = polarityConflicts(at, bt);
  return { conflict: types.length > 0, types };
}

// 工作台与回放共用候选判据。只有互斥且能指出共享取值的条目才可标记为冲突。
export function conflictEvidence(a, b, issues) {
  const left = String(a.claim || '') + '\n' + String(a.body || '');
  const right = String(b.claim || '') + '\n' + String(b.body || '');
  const { conflict, types } = factValueConflict(a, b);
  if (!conflict) {
    if (polarityConflicts(left, right).length && !sharedValue(left, right).has) issues.conflict_without_entity++;
    return null;
  }
  const shared = sharedValue(left, right);
  if (!shared.has) {
    issues.conflict_missing_shared_value++;
    return null;
  }
  return { left, right, types, shared: shared.labels };
}

/**
 * 共享取值（R9 冲突取值门）：两条文本共享的是哪个实体 / 哪个数 / 哪个路径。
 * 记忆层（markConflicts）与人格层共用这一份 —— 冲突记录必须说清「共享的是什么」。
 * 返回 { entities, numbers, paths, topics, labels, has }：
 *   entities = 共享的实体片段（路径 / 术语）
 *   numbers  = 共享的数字
 *   paths    = 共享的绝对路径
 *   topics   = 共享的中文话题片段（实体之外的兜底）
 *   labels   = 人可读的共享取值清单（写进冲突记录）
 *   has      = 是否拿得出任何共享取值
 */
export function sharedValue(a, b) {
  const at = String(a || '');
  const bt = String(b || '');
  const kw = keywordOverlap(at, bt);
  const na = numbers(at);
  const nb = numbers(bt);
  const sharedNumbers = na.filter((v) => nb.includes(v));
  const pa = (at.match(/[A-Za-z]:\\[^\s，。；]+/g) || []).map((x) => x.toLowerCase());
  const pb = (bt.match(/[A-Za-z]:\\[^\s，。；]+/g) || []).map((x) => x.toLowerCase());
  const sharedPaths = pa.filter((x) => pb.includes(x));
  const entities = kw.sharedEntities.slice(0, 6);
  const topics = kw.sharedZh >= 1 ? ['共享中文片段 ×' + kw.sharedZh] : [];
  const labels = [];
  if (entities.length) labels.push('实体：' + entities.join('、'));
  if (sharedNumbers.length) labels.push('数：' + sharedNumbers.join('、'));
  if (sharedPaths.length) labels.push('路径：' + sharedPaths.join('、'));
  if (!labels.length && topics.length) labels.push('话题：' + topics.join('、'));
  return {
    entities,
    numbers: sharedNumbers,
    paths: sharedPaths,
    topics,
    labels,
    has: !!(entities.length || sharedNumbers.length || sharedPaths.length || topics.length)
  };
}

/**
 * G14 固化拦截（V-CFL-12）：固化事实与自述某根轴的承诺互斥时，不许焊核成 fixed。
 * lines  = 该轴的内容行（一般取轴 2 规范承诺）
 * text   = 固化事实的 claim + body
 * 返回 [{ line, types }]；types 为互斥类型（quantity/negation/action/scope/order）。
 */
export function mutexAgainstAxis(lines, text) {
  const out = [];
  const fact = String(text || '');
  if (!fact.trim()) return out;
  for (const raw of lines || []) {
    const line = String(raw || '').trim();
    if (!line) continue;
    const kw = keywordOverlap(line, fact);
    const related = kw.sharedAscii.length > 0 || kw.ratio >= 0.25;
    if (!related) continue;
    if (isAppendRelation(line, fact)) continue;
    const types = polarityConflicts(line, fact);
    if (!types.length) continue;
    out.push({ line, types });
  }
  return out;
}
/**
 * 主张等价（Q4 去重判据的语义侧）：
 * 两条 claim 说的是同一件事 —— 字面完全相同、或 3-gram 高度重合、或共享实体且重合不低。
 * 极性相反的两条不算等价（那是冲突，不是重复）。
 */
export function claimEquivalent(a, b) {
  const strip = (s) => normLine(s).replace(/[。.!！;；,，、]+$/, '');
  const x = strip(a);
  const y = strip(b);
  if (!x || !y) return false;
  if (x === y) return true;
  // 极性相反 → 是冲突不是重复
  if (polarityConflicts(x, y).length) return false;
  const g = gramOverlap(x, y, 3);
  if (g >= 0.6) return true;
  if (g >= 0.3) {
    const kw = keywordOverlap(x, y);
    if (kw.sharedEntities.length) return true;
    if (kw.sharedAscii.length) return true;
  }
  return false;
}

export default {
  MUTEX_MARKERS,
  claimEquivalent,
  personaConflict,
  personaFactConflict,
  factValueConflict,
  sharedValue,
  polarityConflicts,
  pairRows,
  isAppendRelation,
  keywordOverlap,
  judgePair
};
