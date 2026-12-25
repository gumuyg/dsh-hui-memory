/* ── 分区：主核心 + 副核心（记忆机制 / 工作区 / 生活区 / 情绪 …）──────────
 * 参考三支视频里「仿人脑星图」的做法：不是所有点平铺，而是先分区，
 * 每个区有自己的核心（区心），区心再挂到主核心上。
 * 分区只用本地信息（claim 文本 + 已有连接），不额外请求宿主。
 */

const REGION_RULES = [
  ['memory', '记忆机制', ['记忆', '单元', '连接', '权重', '衰减', '召回', '回放', '焊核', '注入', '主题卡', '双链', '星图', '强度', 'strength', '成熟度', '遗忘', '观察', '助记', '候选', 'cos', '向量', '锚定', '大脑', 'soul', 'moc', '重写', '冲突']],
  ['work', '工作与交付', ['项目', '插件', '部署', '宿主', '服务器', '端口', '路由', '接口', '构建', '安装', '测试', '报错', 'bug', 'profile', '版本', '发布', '交付', '文档', '验收', '脚本', '功能']],
  ['code', '代码与工具', ['代码', '函数', 'sqlite', 'three', 'react', 'node', 'ollama', 'embedding', 'json', 'api', 'git', '命令', '渲染', '布局', 'canvas', 'webgl', '数据库', '表结构']],
  ['lang', '语言与表达', ['措辞', '措词', '语气', '语调', '口吻', '表达', '表述', '中文', '英文', '句子', '语法', '说', '解释', '语速', '用词', '结论', '依据', '讲', '铺陈', '比喻']],
  ['life', '生活区', ['吃', '饭', '睡', '猫', '天气', '家', '衣服', '买', '钱', '医院', '累', '地铁', '房', '咖啡', '外卖', '周末']],
  ['mood', '情绪与关系', ['情绪', '开心', '难过', '压力', '焦虑', '喜欢', '心疼', '温柔', '生气', '害怕', '陪伴', '想你', '害羞']],
  ['plan', '计划与待办', ['计划', '明天', '下次', '待办', '目标', '要做', '安排', '复盘', '排期', '下周', '之后', '准备']],
  ['study', '学习与资料', ['教程', '视频', '报告', '阅读', '学习', '笔记', '文章', '资料', '文档库', '抖音', 'b站']],
  ['person', '人物', ['主人', '妈妈', '爸爸', '朋友', '孩子', '他', '她', '大家']]
];

const REGION_COLORS = {
  memory: '#ff5ec8',   /* 品红：记忆机制 */
  work: '#4dd0ff',     /* 青蓝：工作与交付 */
  code: '#a78bfa',     /* 紫：代码与工具 */
  lang: '#5eead4',     /* 薄荷：语言与表达 */
  life: '#ffd166',     /* 黄：生活 */
  mood: '#ff7b8a',     /* 珊瑚：情绪与关系 */
  plan: '#7ee787',     /* 绿：计划与待办 */
  study: '#c8f58f',    /* 黄绿：学习与资料 */
  person: '#ffb86b',   /* 橙：人物 */
  other: '#8b93a7'     /* 灰蓝：其他 */
};

const REGION_ALWAYS = '记忆机制';

const REGION_STOP_BIGRAMS = new Set([
  '的了', '是在', '和一', '和这', '不要', '可以', '我们', '你们', '他们', '这个', '那个',
  '不是', '就是', '一个', '什么', '怎么', '因为', '所以', '但是', '如果', '已经', '还是'
]);

/** 一句话里出现几个该区的词；命中越多越像。返回 {key, score} */
function scoreRegions(text) {
  const t = String(text || '').toLowerCase();
  let best = { key: '', score: 0, rank: 99 };
  REGION_RULES.forEach(([key, , words], rank) => {
    let hit = 0;
    for (const w of words) if (t.includes(w.toLowerCase())) hit += 1;
    if (hit > 0 && (hit > best.score || (hit === best.score && rank < best.rank))) {
      best = { key, score: hit, rank };
    }
  });
  return best;
}

function labelOfRegion(key) {
  const hit = REGION_RULES.find(([k]) => k === key);
  return hit ? hit[1] : '其他';
}

function bigramsOf(text) {
  const clean = String(text || '')
    .replace(/[^\u4e00-\u9fa5a-zA-Z0-9]+/g, ' ')
    .trim();
  const out = [];
  for (const seg of clean.split(/\s+/)) {
    if (!seg) continue;
    if (/^[a-zA-Z0-9]+$/.test(seg)) {
      if (seg.length >= 3) out.push(seg.toLowerCase());
      continue;
    }
    for (let i = 0; i + 2 <= seg.length; i += 1) out.push(seg.slice(i, i + 2));
  }
  return out;
}

function topBigrams(texts, n = 4) {
  const freq = new Map();
  for (const t of texts) {
    for (const bg of bigramsOf(t)) {
      if (REGION_STOP_BIGRAMS.has(bg)) continue;
      freq.set(bg, (freq.get(bg) || 0) + 1);
    }
  }
  return [...freq.entries()]
    .filter(([, c]) => c >= 2)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, n)
    .map(([bg]) => bg);
}

// 子核心用的语义词典：名字要人能一眼看懂，不要用统计出来的二字词。
const SUB_TOPICS = [
  { label: '权重', words: ['权重', 'strength', '强度', '焊核', 'fixed'] },
  { label: '衰减', words: ['衰减', '遗忘', '半衰', 'lambda', 'λ'] },
  { label: '召回', words: ['召回', '检索', '候选', '向量', '嵌入', 'embedding', 'cos'] },
  { label: '注入', words: ['注入', '常驻', 'soul', '大脑', '摘句', 'claim'] },
  { label: '回放', words: ['回放', '结算', '观测', 'observation', '执据'] },
  { label: '预算', words: ['预算', '字节', 'token', '字数'] },
  { label: '部署', words: ['部署', '安装', '重启', 'profile', '路由', '插件', '宿主'] },
  { label: '界面', words: ['星图', '界面', '渲染', '颜色', '布局', '页签', '图谱', '样式'] },
  { label: '资料', words: ['资料', '文档', '切片', 'intake', '原文'] },
  { label: '生活', words: ['主人', '猫', '吃', '睡', '医院', '情绪', '陪'] }
];

/**
 * 分区主函数。
 * @returns {{list: Array, byId: Map, order: string[]}}
 *   list 项：{ key, label, color, ids:[], keywords:[], size, hubId }
 */
function buildRegions(nodes, edges) {
  const real = (nodes || []).filter((u) => u && !u.virtual);
  const byId = new Map();
  if (!real.length) return { list: [], byId, byKey: new Map() };

  const assign = new Map();
  for (const u of real) {
    const s = scoreRegions(u.claim);
    assign.set(u.id, s.key || '');
  }

  // 文本认不出来的，跟着邻居走（多数派），再不行就归「其他」
  const adj = new Map();
  for (const e of edges || []) {
    if (!adj.has(e.src)) adj.set(e.src, []);
    if (!adj.has(e.dst)) adj.set(e.dst, []);
    adj.get(e.src).push(e.dst);
    adj.get(e.dst).push(e.src);
  }
  for (const u of real) {
    if (assign.get(u.id)) continue;
    const tally = new Map();
    for (const nid of adj.get(u.id) || []) {
      const k = assign.get(nid);
      if (k) tally.set(k, (tally.get(k) || 0) + 1);
    }
    const best = [...tally.entries()].sort((a, b) => b[1] - a[1])[0];
    assign.set(u.id, best ? best[0] : 'other');
  }

  const groupOf = new Map();
  const push = (key, id) => {
    if (!groupOf.has(key)) groupOf.set(key, []);
    groupOf.get(key).push(id);
  };
  for (const u of real) push(assign.get(u.id), u.id);

  // 一个大区吃掉太多：按「语义子题」再切成几块子核心。
  // 优先用固定词典（名字是人能读懂的词），命中不够再退回高频二字词。
  const total = real.length;
  const claimOfReal = new Map(real.map((u) => [u.id, u.claim || '']));
  for (const [key, ids] of [...groupOf.entries()]) {
    if (ids.length < Math.max(8, total * 0.4)) continue;
    if (key.includes('#')) continue;
    const texts = ids.map((id) => claimOfReal.get(id) || '');
    const buckets = new Map();
    const keep = [];
    ids.forEach((id, i) => {
      const t = texts[i];
      const low = t.toLowerCase();
      const hit = SUB_TOPICS.find((s) => s.words.some((w) => low.includes(w)));
      if (!hit) return keep.push(id);
      if (!buckets.has(hit.label)) buckets.set(hit.label, []);
      buckets.get(hit.label).push(id);
    });
    let solid = [...buckets.entries()].filter(([, v]) => v.length >= 3).slice(0, 4);
    if (!solid.length) {
      const bgs = topBigrams(texts, 6).slice(0, 4);
      const fallback = new Map();
      ids.forEach((id, i) => {
        const bg = bgs.find((w) => texts[i].includes(w));
        if (!bg) return;
        if (!fallback.has(bg)) fallback.set(bg, []);
        fallback.get(bg).push(id);
      });
      solid = [...fallback.entries()].filter(([, v]) => v.length >= 3).slice(0, 3);
      if (solid.length) {
        const moved = new Set(solid.flatMap(([, v]) => v));
        const rest = ids.filter((id) => !moved.has(id));
        if (rest.length >= 3) groupOf.set(key, rest);
        else groupOf.delete(key);
        for (const [bg, v] of solid) groupOf.set(`${key}#${bg}`, v);
      }
      continue;
    }
    const moved = new Set(solid.flatMap(([, v]) => v));
    const rest = ids.filter((id) => !moved.has(id));
    if (rest.length >= 3) groupOf.set(key, rest);
    else groupOf.delete(key);
    for (const [label, v] of solid) groupOf.set(`${key}#${label}`, v);
  }

  // 小组并入「其他」
  const big = new Map();
  const minSize = total < 40 ? 2 : 3;
  const trivia = [];
  for (const [key, ids] of groupOf.entries()) {
    if (ids.length < minSize) trivia.push(...ids);
    else big.set(key, ids);
  }
  // 零散点不要一股脑塞「其他」：先按自己的判定聚起来，
  // 聚起来能凑成一个区的就成区，凑不成的才留「其他」。
  if (trivia.length) {
    const small = new Map();
    for (const id of trivia) {
      const key = scoreRegions(claimOfReal.get(id) || '').key || 'other';
      if (!small.has(key)) small.set(key, []);
      small.get(key).push(id);
    }
    for (const [key, ids] of small.entries()) {
      const merged = [...(big.get(key) || []), ...ids];
      if (merged.length >= minSize) big.set(key, merged);
      else big.set('other', [...(big.get('other') || []), ...ids]);
    }
  }

  const claimOf = claimOfReal;
  const list = [];
  for (const [key, ids] of big.entries()) {
    const base = key.split('#')[0];
    const suffix = key.includes('#') ? key.split('#')[1] : '';
    const label = suffix ? `${labelOfRegion(base)} · ${suffix}` : labelOfRegion(base);
    list.push({
      key,
      base,
      label,
      color: REGION_COLORS[base] || REGION_COLORS.other,
      ids,
      size: ids.length,
      keywords: topBigrams(ids.map((id) => claimOf.get(id) || ''), 4),
      hubId: `hub:${key}`
    });
  }
  list.sort((a, b) => b.size - a.size);

  for (const region of list) for (const id of region.ids) byId.set(id, region);
  return { list, byId, byKey: new Map(list.map((r) => [r.key, r])) };
}
