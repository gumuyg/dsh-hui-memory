/**
 * 会话词面第二路（B4 · O9 + O10 + O23）。
 *
 * 干什么：从当前会话（用户这句话 + 话题包里的前几轮）里抽出「硬词」——
 * 路径、短号、代码标识符、版本号、数字量、专名 —— 逐个回库匹配。
 *
 * 为什么要有这一路：向量路是「意思像」，词面路是「字面命中」。
 * 用户说「dsh-hui-memory 那个目录」时，意思像的很多，字面命中的只有一条。
 *
 * 铁律：
 *   - 不建表、不加列、不存第二份正文；词面只是回库匹配的一种方式。
 *   - 轴名（叙事身份 / 规范承诺 / …）不进词面：那是人格索引，不是会话里出现的词。
 *   - 轴摘要不剔：自述正文是内容，不是标签。
 */

import { AXIS_DEFS } from './persona.js';

/* ── 身份类 query 判定（B5 接线用；判定器先住在这里） ───────────── */
export const IDENTITY_PATTERNS = [
  /我(是|叫|的名字|的名字是什么)/,
  /你(还)?(记得|记得我|知道)我/,
  /我是谁/,
  /我的(名字|身份|设定|偏好|习惯)/,
  /我(喜欢|讨厌|不吃|常用|偏好)/,
  /我(住|在)哪/,
  /我的(项目|工作|团队|目标)/
];
export const IDENTITY_KEYWORDS = ['我是谁', '我的名字', '记得我', '我的偏好', '我的习惯', '我的身份'];

export function isIdentityQuery(q) {
  const t = String(q || '');
  return IDENTITY_PATTERNS.some((re) => re.test(t)) || IDENTITY_KEYWORDS.some((k) => t.includes(k));
}

/* ── 六类词的权重（开发文档 §3.3） ───────────────────────────── */
export const W_PATH = 1.0;
export const W_SHORT = 1.0;
export const W_ID = 0.9;
export const W_VER = 0.8;
export const W_NUM = 0.6;
export const W_NAME = 0.7;

/* 采集优先级：同一段文字上多个类别都命中时，先到先得（path > short > ver > id > num > name） */
const PRIORITY = { path: 0, short: 1, ver: 2, id: 3, num: 4, name: 5 };

/* 停用词：不算「专名」的常见词 */
const STOPWORDS = new Set([
  '你好', '您好', '谢谢', '多谢', '不客气', '请问', '麻烦', '抱歉', '不好意思',
  '什么', '怎么', '怎样', '为什么', '如何', '哪里', '哪个', '哪些', '多少', '几个',
  '这个', '那个', '这些', '那些', '一个', '一些', '一点', '有点', '没有', '不是',
  '我们', '你们', '他们', '她们', '它们', '自己', '大家', '别人',
  '可以', '需要', '应该', '必须', '可能', '也许', '大概', '差不多',
  '现在', '刚才', '马上', '立刻', '以后', '之前', '以前', '今天', '明天', '昨天',
  '开始', '结束', '继续', '完成', '做', '用', '去', '来', '说', '看', '想', '知道', '记得',
  '觉得', '感觉', '认为', '以为', '其实', '当然', '所以', '因为', '如果', '虽然', '但是', '不过',
  '而且', '或者', '以及', '并且', '还有', '另外', '此外', '关于', '对于', '至于', '例如', '比如',
  '问题', '事情', '东西', '情况', '内容', '部分', '地方', '时间', '方式', '方法', '意思', '样子',
  '帮我', '给我', '咱们'
]);

const STOPWORDS_EN = new Set([
  'the', 'a', 'an', 'and', 'or', 'of', 'to', 'in', 'is', 'are', 'was', 'were', 'for', 'on', 'with',
  'as', 'at', 'by', 'from', 'that', 'this', 'it', 'be', 'been', 'not', 'but', 'you', 'your', 'we', 'our',
  'they', 'their', 'he', 'she', 'his', 'her', 'can', 'will', 'would', 'should', 'could', 'have', 'has'
]);

/** 轴名清单：动态取自 lib/persona.js，不在这里存第二份 */
export function axisNames() {
  return Object.values(AXIS_DEFS || {}).map((a) => String(a.name || '')).filter(Boolean);
}

/* ── 抽取器 ─────────────────────────────────────────────────── */

const RE_PATH = /(?:[A-Za-z]:[\\/]|\\\\|\/)[^\s，。；、"'（）()【】<>|]*/g;
const RE_SHORT = /\b[A-HJ-KM-NP-TV-Z0-9]{6}\b/g;   // 永久号：6 位，去易混字符（I/L/O/U/0/1 不在其中）
const RE_VER = /\bv\d+(?:\.\d+)*\b/gi;
const RE_ID = /\b[A-Za-z_][A-Za-z0-9_]*(?:[._-][A-Za-z0-9_]+)+\b/g;   // lib/engine.js、dsh-hui-memory
const RE_CAMEL = /\b[a-z][a-z0-9]*[A-Z][A-Za-z0-9]*\b/g;           // scoreUnit、buildInjection
const RE_NUM_UNIT = /\d+(?:\.\d+)?\s*(?:条|个|次|天|周|月|年|小时|分钟|秒|人|项|页|行|字|张|份|轮|%|％|万|亿|[kKMB])(?!\s*[\u4e00-\u9fa5])/g;
const RE_NUM_DEC = /\b\d+\.\d+\b/g;
const RE_NUM_PLAIN = /\b\d{2,}\b/g;
const RE_CJK_RUN = /[\u4e00-\u9fa5]+/g;

const CATS = [
  { kind: 'path', re: RE_PATH, weight: W_PATH },
  { kind: 'short', re: RE_SHORT, weight: W_SHORT },
  { kind: 'ver', re: RE_VER, weight: W_VER },
  { kind: 'id', re: RE_ID, weight: W_ID },
  { kind: 'id', re: RE_CAMEL, weight: W_ID },
  { kind: 'num', re: RE_NUM_UNIT, weight: W_NUM },
  { kind: 'num', re: RE_NUM_DEC, weight: W_NUM },
  { kind: 'num', re: RE_NUM_PLAIN, weight: W_NUM }
];

function isAxisName(term) {
  return axisNames().some((n) => n && (n === term || term.includes(n)));
}

/* 中文功能字/虚词：含这些字的串不是专名（「帮我看看」「的事」「条记忆」都该被剔掉） */
const FUNCTION_CHARS = new Set([
  '的','了','着','过','吗','呢','吧','啊','呀','哦','嗯','个','些','这','那','我','你','他','她','它','们','是','不','没','有','在','就','都','还','再','又','很','太','最','更','把','被','和','跟','给','让','对','从','向','与','及','或','而','但','却','因','如','若','以','为','之','其','此','该','所','会','能','要','想','能','帮','请','做','说','看','去','来','跑','用','条','次','个','天','年','里','中','上','下','前','后','时','候','们','着','呗','嘛','喔','噢','哈','呵','嘿','喂','嗯','嗯'
]);

function hasFunctionChar(term) {
  for (const ch of String(term || '')) if (FUNCTION_CHARS.has(ch)) return true;
  return false;
}

function isStop(term) {
  if (!term) return true;
  if (STOPWORDS.has(term)) return true;
  if (STOPWORDS_EN.has(term.toLowerCase())) return true;
  if (/^\d$/.test(term)) return true;            // 纯 1 位数字
  if (/^\d+$/.test(term)) return false;           // 多位数字是数量，保留
  return false;
}

/**
 * 从一段会话文本里抽词。
 * @returns {Array<{term:string,kind:string,weight:number}>}
 */
export function extractTerms(text, opts = {}) {
  const maxTerms = Number(opts.maxTerms ?? 24);
  const minLen = Number(opts.minTermLength ?? 2);
  const t = String(text || '');
  if (!t.trim()) return [];

  const cands = [];
  const add = (start, end, term, kind, weight, catKind = kind) => {
    const v = String(term || '').trim();
    if (!v) return;
    if (v.length < minLen) return;
    if (isAxisName(v)) return;      // O23：轴名不进词面
    if (catKind === 'name' && hasFunctionChar(v)) return;   // 虚词串不是专名
    if (isStop(v)) return;
    cands.push({ start, end, term: v, kind, weight });
  };

  for (const cat of CATS) {
    cat.re.lastIndex = 0;
    let m;
    while ((m = cat.re.exec(t)) !== null) {
      if (m[0].length === 0) { cat.re.lastIndex += 1; continue; }
      add(m.index, m.index + m[0].length, m[0], cat.kind, cat.weight);
    }
  }

  // 专名：中文连续段 2–4 字（被非中文字符隔开的独立词组才算专名，
  // 长句里的普通词组不算 —— 否则「帮我看看插件目录」会整段进池）
  RE_CJK_RUN.lastIndex = 0;
  let cm;
  while ((cm = RE_CJK_RUN.exec(t)) !== null) {
    const run = cm[0];
    if (run.length < 2 || run.length > 4) continue;
    if (hasFunctionChar(run)) continue;
    add(cm.index, cm.index + run.length, run, 'name', W_NAME);
  }

  // 重叠消解：按优先级（path > short > ver > id > num > name）+ 长者优先
  cands.sort((a, b) => {
    const pa = PRIORITY[a.kind] ?? 9;
    const pb = PRIORITY[b.kind] ?? 9;
    if (pa !== pb) return pa - pb;
    return b.term.length - a.term.length;
  });
  const taken = [];
  const out = [];
  for (const c of cands) {
    const overlap = taken.some((x) => c.start < x.end && x.start < c.end);
    if (overlap) continue;
    taken.push(c);
    out.push(c);
  }

  // 同词去重：留权重高的
  const byTerm = new Map();
  for (const c of out) {
    const prev = byTerm.get(c.term);
    if (!prev || c.weight > prev.weight) byTerm.set(c.term, c);
  }
  const list = [...byTerm.values()].sort((a, b) => {
    if (b.weight !== a.weight) return b.weight - a.weight;
    return b.term.length - a.term.length;
  });
  return list.slice(0, maxTerms).map((c) => ({ term: c.term, kind: c.kind, weight: c.weight }));
}

/**
 * 词面回库匹配：逐词找「claim 或 body 里真的出现这个词」的条目。
 * FTS5 对路径和中文专名召回率低，所以 FTS 结果再补一次 LIKE，并逐条复核字面是否出现。
 * @returns {Array<{unit:object, term:string, kind:string, weight:number, evidence:string}>}
 */
export function matchUnits(store, terms, opts = {}) {
  const limit = Number(opts.limit ?? 24);
  const perTerm = Number(opts.perTerm ?? 8);
  const out = [];
  const seen = new Set();
  const list = Array.isArray(terms) ? terms : [];
  for (const t of list) {
    const term = String(t.term || '').trim();
    if (!term) continue;
    const lower = term.toLowerCase();
    const rows = [];
    // 取数池放宽：ftsSearch / listUnits 的 limit 会按强度排序截断，
    // 字面确实出现但强度低的条目会被切掉（V-B4-1/V-B4-5 的根因）。
    // 取宽一点，再靠下面的「字面确实出现」复核 + n >= perTerm 控制输出条数。
    const fetchPool = Math.max(perTerm * 6, 24);
    try {
      if (typeof store.ftsSearch === 'function') rows.push(...(store.ftsSearch(term, fetchPool) || []));
    } catch {}
    try {
      if (typeof store.listUnits === 'function') rows.push(...(store.listUnits({ q: term, limit: fetchPool }) || []));
    } catch {}
    let n = 0;
    for (const u of rows) {
      if (!u || !u.id) continue;
      const claim = String(u.claim || '');
      const body = String(u.body || '');
      const at = claim.toLowerCase().indexOf(lower);
      const inBody = at >= 0 ? at : body.toLowerCase().indexOf(lower);
      if (inBody < 0) continue;                    // 字面没出现 → 不算命中
      if (seen.has(u.id)) continue;
      seen.add(u.id);
      const src = at >= 0 ? claim : body;
      const pos = Math.max(0, inBody);
      const evidence = src.slice(pos, pos + 24);
      out.push({ unit: u, term, kind: t.kind, weight: Number(t.weight) || 0, evidence });
      n += 1;
      if (n >= perTerm) break;
      if (out.length >= limit) break;
    }
    if (out.length >= limit) break;
  }
  return out;
}

/**
 * 词面池配额（Q3 = B）：会话词密度决定实际条数。
 *   density = min(1, distinctTerms / 8)；actual = max(0, min(5, round(cap × density)))
 */
export function lexicalQuota(distinctTerms, cap = 3) {
  const c = Math.max(0, Number(cap) || 0);
  const n = Number(distinctTerms) || 0;
  if (!c || n <= 0) return 0;
  const density = Math.min(1, n / 8);
  // 至少 1 条：会话里只要出现硬词，就得有一条硬词命中（设计文档 §3.3 判据 1）；
  // 密度只决定第一条之后还能带几条。
  return Math.max(1, Math.min(5, Math.round(c * density)));
}

export default {
  IDENTITY_PATTERNS,
  IDENTITY_KEYWORDS,
  isIdentityQuery,
  extractTerms,
  matchUnits,
  lexicalQuota,
  axisNames
};
