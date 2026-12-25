/**
 * 配置解析：把 cordis 配置、环境变量、工作区默认值合成一份运行配置。
 * 优先级：显式 config > 环境变量（HUI_*）> 工作区默认（<cwd>/.hui/...）。
 * dbPath 由项目决定：默认 `.hui/hui.db`，相对路径从工作区（cwd）开始解析，
 * 绝不写死绝对路径；要换位置用 HUI_DB_PATH 或配置里的 dbPath。 */

import { join, isAbsolute, dirname } from 'node:path';
import { existsSync } from 'node:fs';

/**
 * 阈值真值表（R14 · V7）：代码里出现任何 minCos 字面量都算 bug。
 * 唯一来源就是本表 —— 旧键（recall.minCos / inject.minCosFloor / inject.minCosPure /
 * inject.docMinCos / recall.ppr.seedMin / recall.ppr.autoLinkMinCos / search.looseMinCos）
 * 保留一个版本周期，由 resolveConfig 映射进 thresholds，代码里不再直接读旧键。
 */
export const THRESHOLD_DEFAULTS = {
  recallMinCos: 0.5,
  injectFloor: 0.42,
  injectPure: 0.52,
  conflictMinCos: 0.75,
  conflictHardMinCos: 0.85,
  docMinCos: 0.7,
  docLoose: 0.34,
  autoLinkMinCos: 0.8,
  pprSeedMin: 0.45,
  // ── 回放模块 B/C 批新增（阈值单一来源：代码里不留字面量）──
  obsHardCap: 20000,        // 未消费观测硬上限（Q7）
  linkSeedW: 0.2,           // 共现边种子权重基值（Q2）
  pruneMinW: 0.08,          // 边剪枝阈值（Q3）
  linkPruneAfterHours: 168, // 边保鲜期 7 天（Q3 / R8）
  strengthFloor: 0.05,      // strength 触底线
  interferenceSim: 0.5,     // 干扰项相似度基值（R9）
  interferenceBias: 1,      // 干扰项偏置基值（R9）
  conflictTopK: 50,         // 冲突候选近邻数（N3）
  dedupCos: 0.85,           // 去重向量判据（Q4）
  linkLambda: 0.00002,      // 边衰减 lambda（原 cfg.replay.linkLambda 的新家）
  linkSeedBonusStep: 0.05,  // 共现次数每多一次加的权重（Q2）
  linkSeedBonusMax: 0.3,    // 共现加成上限（Q2）
  linkSeedWMax: 0.5,         // 种子权重上限（Q2）
  // ── 反思模块新增（阈值单一来源：代码里不留字面量）──
  tombstoneSilentDays: 30,    // 立碑兜底静默天数（Q8 / O4）
  longClaimChars: 40,         // 长主张字数上限（O4 / O17）
  reflectCandidateTopK: 50,   // 反思候选近邻数（O7 / F16）
  reflectProposalTtlDays: 30  // 提案行保留天数（O6 / 提案清理）
};

/** conflicts 表写入的二次护栏（旧语义，保留以便回滚）；真正的写入门是 thresholds.conflictHardMinCos */
export const CONFLICT_STORE_FLOOR = 0.62;

/** 近似重复合并的相似度下限（旧 decay.DEDUP_THRESHOLD 的搬家） */
export const DEDUP_SIMILARITY_FLOOR = 0.62;

// O8：手动搜资料的门槛不再单独一个常量 —— 统一走 thresholds.docLoose（阈值单一来源）。

/** 第 4 闸兜底双绑（R3 · O2）：cos 与 strength 必须同时达标 */
export const FALLBACK_MIN_COS = 0.35;
export const FALLBACK_MIN_STRENGTH = 0.9;

export const DEFAULTS = {
  dbPath: '.hui/hui.db',
  soulBudgetBytes: 3072,
  soulThemeCards: 10,
  soulThemeCardBytes: 2048,
  // 铁律5：回放/反思默认 dry-run，apply=true 才落库
  dryRun: true,
  embedding: {
    provider: 'ollama',
    endpoint: 'http://localhost:11434',
    apiKey: '',
    model: 'bge-m3',
    dim: 1024,
    batchSize: 16,
    timeoutMs: 60000,
    taskPrefixQuery: '',
    taskPrefixDocument: ''
  },
  replay: {
    enabled: true,
    idleMinutes: 30,
    maxPerDay: 6,
    catchUpHours: 12,
    instantStrengthen: false,
    linkLambda: 0.00002,
    // ── 回放模块新开关（全部默认 true；关掉即回滚）──
    archiveInsteadOfDelete: true, // A 批：归档代替物理删除
    batchLedger: true,            // B 批：批次号 / space_id / kind 账本
    conflictInEngine: true,       // C 批：冲突写入口唯一（收进引擎）
    idlePreviewInDryRun: true,    // C 批：试算也跑引擎
    quotaSplit: true              // D 批：手动 / 自动配额拆分
  },
  // 缓慢遗忘：λ=0.00016/h → 半衰期 ln2/λ 约 4332h，约 180 天（6 个月）
  decay: { lambdaBase: 0.00016, interferenceCap: 0.6 },
  recall: {
      minCos: 0.5,
    // O11：普通语义路是否排除固化条目（默认关；身份问法走 identity 通道）
    excludeFixed: false,
    ppr: {
        seedMin: 0.45, enabled: true, damping: 0.85, iters: 20, topSeeds: 5, minScore: 0.08, maxExpand: 8, autoLink: true, autoLinkMinCos: 0.8, autoLinkMaxLinks: 40 }, topK: 24, hops: 1, minW: 0.3, injectMax: 7, hitTopK: 6 },
  capture: {
    enabled: true,
    // O14：onTurnEnd = 回合结束立即落暂存。默认值与开发文档 §6.1 一致（false = 只靠定时器封存）；
    // 想让每回合都落库就把它设成 true（读取点在 lib/capture.js 的 turn/end 分支）。
    onTurnEnd: false,
    catchUpOnStart: true,
    // deprecated（O14）：现无批量抽取需求，保留键只为兼容旧配置，代码里不再读它。
    extractBatch: 3,
    maxTextChars: 6000,
    toolOutput: 'full',
    // O12：补向量时机。all = 落库即补；on-read = 有人真来读时才补；none = 不补（回到旧行为）
    embedPolicy: 'on-read',
    // deprecated（O14）：capture_blobs 表本身无写入点，blob 去重这条路没开。
    blobDedupe: true
  , sealTimer: true, idleOnly: true, idleMs: 600000, intervalMs: 600000 },
  // 资料层开关（资料模块开发文档 §6.1；全部有默认值，关掉即回滚）
  doc: {
    searchMode: 'rrf',
    includeArchivedInSearch: true,
    allowPurge: false
  },
  open: { maxRefs: 5, maxChars: 4000, perMax: 1500 },
  // 冲突判据共用（B3 · O22）：true = 走 lib/conflict.js 的共享实体 + 互斥值判据
  conflicts: { sharedCriteria: true },
  // 阈值单一来源（B7 · O13 / R14）：所有 minCos 阈值只有这一个来源
  thresholds: { ...THRESHOLD_DEFAULTS },
  // 近似重复簇阈值（dream 用；与 thresholds.dedupCos 同值，兼容旧键 dedup.threshold）
  dedup: { threshold: 0.85 },
  // 词面第二路（B4 · O9/O10/O23）
  lexical: {
    enabled: true,
    maxTerms: 24,
    minTermLength: 2,
    channelWeight: 1.3
  },
  // 固定身份通道（B5 · O11/O27）
  identity: {
    enabled: true,
    maxFacts: 5
  },
  temporal: { enabled: true },
  inject: {
    enabled: true,
    firstTurnSoul: true,
    hitRecall: true,
    candidates: 6,
    // 词面命中够多时才敢用低门槛；纯语义（几乎没词面）要高门槛，否则闲聊也命中。
    minCosFloor: 0.42,
    minCosPure: 0.52,
      arrival: true,
      arrivalBytes: 3000,
      topicTurns: 3,
      topicMaxChars: 300,
      topicPrevChars: 120,
      assistantTailChars: 60,
      primeMax: 3,
      primeBand: [0.42, 0.52],
      blockMaxBytes: 2560,
    // 资料池独立额度（B6 · O12/O25/O26）：≤2 段、每段 ≤320 字、总量 ≤1200B；0 = 关掉资料块
    docBlockBytes: 1200,
    docMinCos: 0.7,
      docGap: 0.04,
    // O16/O21：注入资料块带来源标识 / 来源归档标记（关掉即回到旧标签形状）
    docSourceTag: true,
    docArchiveTag: true,
    loops: true,
    loopsMax: 5,
    claimCooldownTurns: 3,
    // 冷却上限（R16 · O16，B11 接线用）：超过这个轮数后同一条主张必须重新允许出现
    claimCooldownMaxTurns: 12,
    // 词面池配额（Q3 = B）：上限 5，实际条数按会话词密度动态
    lexicalCap: 3,
    snippetChars: 60,
    strongCap: 2,
    // 第 4 闸兜底双绑（R3 · O2）：cos ≥ fallbackMinCos 且 strength ≥ fallbackMinStrength
    fallbackMinCos: 0.35,
    fallbackMinStrength: 0.9,
    candidates: 4,
    hitMaxBytes: 900,
    firstTurnTtlMinutes: 5,
    missHint: true
  },
  // 人格模块（轴表 / 核心门 / 冲突并列 / 版本保留位）
  persona: {
    coreBytes: 1536,
    axesEnabled: true,
    conflictEnabled: true,
    factMutexOnSolidify: true,
    reviewEchoMin: 1,
    reviewEchoBacklog: 20,
    reviewEchoHardCap: 0,
    versionsKeepVisible: 1,
    versionsKeepArchived: 1
  },
  // 反思模块（提案层 / 执行器；Q1=B：合并与立碑必须人批）
  reflect: {
    enabled: true,
    autoEnabled: false,
    autoApproveKinds: ['rephrase']
  }
};

/** 只有 nomic-embed-text v2 系列需要任务前缀；bge-m3 / mxbai 不需要 */
export function prefixesFor(model) {
  const m = String(model || '').toLowerCase();
  if (m.includes('nomic')) {
    return { query: 'search_query: ', document: 'search_document: ' };
  }
  return { query: '', document: '' };
}

function isPlain(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function deepMerge(base, patch) {
  if (!isPlain(patch)) return base;
  const out = Array.isArray(base) ? base.slice() : { ...base };
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined || v === null) continue;
    if (isPlain(v) && isPlain(out[k])) out[k] = deepMerge(out[k], v);
    else out[k] = v;
  }
  return out;
}

function abs(p, cwd) {
  if (!p) return p;
  return isAbsolute(p) ? p : join(cwd || process.cwd(), p);
}

/**
 * @param {object} raw 宿主传进来的 config（可能为 undefined）
 * @param {string} cwd 工作区目录
 * @returns {object} 冻结后的运行配置
 */
export function resolveConfig(raw, cwd) {
  const base = join(cwd || process.cwd());
  const env = {};
  if (process.env.HUI_DB_PATH) env.dbPath = process.env.HUI_DB_PATH;

  const cfg = deepMerge(deepMerge(DEFAULTS, env), raw);

  cfg.cwd = base;
  // db path is project-decided: relative path is resolved from cwd, and we walk
  // up to 6 levels to reuse an existing <dir>/.hui/hui.db before creating one.
  if (!isAbsolute(String(cfg.dbPath))) {
    const relDb = String(cfg.dbPath);
    let found = null;
    let dir = base;
    for (let k = 0; k < 6; k += 1) {
      const candidate = join(dir, relDb);
      if (existsSync(candidate)) {
        found = candidate;
        break;
      }
      const parent = dirname(dir);
      if (!parent || parent === dir) break;
      dir = parent;
    }
    cfg.dbPath = found || join(base, relDb);
  } else {
    cfg.dbPath = abs(cfg.dbPath, base);
  }
  cfg.dbDir = dirname(cfg.dbPath);
  // legacy: v5 kept soul in .hui/soul.md, used only for a one-time migration

  const soulRaw = raw?.soulPath ?? process.env.HUI_SOUL_PATH ?? join(cfg.dbDir, 'soul.md');
  cfg.soulPath = abs(soulRaw, base);
  cfg.soulBudgetBytes = Number(cfg.soulBudgetBytes) || 3072;
  cfg.soulThemeCards = Number(cfg.soulThemeCards) || 10;
  cfg.soulThemeCardBytes = Number(cfg.soulThemeCardBytes) || 2048;
  cfg.dryRun = cfg.dryRun !== false; // 默认 true：回放/反思默认只试算（铁律5）

  // nested sections: keep them objects even when a caller passes partial config
  for (const k of ['embedding', 'recall', 'inject', 'decay', 'dedup', 'replay', 'spaces', 'thresholds', 'lexical', 'identity', 'conflicts', 'capture', 'doc', 'reflect']) {
    cfg[k] = cfg[k] && typeof cfg[k] === 'object' ? cfg[k] : {};
  }

  const num = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);
  cfg.embedding.dim = num(cfg.embedding.dim, 1024);
  cfg.embedding.timeoutMs = num(cfg.embedding.timeoutMs, 60000);
  cfg.embedding.endpoint = String(cfg.embedding.endpoint || 'http://localhost:11434').replace(/\/+$/, '');
  cfg.recall.topK = num(cfg.recall.topK, 24);
  // 旧键（保留一个版本周期；映射见下方 thresholds 归一，代码不再直读）
  cfg.inject.minCos = num(cfg.inject.minCos, 0.52);
  cfg.inject.candMinCos = num(cfg.inject.candMinCos, 0.5);
  cfg.inject.strongCap = num(cfg.inject.strongCap, 3);
  cfg.recall.injectMax = num(cfg.recall.injectMax, 7);
  cfg.recall.hitTopK = num(cfg.recall.hitTopK, 6);
  cfg.inject.candidates = num(cfg.inject.candidates, 6);
  cfg.inject.docBlockBytes = num(cfg.inject.docBlockBytes, 1200);
  cfg.dedup.threshold = num(cfg.dedup.threshold, 0.85);
  cfg.decay.lambdaBase = num(cfg.decay.lambdaBase, 0.00016);
  cfg.decay.interferenceCap = num(cfg.decay.interferenceCap, 0.6);
  cfg.replay.instantStrengthen = cfg.replay.instantStrengthen === true;
  cfg.replay.catchUpHours = num(cfg.replay.catchUpHours, 12);
  cfg.replay.linkLambda = num(cfg.replay.linkLambda, 0.00002);
  // 回放新开关（默认全开；显式 false 才关）
  for (const flag of ['archiveInsteadOfDelete', 'batchLedger', 'conflictInEngine', 'idlePreviewInDryRun', 'quotaSplit']) {
    cfg.replay[flag] = cfg.replay[flag] !== false;
  }
  // 旧键 → 新键映射（Q6 = A · 保留一个版本周期）：raw 里显式给了旧键就照用；
  // raw 里同时给了新键则新键优先 —— 旧键不再有资格覆盖新键（threshold_legacy_override）。
  const rawCfg = raw && typeof raw === 'object' ? raw : {};
  const rawTh = rawCfg.thresholds && typeof rawCfg.thresholds === 'object' ? rawCfg.thresholds : {};
  const legacyThresholds = [
    ['linkLambda', rawCfg.replay && rawCfg.replay.linkLambda],
    ['recallMinCos', rawCfg.recall && rawCfg.recall.minCos],
    ['injectFloor', rawCfg.inject && rawCfg.inject.minCosFloor],
    ['injectPure', rawCfg.inject && rawCfg.inject.minCosPure],
    ['docMinCos', rawCfg.inject && rawCfg.inject.docMinCos],
    ['autoLinkMinCos', rawCfg.recall && rawCfg.recall.ppr && rawCfg.recall.ppr.autoLinkMinCos],
    ['pprSeedMin', rawCfg.recall && rawCfg.recall.ppr && rawCfg.recall.ppr.seedMin],
    ['docLoose', rawCfg.search && rawCfg.search.looseMinCos]
  ];
  // 先克隆一份再改：cfg.thresholds 默认就是 DEFAULTS.thresholds 的引用，
  // 直接改会把旧键映射的值写回 DEFAULTS，污染后面的实例。
  cfg.thresholds = { ...THRESHOLD_DEFAULTS, ...(cfg.thresholds || {}) };
  const legacyApplied = [];
  const legacyConflicts = [];
  for (const [k, v] of legacyThresholds) {
    if (!Number.isFinite(Number(v))) continue;
    // 新键与旧键同时给 → 旧键无权覆盖新键（threshold_legacy_override：记下来，自检要报）
    if (Number.isFinite(Number(rawTh[k]))) {
      legacyConflicts.push(k);
      continue;
    }
    cfg.thresholds[k] = Number(v);
    legacyApplied.push(k);
  }
  for (const k of Object.keys(THRESHOLD_DEFAULTS)) {
    cfg.thresholds[k] = num(cfg.thresholds[k], THRESHOLD_DEFAULTS[k]);
  }
  cfg.thresholds.__legacyApplied = legacyApplied;
  cfg.thresholds.__legacyConflicts = legacyConflicts;
  cfg.conflicts.sharedCriteria = cfg.conflicts.sharedCriteria !== false;
  cfg.reflect.enabled = cfg.reflect.enabled !== false;
  cfg.reflect.autoEnabled = cfg.reflect.autoEnabled === true;
  cfg.reflect.autoApproveKinds = Array.isArray(cfg.reflect.autoApproveKinds)
    ? cfg.reflect.autoApproveKinds.map(String)
    : ['rephrase'];
  cfg.inject.claimCooldownMaxTurns = num(cfg.inject.claimCooldownMaxTurns, 12);
  cfg.inject.fallbackMinCos = num(cfg.inject.fallbackMinCos, FALLBACK_MIN_COS);
  cfg.inject.fallbackMinStrength = num(cfg.inject.fallbackMinStrength, FALLBACK_MIN_STRENGTH);
  cfg.inject.lexicalCap = num(cfg.inject.lexicalCap, 3);
  // 资料层开关归一（§6.1）：全部有默认值，关掉即回滚
  cfg.doc.searchMode = String(cfg.doc.searchMode || 'rrf');
  cfg.doc.includeArchivedInSearch = cfg.doc.includeArchivedInSearch !== false;
  cfg.doc.allowPurge = cfg.doc.allowPurge === true;
  cfg.inject.docSourceTag = cfg.inject.docSourceTag !== false;
  cfg.inject.docArchiveTag = cfg.inject.docArchiveTag !== false;
  // O12：embedPolicy 非法值回落 on-read，并记一条 warning
  const warnList = Array.isArray(cfg.__warnings) ? cfg.__warnings : [];
  const pol = String(cfg.capture.embedPolicy || 'on-read');
  if (['all', 'on-read', 'none'].indexOf(pol) >= 0) {
    cfg.capture.embedPolicy = pol;
  } else {
    warnList.push('capture.embedPolicy=' + pol + ' 非法，已回落 on-read');
    cfg.capture.embedPolicy = 'on-read';
  }
  cfg.__warnings = warnList;
  cfg.lexical.enabled = cfg.lexical.enabled !== false;
  cfg.lexical.maxTerms = num(cfg.lexical.maxTerms, 24);
  cfg.lexical.minTermLength = num(cfg.lexical.minTermLength, 2);
  cfg.lexical.channelWeight = num(cfg.lexical.channelWeight, 1.3);
  cfg.identity.enabled = cfg.identity.enabled !== false;
  cfg.identity.maxFacts = num(cfg.identity.maxFacts, 5);

  const pref = prefixesFor(cfg.embedding.model);
  cfg.embedding.taskPrefixQuery = String(cfg.embedding.taskPrefixQuery ?? pref.query);
  cfg.embedding.taskPrefixDocument = String(cfg.embedding.taskPrefixDocument ?? pref.document);

  return cfg;
}

export default { DEFAULTS, resolveConfig, prefixesFor };
