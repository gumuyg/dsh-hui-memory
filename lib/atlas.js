// 空间内的派生读模型。浏览器与服务端共用，禁止依赖 DOM、数据库及随机数。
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

const REGION_STOP_BIGRAMS = new Set([
  '的了', '是在', '和一', '和这', '不要', '可以', '我们', '你们', '他们', '这个', '那个',
  '不是', '就是', '一个', '什么', '怎么', '因为', '所以', '但是', '如果', '已经', '还是'
]);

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

export function topBigrams(texts, n = 4) {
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


function classifyClaim(claim) {
  const text = String(claim || '').toLowerCase();
  const hits = [];
  for (const [key, , words] of REGION_RULES) {
    const matched = words.filter(word => text.includes(word));
    if (matched.length) hits.push({ key, matched });
  }
  hits.sort((a, b) => b.matched.length - a.matched.length);
  return {
    regionKey: hits[0]?.key || '',
    tags: hits.map(h => h.key),
    topic: SUB_TOPICS.find(t => t.words.some(w => text.includes(w)))?.label || '',
    basis: hits.length ? '命中「' + hits[0].matched.slice(0, 3).join('、') + '」' : ''
  };
}

/** 仅真实可见端点形成关系，保留边方向和原始类型。双向查找不创建反向事实。 */
export function relationIndex(nodes, edges) {
  const index = new Map(nodes.map(n => [n.id, []]));
  for (const e of edges) {
    if (!index.has(e.src) || !index.has(e.dst) || e.src === e.dst) continue;
    index.get(e.src).push({ id: e.dst, edge: e });
    index.get(e.dst).push({ id: e.src, edge: e });
  }
  return index;
}

export function relationPath(view, start, end) {
  const index = view.index || relationIndex(view.nodes, view.edges);
  if (!index.has(start) || !index.has(end)) return null;
  const prev = new Map([[start, null]]);
  const queue = [start];
  for (let i = 0; i < queue.length && !prev.has(end); i++) {
    for (const { id, edge } of index.get(queue[i])) {
      if (prev.has(id)) continue;
      prev.set(id, { from: queue[i], edge });
      queue.push(id);
    }
  }
  if (!prev.has(end)) return null;
  const ids = [end], edges = [];
  for (let step = prev.get(end); step; step = prev.get(step.from)) {
    ids.push(step.from);
    edges.push(step.edge);
  }
  return { ids: ids.reverse(), edges: edges.reverse() };
}

/** 先固定文本分类，再用一跳邻居补全。不给推断节点继续投票，避免输入顺序影响结果。 */
export function organizeAtlas(rows, links) {
  const byId = new Map();
  // 仅聚合显示层，低频主题可在分区内继续检索。人工锁定不受频次限制。
  const counts = new Map(), pinned = new Set();
  for (const m of rows) {
    const s = m?.semantic;
    if (!s || m.virtual) continue;
    counts.set(s.key, (counts.get(s.key) || 0) + 1);
    if (s.locked) pinned.add(s.key);
  }
  if (counts.size > 18) {
    const common = [...counts].filter(([key, n]) => n >= 3 && !pinned.has(key))
      .sort(([a, n], [b, k]) => k - n || a.localeCompare(b));
    for (const [key] of common.slice(0, 12)) pinned.add(key);
  }
  for (const row of rows) {
    if (!row?.id || row.virtual || byId.has(row.id)) continue;
    const node = { ...row, ...classifyClaim(row.claim) };
    if (row.semantic) {
      const m = row.semantic;
      const nested = counts.size > 18 && !pinned.has(m.key);
      node.regionKey = nested ? node.regionKey || 'other' : m.key;
      node.topic = nested ? m.title : m.sub;
      node.tags = [...new Set([node.regionKey, ...m.tags, ...node.tags])];
      node.basis = nested ? '子主题「' + m.title + '」 · ' + (node.basis || m.reason) : m.reason;
    } else if (row.manual && Object.hasOwn(REGION_COLORS, row.manual)) {
      node.regionKey = row.manual;
      node.tags = [...new Set([row.manual, ...node.tags])];
      node.basis = '人工审核调整';
    }
    byId.set(row.id, node);
  }
  const nodes = [...byId.values()];
  const edges = links.filter(e => byId.has(e.src) && byId.has(e.dst) && Number.isFinite(+e.w));
  const index = relationIndex(nodes, edges);
  const groups = new Map();
  for (const node of nodes) {
    const neighbors = index.get(node.id);
    node.connections = new Set(neighbors.map(n => n.id)).size;
    if (!node.regionKey) {
      const votes = new Map();
      for (const n of neighbors) {
        const key = byId.get(n.id).tags[0];
        if (!key || !(n.edge.w > 0) || n.edge.kind === 'conflict') continue;
        votes.set(key, (votes.get(key) || 0) + Math.round(n.edge.w * 10000));
      }
      const winner = [...votes].sort(([k, a], [l, b]) => b - a || k.localeCompare(l))[0];
      node.regionKey = winner?.[0] || 'other';
      node.basis = winner ? '相邻记忆权重最高的分区为「' + labelOfRegion(node.regionKey) + '」' : '暂无明确主题或相邻线索';
    }
    const key = node.regionKey;
    if (!groups.has(key)) groups.set(key, {
      key, label: (node.semantic?.key === key && node.semantic.title) || byId.get(neighbors.find(n => byId.get(n.id)?.semantic?.key === key)?.id)?.semantic?.title || labelOfRegion(key), hubId: 'hub:' + key,
      color: REGION_COLORS[key] || ['#6fd1ce','#63b8ff','#e5b973','#bc96ff','#e999a0'][parseInt(key.slice(-4),16) % 5],
      ids: [], internal: 0, external: 0, topics: Object.create(null)
    });
    const group = groups.get(key);
    group.ids.push(node.id);
    if (node.topic) group.topics[node.topic] = (group.topics[node.topic] || 0) + 1;
  }
  const cross = new Map();
  for (const edge of edges) {
    const a = byId.get(edge.src).regionKey;
    const b = byId.get(edge.dst).regionKey;
    if (a === b) { groups.get(a).internal++; continue; }
    groups.get(a).external++;
    groups.get(b).external++;
    const [src, dst] = [a, b].sort();
    const pair = src + '/' + dst;
    if (!cross.has(pair)) cross.set(pair, { src, dst, count: 0, kinds: {} });
    const item = cross.get(pair);
    item.count++;
    const kind = edge.kind || 'cooccur';
    Object.defineProperty(item.kinds, kind, {
      value: (Object.hasOwn(item.kinds, kind) ? item.kinds[kind] : 0) + 1, enumerable: true, configurable: true
    });
  }
  const regions = [...groups.values()];
  for (const r of regions) {
    r.ids.sort((a, b) => byId.get(b).connections - byId.get(a).connections || a.localeCompare(b));
    r.size = r.ids.length;
    r.keywords = topBigrams(r.ids.map(id => byId.get(id).claim));
  }
  regions.sort((a, b) => a.key.localeCompare(b.key));
  const bridges = [...cross.values()].sort((a,b) => b.count - a.count || a.src.localeCompare(b.src) || a.dst.localeCompare(b.dst));
  return { nodes, edges, regions, bridges };
}
