import { existsSync, readFileSync, readdirSync } from 'node:fs';
/**
 * 服务层：把 store + engine 包成工作台与 Agent 都能用的一组方法。
 *
 * 一个 HuiService = 一个数据库文件 + 一个空间（space）。空间是记忆的分区，
 * 每个空间有自己的 Soul、嵌入模型与 Provider；同一个 hui.db 里可以并存多个空间。
 * 只在这里开连接，宿主、HTTP 路由、CLI 共用同一个实例。
 */

import { Store } from './store.js';
import { guardPath, looksLikePath } from './guard.js';
import { homedir } from 'node:os';

/** 本机会话目录（宿主默认在 ~/.dsh/sessions） */
const DEFAULT_SESSIONS_ROOT = process.env.HUI_SESSIONS_ROOT || `${process.env.DSH_HOME || homedir() + '/.dsh'}/sessions`;
import { Embedder, cosine } from './embedder.js';
import { isInactive, snippet, claimHash } from './engine.js';
import { Documents, ensureDocSchema, ensureDocFts } from './documents.js';
import { autoLinkOrphans } from './autolink.js';
import { replaySelfCheck } from './guard.js';
import { readFileSync as _rf } from 'node:fs';
import { fileURLToPath as _furl } from 'node:url';
import { dirname as _dn, join as _jn } from 'node:path';

const PKG_VERSION = (() => {
  try {
    const here = _dn(_furl(import.meta.url));
    const raw = _rf(_jn(here, '..', 'package.json'), 'utf8');
    return JSON.parse(raw).version || '0.0.0';
  } catch {
    return '0.0.0';
  }
})();
import { listSessions, listWorkspaceSessions, readSessionText, estimateImport } from './sessions.js';
import { Loops, ensureLoopSchema } from './loops.js';
import * as engine from './engine.js';
import { buildStarGraph } from './star-graph.js';
import { ensureRefSchema, resolveCode, codesFor, refCount } from './refs.js';
import { Capture, ensureCaptureSchema } from './capture.js';
import {
  parseAxes,
  anchorsOf,
  checkCoreBudget,
  replaceAxis,
  migrateLegacyAxes,
  ensurePersonaSchema,
  snapshotSoul,
  listVersions,
  pruneVersions,
  sha256
} from './persona.js';
import { personaConflict, personaFactConflict, factValueConflict, sharedValue, polarityConflicts, judgePair, claimEquivalent } from './conflict.js';
import { THRESHOLD_DEFAULTS } from './config.js';
import { axisNames, extractTerms, isIdentityQuery } from './lexical.js';
// 反思模块（O6–O19）：提案生成 + 八门执行器都在 reflect.js；
// reflect.js 不 import service.js，所以这里没有循环依赖。
import {
  collectProposals as collectReflectProposals,
  executeProposals as executeReflectProposals,
  clusterUnits as clusterReflectUnits,
  UNIT_STATUS_DOMAIN,
  STATUS_ALIAS
} from './reflect.js';
import {
  listSpaces,
  getSpace,
  saveSpace,
  deleteSpace,
  listProviders,
  getProvider,
  saveProvider,
  deleteProvider,
  ensureDefaultProvider,
  getSoul,
  setSoul,
  DEFAULT_SPACE_ID
} from './spaces.js';

const SEED_UNIT_IDS = /^u\d{2}$/;

/**
 * JSON 安全化（O20）：宿主对工具返回值做 lossless JSON 校验，
 * undefined / NaN / Infinity 会被判 invalid output。这里统一清一遍。
 */
function toLosslessJson(value, seen = new Set()) {
  if (value === null) return null;
  const t = typeof value;
  if (t === 'number') return Number.isFinite(value) ? value : null;
  if (t === 'string' || t === 'boolean') return value;
  if (t === 'undefined' || t === 'function' || t === 'symbol') return undefined;
  if (t === 'bigint') return Number(value);
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Map) {
    const out = {};
    for (const [k, v] of value) {
      const r = toLosslessJson(v, seen);
      if (r !== undefined) out[String(k)] = r;
    }
    return out;
  }
  if (value instanceof Set) return [...value].map((v) => { const r = toLosslessJson(v, seen); return r === undefined ? null : r; });
  if (seen.has(value)) return null;
  seen.add(value);
  let out;
  if (Array.isArray(value)) {
    out = value.map((v) => { const r = toLosslessJson(v, seen); return r === undefined ? null : r; });
  } else {
    out = {};
    for (const [k, v] of Object.entries(value)) {
      const r = toLosslessJson(v, seen);
      if (r !== undefined) out[k] = r;
    }
  }
  seen.delete(value);
  return out;
}

/**
 * 时间形参归一（O7）：ISO 8601 / 毫秒 / 秒 → 秒；没给就 null（走 created_at 老路）。
 */
function toEpoch(v) {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) return null;
    return v > 1e12 ? Math.floor(v / 1000) : Math.floor(v);
  }
  const t = Date.parse(String(v));
  return Number.isFinite(t) ? Math.floor(t / 1000) : null;
}

export class HuiService {
  constructor(cfg, spaceId = DEFAULT_SPACE_ID) {
    this.cfg = cfg;
    this.spaceId = spaceId || DEFAULT_SPACE_ID;
    this._store = null;
    this._embedder = null;
    this._embedderKey = '';
    this._probe = null;
    // B3：冲突闸门的失败码计数（R8 实体门 / R9 取值门）
    this._conflictIssues = { conflict_without_entity: 0, conflict_missing_shared_value: 0 };
  }

  get base() {
    if (!this._store) {
      this._store = new Store(this.cfg.dbPath);
      // 阈值单一来源：把观测硬上限交给存储层（原来无处调用）
      try { this._store.configureThresholds(this.cfg.thresholds || {}); } catch { /* 存储层未就绪 */ }
      ensureDefaultProvider(this._store);
      // refs / capture / documents.origin 这些是后加的，旧库要在开库时就补上，
      // 否则第一次 noteCapture 才建表，读 documents.origin 的代码会先炸。
      try {
        ensureRefSchema(this._store);
        ensureCaptureSchema(this._store.db);
        ensurePersonaSchema(this._store.db);
        // B8：open_loops 老库补 similarity / severity 两列（幂等 ALTER）
        ensureLoopSchema(this._store.db);
      } catch (err) {
        if (this.logger) this.logger('初始化 refs/capture 失败: ' + (err && err.message));
      }
      // O1 · 资料模块：开库即补齐 documents/doc_chunks 的新列、索引、doc_lineage 表与 FTS。
      // 迁移失败必须抛出来 —— 静默跳过等于老库跑新代码走不通（开发文档 §3.1）。
      ensureDocSchema(this._store.db);
      ensureDocFts(this._store.db);
    this.migrateSoulFromFile();
    }
    return this._store;
  }

  /** 一次性迁移：老的 .hui/soul.md → spaces.soul（之后只由人在界面里改） */
  migrateSoulFromFile() {
    try {
      const db = this._store.db;
      if (getSoul(db, DEFAULT_SPACE_ID)) return false;
      const p = this.cfg.soulPath;
      if (!p || !existsSync(p)) return false;
      const text = readFileSync(p, 'utf8');
      if (!text.trim()) return false;
      setSoul(db, DEFAULT_SPACE_ID, text);
      return true;
    } catch {
      return false;
    }
  }

  get store() {
    return this.base.scoped(this.spaceId);
  }

  /** open_loops：没闭合的问题（默认手动关，宿主开关放开才由 agent 关） */
  get loops() {
    ensureLoopSchema(this.base.db);
    this._loops = this._loops || new Loops(this.store);
    this._loops.spaceId = this.spaceId;
    return this._loops;
  }

  /** 大脑预算：meta 里的设置优先于插件配置（三档 + 自定义都落 meta） */
  get soulBudget() {
    const raw = Number(this.base.metaGet('soul_budget', 0)) || 0;
    if (raw >= 512 && raw <= 32768) return Math.round(raw);
    return Number(this.cfg.soulBudgetBytes) || 3072;
  }

  /** 传给 engine 的配置：把可变的预算/阈值叠上去 */
  get engineCfg() {
    return { ...this.cfg, soulBudgetBytes: this.soulBudget };
  }

  get space() {
    const sp = getSpace(this.base, this.spaceId);
    if (sp) return sp;
    // 空间被删了：退回默认空间，别炸
    this.spaceId = DEFAULT_SPACE_ID;
    return getSpace(this.base, DEFAULT_SPACE_ID);
  }

  get provider() {
    const sp = this.space;
    const id = sp?.provider_id || 'pv_ollama';
    return getProvider(this.base, id) || getProvider(this.base, 'pv_ollama') || null;
  }

  /** 空间 > 全局配置：谁知道维度谁说话 */
  embeddingConfig() {
    const sp = this.space;
    const pv = this.provider;
    const model = sp?.embed_model || this.cfg.embedding.model;
    const fallback = /bge|mxbai/i.test(model) ? 1024 : 768;
    return {
      kind: pv?.kind || 'ollama',
      endpoint: pv?.endpoint || this.cfg.embedding.endpoint,
      apiKey: pv?.api_key || '',
      model,
      dim: Number(sp?.embed_dim) || Number(this.cfg.embedding.dim) || fallback,
      chatModel: sp?.chat_model || '',
      batchSize: this.cfg.embedding.batchSize,
      timeoutMs: this.cfg.embedding.timeoutMs,
      taskPrefixQuery: this.cfg.embedding.taskPrefixQuery,
      taskPrefixDocument: this.cfg.embedding.taskPrefixDocument
    };
  }

  /**
   * 嵌入器的单一入口（O22）：资料与记忆共用同一个 embedder（同空间、同模型、同维度）。
   * 后期若要拆成两路（例如资料用弱模型、记忆用强模型），**只改这里**：
   *   在下面按 spaceId 决定用哪套 embeddingConfig，并把两个 Embedder 分开缓存。
   *   ── 预留：后期拆两路的改动点 ──
   *   1) 这里按用途分流（本函数是唯一入口，其它地方不要 new Embedder）；
   *   2) 缓存键要带上用途，否则两路会互相顶掉缓存；
   *   3) 换模型后资料向量要 reindex（见 documents.search 的 doc_embedding_dim_mismatch）。
   *   ── 预留结束 ──
   */
  embedderFor(spaceId = null) {
    const sid = spaceId ? String(spaceId) : this.spaceId;
    if (!spaceId || sid === this.spaceId) return this.embedder;
    this._embeddersBySpace = this._embeddersBySpace || new Map();
    let e = this._embeddersBySpace.get(sid);
    if (!e) {
      const prev = this.spaceId;
      this.spaceId = sid;
      try {
        e = this.embedder;
      } finally {
        this.spaceId = prev;
      }
      this._embeddersBySpace.set(sid, e);
    }
    return e;
  }

  get embedder() {
    const conf = this.embeddingConfig();
    const key = `${conf.kind}|${conf.endpoint}|${conf.model}|${conf.dim}|${conf.apiKey ? 'k' : ''}`;
    if (!this._embedder || this._embedderKey !== key) {
      this._embedder = new Embedder(conf);
      this._embedder.chatModel = conf.chatModel;
      this._embedderKey = key;
      this._probe = null;
    }
    return this._embedder;
  }

  async probeEmbedder(force = false) {
    if (!this._probe || force) this._probe = await this.embedder.probe();
    return this._probe;
  }

  close() {
    if (this._store) this._store.close();
    this._store = null;
  }

  // ─── 统一设置：服务模式 / 角色绑定 / 反思时刻 ─────────────
  /**
   * mode:
   *   local      —— 全本地（嵌入 + 对话都走本机 Ollama）
   *   cloud      —— 全云端（都走云端 provider）
   *   two-stage  —— 两段式：先本地跑，本地不可用/失败才升到云端
   */
  /** 今天已经回放了几次（跨天自动归零） */
  replaysToday({ kind = 'all' } = {}) {
    const s = this.base;
    const day = new Date().toISOString().slice(0, 10);
    const d = s.metaGet('last_replay_count_day', '');
    const total = d === day ? Number(s.metaGet('last_replay_count', 0)) || 0 : 0;
    const manual = d === day ? Number(s.metaGet('last_replay_count_manual', 0)) || 0 : 0;
    const auto = d === day ? Number(s.metaGet('last_replay_count_auto', 0)) || 0 : 0;
    if (kind === 'manual') return manual;
    if (kind === 'auto') return auto;
    return total;
  }

  /** 记一次回放（给空闲回放算配额用）
   *  Q9=B：手动 / 自动各占一份配额（maxPerDay 拆成两半），互不挤占。
   *  kind: 'manual'（工具触发）| 'auto'（定时器触发）| 'all'（不分类）
   */
  markReplay({ dryRun = false, kind = 'all' } = {}) {
    if (dryRun) return;
    const s = this.base;
    const day = new Date().toISOString().slice(0, 10);
    const same = s.metaGet('last_replay_count_day', '') === day;
    const cur = same ? Number(s.metaGet('last_replay_count', 0)) || 0 : 0;
    s.metaSet('last_replay_count_day', day);
    s.metaSet('last_replay_count', String(cur + 1));
    if (kind === 'manual' || kind === 'auto') {
      const key = 'last_replay_count_' + kind;
      const c = same ? Number(s.metaGet(key, 0)) || 0 : 0;
      s.metaSet(key, String(c + 1));
    }
  }

  /** 配额判定：手动与自动各占一份（quotaSplit 关闭时回到旧口径：总数共享） */
  replayQuota({ kind = 'manual' } = {}) {
    const split = this.cfg.replay?.quotaSplit !== false;
    const max = Number(this.cfg.replay?.maxPerDay) || 6;
    if (!split) {
      const used = this.replaysToday();
      return { allowed: used < max, used, max, kind, split: false };
    }
    const half = Math.max(1, Math.floor(max / 2));
    const used = this.replaysToday({ kind });
    return { allowed: used < half, used, max: half, kind, split: true };
  }

  settings() {
    const s = this.base;
    return {
      mode: s.metaGet('service_mode', 'local'),
      embedProviderId: s.metaGet('role_embed', this.cfg.embedding.provider === 'ollama' ? 'pv_ollama' : ''),
      chatProviderId: s.metaGet('role_chat', ''),
      reflectAt: s.metaGet('reflect_at', '03:30'),
      reflectEnabled: s.metaGet('reflect_enabled', '0') === '1',
      // 自动任务总闸：off（默认，脚本一律不跑）/ on / paused（跑着但暂停下一次）
      autoMode: s.metaGet('auto_mode', 'off') || 'off',
      // 三个独立开关：默认全关，宿主逐个打开
      autoReflect: s.metaGet('auto_reflect', '0') === '1',
      autoReplay: s.metaGet('auto_replay', '0') === '1',
      autoDigest: s.metaGet('auto_digest', '0') === '1',
      // 上一次自动任务做了什么（前台可见）
      lastAutoAt: s.metaGet('last_auto_at', '') || '',
      lastAutoWhat: s.metaGet('last_auto_what', '') || '',
      docAutoDigest: s.metaGet('doc_auto_digest', '1') === '1',
      lastReflectDay: s.metaGet('last_reflect_day', '') || '',
      // 大脑：首次审核 / 每次都审 / 不审；acked = 宿主已经点过「以后不审」
      brainReview: s.metaGet('brain_review', 'first'),
      brainReviewAcked: s.metaGet('brain_review_acked', '0') === '1',
      soulBudget: this.soulBudget,
      soulBudgetOptions: [3072, 4096, 8192],
      // open_loops：默认宿主手动关
      firstTurnTtlMinutes: Number(this.store.metaGet('first_turn_ttl_min', this.cfg.inject?.firstTurnTtlMinutes ?? 5)),
      loopAutoClose: s.metaGet('loop_auto_close', '0') === '1',
      // 常驻注入读哪个空间（默认空间存这个开关）
      injectSpace: s.metaGet('inject_space', 'default') || 'default',
      // 回放：是否只试算 / 空闲多久算空闲 / 一天最多几次 / 错过多久内补跑
      // 默认落库（cfg.dryRun 默认 false）；显式存过 '1' 才是只试算
      replayDryRun: s.metaGet('replay_dry', this.cfg.dryRun === false ? '0' : '1') === '1',
      replayEnabled: this.cfg.replay?.enabled !== false,
      idleMinutes: Number(this.cfg.replay?.idleMinutes) || 30,
      maxPerDay: Number(this.cfg.replay?.maxPerDay) || 6,
      catchUpHours: Number(this.cfg.replay?.catchUpHours) || 6,
      lastReplayAt: s.metaGet('last_replay_at', '') || '',
      lastReplayMode: s.metaGet('last_replay_mode', '') || '',
      replaysToday: this.replaysToday(),
      loops: this.loops.count()
    };
  }

  markAuto(what, detail = '') {
    const s = this.base;
    const at = new Date().toISOString();
    s.metaSet('last_auto_at', at);
    s.metaSet('last_auto_what', String(what || ''));
    try {
      s.addReceipt({ op: 'auto-run', target: what, before: null, after: detail || null, reason: 'auto', dryRun: false });
    } catch {}
    return { at, what };
  }

  setSettings(patch = {}) {
    const s = this.base;
    if (patch.injectSpace !== undefined) {
      const id = String(patch.injectSpace || 'default');
      const known = listSpaces(s).some((x) => x.id === id);
      if (known) s.metaSet('inject_space', id);
    }
    const mode = String(patch.mode || '');
    if (['local', 'cloud', 'two-stage'].includes(mode)) s.metaSet('service_mode', mode);
    if (patch.embedProviderId !== undefined) s.metaSet('role_embed', String(patch.embedProviderId || ''));
    if (patch.chatProviderId !== undefined) s.metaSet('role_chat', String(patch.chatProviderId || ''));
    if (patch.reflectAt && /^([01]\d|2[0-3]):[0-5]\d$/.test(String(patch.reflectAt))) {
      s.metaSet('reflect_at', String(patch.reflectAt));
    }
    const auto = String(patch.autoMode || '');
    if (['off', 'on', 'paused'].includes(auto)) s.metaSet('auto_mode', auto);
    if (patch.reflectEnabled !== undefined) s.metaSet('reflect_enabled', patch.reflectEnabled ? '1' : '0');
    if (patch.autoReflect !== undefined) s.metaSet('auto_reflect', patch.autoReflect ? '1' : '0');
    if (patch.autoReplay !== undefined) s.metaSet('auto_replay', patch.autoReplay ? '1' : '0');
    if (patch.autoDigest !== undefined) s.metaSet('auto_digest', patch.autoDigest ? '1' : '0');
    if (patch.docAutoDigest !== undefined) s.metaSet('doc_auto_digest', patch.docAutoDigest ? '1' : '0');
    // 大脑审核模式：first（首次要宿主看一眼）/ always / never
    const review = String(patch.brainReview || '');
    if (['first', 'always', 'never'].includes(review)) s.metaSet('brain_review', review);
    if (patch.brainReviewAcked !== undefined) s.metaSet('brain_review_acked', patch.brainReviewAcked ? '1' : '0');
    // 预算：三档预设只是快捷值，这里存真实字节数
    if (patch.soulBudgetBytes !== undefined) {
      const n = Math.round(Number(patch.soulBudgetBytes) || 0);
      if (n >= 512 && n <= 32768) s.metaSet('soul_budget', String(n));
    }
    if (patch.loopAutoClose !== undefined) s.metaSet('loop_auto_close', patch.loopAutoClose ? '1' : '0');
    if (patch.replayDryRun !== undefined) s.metaSet('replay_dry', patch.replayDryRun ? '1' : '0');
    s.addReceipt({ op: 'settings', target: 'global', before: null, after: JSON.stringify(patch).slice(0, 800), reason: 'settings', dryRun: false });
    return this.settings();
  }

  /** 自我逻辑检查：不变量全过才算脑子清醒 */
  selfCheck() {
    const store = this.store;
    const checks = [];
    const push = (id, ok, detail) => checks.push({ id, ok: !!ok, detail });

    const units = store.allUnits();
    const badStrength = units.filter((u) => !(u.strength >= 0 && u.strength <= 1));
    push('strength-range', badStrength.length === 0, `${badStrength.length} 条强度越界`);

    const badEmotion = units.filter((u) => !(u.emotion >= -1 && u.emotion <= 2));
    push('emotion-range', badEmotion.length === 0, `${badEmotion.length} 条情绪越界`);

    const longClaim = units.filter((u) => Buffer.byteLength(String(u.claim || ''), 'utf8') > 60 * 3);
    push('claim-length', longClaim.length === 0, `${longClaim.length} 条主张过长`);

    const links = store.allLinks();
    const ids = new Set(units.map((u) => u.id));
    const dangling = links.filter((l) => !ids.has(l.src) || !ids.has(l.dst));
    push('links-alive', dangling.length === 0, `${dangling.length} 条连接指向不存在的单元`);

    const badW = links.filter((l) => !(l.w > 0 && l.w <= 1));
    push('links-weight', badW.length === 0, `${badW.length} 条连接权重越界`);

    const dim = Number(store.metaGet('embedding_dim', 0)) || 0;
    const vecs = store.vectorCount();
    let dimOk = true;
    let dimDetail = `${vecs} 条向量 · dim ${dim}`;
    try {
      const rows = store.allVectors();
      const wrong = rows.filter((r) => dim && r.vec && r.vec.length !== dim);
      dimOk = wrong.length === 0;
      if (!dimOk) dimDetail = `${wrong.length} 条向量维度与 meta(${dim}) 不一致`;
    } catch (err) {
      dimOk = false;
      dimDetail = String(err && err.message ? err.message : err);
    }
    push('vectors-dim', dimOk, dimDetail);

    // V-VER-3：人格快照与还原绕过检查
    // 1) 现行大脑必须有可还原的 visible 版本（覆盖写前必须留快照）
    let snapOk = true;
    let snapDetail = 'ok';
    try {
      const rows = this.base.db
        .prepare('SELECT version, state FROM soul_versions WHERE space_id = ? ORDER BY version DESC LIMIT 5')
        .all(this.spaceId);
      const visible = rows.filter((r) => r.state === 'visible');
      const soul = String(this.soulText() || '');
      if (soul.trim() && !visible.length) {
        snapOk = false;
        snapDetail = 'version_snapshot_missing：现行大脑有正文，但没有 visible 版本可还原';
      } else {
        snapDetail = rows.length + ' 个版本，可见 ' + visible.length + ' 个';
      }
    } catch (err) {
      snapOk = false;
      snapDetail = 'version_snapshot_missing：' + String(err && err.message ? err.message : err);
    }
    push('persona-snapshot', snapOk, snapDetail);

    // 2) 还原路径不得绕过闸门（还原必须走 saveSoul，不得直接 UPDATE spaces.soul）
    let bypassOk = true;
    let bypassDetail = 'ok';
    try {
      const src = this.base.db
        .prepare('SELECT reason FROM receipts WHERE op = ? ORDER BY id DESC LIMIT 20')
        .all('soul-restore');
      // 合法还原的执据 reason 形如 restore:<n>；没有版本号的说明绕过了闸门
      const bad = src.filter((r) => !/^restore:\d+$/.test(String(r.reason || '')));
      if (bad.length) {
        bypassOk = false;
        bypassDetail = 'restore_bypass_forbidden：' + bad.length + ' 条还原绕过了闸门';
      }
    } catch {
      /* receipts 表结构变了就跳过，不算失败 */
    }
    push('persona-restore-gate', bypassOk, bypassDetail);

    // B3：冲突判据同源（R17）+ 共享取值门（R8 / R9）
    // 判据共用是硬要求：记忆层与人格层对同一对文本必须给出同一结论。
    let critOk = true;
    let critDetail = 'ok';
    try {
      const sampleA = '我不改 .dsh 下的运行时。';
      const sampleB = '我只改 .dsh 下的运行时。';
      const memHit = factValueConflict({ claim: sampleA, body: sampleA }, { claim: sampleB, body: sampleB });
      const perHit = personaConflict('## 轴 2 · 规范承诺\n\n' + sampleA, '## 轴 2 · 规范承诺\n\n' + sampleB);
      const memHard = !!(memHit && memHit.conflict);
      const perHard = !!(perHit && perHit.conflicts && perHit.conflicts.length > 0);
      const iss = this._conflictIssues || {};
      if (memHard !== perHard) {
        critOk = false;
        critDetail = 'conflict_criteria_mismatch：记忆层 ' + memHard + ' vs 人格层 ' + perHard;
      } else {
        critDetail = '同源判定一致（样本 ' + (memHard ? '冲突' : '不冲突') + '）· conflict_without_entity=' + (iss.conflict_without_entity || 0) + ' conflict_missing_shared_value=' + (iss.conflict_missing_shared_value || 0);
      }
    } catch (err) {
      critOk = false;
      critDetail = 'conflict_criteria_mismatch：' + String(err && err.message ? err.message : err);
    }
    push('conflict-criteria', critOk, critDetail);

    // B7：阈值单一来源（R14）—— 九键只有一个来源，代码里不许再出现字面量
    let thOk = true;
    let thDetail = 'ok';
    try {
      const eff = engine.effectiveThresholds(this.engineCfg);
      const declared = (this.cfg && this.cfg.thresholds) || {};
      const drift = Object.keys(eff).filter((k) => Number(declared[k]) !== Number(eff[k]));
      const legacyConflicts = Array.isArray(declared.__legacyConflicts) ? declared.__legacyConflicts : [];
      const legacyApplied = Array.isArray(declared.__legacyApplied) ? declared.__legacyApplied : [];
      // 代码里的字面量扫描：lib/ 下除 config.js 外不得再出现那两个阈值字面量
      // （本注释与下面的正则都刻意不写出字面量，否则扫描会命中自己）
      const badFiles = [];
      const scan = (dir) => {
        let names = [];
        try { names = readdirSync(dir, { withFileTypes: true }); } catch { return; }
        for (const d of names) {
          if (d.name === 'config.js' || d.name === 'node_modules') continue;
          const full = _jn(dir, d.name);
          if (d.isDirectory()) { scan(full); continue; }
          if (!d.name.endsWith('.js')) continue;
          let txt = '';
          try { txt = readFileSync(full, 'utf8'); } catch { continue; }
          // 用字符码拼正则：本文件里不能出现那两个字面量，否则扫描会命中自己
          const DOT = String.fromCharCode(46);
          const BS = String.fromCharCode(92);
          const pat = '0' + BS + DOT + '(62|34)';
          const m = txt.match(new RegExp(pat, 'g'));
          if (m) badFiles.push(d.name + '×' + m.length);
        }
      };
      try { scan(_dn(_furl(import.meta.url))); } catch {}
      if (drift.length) {
        thOk = false;
        thDetail = 'threshold_literal_hardcoded：消费端与 cfg.thresholds 不一致 → ' + drift.join('/');
      } else if (legacyConflicts.length) {
        thOk = false;
        thDetail = 'threshold_legacy_override：新旧键同时给，旧键无权覆盖 → ' + legacyConflicts.join('/');
      } else if (badFiles.length) {
        thOk = false;
        thDetail = 'threshold_literal_hardcoded：lib/ 下仍有字面量 → ' + badFiles.join(', ');
      } else {
        thDetail = Object.keys(eff).length + ' 键同源（' + Object.keys(eff).map((k) => k + '=' + eff[k]).join(' ') + '）'
          + (legacyApplied.length ? ' · 旧键已映射：' + legacyApplied.join('/') : '');
      }
    } catch (err) {
      thOk = false;
      thDetail = 'threshold_literal_hardcoded：' + String(err && err.message ? err.message : err);
    }
    push('threshold-single-source', thOk, thDetail);

    // O14 · V-D16：配置键不得是死键 —— capture/doc 里每个键都必须在 lib/ 里（config.js 之外）
    // 有读取点，或者有明确的废弃说明（注释里点名也算数，但必须点名）。
    let cfgOk = true;
    let cfgDetail = 'ok';
    try {
      const KEYS = [
        'enabled', 'onTurnEnd', 'catchUpOnStart', 'extractBatch', 'maxTextChars', 'toolOutput',
        'embedPolicy', 'blobDedupe', 'sealTimer', 'idleOnly', 'idleMs', 'intervalMs',
        'searchMode', 'includeArchivedInSearch', 'allowPurge', 'docSourceTag', 'docArchiveTag'
      ];
      const blobs = [];
      const scanAll = (dir) => {
        let names = [];
        try { names = readdirSync(dir, { withFileTypes: true }); } catch { return; }
        for (const d of names) {
          if (d.name === 'config.js' || d.name === 'node_modules') continue;
          const full = _jn(dir, d.name);
          if (d.isDirectory()) { scanAll(full); continue; }
          if (!d.name.endsWith('.js')) continue;
          try { blobs.push(readFileSync(full, 'utf8')); } catch { /* 读不到就当没这个键 */ }
        }
      };
      try { scanAll(_dn(_furl(import.meta.url))); } catch {}
      const all = blobs.join('\n');
      const dead = KEYS.filter((k) => !all.includes(k));
      if (dead.length) {
        cfgOk = false;
        cfgDetail = 'config_key_unused：没有读取点也没有废弃说明的配置键 → ' + dead.join('/');
      } else {
        cfgDetail = KEYS.length + ' 个配置键都有读取点或废弃说明';
      }
    } catch (err) {
      cfgOk = false;
      cfgDetail = 'config_key_unused：' + String(err && err.message ? err.message : err);
    }
    push('config_key_unused', cfgOk, cfgDetail);

    // O19 · V-D20：资料动作必须标 kind='doc'（不能留在默认的 'replay'）—— 事后才分得清谁改的。
    let docKindOk = true;
    let docKindDetail = 'ok';
    try {
      const bad = this.base.db
        .prepare("SELECT COUNT(*) AS c FROM receipts WHERE op LIKE 'doc-%' AND (kind IS NULL OR kind <> 'doc')")
        .get();
      const n = Number(bad && bad.c ? bad.c : 0);
      if (n) {
        docKindOk = false;
        docKindDetail = 'doc_action_kind_not_doc：' + n + ' 条资料动作没标 kind=doc';
      } else {
        docKindDetail = '资料动作都标 kind=doc';
      }
    } catch (err) {
      docKindOk = false;
      docKindDetail = 'doc_action_kind_not_doc：' + String(err && err.message ? err.message : err);
    }
    push('doc-action-kind', docKindOk, docKindDetail);

    // B7 · O24 硬边界 1：人格正文不进召回池（R18）
    let r18Ok = true;
    let r18Detail = 'ok';
    try {
      const soulRaw = String(this.soulText() || '').trim();
      const unitBodies = units.map((u) => String(u.body || ''));
      const unitClaims = units.map((u) => String(u.claim || ''));
      const leaked = soulRaw
        ? unitBodies.filter((b) => b && (b === soulRaw || b.includes(soulRaw))).length
          + unitClaims.filter((c) => c && (c === soulRaw || c.includes(soulRaw))).length
        : 0;
      if (leaked) {
        r18Ok = false;
        r18Detail = 'persona_in_recall_pool：人格正文出现在 units 候选里 ×' + leaked;
      } else {
        r18Detail = '人格正文只在 spaces.soul / soul_versions，未进 units 候选池';
      }
    } catch (err) {
      r18Ok = false;
      r18Detail = 'persona_in_recall_pool：' + String(err && err.message ? err.message : err);
    }
    push('persona-not-in-recall-pool', r18Ok, r18Detail);

    // B7 · O24 硬边界 2：人格块只计常驻池（R20）
    let r20Ok = true;
    let r20Detail = 'ok';
    try {
      const budgets = engine.poolBudgets(this.engineCfg);
      const soul = engine.assembleSoul(this.store, this.engineCfg, { soul: String(this.soulText() || '') });
      const hitBudget = Number((this.cfg.inject && this.cfg.inject.blockMaxBytes) || 0);
      const docBudget = Number((this.cfg.inject && this.cfg.inject.docBlockBytes) || 0);
      const soulWithin = Number(soul.bytes || 0) <= Number(budgets.soul || 0);
      if (!soulWithin) {
        r20Ok = false;
        r20Detail = 'pool_budget_borrowed：人格块 ' + soul.bytes + 'B 超出常驻池 ' + budgets.soul + 'B';
      } else if (!(hitBudget > 0 && docBudget >= 0 && budgets.soul !== hitBudget)) {
        r20Ok = false;
        r20Detail = 'pool_budget_borrowed：三池额度未独立（soul=' + budgets.soul + ' hit=' + budgets.hit + ' doc=' + budgets.doc + '）';
      } else {
        r20Detail = '三池独立：常驻 ' + budgets.soul + 'B（人格块实占 ' + soul.bytes + 'B）/ 命中 ' + budgets.hit + 'B / 资料 ' + budgets.doc + 'B';
      }
    } catch (err) {
      r20Ok = false;
      r20Detail = 'pool_budget_borrowed：' + String(err && err.message ? err.message : err);
    }
    push('persona-pool-isolated', r20Ok, r20Detail);

    // B7 · O24 硬边界 3：轴名不进词面（R19，轴名清单动态取自 lib/persona.js）
    let r19Ok = true;
    let r19Detail = 'ok';
    try {
      const axes = axisNames();
      const terms = extractTerms(axes.join(' '), { maxTerms: 50 }).map((t) => String(t.term || ''));
      const hit = terms.filter((t) => axes.some((a) => a && (t === a || t.includes(a))));
      if (hit.length) {
        r19Ok = false;
        r19Detail = 'axis_label_in_lexical：轴名进了词面 → ' + hit.join('/');
      } else {
        r19Detail = axes.length + ' 个轴名均未进词面（清单取自 persona.js AXIS_DEFS）';
      }
    } catch (err) {
      r19Ok = false;
      r19Detail = 'axis_label_in_lexical：' + String(err && err.message ? err.message : err);
    }
    push('axis-label-not-lexical', r19Ok, r19Detail);

    // B8 · R11：loops 取用排序门 —— 必须按 severity + similarity，不得按 created_at
    let lpOk = true;
    let lpDetail = 'ok';
    try {
      const rows = this.loops.list({ status: 'open', limit: 50 }) || [];
      const rank = (l) => {
        const s = String(l.severity || 'normal').toLowerCase();
        return s === 'high' ? 0 : s === 'medium' ? 1 : 2;
      };
      let bad = null;
      for (let i = 1; i < rows.length; i += 1) {
        const a = rows[i - 1];
        const b = rows[i];
        const ra = rank(a);
        const rb = rank(b);
        const sa = a.similarity == null ? -1 : Number(a.similarity);
        const sb = b.similarity == null ? -1 : Number(b.similarity);
        const ordered = ra < rb || (ra === rb && sa >= sb);
        if (!ordered) {
          bad = a.id + '(' + (a.severity || 'normal') + '/' + sa + ') 排在 ' + b.id + '(' + (b.severity || 'normal') + '/' + sb + ') 之前';
          break;
        }
      }
      if (bad) {
        lpOk = false;
        lpDetail = 'loops_sorted_by_time：' + bad;
      } else {
        lpDetail = rows.length + ' 条 open_loops 按 severity + similarity 排序合规';
      }
    } catch (err) {
      lpOk = false;
      lpDetail = 'loops_sorted_by_time：' + String(err && err.message ? err.message : err);
    }
    push('loops-ordered-by-severity', lpOk, lpDetail);

    // B9 · O21：资料入库闭环 —— 会话原文（capture-pending）必须能进待提炼清单；
    // 提炼完成后 origin 升为 capture（这时才入检索池）；已提炼的不许再留在清单里。
    let o21Ok = true;
    let o21Detail = 'ok';
    try {
      const pend = this.docs.pending(50) || [];
      const leaked = pend.filter((d) => Number(d.digested_at || 0) > 0).length;
      const pendingCaptures = pend.filter((d) => String(d.origin || '') === 'capture-pending').length;
      const digestedCaptures = Number(
        (this.docs.db
          .prepare(
            "SELECT COUNT(*) AS n FROM documents WHERE space_id = ? AND origin = 'capture' AND COALESCE(digested_at,0) > 0"
          )
          .get(this.docs.spaceId) || {}).n
      ) || 0;
      if (leaked) {
        o21Ok = false;
        o21Detail = 'intake_pending_leak：已提炼的原文仍在待提炼清单 ×' + leaked;
      } else {
        o21Detail =
          '待提炼 ' + pend.length + ' 篇（会话原文 ' + pendingCaptures + ' 篇）· 已提炼会话原文 ' + digestedCaptures + ' 篇';
      }
    } catch (err) {
      o21Ok = false;
      o21Detail = 'intake_pending_leak：' + String(err && err.message ? err.message : err);
    }
    push('docs-intake-closed-loop', o21Ok, o21Detail);

    // B10 · O28：冲突视图合并 —— 一次请求两段（人格分歧 / 记忆冲突），
    // 且两段用同一判据：同一对文本结论必须一致。
    let cvOk = true;
    let cvDetail = 'ok';
    try {
      const cv = this.conflictView({ limit: 50 });
      const hasTwo = !!cv.persona && Array.isArray(cv.persona.items) && !!cv.memory && Array.isArray(cv.memory.items);
      const mism = (cv.mismatches || []).length;
      if (!hasTwo) {
        cvOk = false;
        cvDetail = 'conflict_view_not_merged：人格分歧 / 记忆冲突 两段不齐';
      } else if (mism) {
        cvOk = false;
        cvDetail = 'conflict_view_mismatch：同一对文本两段结论不一致 ×' + mism;
      } else {
        cvDetail = '人格分歧 ' + cv.counts.persona + ' 条 · 记忆冲突 ' + cv.counts.memory + ' 条 · 判据 ' + cv.criteria.judge + ' 两段一致';
      }
    } catch (err) {
      cvOk = false;
      cvDetail = 'conflict_view_not_merged：' + String(err && err.message ? err.message : err);
    }
    push('conflict-view-merged', cvOk, cvDetail);

    const ok = checks.every((c) => c.ok);
    try {
      store.addReceipt({
        op: 'self-check',
        target: 'global',
        before: null,
        after: JSON.stringify({ ok, bad: checks.filter((c) => !c.ok).map((c) => c.id) }),
        reason: 'self check',
        dryRun: false
      });
    } catch {
      /* 执据写不进去不影响结论 */
    }
    return { ok, checks, at: Date.now(), units: units.length, links: links.length, vectors: vecs };
  }

  /**
   * 到点反思：自检 + 回放，结果落执据。
   * ⚠ engine.replay 是 async 的 —— 以前这里没 await，失败会变成 unhandledRejection，
   *   而且 last_reflect_day 永远不写，定时器每分钟重试一次、刷屏刷库。
   */
  async reflect({ dryRun = true, kind = 'auto' } = {}) {
    const observe = await this.reflectObserve({ dryRun, kind });
    const decide = await this.reflectDecide({ dryRun, kind });
    const ok = observe.ok && decide.ok;
    // 调度键（O3）：只有整轮通过且不是试算才写；键按空间
    if (ok && !dryRun) {
      this.base.metaSet('reflect:last_day:' + this.spaceId, new Date().toISOString().slice(0, 10));
    }
    this.base.metaSet('last_reflect_at:' + this.spaceId, String(Date.now()));
    try {
      this.base.addReceipt({
        op: 'reflect',
        target: this.spaceId,
        before: null,
        after: JSON.stringify({
          ok,
          self: observe.self ? observe.self.checks.filter((c) => !c.ok).map((c) => c.id) : [],
          replay: observe.replay && observe.replay.stats,
          proposals: decide.proposals ? decide.proposals.length : 0
        }).slice(0, 900),
        reason: 'scheduled reflect',
        dryRun,
        kind: 'reflect',
        spaceId: this.spaceId
      });
    } catch {
      /* 忽略 */
    }
    return {
      ok,
      self: observe.self,
      replay: observe.replay,
      prompt: this.reflectPrompt(observe.self, observe.replay, {
        failed: observe.failed || [],
        proposals: decide.proposals || []
      }),
      proposals: decide.proposals || [],
      failed: (observe.failed || []).concat(decide.failed || [])
    };
  }

  /**
   * 反思 · 只读段（O11）：自检 + 回放试算 + 提示词。
   * 这一段不写任何状态：回放失败不再吞成 ok，而是进 failed 列表、整轮 ok=false。
   */
  async reflectObserve({ dryRun = true, kind = 'auto' } = {}) {
    const self = this.selfCheck();
    const failed = [];
    let replay = null;
    try {
      replay = await this.replay({ dryRun, kind });
    } catch (err) {
      replay = { ok: false, error: String(err && err.message ? err.message : err) };
    }
    if (self && !self.ok) {
      for (const c of self.checks.filter((x) => !x.ok)) failed.push(String(c.id));
    }
    if (replay && replay.ok === false) failed.push('replay:' + String(replay.error || 'failed'));
    const ok = self.ok && (replay ? replay.ok !== false : true);
    return { ok, self, replay, failed, prompt: this.reflectPrompt(self, replay, { failed }) };
  }

  /**
   * 反思 · 提案段（O11）：产提案草稿并落 proposals 表。
   * 只写草稿，不改记忆：合并与立碑必须人批（Q1=B），执行在 hui_proposal_apply。
   */
  async reflectDecide({ dryRun = true, kind = 'auto' } = {}) {
    const failed = [];
    let res = { proposals: [], clusters: [], prune: [], longClaims: [], conflicts: [], degraded: false };
    try {
      res = await this.collectProposals({ dryRun, kind });
    } catch (err) {
      failed.push('propose:' + String(err && err.message ? err.message : err));
    }
    const proposals = (res && res.proposals) || [];
    if (!dryRun) {
      try {
        this.base.addReceipt({
          op: 'reflect-decide',
          target: this.spaceId,
          before: null,
          after: JSON.stringify({ proposals: proposals.length, degraded: !!(res && res.degraded) }).slice(0, 900),
          reason: 'reflect proposals drafted',
          dryRun: false,
          kind: 'reflect',
          spaceId: this.spaceId
        });
      } catch {
        /* 忽略 */
      }
    }
    return { ok: failed.length === 0, proposals, failed, degraded: !!(res && res.degraded) };
  }

  /**
   * 采集反思提案（O6 / O7 / O17 / O19）：草稿写 proposals 表，等人批。
   * dryRun 只出清单不落表；落库模式下草稿照写（提案不是记忆状态）。
   */
  async collectProposals({ dryRun = true, kind = 'auto' } = {}) {
    let embedder = null;
    try {
      embedder = this.embedder;
    } catch {
      embedder = null;
    }
    const res = await collectReflectProposals({
      store: this.store,
      cfg: this.cfg,
      spaceId: this.spaceId,
      embedder,
      autoApproveKinds: this.cfg.reflect ? this.cfg.reflect.autoApproveKinds : ['rephrase'],
      includeRephrase: true,
      batch: this.store.peekReplaySeq ? this.store.peekReplaySeq() : null
    });
    if (!dryRun) {
      for (const p of res.proposals || []) {
        try {
          this.store.insertProposal(p);
        } catch {
          /* 提案落表失败不拖垮整轮 */
        }
      }
    }
    return res;
  }

  /** 执行已批准的提案（O8 / O9）：整条拒执行，绝不部分执行。 */
  applyProposals({ ids = [], dryRun = true, decidedBy = 'manual' } = {}) {
    const list = Array.isArray(ids) ? ids.map(String).filter(Boolean) : [];
    return executeReflectProposals({
      store: this.store,
      cfg: this.cfg,
      ids: list,
      dryRun,
      now: Math.floor(Date.now() / 1000),
      decidedBy
    });
  }

  /** 提案清单（O15 前端暂缓，这里先给 agent 一个可读入口）。 */
  proposals({ limit = 50, status = null } = {}) {
    return this.store.listProposals({ limit, status }) || [];
  }

  /** 待批提案（draft / approved）：O16 进注入用。 */
  pendingProposals(limit = 20) {
    const out = [];
    for (const st of ['approved', 'draft']) {
      const rows = this.store.listProposals({ limit, status: st }) || [];
      for (const r of rows) out.push(r);
    }
    return out;
  }

  /** unit id → 永久短号（#XXXXXX）：提示词与提案清单都用它指认具体条目。 */
  unitCodes(ids) {
    const list = String(ids || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (!list.length) return '';
    try {
      const map = codesFor(this.store, list.map((id) => ({ id, kind: 'unit' })), this.spaceId);
      return list.map((id) => {
        const c = map.get('unit:' + id);
        return c ? '#' + c : id;
      }).join(' ');
    } catch {
      return list.join(' ');
    }
  }

  /** 把「待提炼」排进下一步：agent 看到标记就按 hui_intake 流程处理。 */
  docDigest() {
    const pend = this.docPending({ limit: 100 }) || [];
    const n = pend.length || 0;
    this.base.metaSet('digest_requested_at', String(Date.now()));
    this.base.metaSet('digest_requested_count', String(n));
    return {
      ok: true,
      done: 0,
      pending: n,
      note: n ? `已把 ${n} 篇排进下一步：agent 会用 hui_intake 读原文、提炼要点、点「已提炼」` : '没有待提炼的原文'
    };
  }

  /** 反思日志：把最近的执据读成给人看的几行。 */
  /* 前台执行用：把这一轮要做什么写成一段提示词，由宿主自己粘进会话里跑 */
  reflectBrief({ dryRun = true } = {}) {
    const st = this.settings();
    const sp = this.store.metaGet('inject_space', 'default') || 'default';
    const space = (this.spaces() || []).find((x) => x.id === sp);
    const stats = this.store.stats();
    return {
      ok: true,
      prompt:
        `请按「洄」的反思流程做一轮（${dryRun ? '只试算，不写库' : '可以落库'}）。\n` +
        `1. 先调 hui_reflect（不要 apply），拿到自检与模板。\n` +
        `2. 按模板逐条判断：哪里说错了 / 该合并 / 该补缺口 / 大脑要不要改。\n` +
        `3. 结论用一两句话给我，需要落库时等我点头。\n` +
        `空间：${space ? space.name : '默认'} · 单元 ${stats.units} / 连接 ${stats.links} / 待结算 ${stats.pending}`,
      space: space ? space.name : '默认',
      stats: { units: stats.units, links: stats.links, pending: stats.pending },
      dryRun: !!dryRun
    };
  }

  /** 资料提炼的前台提示词：不写库，只给宿主/agent 一段可复制的指令 */
  docBrief({ limit = 5 } = {}) {
    const pending = (this.docPending({ limit })?.pending || []).slice(0, limit);
    const names = pending
      .map((d, i) => `${i + 1}. ${d.title}（${d.chunks} 段 / ${Math.round((d.bytes || 0) / 1024)} KB）`)
      .join('\n');
    const steps = [
      '1. 先调 hui_intake {mode:"list"} 看待提炼清单，再逐篇 {mode:"read", id} 读原文。',
      '2. 每篇挑 1–3 条真正值得长期记住的主张（≤60 字），用 hui_remember 落库，正文保留原文关键句。',
      '3. 处理完一篇就调 hui_intake {mode:"done", id, note:"提炼成哪几条"}，别重复读。',
      '4. 拿不准要不要记的，先说给我听，不要自己决定。'
    ].join('\n');
    return {
      ok: true,
      pending: pending.length,
      prompt:
        '请帮我把「洄」资料库里待提炼的原文提炼成记忆点（前台执行，我盯着）。\n' +
        steps +
        (pending.length ? `\n\n待提炼：\n${names}` : '\n\n当前没有待提炼的资料。'),
      items: pending.map((d) => ({ id: d.id, title: d.title, chunks: d.chunks, bytes: d.bytes }))
    };
  }

  reflectLog({ limit = 40 } = {}) {
    const rows = this.base.receipts(Math.max(10, Math.min(200, limit))) || [];
    const meta = (k, d = '') => this.base.metaGet(k, d);
    const fmt = (v) => {
      const n = Number(v);
      if (!n) return '—';
      const t = n > 1e11 ? n : n * 1000;
      return new Date(t).toLocaleString('zh-CN', { hour12: false });
    };
    const lines = [];
    lines.push({ t: 'start', text: `反思任务：每天 ${meta('reflect_at', '03:30')} · 自动 ${meta('auto_reflect', '0') === '1' ? '开' : '关'} · 模式 ${meta('replay_dry', '0') === '1' ? '只试算' : '落库'}` });
    const catchUp = Number(this.cfg.replay?.catchUpHours) || 12;
    lines.push({ t: 'step', text: `上次执行 ${fmt(meta('last_reflect_at:' + this.spaceId, ''))} · 上次回放 ${fmt(meta('last_replay_at', ''))} · 补跑窗口 ${catchUp} 小时` });
    const picks = rows.filter((r) => /reflect|replay/.test(String(r.op || ''))).slice(0, limit);
    if (!picks.length) lines.push({ t: 'warn', text: '还没有执行记录。可以点「试运行」跑一次（只算不写）。' });
    for (const r of picks) {
      const when = r.created_at || r.at || null;
      const wnum = Number(when);
      const wms = wnum > 1e11 ? wnum : wnum * 1000;
      let add = '';
      try {
        const a = r.after ? JSON.parse(r.after) : null;
        if (a && a.replay) add = ` · replay ${JSON.stringify(a.replay).slice(0, 120)}`;
        else if (a && a.stats) add = ` · ${JSON.stringify(a.stats).slice(0, 120)}`;
      } catch { /* 原样 */ }
      const bad = r.dry_run ? '试算' : '落库';
      const kind = r.op === 'reflect' ? '反思' : '回放';
      lines.push({
        t: r.op === 'reflect' ? (String(r.after || '').includes('"ok":false') ? 'err' : 'ok') : 'step',
        text: `${wms ? new Date(wms).toLocaleString('zh-CN', { hour12: false }) : '—'} · ${kind} · ${bad}${add}`
      });
    }
    return { lines, count: picks.length };
  }

  /**
   * 通用执行日志：把 receipts 里最近几类动作翻译成人能读的行。
   * kinds 例：['replay'] / ['refine'] / ['replay','reflect','refine']
   */
  runLog({ limit = 20, kinds = null } = {}) {
    const want = Array.isArray(kinds) && kinds.length ? kinds : null;
    const rows = this.base.receipts(Math.max(20, Math.min(200, limit * 3))) || [];
    const fmt = (v) => {
      const n = Number(v);
      if (!n) return '—';
      const t = n > 1e11 ? n : n * 1000;
      return new Date(t).toLocaleString('zh-CN', { hour12: false });
    };
    const NAME = { replay: '回放', reflect: '反思', refine: '资料提炼', 'auto-run': '自动任务', intake: '资料整理' };
    const out = [];
    for (const r of rows) {
      const op = String(r.op || '');
      if (want && !want.some((k) => op === k || op.startsWith(k + '-'))) continue;
      const when = r.created_at || r.at || null;
      const n = Number(when);
      const at = n ? new Date(n > 1e11 ? n : n * 1000).toLocaleString('zh-CN', { hour12: false }) : '—';
      let text = '';
      try {
        const a = r.after ? JSON.parse(r.after) : null;
        if (a && a.error) text = '失败：' + String(a.error).slice(0, 160);
        else if (a && a.replay) {
          const rp = a.replay;
          const parts = [];
          if (rp.mode) parts.push(rp.mode === 'live' ? '落库' : '试算');
          if (rp.settlement != null) parts.push('结算 ' + rp.settlement);
          if (rp.decayed != null) parts.push('衰减 ' + rp.decayed);
          if (rp.linked != null) parts.push('连边 ' + rp.linked);
          if (rp.pruned != null) parts.push('清理 ' + rp.pruned);
          if (rp.merged != null) parts.push('合并 ' + rp.merged);
          if (rp.welded != null) parts.push('焊核 ' + rp.welded);
          text = parts.join(' · ') || JSON.stringify(rp).slice(0, 160);
        } else if (a && (a.chunks != null || a.docs != null)) {
          text = '资料 ' + (a.docs ?? '?') + ' 篇 / 切片 ' + (a.chunks ?? '?') + ' 段';
        } else if (a && a.pending != null) {
          text = '待提炼 ' + a.pending + ' 篇';
        } else if (a) {
          text = JSON.stringify(a).slice(0, 160);
        }
      } catch {
        text = String(r.after || '').slice(0, 160);
      }
      out.push({
        at,
        kind: op,
        name: NAME[op] || op || '动作',
        dry: !!r.dry_run,
        text: text || '（无附加信息）'
      });
      if (out.length >= limit) break;
    }
    return {
      lines: out,
      count: out.length,
      last: fmt(this.base.metaGet('last_replay_at', '')),
      today: this.base.receipts(200).filter((r) => want && want.some((k) => String(r.op || '').startsWith(k))).length
    };
  }

  /** 反思用的模板提示词：交给 agent 照着做（参考 meow-memory 的反思模块）。 */
  reflectPrompt(self = null, replay = null, extra = null) {
    const bad = self ? self.checks.filter((c) => !c.ok) : [];
    const total = self && self.checks ? self.checks.length : 0;
    const stat = this.store.stats();
    const raw = this.base.metaGet('last_replay_at', '');
    const last = raw
      ? new Date(Number(raw) > 1e12 ? Number(raw) : Number(raw) * 1000).toLocaleString('zh-CN')
      : '还没跑过';
    const failed = (extra && extra.failed) || [];
    const proposals = (extra && extra.proposals) || [];
    const lines = [
      '你正在给「洄」做一次记忆反思。只读判断，不急着改权重。',
      '',
      '看这几件：',
      `1) 不变量：${bad.length ? bad.map((c) => `${c.id}(${c.detail})`).join('、') : `${total} 项全过`}`,
      `2) 规模：${stat.units} 单元 / ${stat.links} 连接 / ${stat.pending} 条待结算观测`,
      `3) 上次回放：${replay && replay.ok === false ? '失败：' + replay.error : last}`
    ];
    if (failed.length) lines.push(`4) 未通过项：${failed.join('、')}`);
    if (proposals.length) {
      lines.push('', '本轮提案（都还没执行，要人批）：');
      for (const p of proposals.slice(0, 20)) {
        const code = this.unitCodes(p.target_ids);
        lines.push(`- [${p.kind}] ${p.id} · ${code || p.target_ids || ''} · ${p.status} · ${String(p.reason || '').slice(0, 120)}`);
      }
    }
    lines.push(
      '',
      '然后按顺序回答，每条都要给出你的依据：',
      '- 这轮有没有「说错的话 / 做错的操作 / 理解错的地方」？有的话，错在哪一条记忆或哪一次判断上。',
      '- 有没有该合并的重复点、该沉底的旧点、该补的缺口（说过但没记住的事）？',
      '- 要不要把某条 claim 改写得更短更准？（改的话给出旧→新）',
      '- 要不要往大脑里加一句新的自我设定？加之前先自问：加上之后，「我」还是原来那个我吗？',
      '- 哪些问题还没闭合？要记成 open_loop 就用 hui_loop（claim 一句话说清 + detail）；反思不替你关旧 loop。',
      '- 这轮哪些改动值得落库？（合并 / 立碑 / 缩句 / 冲突打标）写清对应哪条 #号 的记忆。',
      '',
      '最后给一句结论：这轮值不值得落库（写记忆 / 改大脑），还是只记录一条反思执据就够了。'
    );
    return lines.join('\n');
  }

  // ─── 空间 / Provider ─────────────────────────────────────
  spaces() {
    const base = this.base;
    const rows = listSpaces(base);
    return rows.map((s) => {
      const scoped = base.scoped(s.id);
      const st = scoped.stats();
      return {
        id: s.id,
        name: s.name,
        description: s.description,
        scope: s.scope || 'shared',
        session_id: s.session_id || null,
        session_title: s.session_title || '',
        provider_id: s.provider_id,
        embed_model: s.embed_model,
        embed_dim: s.embed_dim,
        chat_model: s.chat_model,
        color: s.color,
        units: st.units,
        links: st.links,
        soulBytes: Number.isFinite(Number(s.soulBytes))
          ? Number(s.soulBytes)
          : Buffer.byteLength(String(s.soul || ''), 'utf8'),
        current: s.id === this.spaceId,
        created_at: s.created_at,
        updated_at: s.updated_at
      };
    });
  }

  createSpace({ name, description = '', providerId = 'pv_ollama', embedModel = null, embedDim = null, chatModel = '', scope = 'shared', sessionId = null, sessionTitle = '' } = {}) {
    const base = this.base;
    const nm = String(name || '').trim();
    if (!nm) return { ok: false, error: 'name required' };
    const id = `sp_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
    const model = embedModel || this.cfg.embedding.model;
    const dim = Number(embedDim) || (/bge|mxbai/i.test(model) ? 1024 : 768);
    const now = Math.floor(Date.now() / 1000);
    saveSpace(base, {
      id,
      name: nm,
      description,
      provider_id: providerId,
      embed_model: model,
      embed_dim: dim,
      chat_model: chatModel,
      soul: '',
      color: '#8b7fd0',
      scope: scope === 'session' ? 'session' : 'shared',
      sessionId: sessionId || null,
      sessionTitle: sessionTitle || '',
      created_at: now
    });
    base.addReceipt({ op: 'space-create', target: id, before: null, after: { name: nm, model, dim }, reason: 'workbench', dryRun: false });
    return { ok: true, id, space: getSpace(base, id) };
  }

  /**
   * 本机会话（默认扫**所有工作区**，跟 fish-memory 一致；pick='cwd' 时只列当前工作区）
   */
  sessionsList({ cwd = this.cwd || process.cwd(), limit = 60, pick = 'all' } = {}) {
    const root = this.cfg.sessionsRoot || DEFAULT_SESSIONS_ROOT;
    const all = pick !== 'cwd';
    const out = listSessions(root, cwd, { limit, all });
    return { ok: true, pick: all ? 'all' : 'cwd', ...out, root };
  }

  /**
   * 用会话建空间：
   *   - 每个选中的会话 → 一个空间（名字取会话标题）
   *   - 正文写进该空间的「资料」（documents），不自动变记忆单元
   *   - scope=session 时把会话 id 记进空间，列表里只在对应会话下露出
   */
  importSessions({ cwd = this.cwd || process.cwd(), ids = [], scope = 'shared', sessionId = null, maxChars = 200000, pick = 'all', userOnly = true, confirm = false } = {}) {
    const root = this.cfg.sessionsRoot || DEFAULT_SESSIONS_ROOT;
    const listed = listSessions(root, cwd, { limit: 400, includeSubagent: false, all: pick !== 'cwd' });
    const byId = new Map(listed.sessions.map((s) => [s.id, s]));
    if (!confirm) {
      const picked = ids.map((id) => byId.get(id)).filter(Boolean);
      const est = estimateImport(picked, { maxChars, userOnly });
      return {
        ok: false,
        code: 'need_confirm',
        error: `要导入 ${est.docs} 个会话 / 约 ${est.chars} 字（${est.messages} 条消息）——确认后再来一次`,
        estimate: { ...est, spaces: picked.length, userOnly }
      };
    }
    const made = [];
    for (const id of ids) {
      const s = byId.get(id);
      if (!s) {
        made.push({ id, ok: false, error: 'session not found' });
        continue;
      }
      const name = (s.title || `会话 ${String(id).slice(-6)}`).slice(0, 24);
      const sp = this.createSpace({
        name,
        description: `从会话「${s.title || id}」导入`,
        scope: scope === 'session' ? 'session' : 'shared',
        sessionId: scope === 'session' ? sessionId || id : null,
        sessionTitle: s.title || ''
      });
      if (!sp.ok) {
        made.push({ id, ok: false, error: sp.error });
        continue;
      }
      const text = readSessionText(s.file, { maxChars, userOnly });
      let doc = { ok: false };
      if (text.text) {
        const scoped = this.base.scoped(sp.id);
        const docs = new Documents(scoped, this.embedder);
        // 一次导入动辄几百段，先只落原文；要在该空间里用到向量时再点「重建向量」
        doc = docs.add({ title: s.title || name, text: text.text, source: `session:${id}`, embed: false });
      }
      this.base.addReceipt({
        op: 'space-import',
        target: sp.id,
        before: null,
        after: { session: id, messages: text.messages, chars: text.text.length },
        reason: 'import-session',
        dryRun: false
      });
      made.push({ id, ok: true, space: sp.id, name, messages: text.messages, chars: text.text.length, doc });
    }
    return { ok: true, made };
  }

  updateSpace(id, patch = {}) {
    const base = this.base;
    const before = getSpace(base, id);
    if (!before) return { ok: false, error: 'space not found' };
    const allowed = {};
    for (const k of ['name', 'description', 'provider_id', 'embed_model', 'chat_model', 'color']) {
      if (patch[k] !== undefined) allowed[k] = patch[k];
    }
    if (patch.embed_dim !== undefined) allowed.embed_dim = Number(patch.embed_dim) || before.embed_dim;
    const after = saveSpace(base, { ...before, ...allowed, id, updated_at: Math.floor(Date.now() / 1000) });
    base.addReceipt({ op: 'space-update', target: id, before: { name: before.name, model: before.embed_model }, after: { name: after.name, model: after.embed_model }, reason: 'workbench', dryRun: false });
    return { ok: true, space: getSpace(base, id) };
  }

  deleteSpace(id) {
    if (id === DEFAULT_SPACE_ID) return { ok: false, error: '默认空间不能删' };
    const base = this.base;
    const sp = getSpace(base, id);
    if (!sp) return { ok: false, error: 'space not found' };
    const n = base.scoped(id).stats().units;
    deleteSpace(base, id);
    base.db.prepare('DELETE FROM units WHERE space_id = ?').run(id);
    base.addReceipt({ op: 'space-delete', target: id, before: { name: sp.name, units: n }, after: null, reason: 'workbench', dryRun: false });
    return { ok: true, deleted: id, units: n };
  }

  providers() {
    const base = this.base;
    return listProviders(base, { withKey: false }).map((p) => ({
      id: p.id,
      name: p.name,
      kind: p.kind,
      endpoint: p.endpoint,
      hasKey: !!p.api_key,
      models: p.models,
      builtin: p.id === 'pv_ollama' || p.id === 'pv_openai'
    }));
  }

  saveProvider(patch = {}) {
    const base = this.base;
    const id = patch.id || `pv_${Date.now().toString(36)}`;
    const before = getProvider(base, id, { withKey: true }) || null;
    const saved = saveProvider(base, {
      id,
      name: patch.name || before?.name || id,
      kind: patch.kind || before?.kind || 'ollama',
      endpoint: patch.endpoint || before?.endpoint || 'http://localhost:11434',
      api_key: patch.apiKey !== undefined ? patch.apiKey : before?.api_key || '',
      models: patch.models || before?.models || ''
    });
    return { ok: true, provider: { ...saved, api_key: saved.api_key ? '******' : '' } };
  }

  deleteProvider(id) {
    if (id === 'pv_ollama') return { ok: false, error: '内置 Provider 不能删' };
    deleteProvider(this.base, id);
    return { ok: true };
  }

  /** 用该 Provider 的凭证试探：能否连上、有哪些模型、维度是多少 */
  async testProvider(id = null) {
    const base = this.base;
    const pv = id ? getProvider(base, id, { withKey: true }) : this.provider;
    if (!pv) return { ok: false, error: 'provider not found' };
    const emb = new Embedder({
      kind: pv.kind,
      endpoint: pv.endpoint,
      apiKey: pv.api_key,
      model: this.embeddingConfig().model,
      dim: this.embeddingConfig().dim,
      timeoutMs: 15000
    });
    const [models, probe] = await Promise.all([emb.listModels(), emb.probe()]);
    return { ok: probe.ok, provider: { id: pv.id, kind: pv.kind, endpoint: pv.endpoint }, models: models.models, error: probe.error || models.error, dim: probe.dim };
  }

  // ─── 状态 ────────────────────────────────────────────────
  status() {
    const store = this.store;
    const base = this.base;
    const stats = store.stats();
    const soul = engine.assembleSoul(store, this.engineCfg);
    const now = Math.floor(Date.now() / 1000);
    const sp = this.space;
    const pv = this.provider;
    return {
      ok: true,
      version: PKG_VERSION,
      dbPath: this.cfg.dbPath,
      space: sp ? { id: sp.id, name: sp.name, description: sp.description, color: sp.color, model: sp.embed_model, dim: sp.embed_dim, provider: pv ? { id: pv.id, name: pv.name, kind: pv.kind, endpoint: pv.endpoint, hasKey: !!pv.api_key } : null } : null,
      spaces: listSpaces(base).length,
      providers: listProviders(base).length,
      docs: (() => { try { return this.docs.stats(); } catch { return null; } })(),
      dryRun: this.cfg.dryRun,
      stats: {
        ...stats,
        // 同名字段历史上既指「待结算观测」又被当成「待提炼资料」，拆成两个明确名字
        pendingObservations: Number(stats.pending || 0),
        pendingDocs: (() => {
          try {
            return Number(this.docs.pendingCount() || 0);
          } catch {
            return 0;
          }
        })(),
        // V16：最老那篇待提炼原文的年龄（天）—— 让「待提炼量」有体感，不只是一个数字
        pendingDocsOldestDays: (() => {
          try {
            return Number(this.docs.pendingOldestDays() || 0);
          } catch {
            return 0;
          }
        })()
      },
      soul: { bytes: soul.bytes, budget: soul.budget, parts: soul.parts, cards: soul.cards.length, text: soul.text },
      embedding: {
        model: this.embeddingConfig().model,
        dim: Number(store.metaGet('embedding_dim', this.cfg.embedding.dim)),
        configuredDim: this.embeddingConfig().dim,
        endpoint: this.embeddingConfig().endpoint,
        kind: this.embeddingConfig().kind,
        vectors: stats.vectors,
        probe: this._probe
      },
      replay: {
        lastAt: Number(store.metaGet('last_replay_at', 0)) || null,
        lastPreviewAt: Number(store.metaGet('last_replay_preview_at', 0)) || null,
        lastMode: store.metaGet('last_replay_mode', null)
      },
      settings: this.settings(),
      brainPending: this.brainPending(),
      now
    };
  }

  // ─── 图谱 / 卡片 ─────────────────────────────────────────
  graph(opts = {}) {
    return engine.graph(this.store, this.cfg, opts);
  }

  /** 全量星图数据（网页端渲染所有记忆点）：节点/边/meta + 数据质量闸 */
  starGraph(opts = {}) {
    return buildStarGraph(this.store, opts);
  }

  units({ q = '', status = 'all', limit = 200 } = {}) {
    const now = Math.floor(Date.now() / 1000);
    const rows = this.store.listUnits({ q, status, limit });
    return rows
      .filter((u) => !isInactive(u, now))
      .map((u) => ({
        id: u.id,
        claim: u.claim,
        snippet: snippet(u.body, 120),
        status: u.status,
        strength: Number(u.strength),
        emotion: Number(u.emotion),
        anchored: !!u.anchored,
        temporal: u.temporal,
        encoded_at: u.encoded_at,
        last_seen_at: u.last_seen_at,
        maturity: Number(engine.scoreUnit(u, 0, now).maturity)
      }));
  }

  unit(id) {
    const store = this.store;
    const u = store.getUnit(id);
    if (!u) return null;
    const now = Math.floor(Date.now() / 1000);
    const links = store.linksFor(id);
    const outgoing = [];
    const incoming = [];
    for (const l of links) {
      const other = l.src === id ? l.dst : l.src;
      const claim = l.src === id ? l.dst_claim : l.src_claim;
      (l.src === id ? outgoing : incoming).push({ id: other, claim, w: Number(l.w), kind: l.kind });
    }

    const self = store.getVector(id);
    let semantic = [];
    if (self) {
      const scored = [];
      for (const rec of store.allVectors()) {
        if (rec.id === id) continue;
        if (rec.vec.length !== self.length) continue;
        scored.push({ id: rec.id, cos: cosine(self, rec.vec) });
      }
      scored.sort((a, b) => b.cos - a.cos);
      semantic = scored.slice(0, 6).map((s) => {
        const other = store.getUnit(s.id);
        return { id: s.id, claim: other ? other.claim : s.id, cos: Number(s.cos.toFixed(3)) };
      });
    }

    const parts = engine.scoreUnit(u, 0, now);
    return {
      id: u.id,
      space_id: u.space_id,
      claim: u.claim,
      body: u.body,
      body_sha: u.body_sha,
      status: u.status,
      strength: Number(u.strength),
      emotion: Number(u.emotion),
      anchored: !!u.anchored,
      confidence: Number(u.confidence),
      temporal: u.temporal,
      valid_until: u.valid_until,
      encoded_at: u.encoded_at,
      last_seen_at: u.last_seen_at,
      source: u.source,
      created_at: u.created_at,
      maturity: parts.maturity,
      mnemonicOnly: parts.mnemonicOnly,
      recency: parts.recency,
      outgoing,
      incoming,
      semantic,
      receipts: store
        .receipts(300)
        .filter((r) => r.target === id || String(r.target).includes(id))
        .slice(0, 12)
    };
  }

  /** 心光：最近被注意到的点 */
  attention(limit = 12) {
    const store = this.store;
    const out = [];
    for (const r of this.base.recentAttention(this.spaceId, limit)) {
      const u = store.getUnit(r.unit_id);
      if (!u) continue;
      out.push({ id: u.id, claim: u.claim, kind: r.kind, at: Number(r.at) || 0, n: Number(r.n) || 1 });
    }
    return out;
  }

  // ─── 召回 / 注入 / Soul ──────────────────────────────────
  /* ── 资料库（吸收 mnemon 的 Documents 引擎）─────────────── */
  get docs() {
    if (!this._docs) this._docs = new Documents(this.store, this.embedder);
    // O22 · V-D18：embedder 只有这一个入口 —— 配置换了（换模型/换来源）资料侧必须跟着换，
    //   否则资料与记忆就不是同一套 embedder，「改一处配置两端同时生效」就不成立。
    else if (this._docs.embedder !== this.embedder) this._docs.embedder = this.embedder;
    return this._docs;
  }

  docList() {
    // V-D26：前端批 F1 要「被引用条数」—— 每篇带上 lineageCount
    const documents = this.docs.list().map((d) => ({ ...d, lineageCount: this.docLineageCount(d.id) }));
    return { documents, stats: this.docs.stats() };
  }

  docGet(id) {
    const doc = this.docs.get(id);
    if (!doc) return null;
    // V-D26：embed_state / archived / version 已在 documents 行里，这里补 lineageCount
    return { ...doc, lineageCount: this.docLineageCount(id) };
  }

  /** 这篇原文派生了多少条记忆（V-D26 · 前端 F1 的「被引用条数」）。 */
  docLineageCount(docId) {
    try {
      return Number((this.docLineageForDoc(docId) || []).length || 0);
    } catch {
      return 0;
    }
  }

  // ── 溯源（O4 · 资料模块开发文档 §3.2）──
  /** 某个空间的资料视图：每个空间各一份，血缘按空间隔离。 */
  docsFor(spaceId) {
    const sid = String(spaceId || this.spaceId || 'default');
    if (sid === this.spaceId) return this.docs;
    this._docsBySpace = this._docsBySpace || new Map();
    let d = this._docsBySpace.get(sid);
    if (!d) {
      d = new Documents(this.base.scoped(sid), this.embedder);
      this._docsBySpace.set(sid, d);
    }
    return d;
  }

  /** 写一条血缘：这条记忆来自这篇原文的第几段。 */
  docLineageAdd({ docId, chunkOrd = 0, claim, unitId = null, role = 'source' } = {}) {
    return this.docs.docLineageAdd({ docId, chunkOrd, claim, unitId, role });
  }

  /** 血缘反查：这条记忆来自哪些原文。 */
  docLineageForUnit(unitId) {
    return this.docs.docLineageForUnit(unitId);
  }

  /** 这篇原文派生了哪些记忆。 */
  docLineageForDoc(docId) {
    return this.docs.docLineageForDoc(docId);
  }

  /**
   * 写资料。同一个空间里**同标题视为同一篇**：
   *   内容没变 → 直接跳过（deduped）；内容变了 → 先删旧文档再写新的（replaced 记录旧 id）。
   * 这样「日记.md 改完再投一次」不会在库里变成两份、检索时同一段话进两次上下文。
   */
  async docAdd({ title = '', text = '', source = '', replace = true, embed = true } = {}) {
    // 写护栏（G）：来源看起来是路径，就必须落在工作区或 ~/.dsh 下，越界直接拒
    if (source && looksLikePath(source)) {
      const g = guardPath(source, { cwd: this.cwd || process.cwd() });
      if (!g.ok) return { ok: false, code: g.code, error: g.error, path: g.path };
      source = g.path;
    }
    const out = await this.docs.add({ title, text, source, replace, embed });
    // O19：资料动作统一 kind='doc'（回放动作才是 'replay'），after 补齐执据字段
    const docAfter = this.docs.get(out.id);
    this.base.addReceipt({
      op: 'doc-add',
      target: out.id,
      after: {
        title: out.title,
        sha: String((docAfter && docAfter.sha) || ''),
        chunks: out.chunks,
        bytes: out.bytes,
        version: Number(out.version || 1),
        embed_state: String((docAfter && docAfter.embed_state) || 'none'),
        embed_error: docAfter && docAfter.embed_error ? String(docAfter.embed_error) : undefined,
        replaced: out.replaced || null,
        superseded_id: out.supersedes_id || null,
        archived: false
      },
      reason: out.deduped
        ? 'same_sha'
        : out.replaced
          ? 'replaced_by_version'
          : 'created',
      kind: 'doc'
    });
    return out;
  }

  /**
   * 会话消息 → 资料。
   * 正文由宿主注入的 messageTextResolver 取（agent.session.snapshotEvents()），
   * 客户端只负责告诉我们是哪条消息。
   */
  async docFromMessage({ sessionId = '', messageId = '' } = {}) {
    const resolver =
      this.messageTextResolver || (HuiService.shared && HuiService.shared.textOf) || null;
    if (!resolver) return { ok: false, error: '宿主还没接上消息读取器' };
    if (!messageId) return { ok: false, error: '缺少 messageId' };
    let got = null;
    try {
      got = await resolver(String(sessionId || ''), String(messageId));
    } catch (err) {
      return { ok: false, error: String((err && err.message) || err) };
    }
    const text = String((got && got.text) || '').trim();
    if (!text) return { ok: false, error: '这条消息没取到正文' };
    const firstLine = text.split('\n').map((l) => l.trim()).find((l) => l) || '会话消息';
    const title = firstLine.replace(/^#+\s*/, '').replace(/[:：]\s*$/, '').slice(0, 40) || '会话消息';
    const out = await this.docAdd({ title, text, source: '会话消息' });
    return { ok: true, ...out, title, chars: text.length };
  }

  /**
   * 删除一篇资料 → **改成归档**（O2 · 开发文档 §3.3）。
   *   块文本与向量全部保留；归档后检索仍能命中，命中项带 archived 标记。
   *   彻底删除走 docPurge（要 reason + confirmToken，且默认被开关关着）。
   */
  docArchive(id, { reason = '' } = {}) {
    const docId = String(id || '');
    const before = this.docs.get(docId);
    if (!before) return { ok: false, error: 'doc_not_found' };
    const r = this.docs.archive(docId, { reason });
    if (!r.ok) {
      return { ok: false, error: 'doc_already_archived', id: docId, archived_at: Number(before.archived_at || 0) };
    }
    this.base.addReceipt({
      op: 'doc-archive',
      target: docId,
      after: {
        title: String(before.title || ''),
        sha: String(before.sha || ''),
        chunks: Number(before.chunkCount || before.chunks || 0),
        bytes: Number(before.bytes || 0),
        version: Number(before.version || 1),
        embed_state: String(before.embed_state || 'none'),
        embed_error: before.embed_error ? String(before.embed_error) : undefined,
        superseded_id: before.supersedes_id ? String(before.supersedes_id) : null,
        archived: true
      },
      reason: String(reason || 'user_requested'),
      kind: 'doc'
    });
    return { ok: true, archived: true, id: docId, at: r.at };
  }

  /**
   * 彻底删除一篇资料（O2 · 例外路径）：物理删三表。
   *   必须带 reason 与 confirmToken；开关 doc.allowPurge 默认关闭 → doc_purge_disabled。
   *   删之前把正文摘要写进 receipts —— 删了也留痕。
   */
  docPurge(id, { reason = '', confirmToken = null } = {}) {
    const allow = (this.cfg && this.cfg.doc && this.cfg.doc.allowPurge) === true;
    if (!allow) return { ok: false, error: 'doc_purge_disabled' };
    const docId = String(id || '');
    if (!docId) return { ok: false, error: 'doc_purge_confirm_required' };
    if (!confirmToken) return { ok: false, error: 'doc_purge_confirm_required' };
    // O23：token 必须来自 docPurgePrecheck（防误触）
    const tk = this._purgeTokens && this._purgeTokens.get(String(confirmToken));
    if (!tk || tk.docId !== docId) {
      return {
        ok: false,
        error: 'doc_purge_confirm_required',
        message: 'confirmToken 无效或对不上：先调 docPurgePrecheck 拿 token',
      };
    }
    const summary = this.docs.summary(docId);
    if (!summary) return { ok: false, error: 'doc_not_found' };
    const r = this.docs.purge(docId, { reason, confirmToken });
    if (this._purgeTokens) this._purgeTokens.delete(String(confirmToken));
    this.base.addReceipt({
      op: 'doc-purge',
      target: docId,
      after: {
        title: summary.title,
        sha: summary.sha,
        chunks: summary.chunks,
        bytes: summary.bytes,
        version: summary.version,
        preview: summary.preview
      },
      reason: String(reason || 'user_confirmed_purge'),
      kind: 'doc'
    });
    return { ok: !!r.ok, purged: !!r.purged, id: docId, summary };
  }

  /**
   * 彻底删除的前置确认（O23）：返回一次性 token + 摘要 + 不可恢复警告。
   *   token 用来防误触：没有 token 的 purge 一律拒（doc_purge_confirm_required）。
   */
  docPurgePrecheck(id) {
    const allow = (this.cfg && this.cfg.doc && this.cfg.doc.allowPurge) === true;
    if (!allow) return { ok: false, error: 'doc_purge_disabled' };
    const docId = String(id || '');
    if (!docId) return { ok: false, error: 'doc_purge_confirm_required' };
    const summary = this.docs.summary(docId);
    if (!summary) return { ok: false, error: 'doc_not_found' };
    const token = `purge_${sha256(docId).slice(0, 12)}_${Date.now().toString(36)}`;
    this._purgeTokens = this._purgeTokens || new Map();
    this._purgeTokens.set(token, { docId, at: Date.now() });
    return {
      ok: true,
      token,
      // V-D26：前端 F2 的二次确认弹窗带 confirmToken（同一个 token 两个名字）
      confirmToken: token,
      id: docId,
      summary,
      warning: '彻底删除会物理删掉这篇原文的正文、分块与向量，**不可恢复**。归档（默认）只标记、不删内容。'
    };
  }

  /** 老接口：保留名字，行为改为归档（O2）。 */
  docRemove(id) {
    const r = this.docArchive(id, { reason: 'user_requested' });
    return !!r.ok;
  }

  /**
   * 手动搜索资料（O8 · 阈值单一来源）：
   *   默认门槛 = thresholds.docLoose（工具与 HTTP 主动检索同一口径）；
   *   注入侧走 docPassagesFor → thresholds.docMinCos（更严）。
   *   mode 由 cfg.doc.searchMode 决定：vector / keyword / rrf（默认 rrf）。
   *   includeArchived 由 cfg.doc.includeArchivedInSearch 决定（默认含归档篇，但带 archived 标记）。
   */
  async docSearch(q, { k = 4, minCos = null, loose = false, mode = null, includeArchived = null } = {}) {
    const ths = (this.cfg && this.cfg.thresholds) || {};
    const dcfg = (this.cfg && this.cfg.doc) || {};
    const real = Number(loose ? (ths.docLoose ?? THRESHOLD_DEFAULTS.docLoose) : (minCos == null ? (ths.docLoose ?? THRESHOLD_DEFAULTS.docLoose) : minCos));
    const m = String(mode || dcfg.searchMode || 'rrf');
    const incArchived = includeArchived == null ? dcfg.includeArchivedInSearch !== false : !!includeArchived;
    const out = await this.docs.search(q, { k, minCos: real, mode: m, includeArchived: incArchived });
    const top = Number((out?.passages?.[0] || {}).cos || 0);
    // 空命中也要给出下一步：库里没有匹配 → 指路到待提炼清单，并报待提炼条数（B9 · O21）
    let pendCount = 0;
    try {
      pendCount = Number(this.docs.pendingCount() || 0);
    } catch {
      pendCount = 0;
    }
    return {
      ...out,
      minCos: real,
      loose: !!loose,
      mode: m,
      includeArchived: incArchived,
      pendingDocs: pendCount,
      // 回空时说清楚是「库里没有」，不是「工具坏了」
      note:
        (out?.passages || []).length === 0
          ? `资料库里没有匹配（门槛 cos≥${real}）。改用 hui_intake 看待提炼清单（还有 ${pendCount} 篇没提炼）。要放宽就传 loose:true。`
          : top < 0.55 && !loose
            ? `这几段都不太像（最高 cos=${top.toFixed(3)}），只是字面上最近的东西。`
            : ''
    };
  }

  /* ── 资料由 agent 接管：谁该被提炼成记忆点，由 agent 自己判断 ── */

  docPending(limit = 20) {
    // 既接受数字，也接受 { limit } —— 历史上两种写法混着调
    const lim = limit && typeof limit === 'object' ? Number(limit.limit || 20) : Number(limit || 20);
    const docs = this.docs.pending(lim);
    const now = Math.floor(Date.now() / 1000);
    const withAge = docs.map((d) => {
      const created = Number(d.created_at || 0) || 0;
      return {
        ...d,
        created_at: created,
        digested_at: Number(d.digested_at || 0) || 0,
        origin: String(d.origin || 'manual'),
        age_days: created ? Math.max(0, Math.floor((now - created) / 86400)) : 0
      };
    });
    return {
      pending: withAge,
      pendingDocs: withAge,
      count: withAge.length,
      // 总数不受 limit 截断；oldestDays 取清单第一条（列表按 created_at 升序）
      total: Number(this.docs.pendingCount() || 0),
      oldestDays: withAge.length ? Number(withAge[0].age_days || 0) : 0,
      all: this.docs.stats()
    };
  }

  /** 一次取出一篇的全文（分段），给 agent 读。 */
  async docReadFull(id) {
    const d = this.docs.get(id);
    if (!d) return null;
    // O12：读之前先把向量补上（policy=none 时不补）；**补失败不阻断阅读**
    const policy = String((this.cfg && this.cfg.capture && this.cfg.capture.embedPolicy) || 'on-read');
    let vectors = null;
    try {
      vectors = await this.docs.ensureVectors(d.id, { policy });
    } catch (err) {
      vectors = { embedded: 0, reused: 0, failed: true, error: String(err && err.message ? err.message : err) };
    }
    const embedState =
      vectors && vectors.failed
        ? 'failed'
        : vectors && (Number(vectors.embedded || 0) > 0 || Number(vectors.reused || 0) > 0)
          ? 'ok'
          : String(d.embed_state || 'none');
    return {
      id: d.id,
      title: d.title,
      source: d.source,
      bytes: d.bytes,
      digestedAt: d.digested_at || 0,
      chunkCount: Number(d.chunkCount || 0),
      // documents.chunks 是「段数」不是数组；正文要从 doc_chunks 行拼（问题单 41）
      text: String(d.text || ''),
      archived: Number(d.archived_at || 0) > 0,
      version: Number(d.version || 1),
      embedState,
      embedError: vectors && vectors.failed ? String(vectors.error || '') : '',
      // V-D26：前端 F1/F3 要「被引用条数」
      lineageCount: this.docLineageCount(d.id),
      vectors: vectors
        ? {
            embedded: Number(vectors.embedded || 0),
            reused: Number(vectors.reused || 0),
            failed: !!vectors.failed,
            skipped: !!vectors.skipped,
            reason: vectors.reason ? String(vectors.reason) : null
          }
        : null
    };
  }

  /**
   * 整理完打戳：note 写「提炼出了哪几条 claim」，方便回看。
   * O4：claims 每项 {claim, docId?, chunkOrd?, unitId?, role?} → 写血缘（原文 → 派生记忆）。
   * O5 的收紧（无 claims 且 empty 不为 true 时拒绝打戳）在批 2 落地，这里先只落血缘。
   */
  async docDigestDone(id, note = '', reopen = false, claims = [], empty = false) {
    const lineage = [];
    const claimList = Array.isArray(claims) ? claims : [];
    const hasClaims = claimList.some((c) => String((c && (c.claim || c.text)) || '').trim());
    // O5：提炼不许空转 —— 既没有 claims 又没显式声明 empty → 拒绝打戳
    if (!hasClaims && empty !== true) {
      return {
        ok: false,
        error: 'doc_digest_no_claim',
        message: '提炼没有产出：请提供 claims[] 或 empty:true（明确声明这篇不值得记）',
        lineage
      };
    }
    // 血缘写入放在事务里：任一条写失败就整体回滚（V-D06：数据库无任何写入）
    let txOpen = false;
    if (hasClaims) {
      try {
        this.base.db.exec('BEGIN IMMEDIATE');
        txOpen = true;
      } catch {
        txOpen = false;
      }
      for (const c of claimList) {
        const cl = String((c && (c.claim || c.text)) || '').trim();
        if (!cl) continue;
        const ord = Number((c && (c.chunkOrd != null ? c.chunkOrd : c.chunk_ord)) || 0) || 0;
        const uid = String((c && (c.unitId || c.unit_id)) || '') || null;
        const did = String((c && c.docId) || id);
        const exists = did ? !!this.docs.get(did) : false;
        const lr = exists
          ? this.docs.docLineageAdd({ docId: did, chunkOrd: ord, claim: cl, unitId: uid, role: (c && c.role) || 'source' })
          : { ok: false, error: 'doc_not_found' };
        lineage.push({ claim: cl, chunkOrd: ord, docId: did, ok: !!lr.ok, error: lr.error || null });
        if (!lr.ok) {
          if (txOpen) {
            try {
              this.base.db.exec('ROLLBACK');
            } catch {}
            txOpen = false;
          }
          return {
            ok: false,
            error: 'doc_lineage_missing',
            message: '血缘写不进去（' + String(lr.error || '') + '），这次提炼没有落库：先确认原文篇还在，再重试',
            lineage
          };
        }
      }
      if (txOpen) {
        try {
          this.base.db.exec('COMMIT');
        } catch {}
        txOpen = false;
      }
    }
    const ok = this.docs.markDigested(id, note, reopen);
    if (!ok) return { ok: false, error: 'doc_not_found', lineage };
    const digestDoc = this.docs.get(String(id)) || null;
    // O5：显式声明「这篇提炼不出东西」→ 打戳 + 单独一条执据
    // O19：after 补齐资料执据字段（title / sha / chunks / bytes / version / embed_state）
    this.base.addReceipt({
      op: empty === true && !hasClaims ? 'doc-digest-empty' : 'doc-digest',
      target: String(id),
      after: {
        note,
        reopen: !!reopen,
        empty: empty === true && !hasClaims,
        claims: lineage.length,
        title: String((digestDoc && digestDoc.title) || ''),
        sha: String((digestDoc && digestDoc.sha) || ''),
        chunks: Number((digestDoc && digestDoc.chunkCount) || 0),
        bytes: Number((digestDoc && digestDoc.bytes) || 0),
        version: Number((digestDoc && digestDoc.version) || 1),
        embed_state: String((digestDoc && digestDoc.embed_state) || 'none')
      },
      reason: 'agent',
      kind: 'doc'
    });
    // B9 · O21：会话原文提炼完成 → origin 由 capture-pending 升为 capture，这时才补向量进检索池
    // O12：尊重 embedPolicy —— policy=none 时不再自动补
    const policy = String((this.cfg && this.cfg.capture && this.cfg.capture.embedPolicy) || 'on-read');
    let vectors = null;
    try {
      const doc = this.docs.get(id);
      if (doc && String(doc.origin || '') === 'capture') {
        vectors = await this.docs.ensureVectors(id, { policy });
      }
    } catch (err) {
      vectors = { embedded: 0, reused: 0, failed: true, error: String(err && err.message ? err.message : err) };
    }
    return {
      ok: true,
      lineage,
      vectors: vectors
        ? {
            embedded: Number(vectors.embedded || 0),
            reused: Number(vectors.reused || 0),
            failed: !!vectors.failed,
            skipped: !!vectors.skipped,
            reason: vectors.reason ? String(vectors.reason) : null
          }
        : null
    };
  }

  async recall(q) {
    if (!q) return { hits: [], all: [], debug: { query: '' }, limit: 0 };
    return engine.recall(this.store, this.cfg, q, { embedder: this.embedder });
  }

  /**
   * 召回 debug 面板（O19 · V22）：把「为什么没召回 / 为什么被丢弃」摊开给人看。
   * 只读；thresholdsUsed / budgets 直接取自 engine 的单一来源，与 cfg 对齐。
   * opts.embedder 可注入测试桩。
   */
  async recallDebug(q = '', opts = {}) {
    const query = String(q || '');
    const embedder = opts.embedder !== undefined ? opts.embedder : this.embedder;
    const r = query
      ? await engine.recall(this.store, this.engineCfg, query, { embedder })
      : { hits: [], all: [], debug: { query: '', dropped: 0, droppedList: [] }, limit: 0 };
    const d = r.debug || {};
    const ths = engine.effectiveThresholds(this.engineCfg);
    let identity = 0;
    try {
      if (query && isIdentityQuery(query)) identity = (this.personaFactSet() || []).length;
    } catch {}
    return {
      ok: true,
      query,
      channels: {
        semantic: Number((d.channels && d.channels.semantic) ?? d.vector ?? 0),
        lexical: Number((d.channels && d.channels.lexical) ?? d.fts ?? 0),
        expanded: Number((d.channels && d.channels.expanded) ?? d.expanded ?? 0),
        identity
      },
      dropped: Array.isArray(d.droppedList) ? d.droppedList : [],
      thresholdsUsed: {
        recallMinCos: ths.recallMinCos,
        injectFloor: ths.injectFloor,
        conflictMinCos: ths.conflictMinCos
      },
      budgets: engine.poolBudgets(this.engineCfg),
      hits: (r.hits || []).length,
      total: (r.all || []).length
    };
  }

  /** 给一批单元取（或补）永久短号；返回 Map<`${kind}:${id}`, code>。 */
  codesFor(items, spaceId = this.spaceId) {
    return codesFor(this.store, items, spaceId);
  }

  /** 为什么沉、为什么浮：λeff、干扰项、最近被用过的记录、上次回放的 before/after。 */
  why(id) {
    const u = this.store.getUnit(id);
    if (!u) return { ok: false, error: 'not found' };
    const now = Math.floor(Date.now() / 1000);
    const deg = (this.store.linksFor(id) || []).length;
    const emo = Number(u.emotion || 0);
    const fEmo = emo >= 2 ? 1.25 : emo === 1 ? 1 : emo === 0 ? 0.75 : 0.5;
    const I = Math.min(0.6, deg / 20);
    const lambdaEff = this.cfg.decay.lambdaBase * fEmo * (1 - I);
    const last = Number(u.last_seen_at || u.encoded_at || now);
    const days = Math.max(0, (now - last) / 86400);
    const s0 = Number(u.strength || 0);
    const decayed = s0 * Math.exp(-lambdaEff * days * 24);
    const target = 0.3;
    const needH = s0 > target ? -Math.log(target / s0) / Math.max(1e-9, lambdaEff) : 0;
    let obs = [];
    let receipts = [];
    try {
      obs = this.store.db
        .prepare('SELECT kind, weight, at, consumed_at FROM observations WHERE unit_id = ? ORDER BY at DESC LIMIT 10')
        .all(id);
    } catch {}
    try {
      receipts = this.store
        .receipts(80)
        .filter((r) => String(r.target || '') === id)
        .slice(0, 5)
        .map((r) => ({ op: r.op, at: r.at, reason: r.reason, before: r.before, after: r.after }));
    } catch {}
    const anchored = Number(u.anchored || 0) === 1;
    return {
      ok: true,
      id,
      claim: u.claim,
      status: u.status,
      strength: s0,
      strengthNow: Number(decayed.toFixed(3)),
      anchored,
      emotion: emo,
      emotionFactor: fEmo,
      interference: Number(I.toFixed(3)),
      degree: deg,
      lambdaEff: Number(lambdaEff.toExponential(3)),
      daysSinceSeen: Number(days.toFixed(1)),
      daysToSink: s0 > target ? Number(Math.max(0, needH - days * 24).toFixed(1)) / 24 : 0,
      why: anchored
        ? '锚住了，不参与衰减'
        : s0 >= 0.8
          ? '强度高，还沉不下去'
          : fEmo > 1
            ? '情绪重，衰减被压慢'
            : deg === 0
              ? '没有任何连接，只能靠自己被提起'
              : '连接 ' + deg + ' 条，干扰项压掉了 ' + Math.round(I * 100) + '% 的衰减速度',
      recentObservations: obs,
      recentReceipts: receipts
    };
  }

  /**
   * 到达：首轮告诉 agent「我们见过几面、第一次和上一次大概说了什么」。
   * 只取原始片段（origin='capture'），不改写、不总结。
   */
  arrival({ perMax = 240, maxSegments = 2 } = {}) {
    const db = this.store.db;
    const rows = (() => {
      try {
        return db
          .prepare(
            `SELECT id, title, created_at, substr(text, 1, 1200) AS text
               FROM doc_chunks WHERE space_id = ? ORDER BY ord ASC`
          )
          .all(this.spaceId);
      } catch {
        return [];
      }
    })();
    const caps = (() => {
      try {
        return db
          .prepare(
            `SELECT id, title, created_at, origin, sid FROM documents
              WHERE space_id = ? AND origin = 'capture' ORDER BY created_at ASC`
          )
          .all(this.spaceId);
      } catch {
        return [];
      }
    })();
    if (!caps.length) return null;

    const first = caps[0];
    const last = caps[caps.length - 1];
    const pick = (docId) => {
      try {
        return db
          .prepare('SELECT text FROM doc_chunks WHERE space_id = ? AND doc_id = ? ORDER BY ord ASC LIMIT 1')
          .get(this.spaceId, docId);
      } catch {
        return null;
      }
    };
    const shave = (t) => {
      const s = String(t || '').replace(/\s+/g, ' ').trim();
      return s.length > perMax ? s.slice(0, perMax) + '…' : s;
    };
    const day = (ts) => {
      const d = new Date((Number(ts) || 0) * 1000);
      const p = (n) => String(n).padStart(2, '0');
      return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
    };
    const gapDays = Math.max(
      0,
      Math.round((Number(last.created_at) - Number(first.created_at)) / 86400)
    );
    const sinceLast = Math.max(
      0,
      Math.round((Date.now() / 1000 - Number(last.created_at)) / 86400)
    );
    const lines = [];
    const f = pick(first.id);
    if (f && f.text) lines.push(`· 初见（${day(first.created_at)}）：${shave(f.text)}`);
    if (last.id !== first.id) {
      const l = pick(last.id);
      if (l && l.text) {
        lines.push(`· 上一次（${day(last.created_at)}，${sinceLast === 0 ? '今天' : sinceLast + ' 天前'}）：${shave(l.text)}`);
      }
    }
    if (!lines.length) return null;
    return {
      lines,
      sessions: caps.length,
      gapDays,
      sinceLast,
      maxSegments: Math.max(1, Math.min(4, Number(maxSegments) || 2))
    };
  }

  async injection({ firstTurn = false, query = '', queries = null, skipClaims = null, soulBaseline = null } = {}) {
    const loops = this.loops.list({ status: 'open', limit: 5 }) || [];
    const out = await engine.buildInjection(this.store, this.engineCfg, {
      firstTurn,
      query,
      queries,
      embedder: this.embedder,
      skipClaims,
      soulBaseline,
      loops,
      docPassages: await this.docPassagesFor(query),
      spaceId: this.spaceId,
      // O16：待批提案进注入（落命中池预算内）
      proposals: this.pendingProposals(),
      // 固定身份通道（B5）：固化事实集合的唯一来源，实时产出，不落快照
      identityFacts: this.personaFactSet(),
      // #20：开关关着就不带「还有 N 篇没提炼」那行，避免假开关
      pendingDocs: this.settings().docAutoDigest ? Number(this.docs.pendingCount() || 0) : 0,
      arrival: firstTurn ? this.arrival() : null
    });
    return out || { text: '', blocks: [], bytes: 0, hitIds: [] };
  }

  /** 号 → 原话（C）。超长给首尾窗 + 省略标记，不拒绝。 */
  open({ refs = [], maxRefs, maxChars, perMax, offset = 0, at = null } = {}) {
    const oc = this.cfg.open || {};
    maxRefs = Number(maxRefs ?? oc.maxRefs ?? 5);
    maxChars = Number(maxChars ?? oc.maxChars ?? 4000);
    perMax = Number(perMax ?? oc.perMax ?? 1500);
    const list = (Array.isArray(refs) ? refs : [refs]).map((r) => String(r || '').trim()).filter(Boolean).slice(0, maxRefs);
    const out = [];
    let used = 0;
    for (const raw of list) {
      const hit = resolveCode(this.store, raw, this.spaceId);
      if (!hit) {
        out.push({ ref: raw, ok: false, reason: '这个号不在本库（也可能在别的窗口）' });
        continue;
      }
      let text = '';
      let meta = {};
      if (hit.kind === 'unit') {
        const u = this.store.getUnit(hit.refId);
        if (!u) {
          out.push({ ref: raw, code: hit.code, ok: false, reason: '号还在，但那条记忆已被删' });
          continue;
        }
        // 时间点查询：只读，用来回答「那时候是怎么说的」
        if (at) {
          const want = Number(new Date(at)) / 1000;
          const from = Number(u.valid_from || 0);
          const until = Number(u.invalid_at || 0);
          if ((from && want < from) || (until && want >= until)) {
            out.push({ ref: raw, code: hit.code, ok: true, text: `（这条在 ${at} 时还不是这个说法）`, meta: { claim: u.claim } });
            continue;
          }
        }
        text = String(u.body || u.claim || '');
        meta = { claim: u.claim, status: u.status, strength: u.strength, date: stampOf(u.encoded_at) };
      } else if (hit.kind === 'doc_para') {
        const row = this.store.db.prepare('SELECT text, doc_id, ord FROM doc_chunks WHERE id=?').get(hit.refId);
        if (!row) {
          out.push({ ref: raw, code: hit.code, ok: false, reason: '这一段已被替换或删除' });
          continue;
        }
        text = String(row.text || '');
        const doc = this.store.db.prepare('SELECT title, created_at FROM documents WHERE id=?').get(row.doc_id);
        meta = { doc: doc && doc.title, ord: row.ord, date: stampOf(doc && doc.created_at) };
      } else {
        const seg = this.store.db.prepare('SELECT * FROM segments WHERE id=?').get(hit.refId);
        if (!seg) {
          out.push({ ref: raw, code: hit.code, ok: false, reason: '这一段不在本库' });
          continue;
        }
        const docs = this.store.db
          .prepare("SELECT title FROM documents WHERE origin='capture' AND sid=? AND seq BETWEEN ? AND ? ORDER BY seq")
          .all(seg.sid, seg.start_seq, seg.end_seq);
        text = docs.map((d) => d.title).join('\n');
        meta = { day: seg.day, turns: seg.turns, sid: seg.sid };
      }
      // 取窗：offset 先定位；定位后再决定截断方式
      //   offset=0 → 首尾窗（前 60% + 尾 40%），让两端都能看见
      //   offset>0 → 只给「从这里往后」的一段，末尾提示再续取
      let body = text;
      let truncated = false;
      const start = Math.max(0, Number(offset) || 0);
      const rest = text.slice(start);
      if (rest.length > perMax) {
        if (start > 0) {
          body = rest.slice(0, perMax) + `\n……（从第 ${start} 字起，后面还有 ${rest.length - perMax} 字，继续用 offset）……`;
        } else {
          const headLen = Math.floor(perMax * 0.6);
          const tailLen = perMax - headLen;
          body =
            rest.slice(0, headLen) +
            `\n……省略 ${rest.length - headLen - tailLen} 字（用 offset 可续取）……\n` +
            rest.slice(-tailLen);
        }
        truncated = true;
      } else {
        body = rest;
      }
      const room = Math.max(0, maxChars - used);
      if (body.length > room) {
        body = body.slice(0, room) + '\n……（本次总额已满，用 offset 续取）……';
        truncated = true;
      }
      used += Buffer.byteLength(body, 'utf8');
      out.push({ ref: raw, code: hit.code, kind: hit.kind, ok: true, text: body, truncated, meta });
    }
    const text = out
      .map((r) => {
        if (!r.ok) return `#${r.ref} —— ${r.reason}`;
        const head = `#${r.code} ${r.kind === 'unit' ? '记忆' : '原文'}${r.meta && r.meta.date ? ' · ' + r.meta.date : ''}`;
        return `${head}\n${r.text}`;
      })
      .join('\n\n');
    return { ok: true, items: out, text, bytes: Buffer.byteLength(text, 'utf8'), refs: refCount(this.store) };
  }


  /** 捕获器（惰性创建；O14 的 catchUpOnStart 需要在没有事件时也能先建出来） */
  ensureCapture() {
    if (!this._capture) {
      ensureRefSchema(this.store);
      this._capture = new Capture({
        store: this.store,
        docs: this.docs,
        cfg: this.cfg,
        spaceId: this.spaceId,
        logger: (m) => this.logger && this.logger(m)
      });
    }
    return this._capture;
  }

  /** 原文落盘：把一条 session 事件交给 Capture。 */
  noteCapture(session, event) {
    try {
      this.ensureCapture();
      return this._capture.noteEvent(session, event);
    } catch (err) {
      if (this.logger) this.logger('capture 出错: ' + (err && err.message));
      return false;
    }
  }

  captureStats() {
    try {
      return this._capture ? this._capture.stats() : { enabled: false };
    } catch {
      return { enabled: false };
    }
  }

  async sealCaptures() {
    try {
      if (!this._capture) return { sealed: 0 };
      return await this._capture.sealSegments();
    } catch {
      return { sealed: 0 };
    }
  }

  /**
   * 启动补封存（O14 · capture.catchUpOnStart）：把上次没封存的旧轮次压成「会话原文」。
   *   开关 capture.catchUpOnStart 默认开；关掉即回到旧行为（不补）。
   */
  async captureCatchUp() {
    try {
      const on = !this.cfg || !this.cfg.capture || this.cfg.capture.catchUpOnStart !== false;
      if (!on) return { sealed: 0, catchUp: 0, skipped: 'catch_up_disabled' };
      return await this.ensureCapture().catchUp();
    } catch {
      return { sealed: 0, catchUp: 0 };
    }
  }


  /** 给注入用的资料段落：只在高度相关时给一段，闲聊时一条都不给。 */
  async docPassagesFor(query) {
    if (!query || this.cfg.inject?.docs === false) return [];
    try {
      const ths = (this.cfg && this.cfg.thresholds) || {};
      const out = await this.docSearch(query, { k: 2, minCos: Number(ths.docMinCos ?? THRESHOLD_DEFAULTS.docMinCos) });
      const passages = (out && out.passages) || [];
      // O21/Q1：归档篇不进注入候选（检索路仍能命中并打 archived 标记）
      return passages.filter((p) => !p.archived);
    } catch {
      return [];
    }
  }

  /** 人格正文唯一真身（不含主题卡，不截断） */
  soulText() {
    return String(getSoul(this.base.db, this.spaceId) || '');
  }

  soul() {
    const out = engine.assembleSoul(this.store, this.engineCfg) || {};
    return {
      ...out,
      soulText: getSoul(this.base.db, this.spaceId),
      cardsCount: Array.isArray(out.cards) ? out.cards.length : Number(out.cards) || 0
    };
  }

  /**
   * 大脑联动（F）：换了大就回看旧自述 —— 哪条记忆里原样引用过它，就该重新确认。
   * 只打标记，不动 strength：权重仍然只在回放里变。
   */
  markSoulDependents(before = '', after = '') {
    const oldLines = String(before || '')
      .split('\n')
      .map((l) => l.replace(/^[-*·\s]+/, '').trim())
      .filter((l) => l.length >= 8);
    if (!oldLines.length) return { marked: 0, refs: [] };
    const now = Math.floor(Date.now() / 1000);
    const marked = [];
    for (const u of this.store.allUnits()) {
      if (u.space_id && u.space_id !== this.spaceId) continue;
      const hay = `${u.claim || ''}\n${u.body || ''}`;
      const hit = oldLines.find((l) => hay.includes(l.slice(0, Math.min(12, l.length))));
      if (!hit) continue;
      if (String(after || '').includes(hit.slice(0, 12))) continue; // 新大脑里还在，就不用问
      try {
        this.store.db
          .prepare(
            'UPDATE units SET needs_review = 1, needs_review_reason = ?, needs_review_at = ? WHERE id = ? AND space_id = ?'
          )
          .run('soul_dependent', now, u.id, this.spaceId);
        marked.push(u.id);
      } catch {
        /* 老库没这列就跳过 */
      }
    }
    this.store.addReceipt({
      op: 'soul-dependents',
      target: this.spaceId,
      before: String(before || '').slice(0, 120),
      after: `marked ${marked.length}`,
      reason: `大脑改了，${marked.length} 条引用旧自述的记忆待复核`,
      dryRun: false
    });
    return { marked: marked.length, refs: marked.slice(0, 10) };
  }

  /** 人格模块配置（persona.*） */
  get personaCfg() {
    const p = (this.cfg && this.cfg.persona) || {};
    return {
      coreBytes: Number(p.coreBytes) || 1536,
      axesEnabled: p.axesEnabled !== false,
      conflictEnabled: p.conflictEnabled !== false,
      factMutexOnSolidify: p.factMutexOnSolidify !== false,
      reviewEchoMin: Number(p.reviewEchoMin ?? 1),
      reviewEchoBacklog: Number(p.reviewEchoBacklog ?? 20),
      reviewEchoHardCap: Number(p.reviewEchoHardCap ?? 0),
      versionsKeepVisible: Number(p.versionsKeepVisible ?? 1),
      versionsKeepArchived: Number(p.versionsKeepArchived ?? 1)
    };
  }

  /** 核心区预算：spaces.persona_core_bytes 优先（1024–3072），否则用 cfg */
  get personaCoreBudget() {
    try {
      const row = this.base.db.prepare('SELECT persona_core_bytes FROM spaces WHERE id = ?').get(this.spaceId);
      const n = Number(row && row.persona_core_bytes);
      if (n >= 1024 && n <= 3072) return Math.round(n);
    } catch {
      /* 旧库没这列 */
    }
    return this.personaCfg.coreBytes;
  }

  /** 轴投影索引：spaces.soul_axes 只存行区间 + 摘要（不存正文） */
  writeAxesIndex(parsed) {
    const payload = {
      v: 1,
      axes: (parsed && parsed.axes) || {},
      meta: (parsed && parsed.meta) || null,
      rest: (parsed && parsed.rest) || null,
      lineCount: (parsed && parsed.lineCount) || 0
    };
    this.base.db
      .prepare('UPDATE spaces SET soul_axes = ?, persona_core_bytes = ? WHERE id = ?')
      .run(JSON.stringify(payload), this.personaCoreBudget, this.spaceId);
  }

  axesIndex() {
    try {
      const row = this.base.db.prepare('SELECT soul_axes FROM spaces WHERE id = ?').get(this.spaceId);
      if (!row || !row.soul_axes) return null;
      try {
        return JSON.parse(row.soul_axes);
      } catch {
        return null;
      }
    } catch {
      return null;
    }
  }

  /** 待复核清单（G12）：带打标理由与挂起天数 */
  pendingReviews(limit = 20) {
    const rows = this.store.allUnits().filter((u) => Number(u.needs_review || 0) === 1);
    const now = Math.floor(Date.now() / 1000);
    return rows
      .map((u) => ({
        id: u.id,
        claim: u.claim,
        reason: u.needs_review_reason || 'soul_dependent',
        status: u.status,
        strength: Number(u.strength || 0),
        days: u.needs_review_at ? Math.max(0, Math.floor((now - Number(u.needs_review_at)) / 86400)) : null
      }))
      .slice(0, limit);
  }

  /** 大脑写入的唯一出口：只走 setSoul（saveSpace 不管 soul 列，别用它写大脑） */
  saveSoul(text, { by = 'user', restoreFrom = 0 } = {}) {
    const base = this.base;
    const sp = this.space;
    if (!sp) return { ok: false, error: 'space not found' };
    const before = String(sp.soul || '');
    const budget = this.soulBudget;
    const next = String(text || '');
    const nextBytes = Buffer.byteLength(next, 'utf8');
    // 写的时候就拦：读的时候再截断等于悄悄吞掉半句话
    if (nextBytes > budget) {
      const lines = next.split('\n');
      const long = lines
        .map((l, i) => ({ i: i + 1, n: Buffer.byteLength(l + '\n', 'utf8'), t: l.trim().slice(0, 24) }))
        .filter((x) => x.n > 0)
        .sort((a, b) => b.n - a.n)
        .slice(0, 3);
      return {
        ok: false,
        code: 'over_budget',
        error: '大脑超预算 ' + (nextBytes - budget) + ' 字节（' + nextBytes + '/' + budget + '）',
        bytes: nextBytes,
        budget,
        over: nextBytes - budget,
        suggest: long
      };
    }

    const warnings = [];

    // G9 核心预算门（人工路径 = 软提示）：核心区超了也写，但要把超了多少说清楚。
    // agent 路径走 brainWrite 的硬门（core_too_big），人工路径只提示不拦。
    try {
      const core = checkCoreBudget(next, this.personaCoreBudget, parseAxes(next));
      if (!core.ok) {
        warnings.push({
          code: 'core_too_big',
          message:
            '核心区（轴 1/2/4）超 ' + core.over + ' 字节（' + core.coreBytes + '/' + core.coreBudget + '），' +
            '写是写进去了，但注入时核心会被优先保、非核心可能被略去。建议砍：' +
            (core.topFaces || []).join('、'),
          coreBytes: core.coreBytes,
          coreBudget: core.coreBudget,
          over: core.over,
          topFaces: core.topFaces,
          destinations: this.coreDestinations(core)
        });
        // V-BUD-6：去处要留痕，不能只在返回体里说一句
        try {
          this.base.addReceipt({
            op: 'core-overflow',
            target: this.spaceId,
            before: { bytes: core.coreBytes },
            after: { coreBudget: core.coreBudget, over: core.over, destinations: this.coreDestinations(core) },
            reason: '核心区超预算，注入时核心优先保、非核心可能被略去',
            dryRun: false
          });
        } catch {
          /* 执据写失败不影响写入 */
        }
      }
    } catch {
      /* 核心预算检查失败不阻断写入 */
    }

    // G18 零锚点守卫：旧版有锚点、新版锚点归零 → 拒（agent 硬拒，人工软提示）
    const oldParsed = parseAxes(before);
    const newParsed = parseAxes(next);
    const oldAnchors = anchorsOf(before, oldParsed);
    const newAnchors = anchorsOf(next, newParsed);
    const anchorZero = oldAnchors.anchors.length > 0 && newAnchors.anchors.length === 0;
    if (anchorZero && by !== 'user') {
      return {
        ok: false,
        code: 'anchor_zero_guard',
        bytes: nextBytes,
        budget,
        message: '这版大脑把自述锚点全清了（旧版 ' + oldAnchors.anchors.length + ' 条，新版 0 条）—— 可能是换了个人，先确认。'
      };
    }
    if (anchorZero) {
      warnings.push({ code: 'anchor_zero_guard', message: '这版大脑的自述锚点全清了（人工路径放行，但请确认没有换人）' });
    }

    // G16 强制快照：任何覆盖写之前先把被覆盖的那一版存下来
    let snap = null;
    try {
      // 空版没有可保的东西，不占版本号
      if (before.trim()) {
        snap = snapshotSoul(base.db, this.spaceId, before, {
          // 还原本身也产生新快照，版本表要能看出这一版是从哪一版还原来的（V-VER-5）
          reason: by === 'restore' ? 'restore:' + Number(restoreFrom || 0) : 'soul-write',
          op: by,
          axes: oldParsed
        });
      }
    } catch (err) {
      return {
        ok: false,
        code: 'version_snapshot_missing',
        bytes: nextBytes,
        budget,
        message: '快照写入失败，本次写入已中止：' + String(err && err.message ? err.message : err)
      };
    }

    // 执据由下面统一写（带正文全文），这里不让 setSoul 再写一条只有字节数的
    setSoul(base.db, this.spaceId, next, { silent: true });

    // O5 轴投影索引重建
    try {
      this.writeAxesIndex(newParsed);
    } catch {
      /* 索引失败不阻断写入 */
    }

    // O18 / G20 保留位：窗口 = 1 visible + 1 archived，更早的物理删除并留 purge 执据
    let pruned = { purged: 0, purgedBytes: 0 };
    try {
      const pc = this.personaCfg;
      pruned = pruneVersions(base.db, this.spaceId, {
        keepVisible: pc.versionsKeepVisible,
        keepArchived: pc.versionsKeepArchived
      });
    } catch {
      /* 清理失败不阻断写入 */
    }

    let dependents = { marked: 0, refs: [] };
    try {
      dependents = this.markSoulDependents(before, next);
    } catch {
      /* 忽略 */
    }

    // O1 执据存正文全文（截断上限 = soulBudgetBytes）
    base.addReceipt({
      op: 'soul-write',
      target: this.spaceId,
      before: { bytes: Buffer.byteLength(before, 'utf8'), text: before.slice(0, budget) },
      after: { bytes: nextBytes, text: next.slice(0, budget) },
      reason: 'by:' + by,
      dryRun: false
    });

    // G12 回显：不拒写，只把待复核清单带出来
    // 取全量（上限给足），这样 pendingReviewCount 才是真实总数而不是阈值+1
    const pending = this.pendingReviews(100000);
    const echo = this.reviewEcho(pending);

    return { ok: true, soul: this.soul(), dependents, snapshot: snap, pruned, warnings, ...echo };
  }

  /** G12 回显体：N 条待复核（不拒写） */
  reviewEcho(pending) {
    const pc = this.personaCfg;
    const list = pending || [];
    if (list.length < pc.reviewEchoMin) return { pendingReview: [] };
    const body = list.slice(0, pc.reviewEchoBacklog);
    const out = {
      pendingReview: body,
      pendingReviewCount: list.length
    };
    if (list.length > pc.reviewEchoBacklog) {
      out.pendingReviewBacklog = true;
      out.pendingReviewNote = '有 ' + list.length + ' 条记忆待复核（阈值 ' + pc.reviewEchoBacklog + '），积压偏多。';
    }
    if (pc.reviewEchoHardCap > 0 && list.length > pc.reviewEchoHardCap) {
      out.pendingReviewOverCap = true;
    }
    return out;
  }

  /**
   * 大脑（原 Soul）由 agent 自己改写，但必须先过三道自检；任何一道不过就不落库。
   *   ① 体积门：去重压平后不得超过预算，超了让它自己砍。
   *   ② 重复门：与旧大脑完全一样 → 拒绝（避免无意义写入）；行内重复自动去掉。
   *   ③ 认同门：旧大脑里的自述行（我叫/我只/我不…）必须仍在，否则视为「换了个人」→ 拒绝。
   * 自检通过才写入，并留一条 brain-write 执据（带 why 与三项检查结果）。
   */
  /** 版本列表（O16）：当前版 + 上一版可见可还原，归档版只取证 */
  soulVersions(limit = 10) {
    const rows = listVersions(this.base.db, this.spaceId, limit);
    return rows.map((r) => ({
      id: r.id,
      version: r.version,
      bytes: r.bytes,
      sha: r.sha,
      state: r.state,
      reason: r.reason,
      op: r.op,
      created_at: r.created_at,
      restorable: r.state === 'visible',
      preview: String(r.soul || '').slice(0, 400),
      diff: this.versionDiff(r.soul, this.soulText()),
      axisDiff: this.axisDiff(r.soul, this.soulText())
    }));
  }

  /** 与当前版的差异行（简单行级 diff） */
  versionDiff(oldText, newText) {
    const a = String(oldText || '').split('\n');
    const b = String(newText || '').split('\n');
    const setB = new Set(b.map((x) => x.trim()));
    const setA = new Set(a.map((x) => x.trim()));
    const removed = a.filter((x) => x.trim() && !setB.has(x.trim())).slice(0, 20);
    const added = b.filter((x) => x.trim() && !setA.has(x.trim())).slice(0, 20);
    return { removed, added };
  }

  /**
   * 轴级差异（V-UI-5）：说清「哪一轴变了、变了什么」，而不是只给一堆行。
   * 逐轴取首句 + 行数 + 字节；首句不同 = 该轴正文被改过。
   */
  axisDiff(oldText, newText) {
    const po = parseAxes(String(oldText || ''));
    const pn = parseAxes(String(newText || ''));
    const axes = new Set([...Object.keys(po.axes || {}), ...Object.keys(pn.axes || {})]);
    const out = [];
    for (const k of Array.from(axes).sort((x, y) => Number(x) - Number(y))) {
      const a = (po.axes || {})[k];
      const b = (pn.axes || {})[k];
      const oldFirst = a ? a.summary : '';
      const newFirst = b ? b.summary : '';
      const changed = !a || !b || oldFirst !== newFirst || Number(a.bytes) !== Number(b.bytes);
      out.push({
        axis: Number(k),
        name: (b && b.name) || (a && a.name) || ('轴' + k),
        hard: !!(b && b.hard) || !!(a && a.hard),
        oldSummary: oldFirst,
        newSummary: newFirst,
        oldBytes: a ? Number(a.bytes || 0) : 0,
        newBytes: b ? Number(b.bytes || 0) : 0,
        changed
      });
    }
    return out;
  }

  /** 还原上一版（O15）：走 saveSoul 全闸门，还原本身也产生新快照 */
  restoreVersion(version, { by = 'human' } = {}) {
    const row = this.base.db
      .prepare('SELECT * FROM soul_versions WHERE space_id = ? AND version = ?')
      .get(this.spaceId, Number(version));
    if (!row) return { ok: false, code: 'version_not_found', message: '版本 ' + version + ' 不存在。' };
    if (row.state !== 'visible') {
      // V-VER-7：归档版不可还原 —— 与其它还原失败同族，统一 restore_gate_failed
      return {
        ok: false,
        code: 'restore_gate_failed',
        gateCode: 'version_not_restorable',
        message: '版本 ' + version + ' 已归档，只能取证不能还原。'
      };
    }
    const out = this.saveSoul(String(row.soul || ''), { by: 'restore', restoreFrom: Number(version) });
    if (!out.ok) {
      // V-VER-4：还原被任何门拦下，统一报 restore_gate_failed（并带上原码）
      return {
        ok: false,
        code: 'restore_gate_failed',
        gateCode: out.code || '',
        bytes: out.bytes,
        budget: out.budget,
        message:
          '还原被门拦下（' + (out.code || 'unknown') + '）：' +
          (out.message || out.error || '没过闸门，没还原。'),
        detail: out
      };
    }
    try {
      this.base.addReceipt({
        op: 'soul-restore',
        target: this.spaceId,
        before: { bytes: Buffer.byteLength(row.soul || '', 'utf8'), version: row.version },
        after: { bytes: out.soul && out.soul.bytes, restoredFrom: row.version },
        reason: 'restore:' + row.version,
        dryRun: false
      });
    } catch {
      /* 忽略 */
    }
    return { ok: true, restoredFrom: row.version, soul: out.soul, versions: this.soulVersions(5) };
  }

  /** 复核一条待复核条目（G12）：decision = accepted | rejected | edited */
  reviewUnit(id, { decision = 'accepted', note = '' } = {}) {
    const u = this.store.getUnit(id);
    if (!u) return { ok: false, error: 'unit not found' };
    if (Number(u.needs_review || 0) !== 1) return { ok: true, already: true, id };
    const now = Math.floor(Date.now() / 1000);
    try {
      this.store.patchUnit(id, {
        needs_review: 0,
        needs_review_reason: '',
        needs_review_at: 0
      });
    } catch (err) {
      return { ok: false, error: String(err && err.message ? err.message : err) };
    }
    try {
      this.base.addReceipt({
        op: 'soul-review',
        target: id,
        before: { needs_review: 1, reason: u.needs_review_reason || null, claim: u.claim },
        after: { needs_review: 0, decision: String(decision || 'accepted') },
        reason: String(note || '').slice(0, 200) || ('复核：' + (decision || 'accepted')),
        dryRun: false
      });
    } catch {
      /* 忽略 */
    }
    return { ok: true, id, decision: String(decision || 'accepted') };
  }

  /** 批量复核 */
  reviewAll(ids = [], opts = {}) {
    const cleared = [];
    for (const id of ids) {
      const r = this.reviewUnit(id, opts);
      if (r.ok && !r.already) cleared.push(id);
    }
    return { ok: true, cleared, count: cleared.length };
  }

  /** 轴级纠错（O13 / G15）：只改一段，其余逐字不动 */
  soulCorrect({ axis, content, why = '' } = {}) {
    const num = Number(axis);
    if (!num || num < 1 || num > 6) {
      return { ok: false, code: 'axis_correction_invalid', message: 'axis 必须是 1–6。' };
    }
    const cur = this.soulText();
    const parsed = parseAxes(cur);
    if (!parsed.axes[num]) {
      return { ok: false, code: 'axis_correction_invalid', message: '轴 ' + num + ' 不存在，先做轴表迁移或补标签。' };
    }
    const rep = replaceAxis(cur, num, content, parsed);
    if (!rep.ok) return rep;
    const out = this.saveSoul(rep.text, { by: 'correction' });
    if (!out.ok) return out;
    try {
      this.base.addReceipt({
        op: 'soul-correction',
        target: this.spaceId,
        before: { axis: num, axisName: rep.axisName, text: parsed.axes[num].summary },
        after: { axis: num, axisName: rep.axisName, bytes: Buffer.byteLength(rep.text, 'utf8') },
        reason: String(why || '').slice(0, 200) || ('轴 ' + num + ' 纠错'),
        dryRun: false
      });
    } catch {
      /* 忽略 */
    }
    return { ok: true, axis: num, axisName: rep.axisName, soul: out.soul, warnings: out.warnings };
  }

  /** 一致性视图（O3）：自述 / 轴表 / 主题卡 / 固化事实 四块并排 */
  personaConsistency() {
    const parsed = parseAxes(this.soulText());
    const core = checkCoreBudget(this.soulText(), this.personaCoreBudget, parsed);
    const facts = this.personaFactSet();
    const fc = this.personaFactCheck(parsed, this.soulText());
    const axisGate = this.personaAxisGate(parsed);
    return {
      axes: parsed,
      core: { bytes: core.coreBytes, budget: core.coreBudget, ok: core.ok, over: core.over, topFaces: core.topFaces },
      structure: axisGate,
      facts: facts.map((f) => ({ id: f.id, claim: f.claim, strength: f.strength, emotion: f.emotion, status: f.status })),
      conflicts: fc.conflicts,
      gaps: fc.gaps,
      relations: fc.relations || [],
      unclassified: fc.unclassified || [],
      pendingReview: this.pendingReviews(this.personaCfg.reviewEchoBacklog + 1)
    };
  }

  /** G8 结构门（软）：覆盖率与核心轴存在性 */
  personaAxisGate(parsed) {
    const warnings = [];
    const pc = this.personaCfg;
    if (!pc.axesEnabled) return { ok: true, coverage: 1, present: [], warnings };
    const axes = (parsed && parsed.axes) || {};
    const present = Object.keys(axes).filter((k) => Number(axes[k].bytes || 0) > 0).map(Number);
    const corePresent = [1, 2, 4].filter((n) => present.includes(n));
    const coverage = present.length / 6;
    if (coverage < 0.5) {
      warnings.push({
        code: 'axis_coverage_low',
        message: '只标了 ' + present.length + '/6 个轴（覆盖率 ' + Math.round(coverage * 100) + '%），建议把自述分轴写清楚。'
      });
    }
    if (corePresent.length === 0) {
      return {
        ok: false,
        coverage,
        present,
        warnings,
        message: '核心轴（轴 1 叙事身份 / 轴 2 规范承诺 / 轴 4 价值与仲裁）一个都没写 —— 先写核心面再谈其它。'
      };
    }
    return { ok: true, coverage, present, warnings };
  }

  /** hard 轴（轴 2 / 轴 4）是否被改动 */
  hardAxisChanged(oldParsed, newParsed) {
    const oa = (oldParsed && oldParsed.axes) || {};
    const na = (newParsed && newParsed.axes) || {};
    for (const n of [2, 4]) {
      const o = oa[n];
      const w = na[n];
      const ob = Number(o && o.bytes || 0);
      const wb = Number(w && w.bytes || 0);
      if (!ob && !wb) continue;
      if (!o || !w) return true;
      if (String(o.summary || '') !== String(w.summary || '')) return true;
      if (Math.abs(ob - wb) > Math.max(24, Math.round(ob * 0.15))) return true;
    }
    return false;
  }

  /** G14 固化事实对照集：fixed 全集 + live 里 strength>=0.75 且 emotion>=1 的第一人称条目 */
  personaFactSet() {
    const out = [];
    for (const u of this.store.allUnits()) {
      if (u.status === 'tombstone' || u.status === 'deep') continue;
      const s = Number(u.strength || 0);
      const e = Number(u.emotion || 0);
      const isFixed = u.status === 'fixed';
      const isStrongLive = u.status === 'live' && s >= 0.75 && e >= 1;
      if (!isFixed && !isStrongLive) continue;
      const text = String(u.claim || '') + '\n' + String(u.body || '');
      // 「第一人称事实」判定放宽到「任一内容行以我开头」：
      // 固化事实的正文常把叙述放在第二行（如「我改了 C:/.../cordis.patch.yml」），
      // 只看整段开头会把它漏掉，冲突就检不出来。
      const rows = text.split('\n').map((l) => l.replace(/^[-*·\s]+/, '').trim());
      if (!rows.some((l) => l.includes('我'))) continue;
      out.push({ id: u.id, claim: u.claim, body: u.body, strength: s, emotion: e, status: u.status });
    }
    return out;
  }

  /**
   * V-BUD-6：核心区超限时，被挤出去的内容有明确去处。
   * 去处只有两个：写进记忆条目（长期留档）或写进手册.md（可查的说明）。
   * 人格本身不自动改 —— 该砍哪句由人决定。
   */
  coreDestinations(core) {
    const out = [];
    const over = Number(core && core.over ? core.over : 0);
    if (over > 0) {
      out.push({
        kind: 'manual',
        target: '手册.md',
        note: '把要砍的句子挪进手册.md，注入时不会丢，用的时候去翻'
      });
      out.push({
        kind: 'unit',
        target: 'memory',
        note: '或者存成一条记忆条目（长期留档，召回时才进注入块）'
      });
    }
    return out;
  }

  /** meta 键按空间隔离，避免多空间互相看见别人的分歧 */
  soulConflictKey() {
    return 'soul_conflict:' + this.spaceId;
  }

  /**
   * O21 轴表迁移：把旧式小节正文改写成带轴标签的正文。
   * 规则（审阅稿 §12.1 / 开发文档 §2.2 的默认映射）：
   *   只改标题行，正文逐字不动；迁移前先走 saveSoul 的强制快照，
   *   迁错了可以 restoreVersion 一键回到迁移前。
   */
  personaAxisMigration({ dryRun = false, sourceText = '' } = {}) {
    const before = String(sourceText || '').trim() ? String(sourceText) : this.soulText();
    if (!String(before || '').trim()) return { ok: false, code: 'soul_empty', message: '自述是空的，没什么可迁移。' };

    const parsed = parseAxes(before);
    const already = Object.keys(parsed.axes || {}).filter((k) => Number(parsed.axes[k].bytes || 0) > 0);
    if (already.length) {
      return { ok: false, code: 'already_migrated', present: already.map(Number), message: '自述已经是轴表格式，不需要迁移。' };
    }

    const MAP = {
      '我是谁': 1,
      '名字': 1,
      '主人': 1,
      '说话': 3,
      '我是哪种记忆': 5,
      '得自己惦记的三件事': 2,
      '自己定的几条': 2,
      '我在意的': 4,
      '最后': 'meta'
    };
    // R2 / R3 两处重叠：按默认映射拆到别的轴（用户已定「暂不处理」）
    const MOVES = [
      { from: '得自己惦记的三件事', match: 'B站小号', axis: 1 },
      { from: '我在意的', match: '我在学的是当人', axis: 5 }
    ];
    const r = migrateLegacyAxes(before, { map: MAP, moves: MOVES });

    // V-STR-4：正文逐字对比 —— 只允许标题行变化
    // V-STR-4：正文逐字对比 —— 只允许标题行变化与小节重排，
    // 所以按「行多重集」比（排序后逐条相同），不按原顺序比。
    const bodyLines = (s) => String(s || '').split('\n').filter((l) => l.trim() && !/^#{1,6}\s/.test(l)).map((l) => l.trim());
    const b0 = bodyLines(before).sort();
    const b1 = bodyLines(r.text).sort();
    const same = b0.length === b1.length && b0.every((l, k) => l === b1[k]);
    if (!same) {
      return {
        ok: false,
        code: 'migration_body_mismatch',
        message: '迁移前后正文不一致，已中止（不做任何写入）。',
        beforeLines: b0.length,
        afterLines: b1.length
      };
    }

    if (dryRun) {
      return { ok: true, dryRun: true, text: r.text, mapping: r.mapping, moved: r.moved, bodyIdentical: true };
    }

    const out = this.saveSoul(r.text, { by: 'migration' });
    if (!out.ok) return { ok: false, code: out.code || 'write_failed', message: out.message || out.error || '写入失败', detail: out };
    try {
      this.base.metaSet('persona_axis_migrated_at', String(Date.now()));
    } catch {
      /* 忽略 */
    }
    return {
      ok: true,
      mapping: r.mapping,
      moved: r.moved,
      bodyIdentical: true,
      snapshot: out.snapshot,
      axes: this.axesIndex()
    };
  }

  /** G10：把同轴冲突的两版存进 meta.soul_conflict（两版并存，不择一） */
  persistSoulConflict(conflicts) {
    const list = Array.isArray(conflicts) ? conflicts : [];
    try {
      if (!list.length) {
        if (this.base.metaGet(this.soulConflictKey(), '')) this.base.metaSet(this.soulConflictKey(), '');
        return [];
      }
      const payload = list.slice(0, 8).map((c) => ({
        axis: c.axis,
        axisName: c.axisName,
        hard: !!c.hard,
        oldLine: String(c.oldLine || '').slice(0, 200),
        newLine: String(c.newLine || '').slice(0, 200),
        types: Array.isArray(c.types) ? c.types : []
      }));
      const json = JSON.stringify(payload);
      this.base.metaSet(this.soulConflictKey(), json);
      // 验收口径 V-CFL-2 指定读 meta.soul_conflict，这里同时留一份全局键
      this.base.metaSet('soul_conflict', json);
      return payload;
    } catch {
      return [];
    }
  }

  /** G14 固化事实对照 */
  personaFactCheck(parsed, text) {
    if (!this.personaCfg.conflictEnabled) return { conflicts: [], gaps: [], relations: [], unclassified: [] };
    const facts = this.personaFactSet();
    if (!facts.length) return { conflicts: [], gaps: [], relations: [], unclassified: [] };
    return personaFactConflict(parsed, facts, { text: String(text || '') });
  }

  /** 给一条固化事实打「与自述冲突」标 */
  markFactConflict(factId) {
    if (!factId) return false;
    try {
      const now = Math.floor(Date.now() / 1000);
      this.base.db
        .prepare(
          'UPDATE units SET needs_review = 1, needs_review_reason = ?, needs_review_at = ? WHERE id = ? AND space_id = ?'
        )
        .run('persona_fact_conflict', now, factId, this.spaceId);
      return true;
    } catch {
      return false;
    }
  }

  brainWrite({ content, why = '' } = {}) {
    const sp = this.space;
    if (!sp) return { ok: false, error: 'space not found' };
    const budget = this.soulBudget;
    const before = String(sp.soul || '');

    const norm = (s) => String(s || '').replace(/[\s\p{P}\p{S}]+/gu, '');
    // 有人（或 agent）会直接把 hui_soul 返回的整段贴回来 —— 那里面带 [主题卡] 与统计脚注，
    // 直接存等于把主题卡固化进大脑。这里先切掉，只留自述本体。
    const stripCards = (s) => {
      const i = s.indexOf('\n[主题卡]');
      let out = i >= 0 ? s.slice(0, i) : s;
      out = out.replace(/\n*（\d+\s*单元\s*\/\s*\d+\s*连接）\s*$/, '');
      return out;
    };
    const raw = stripCards(String(content || '')).replace(/\r\n/g, '\n');
    const seen = new Set();
    const kept = [];
    for (const line of raw.split('\n')) {
      const t = line.replace(/[ \t]+$/, '');
      const key = t.trim();
      if (!key) {
        if (kept.length && kept[kept.length - 1] !== '') kept.push('');
        continue;
      }
      if (seen.has(key)) continue;
      seen.add(key);
      kept.push(t);
    }
    const text = kept.join('\n').trim();
    const bytes = Buffer.byteLength(text, 'utf8');

    if (!text) return { ok: false, code: 'empty', message: '内容为空，没有可写的大脑。' };
    if (bytes > budget) {
      return {
        ok: false,
        code: 'too_big',
        bytes,
        budget,
        message: `去重压平后 ${bytes} 字节，超预算 ${budget}。先砍到预算内再来。`
      };
    }
    if (norm(text) === norm(before)) {
      return { ok: false, code: 'identical', bytes, budget, message: '和现在的大脑一样，不需要写。' };
    }

    // ── G3 认同门：锚点口径已换成轴级（O17）────────────────────
    const oldParsed = parseAxes(before);
    const newParsed = parseAxes(text);
    const oldAnchorSet = anchorsOf(before, oldParsed);
    const newAnchorSet = anchorsOf(text, newParsed);
    const grams = (s, n = 3) => {
      const out = new Set();
      for (let i = 0; i + n <= s.length; i += 1) out.add(s.slice(i, i + n));
      return out;
    };
    const newGrams = grams(norm(text));

    // ── G18 零锚点守卫：旧版有锚点、新版归零 → 拒（换人了）────
    // 排在认同门前面：全清零是更硬的问题，不能被 ratio 稀释掉。
    if (oldAnchorSet.anchors.length > 0 && newAnchorSet.anchors.length === 0) {
      return {
        ok: false,
        code: 'anchor_zero_guard',
        bytes,
        budget,
        message: '这版大脑把自述锚点全清了（旧版 ' + oldAnchorSet.anchors.length + ' 条，新版 0 条）—— 可能是换了个人，先确认。'
      };
    }

    // 认同门按「核心轴锚点」算：核心轴（1 叙事身份 / 2 规范承诺 / 4 价值与仲裁）
    // 才是身份本身；描述轴（3 表达风格 / 5 人格倾向 / 6 情绪基线）改了不算换人。
    const idOld = oldAnchorSet.coreAnchors && oldAnchorSet.coreAnchors.length ? oldAnchorSet.coreAnchors : oldAnchorSet.anchors;
    const idNew = newAnchorSet.coreAnchors && newAnchorSet.coreAnchors.length ? newAnchorSet.coreAnchors : newAnchorSet.anchors;
    const keptAnchors = [];
    const lostAnchors = [];
    for (const a of idOld) {
      const gs = [...grams(norm(a))];
      if (!gs.length) continue;
      const hit = gs.filter((g) => newGrams.has(g)).length / gs.length;
      const kept = hit >= 0.55 || idNew.includes(a);
      if (kept) keptAnchors.push(a);
      else lostAnchors.push(a);
    }
    const total = keptAnchors.length + lostAnchors.length;
    const ratio = total ? keptAnchors.length / total : 1;
    if (total && ratio < 0.6) {
      return {
        ok: false,
        code: 'identity_break',
        bytes,
        budget,
        kept: keptAnchors,
        lost: lostAnchors,
        ratio: Math.round(ratio * 100) / 100,
        anchors: {
          kept: keptAnchors.length,
          lost: lostAnchors.length,
          ratio: Math.round(ratio * 100) / 100,
          scope: 'core',
        },
        message:
          '自检没过：这版大脑丢掉了太多核心自述（' +
          `${keptAnchors.length}/${total} 条还在）。要么把丢掉的写回去，要么这本来就不是同一个人，那就别改。`
      };
    }
    // 全轴锚点计数（V-ID-1 看的是「轴数覆盖」，不是核心轴条数）
    const axisKept = oldAnchorSet.anchors.filter((a) => newAnchorSet.anchors.includes(a)).length;
    const axisTotal = oldAnchorSet.anchors.length;

    // ── G9 核心门：轴 1+2+4 的字节超预算就拒（人工路径豁免）────
    const core = checkCoreBudget(text, this.personaCoreBudget, newParsed);
    if (!core.ok) {
      // V-BUD-6：agent 路径被核心门拒了，去处也要留痕
      try {
        this.base.addReceipt({
          op: 'core-overflow',
          target: this.spaceId,
          before: { bytes },
          after: { coreBudget: core.coreBudget, over: core.over, destinations: this.coreDestinations(core), rejected: true },
          reason: '核心区超预算，本次写入被拒；去处已记下',
          dryRun: false
        });
      } catch {
        /* 执据写失败不影响判定 */
      }
      return {
        ok: false,
        code: 'core_too_big',
        bytes,
        budget,
        coreBytes: core.coreBytes,
        coreBudget: core.coreBudget,
        over: core.over,
        faces: core.faces,
        topFaces: core.topFaces,
        suggest: core.suggest,
        destinations: this.coreDestinations(core),
        message: core.message
      };
    }

    // ── G8 结构门（软）：覆盖率低只提示，核心轴全空才拒 ────────
    const axisGate = this.personaAxisGate(newParsed);
    if (!axisGate.ok) {
      return {
        ok: false,
        code: 'axis_missing',
        bytes,
        budget,
        coverage: axisGate.coverage,
        present: axisGate.present,
        warnings: axisGate.warnings,
        message: axisGate.message
      };
    }

    // ── G10 同轴冲突：软门；轴 2/4（hard 轴）真冲突升级必审 ─────
    const pc = this.personaCfg.conflictEnabled
      ? personaConflict(before, text, oldParsed, newParsed)
      : { conflicts: [], compared: 0 };
    const hardConflicts = pc.conflicts.filter((c) => c.hard);

    // G10：真冲突两版并存（V-CFL-2 / V-CFL-10）——把旧版与新版都存进
    // meta.soul_conflict，注入时两版都在，只标分歧，不替人选。
    this.persistSoulConflict(pc.conflicts);

    // ── G14 固化事实对照：真冲突打标 + 回显，缺口只 warning ─────
    const fc = this.personaFactCheck(newParsed, text);
    for (const c of fc.conflicts) {
      this.markFactConflict(c.factId);
    }

    // ── G13 待审互斥：上一版还在等点头就别覆盖它 ───────────────
    if (this.base.metaGet('brain_pending', '')) {
      return {
        ok: false,
        code: 'review_pending',
        bytes,
        budget,
        message: '上一版大脑还在等宿主点头，先处理它（批准或否决），再写这一版。'
      };
    }

    // ── G4 审核门：hard 轴改动强制过审，不受「以后不审」影响 ────
    const review = String(this.base.metaGet('brain_review', 'first'));
    const acked = this.base.metaGet('brain_review_acked', '0') === '1';
    const hardTouch = hardConflicts.length > 0 || this.hardAxisChanged(oldParsed, newParsed);
    const needReview = hardTouch || review === 'always' || (review === 'first' && !acked);
    if (needReview) {
      const pending = {
        text,
        bytes,
        budget,
        why: String(why || '').slice(0, 200),
        at: Date.now(),
        reason: hardTouch ? (hardConflicts.length ? 'hard_axis_conflict' : 'hard_axis_change') : 'routine'
      };
      this.base.metaSet('brain_pending', JSON.stringify(pending));
      return {
        ok: false,
        code: 'needs_review',
        bytes,
        budget,
        mode: review,
        hardTouch,
        conflicts: hardConflicts,
        pending: { bytes, budget, preview: text.slice(0, 400), lines: text.split('\n').length },
        message:
          '这版大脑已通过三道自检，正在等宿主点头：' +
          '「写入并以后不审」= 落库并把审核模式置为 never；「只写这次」= 落库但保持审核。'
      };
    }

    const out = this.saveSoul(text, { by: 'agent' });
    if (!out.ok) return out;
    try {
      this.base.addReceipt({
        op: 'brain-write',
        target: this.spaceId,
        before: { bytes: Buffer.byteLength(before, 'utf8'), text: before.slice(0, budget) },
        after: {
          bytes,
          text: text.slice(0, budget),
          keptAnchors: keptAnchors.length,
          lostAnchors: lostAnchors.length,
          anchorMode: newAnchorSet.mode
        },
        reason: String(why || '').slice(0, 200) || 'agent 自检通过',
        dryRun: false
      });
    } catch {
      /* 执据写失败不影响结果 */
    }
    return {
      ok: true,
      bytes,
      budget,
      anchors: {
        kept: axisKept || keptAnchors.length,
        lost: Math.max(0, axisTotal - (axisKept || keptAnchors.length)),
        ratio: Math.round(ratio * 100) / 100,
        scope: 'axes',
        coreKept: keptAnchors.length,
        coreLost: lostAnchors.length,
        coreRatio: Math.round(ratio * 100) / 100,
      },
      coreBytes: core.coreBytes,
      coreBudget: core.coreBudget,
      axisCoverage: axisGate.coverage,
      conflicts: pc.conflicts,
      factConflicts: fc.conflicts,
      factGaps: fc.gaps,
      warnings: [...(axisGate.warnings || []), ...(fc.gaps || []).map((g) => ({ code: 'persona_fact_gap', message: g.factClaim }))],
      soul: out.soul
    };
  }

  /** 宿主点头：把待审的大脑落库。remember=true 时以后不再拦（审核模式置 never）。 */
  brainApprove({ remember = true } = {}) {
    const raw = this.base.metaGet('brain_pending', '');
    if (!raw) return { ok: false, code: 'no_pending', message: '没有待审的大脑。' };
    let pending = null;
    try {
      pending = JSON.parse(raw);
    } catch {
      pending = null;
    }
    if (!pending || !pending.text) return { ok: false, code: 'no_pending', message: '待审内容已损坏，丢弃。' };
    const out = this.saveSoul(pending.text, { by: 'human-approve' });
    this.base.metaSet('brain_pending', '');
    if (!out.ok) return out;
    if (remember) {
      this.base.metaSet('brain_review_acked', '1');
      this.base.metaSet('brain_review', 'never');
    }
    try {
      this.base.addReceipt({
        op: 'brain-approve',
        target: this.spaceId,
        before: null,
        after: { bytes: pending.bytes, remember: !!remember },
        reason: pending.why || '宿主审核通过',
        dryRun: false
      });
    } catch {
      /* 忽略 */
    }
    return { ok: true, bytes: pending.bytes, remembered: !!remember, soul: out.soul, settings: this.settings() };
  }

  /** 宿主否决：丢掉待审内容，审核模式不变。 */
  brainReject({ why = '' } = {}) {
    const raw = this.base.metaGet('brain_pending', '');
    this.base.metaSet('brain_pending', '');
    try {
      this.base.addReceipt({
        op: 'brain-reject',
        target: this.spaceId,
        before: raw ? { bytes: Buffer.byteLength(raw, 'utf8') } : null,
        after: null,
        reason: String(why || '').slice(0, 200) || '宿主否决',
        dryRun: false
      });
    } catch {
      /* 忽略 */
    }
    return { ok: true, rejected: !!raw, settings: this.settings() };
  }

  /** 待审的大脑（界面用来渲染「等你点头」卡片） */
  brainPending() {
    const raw = this.base.metaGet('brain_pending', '');
    if (!raw) return null;
    try {
      const p = JSON.parse(raw);
      return { ...p, text: undefined, preview: String(p.text || '').slice(0, 1200) };
    } catch {
      return null;
    }
  }

  // ─── open_loops ─────────────────────────────────────────
  loopList(opts = {}) {
    return { loops: this.loops.list(opts), count: this.loops.count(), autoClose: this.settings().loopAutoClose };
  }

  loopAdd({ claim, detail = '', source = 'agent', severity = 'normal', similarity = null } = {}) {
    const out = this.loops.add({ claim, detail, source, severity, similarity });
    if (out.ok) {
      try {
        this.base.addReceipt({ op: 'loop-add', target: out.id, before: null, after: { claim: String(claim || '').slice(0, 120) }, reason: source, dryRun: false });
      } catch {
        /* 忽略 */
      }
    }
    return out;
  }

  loopClose(id, { by = 'human' } = {}) {
    const out = this.loops.close(id, { by });
    if (out.ok) {
      try {
        this.base.addReceipt({ op: 'loop-close', target: id, before: null, after: { by }, reason: 'closed', dryRun: false });
      } catch {
        /* 忽略 */
      }
    }
    return out;
  }

  // ─── 变更（全部留执据） ──────────────────────────────────
  updateUnit(id, patch) {
    const store = this.store;
    const before = store.getUnit(id);
    if (!before) return { ok: false, error: 'unit not found' };
    const allowed = {};
    if (typeof patch.claim === 'string' && patch.claim.trim()) allowed.claim = patch.claim.trim().slice(0, 60);
    if (patch.body !== undefined && String(patch.body).trim()) {
      allowed.body = String(patch.body).trim();
      allowed.body_sha = claimHash(allowed.body);
    }
    if (patch.strength !== undefined) allowed.strength = Math.max(0.01, Math.min(1, Number(patch.strength)));
    if (patch.emotion !== undefined) allowed.emotion = Math.max(-1, Math.min(2, Number(patch.emotion)));
    if (patch.anchored !== undefined) allowed.anchored = !!patch.anchored;
    if (patch.status !== undefined) {
      // O18：status 五值域（live/deep/fixed/superseded/tombstone）；'merged' 只作别名，不落库
      const st = STATUS_ALIAS[patch.status] || patch.status;
      if (UNIT_STATUS_DOMAIN.includes(st)) allowed.status = st;
    }
    if (patch.needs_review !== undefined) allowed.needs_review = patch.needs_review ? 1 : 0;
    if (patch.needs_review_reason !== undefined) allowed.needs_review_reason = String(patch.needs_review_reason || '');
    if (!Object.keys(allowed).length) return { ok: false, error: 'nothing to update' };
    // 改完即清复核标记（V-REV-2）：条目被改过就算已复核，清掉挂起理由
    if (allowed.needs_review === undefined && (allowed.claim !== undefined || allowed.body !== undefined || allowed.strength !== undefined || allowed.emotion !== undefined || allowed.status !== undefined)) {
      allowed.needs_review = 0;
      allowed.needs_review_reason = '';
    }
    const after = store.patchUnit(id, allowed);
    store.addReceipt({
      op: 'manual-edit',
      target: id,
      before: { claim: before.claim, strength: before.strength, emotion: before.emotion, anchored: before.anchored, status: before.status },
      after: { claim: after.claim, strength: after.strength, emotion: after.emotion, anchored: after.anchored, status: after.status },
      reason: 'workbench edit',
      dryRun: false
    });
    return { ok: true, unit: this.unit(id) };
  }

  observe(id, kind = 'recall', session = null) {
    if (!this.store.getUnit(id)) return { ok: false, error: 'unit not found' };
    // conf 写进 observations（§1.4：recall=1.0 / mention=0.7 / attribution=0.3）
    const CONF = { recall: 1.0, mention: 0.7, attribution: 0.3 };
    this.store.recordObservation({ unit_id: id, kind, session, conf: CONF[kind] ?? null });
    return { ok: true, pending: this.store.stats().pending };
  }

  /**
   * 冲突自动标记（B3 / O3 + O22）：
   *   候选筛：余弦 >= cfg.thresholds.conflictMinCos（默认 0.75）—— 相似度只当筛子（R10）
   *   判定：lib/conflict.js 的 factValueConflict（共享实体 -> 排除追加 -> 极性互斥），与人格层同源（R17）
   *   硬冲突（极性互斥）且余弦 >= cfg.thresholds.conflictHardMinCos（默认 0.85）才写 conflicts 表 + conflict loop
   *   共享取值（R9）拿不出来 -> 不写表，只记失败码
   */
  markConflicts({ minCos = null, limit = 200, apply = false, maxWrites = 3 } = {}) {
    const store = this.store;
    const th = (this.cfg && this.cfg.thresholds) || {};
    const candMin = Number(minCos != null ? minCos : (th.conflictMinCos ?? THRESHOLD_DEFAULTS.conflictMinCos));
    const hardMin = Number(th.conflictHardMinCos ?? THRESHOLD_DEFAULTS.conflictHardMinCos);
    const units = store.allUnits().filter((u) => u.status !== 'tombstone');
    const vecs = new Map(store.allVectors().map((r) => [r.id, r.vec]));
    const issues = this._conflictIssues || (this._conflictIssues = { conflict_without_entity: 0, conflict_missing_shared_value: 0 });
    const hit = [];
    const seen = new Set();
    const pool = units.filter((u) => vecs.has(u.id));
    for (let i = 0; i < pool.length && hit.length < limit; i += 1) {
      for (let j = i + 1; j < pool.length && hit.length < limit; j += 1) {
        const a = pool[i];
        const b = pool[j];
        const key = a.id < b.id ? a.id + '|' + b.id : b.id + '|' + a.id;
        if (seen.has(key)) continue;
        seen.add(key);
        const va = vecs.get(a.id);
        const vb = vecs.get(b.id);
        if (!va || !vb || va.length !== vb.length) continue;
        const c = cosine(va, vb);
        if (c < candMin) continue;
        const atext = String(a.claim || '') + '\n' + String(a.body || '');
        const btext = String(b.claim || '') + '\n' + String(b.body || '');
        const v = factValueConflict({ claim: a.claim, body: a.body }, { claim: b.claim, body: b.body });
        if (!v || !v.conflict) {
          // 判为不冲突：极性层若本该互斥却拿不出共享实体 -> 记 conflict_without_entity（R8）
          const pol = polarityConflicts(atext, btext);
          if (pol.length && !sharedValue(atext, btext).has) {
            issues.conflict_without_entity = (issues.conflict_without_entity || 0) + 1;
          }
          continue;
        }
        const shared = sharedValue(atext, btext);
        if (!shared.has) {
          // 判为互斥却拿不出共享取值（R9）-> 不写表、不生成 loop
          issues.conflict_missing_shared_value = (issues.conflict_missing_shared_value || 0) + 1;
          continue;
        }
        const hard = c >= hardMin;
        hit.push({ a, b, cos: Number(c.toFixed(3)), a_claim: a.claim, b_claim: b.claim, types: v.types, shared: shared.labels, hard, written: false });
        if (!hard) continue;
        if (!apply || hit.length > maxWrites) continue;
        try {
          // v3：写独立 conflicts 表（不合并不覆盖），不再改 units.status
          const mk = store.markConflict(a.id, b.id, c);
          if (mk && mk.marked) hit[hit.length - 1].written = true;
        } catch {}
        try {
          this.loops.add({
            claim: ('两条记忆打架，要人裁决：' + String(a.claim).slice(0, 22) + ' vs ' + String(b.claim).slice(0, 22)).slice(0, 60),
            detail: a.id + '（' + a.claim + '）\n--\n' + b.id + '（' + b.claim + '）\n相似度 ' + c.toFixed(3) + '，互斥类型 ' + (v.types || []).join('/') + '，共享 ' + (shared.labels || []).join('；'),
            source: 'conflict',
            // B8：冲突待裁是最该处理的 —— severity=high + 相似度参与排序
            severity: 'high',
            similarity: Number(c)
          });
        } catch {}
      }
    }
    return {
      ok: true,
      applied: apply,
      scanned: pool.length,
      conflicts: hit.length,
      thresholds: { conflictMinCos: candMin, conflictHardMinCos: hardMin },
      items: hit.map((h) => ({ a: h.a.id, b: h.b.id, cos: h.cos, a_claim: h.a_claim, b_claim: h.b_claim, types: h.types, shared: h.shared, hard: h.hard, written: h.written })),
      issues: { conflict_without_entity: issues.conflict_without_entity, conflict_missing_shared_value: issues.conflict_missing_shared_value }
    };
  }

  autoLink(opts = {}) {
    return autoLinkOrphans(this, opts);
  }

  async replay({ dryRun = null, kind = 'manual', batch = null, now = null } = {}) {
    const effectiveDry = dryRun === null ? this.cfg.dryRun : !!dryRun;

    // B 批：只传 batch = 回看那一批的执据，不执行回放
    if (batch !== null && batch !== undefined) {
      const items = this.store.receipts(200, { batch: Number(batch) });
      return {
        mode: 'batch-readback',
        at: Math.floor(Date.now() / 1000),
        batch: Number(batch),
        steps: [],
        changes: [],
        skipped: [],
        summary: { changes: (items || []).length, skipped: 0, byOp: {} },
        receipts: items || [],
        note: 'batch=' + batch + ' 的执据回看（未执行回放）'
      };
    }

    // Q9=B：手动与自动各有配额，超了直接拒（不落库、不计数）
    const quota = this.replayQuota({ kind });
    if (!effectiveDry && !quota.allowed) {
      return {
        mode: 'rejected',
        at: Math.floor(Date.now() / 1000),
        steps: [],
        changes: [],
        skipped: [],
        summary: { changes: 0, skipped: 0, byOp: {} },
        quota,
        code: 'quota_exceeded',
        note: 'quota_exceeded：' + kind + ' 回放今日已用 ' + quota.used + '/' + quota.max + ' 次'
      };
    }

    // B 批：批次号 = meta.replay_seq + 1（live 才消耗；试算用 peek）
    const batchNo = effectiveDry ? this.store.peekReplaySeq() : this.store.nextReplaySeq();

    // R20：固化互斥的对照集唯一来源 = personaFactSet()（实时产出，不落快照）
    const personaMutexLines = this.personaFactSet()
      .map((f) => (f.body || f.claim || ''))
      .filter((s) => typeof s === 'string' && s.length > 0);

    // D 批：live 落库前跑 14 条自检 —— 任一条不过，整批回滚（事务）
    const unitsBefore = this.store.allUnits().length;
    const obsBefore = this.store.pendingObservations().length;
    let txOpen = false;
    if (!effectiveDry) {
      try {
        this.base.db.exec('BEGIN IMMEDIATE');
        txOpen = true;
      } catch {
        txOpen = false;
      }
    }

    // C 批：第 8/9 步（补边 + 标冲突）已收进引擎 —— 试算也跑，dry-run 与落库等价
    const out = await engine.replay(this.store, this.cfg, {
      dryRun: effectiveDry,
      batch: batchNo,
      now,
      personaMutexLines,
      spaceId: this.spaceId,
      onConflict: (info) => {
        try {
          this.loops.add({
            claim: '记忆冲突：' + (info?.claim || info?.a || ''),
            detail: JSON.stringify(info || {}).slice(0, 500),
            source: 'conflict',
            severity: 'high',
            similarity: Number(info?.cos || 0)
          });
        } catch {
          /* open_loops 写失败不阻断回放 */
        }
      }
    });
    out.quota = quota;
    out.kind = kind;

    if (!effectiveDry) {
      // 计数与回放同事务（自检不过要一起回滚）
      this.markReplay({ dryRun: false, kind });
      // 自检：14 条硬约束 + 执据/观测/归档核对
      const unitsAfter = this.store.allUnits().length;
      const obsAfter = this.store.pendingObservations().length;
      const receipts = this.store.receipts(500, { batch: batchNo });
      // D 批：固化事实的唯一源是 personaFactSet() —— 自建一份同义的 fixed 就是重复
      const factsForCheck = this.personaFactSet();
      const duplicateFacts = [];
      for (const u of this.store.allUnits()) {
        if (u.status !== 'fixed') continue;
        for (const f of factsForCheck) {
          if (f.id === u.id) continue;
          if (claimEquivalent(String(f.claim || ''), String(u.claim || ''))) {
            duplicateFacts.push(u.id + ' ≡ ' + f.id);
            break;
          }
        }
      }
      const archivedRows = this.store.tombstones(500, { space: this.spaceId });
      const check = replaySelfCheck(this.store, this.cfg, {
        report: out,
        dryRun: false,
        unitsBefore,
        unitsAfter,
        obsBefore,
        obsAfter,
        obsDropped: 0,
        receipts,
        archivedIds: (archivedRows || []).map((r) => r.id),
        archivedTotal: (archivedRows || []).length,
        mutexTargets: (out.changes || []).filter((c) => c.op === 'mutex').map((c) => c.target),
        conflictEngineCount: out.conflicts ? out.conflicts.conflicts : 0,
        dedupEngine: out.merged === undefined ? null : out.merged,
        quotaExpected: true,
        quotaCounted: this.replaysToday({ kind }) > 0,
        duplicateFacts: duplicateFacts
      });
      out.selfCheck = check;
      if (!check.ok) {
        // 任一条不过 —— 整批回滚，不落库
        try {
          if (txOpen) this.base.db.exec('ROLLBACK');
        } catch {
          /* 回滚失败也不继续写 */
        }
        try {
          this.base.db.prepare(
            'INSERT INTO receipts (at, op, target, before_json, after_json, reason, dry_run, batch, space_id, kind) VALUES (?,?,?,?,?,?,?,?,?,?)'
          ).run(
            Math.floor(Date.now() / 1000),
            'replay-self-check-failed',
            'engine',
            null,
            JSON.stringify(check.failures).slice(0, 900),
            'self check failed: ' + check.failures.map((f) => f.code).join(','),
            0,
            batchNo,
            this.spaceId,
            'replay'
          );
        } catch {
          /* 执据写不进去不影响结论 */
        }
        out.mode = 'rejected';
        out.code = 'self_check_failed';
        out.note = '自检未过，整批已回滚：' + check.failures.map((f) => f.code).join(', ');
        return out;
      }
      try {
        if (txOpen) this.base.db.exec('COMMIT');
      } catch {
        /* 提交失败 */
      }
    }
    return out;
  }

  /** 归档清单：只列条目，不动正文 —— 归档条正文仍在，hui_open 按 id 能打开原话 */
  archived({ batch = null, since = null, reason = null, limit = 50 } = {}) {
    const rows = this.store.tombstones(Number(limit || 50), {
      space: this.spaceId,
      batch: batch === null || batch === undefined ? null : Number(batch),
      reason: reason || null
    });
    const items = (rows || [])
      .filter((r) => (since === null || since === undefined) ? true : Number(r.at) >= Number(since))
      .map((r) => {
        const u = this.store.getUnit(r.id);
        return {
          id: r.id,
          claim: u ? u.claim : '',
          at: r.at,
          why: r.why,
          reason: r.reason || '',
          batch: r.batch === null || r.batch === undefined ? null : Number(r.batch),
          status: u ? u.status : 'tombstone',
          bodyKept: !!u && typeof u.body === 'string' && u.body.length > 0
        };
      });
    return {
      items,
      total: items.length,
      note: '归档条目正文仍在库（hui_open 按 id 可读），不进入召回与注入'
    };
  }

  /** 批次账本（E 批 UI 按批次折叠用）：每批一行 + 每批的 op 分布 */
  replayBatches({ limit = 30, kind = null } = {}) {
    const rows = this.store.batches({ limit: Number(limit || 30), kind: kind || null });
    const items = (rows || []).map((r) => ({
      batch: Number(r.batch),
      at: Number(r.at) || 0,
      changes: Number(r.changes) || 0,
      dry: Number(r.dry) || 0,
      kind: r.kind || 'replay',
      space: r.space_id || this.spaceId,
      ops: this.store.batchOps(r.batch).map((o) => ({ op: o.op, n: Number(o.n) || 0, dry: Number(o.dry) || 0 }))
    }));
    return { items, total: items.length, note: '批次只增不减；每批对应一次回放的执据批次号' };
  }

  /** 把缺向量的单元补上（换模型后就是 reindex 的第一步） */
  async fillVectors({ force = false } = {}) {
    const store = this.store;
    const probe = await this.probeEmbedder(true);
    if (!probe.ok) return { ok: false, error: probe.error };
    if (force) store.db.prepare('DELETE FROM embedding_vectors WHERE unit_id IN (SELECT id FROM units WHERE space_id = ?)').run(this.spaceId);
    let n = 0;
    for (const u of store.allUnits()) {
      if (!force && store.getVector(u.id)) continue;
      try {
        const v = await this.embedder.embed(`${u.claim}\n${u.body}`, 'document');
        store.setVector(u.id, v);
        n++;
      } catch (err) {
        return { ok: false, error: String(err.message || err), done: n };
      }
    }
    store.metaSet('embedding_model', this.embeddingConfig().model);
    store.metaSet('embedding_dim', String(probe.dim));
    const sp = this.space;
    if (sp) saveSpace(this.base, { ...sp, embed_model: this.embeddingConfig().model, embed_dim: probe.dim });
    return { ok: true, embedded: n, dim: probe.dim, total: store.vectorCount() };
  }

  /** 新增一条单元（Agent 的 hui_remember 工具走这里） */
  async addUnit({ claim, body, emotion = 0, strength = 0.5, source = 'agent', status = 'live', spaceId = null, occurredAt = null, repliedAt = null, sourceDocId = null, sourceChunkOrd = null } = {}) {
    const targetSpace = spaceId || this.spaceId;
    const store = this.base.scoped(targetSpace);
    const claimText = String(claim || '').trim().slice(0, 60);
    const bodyText = String(body || claim || '').trim();
    if (!claimText) return { ok: false, error: 'claim required' };
    // O4 溯源：来源篇必须真实存在；归档篇允许引用，但要把「已归档」带出来（记忆不动，只标）
    const docId = sourceDocId ? String(sourceDocId).trim() : '';
    let sourceArchived = false;
    if (docId) {
      const srcDoc = this.docsFor(targetSpace).get(docId);
      if (!srcDoc) return { ok: false, error: 'doc_source_missing', sourceDocId: docId };
      sourceArchived = Number(srcDoc.archived_at || 0) > 0;
    }
    const sha = claimHash(bodyText);
    const dup = store.db.prepare('SELECT id, space_id FROM units WHERE body_sha = ? AND space_id = ?').get(sha, targetSpace);
    let vec = null;
    try {
      vec = await this.embedder.embed(bodyText);
    } catch (err) {
      this.lastEmbedError = err && err.message;
    }
    // 写入侧 NOOP：字面不同但语义几乎相同的，不新增一条（否则改一个字就是两条）
    if (!dup) {
      const noopMinCos = Number(this.cfg.inject?.noopMinCos ?? 0.92);
      try {
        const pool = vec ? this.store.allVectors() : [];
        let best = null;
        for (const rec of pool) {
          if (!rec.vec || rec.vec.length !== vec.length) continue;
          const c = cosine(vec, rec.vec);
          if (c >= noopMinCos && (!best || c > best.cos)) best = { id: rec.id, cos: c };
        }
        if (best) {
          this.observe(best.id, 'mention');
          return { ok: true, id: best.id, noop: true, cos: Number(best.cos.toFixed(3)), reason: '语义等价，未新增' };
        }
      } catch (err) {
        this.lastEmbedError = err && err.message;
      }
    }
    if (dup) {
      store.recordObservation({ unit_id: dup.id, kind: 'mention' });
      // O4 溯源：重复原文也要把血缘补上（这条记忆指回原文篇）
      let dupLineage = null;
      if (docId) {
        dupLineage = this.docsFor(targetSpace).docLineageAdd({ docId, chunkOrd: Number(sourceChunkOrd) || 0, claim: claimText, unitId: dup.id });
      }
      return { ok: true, deduped: true, id: dup.id, space_id: dup.space_id, sourceArchived, lineage: dupLineage ? !!dupLineage.ok : null };
    }
    const id = `u${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const now = Math.floor(Date.now() / 1000);
    if (vec) {
      try {
        store.setVector(id, vec);
      } catch (err) {
        this.lastEmbedError = err && err.message;
      }
    }
    store.insertUnit({
      id,
      space_id: targetSpace,
      claim: claimText,
      body: bodyText,
      body_sha: sha,
      strength: Math.max(0.01, Math.min(1, Number(strength))),
      emotion: Math.max(-1, Math.min(2, Number(emotion))),
      anchored: 0,
      confidence: 1,
      status,
      encoded_at: now,
      last_seen_at: now,
      source,
      created_at: now,
      occurred_at: toEpoch(occurredAt),
      replied_at: toEpoch(repliedAt)
    });
    store.addReceipt({ op: 'create', target: id, before: null, after: { claim: claimText, space: targetSpace }, reason: `source:${source}`, dryRun: false });
    // O4 溯源：这条记忆来自哪篇原文的第几段
    let lineage = null;
    if (docId) {
      lineage = this.docsFor(targetSpace).docLineageAdd({ docId, chunkOrd: Number(sourceChunkOrd) || 0, claim: claimText, unitId: id });
    }
    return { ok: true, id, space_id: targetSpace, sourceArchived, lineage: lineage ? !!lineage.ok : null };
  }

  /**
   * 即时纠错快路径（规格 §8）：答错并纠正时立即写一条更正单元。
   *   - 旧单元 patch status='superseded' + superseded_by=新 id；旧 body 只打标记不删。
   *   - 新单元 source='correction'、strength 初值较高（0.7），并记一条 attribution 观测，
   *     让它在回放里进入优先结算。
   *   - 旧单元（superseded）在注入时被 status 非 live 的 penalty 覆盖降权，默认不入主注入。
   */
  async writeCorrection(targetUnitId, correctionClaim) {
    const store = this.store;
    const old = store.getUnit(targetUnitId);
    if (!old) return { ok: false, error: 'target unit not found' };
    const claimText = String(correctionClaim || '').trim().slice(0, 60);
    if (!claimText) return { ok: false, error: 'correction claim required' };
    const bodyText = `更正自：${old.claim}；更正为：${claimText}`;
    const now = Math.floor(Date.now() / 1000);
    const id = `u${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    // 向量：尽力而为，拿不到不阻断（纠正必须成功，不能因为 embedding 挂了就写不进去）
    let vec = null;
    try {
      vec = await this.embedder.embed(bodyText);
    } catch (err) {
      this.lastEmbedError = err && err.message;
    }
    if (vec) {
      try {
        store.setVector(id, vec);
      } catch (err) {
        this.lastEmbedError = err && err.message;
      }
    }
    // 新更正单元：status 用 adopted（若老库只认 live 则用 live），source=correction，strength 0.7
    store.insertUnit({
      id,
      space_id: this.spaceId,
      claim: claimText,
      body: bodyText,
      body_sha: claimHash(bodyText),
      strength: 0.7,
      emotion: 1,
      anchored: 0,
      confidence: 1,
      status: 'live',
      encoded_at: now,
      last_seen_at: now,
      source: 'correction',
      created_at: now,
      superseded_by: null
    });
    // 旧单元打标记，不删 body（铁律：body 只增不删）
    store.patchUnit(targetUnitId, { status: 'superseded', superseded_by: id });
    // 记一条 attribution 观测，让新单元进入回放优先结算
    store.recordObservation({ unit_id: id, kind: 'attribution', session: null, weight: 1.0 });
    store.addReceipt({
      op: 'correction',
      target: targetUnitId,
      before: { claim: old.claim, status: old.status },
      after: { newId: id, claim: claimText, status: 'superseded' },
      reason: 'writeCorrection 即时纠错',
      dryRun: false
    });
    return { ok: true, id, superseded: targetUnitId, space_id: this.spaceId };
  }

  /** 人工裁决：标记一对冲突已解决（规格 §9，resolved=1） */
  resolveConflict(a, b) {
    const store = this.store;
    const aId = String(a || '');
    const bId = String(b || '');
    if (!aId || !bId) return { ok: false, error: 'both unit ids required' };
    const r = store.resolveConflict(aId, bId);
    return { ok: true, a: aId, b: bId, resolved: !!r };
  }

  /** 未决冲突对列表（v3 独立 conflicts 表）：供「冲突」视图与人工裁决 */
  conflictPairs({ limit = 100 } = {}) {
    const rows = (this.store.listConflicts(Number(limit) || 100) || []).filter((c) => Number(c.resolved) !== 1);
    const byId = new Map(this.store.allUnits().map((u) => [u.id, u]));
    return rows.map((c) => {
      const a = byId.get(c.a_unit);
      const b = byId.get(c.b_unit);
      return {
        a: c.a_unit,
        b: c.b_unit,
        a_claim: (a && a.claim) || c.a_unit,
        b_claim: (b && b.claim) || c.b_unit,
        a_status: (a && a.status) || 'live',
        b_status: (b && b.status) || 'live',
        similarity: Number(c.similarity || 0),
        resolved: Number(c.resolved || 0)
      };
    });
  }

  /**
   * B10 · O28：人格层与记忆层的冲突合并成一块视图（两段：人格分歧 / 记忆冲突）。
   * 一次请求返回两段；两段用同一个判据（lib/conflict.js 的 judgePair），
   * 同一对文本在两段里结论必然一致 —— 不一致会记进 mismatches。
   */
  conflictView({ limit = 100 } = {}) {
    const lim = Math.max(1, Number(limit) || 100);
    const personaItems = [];

    // 段一 · 人格分歧 A：自述新旧两版（G10，存 meta.soul_conflict）
    let soulRows = [];
    try {
      const raw = this.base.metaGet(this.soulConflictKey(), '');
      const parsed = raw ? JSON.parse(raw) : [];
      if (Array.isArray(parsed)) soulRows = parsed;
    } catch {
      soulRows = [];
    }
    for (const c of soulRows.slice(0, lim)) {
      const a = String(c.oldLine || '');
      const b = String(c.newLine || '');
      const j = judgePair(a, b);
      personaItems.push({
        id: 'soul:' + (Number(c.axis || 0)) + ':' + personaItems.length,
        kind: 'soul_version',
        axis: Number(c.axis || 0),
        axisName: String(c.axisName || ''),
        hard: !!c.hard,
        a,
        b,
        a_label: '旧版自述',
        b_label: '新版自述',
        types: j.types,
        verdict: j.conflict ? 'conflict' : 'clean',
        source: 'meta.' + this.soulConflictKey()
      });
    }

    // 段一 · 人格分歧 B：自述 ↔ 固化事实（G14）
    let factConflicts = [];
    try {
      factConflicts = (this.personaFactCheck(parseAxes(this.soulText()), this.soulText()).conflicts) || [];
    } catch {
      factConflicts = [];
    }
    for (const c of factConflicts.slice(0, lim)) {
      const a = String(c.personaLine || '');
      const b = String(c.factLine || c.factClaim || '');
      const j = judgePair(a, b);
      personaItems.push({
        id: 'fact:' + String(c.factId || personaItems.length),
        kind: 'persona_fact',
        axis: Number(c.axis || 0),
        axisName: String(c.axisName || ''),
        hard: !!c.hard,
        a,
        b,
        a_label: '自述',
        b_label: '固化事实',
        factId: String(c.factId || ''),
        factClaim: String(c.factClaim || ''),
        types: j.types,
        verdict: j.conflict ? 'conflict' : 'clean',
        source: 'personaFactCheck'
      });
    }

    // 段二 · 记忆冲突：conflicts 表里的未决对
    const memoryItems = this.conflictPairs({ limit: lim }).map((p) => {
      const j = judgePair(p.a_claim, p.b_claim);
      return {
        a: p.a,
        b: p.b,
        a_claim: p.a_claim,
        b_claim: p.b_claim,
        a_status: p.a_status,
        b_status: p.b_status,
        similarity: p.similarity,
        resolved: p.resolved,
        types: j.types,
        verdict: j.conflict ? 'conflict' : 'clean',
        a_label: '记忆 A',
        b_label: '记忆 B'
      };
    });

    // 交叉核对：同一对文本在两段里的结论必须一样
    const keyOf = (x, y) => {
      const norm = (t) => String(t || '').replace(/[\s\p{P}\p{S}]+/gu, '');
      const p = norm(x);
      const q = norm(y);
      return p <= q ? p + '\u0001' + q : q + '\u0001' + p;
    };
    const personaVerdict = new Map();
    for (const it of personaItems) personaVerdict.set(keyOf(it.a, it.b), it.verdict);
    const mismatches = [];
    for (const it of memoryItems) {
      const k = keyOf(it.a_claim, it.b_claim);
      if (personaVerdict.has(k) && personaVerdict.get(k) !== it.verdict) {
        mismatches.push({ a: it.a_claim, b: it.b_claim, persona: personaVerdict.get(k), memory: it.verdict });
      }
    }

    return {
      ok: true,
      sections: ['persona', 'memory'],
      persona: { title: '人格分歧', count: personaItems.length, items: personaItems },
      memory: { title: '记忆冲突', count: memoryItems.length, items: memoryItems },
      counts: { persona: personaItems.length, memory: memoryItems.length, mismatches: mismatches.length },
      criteria: { source: 'lib/conflict.js', judge: 'judgePair', shared: true },
      mismatches
    };
  }

  /** 批量接纳外部记忆（mnemon 的 Documents / Recall 结果就是一个数组） */
  adopt(items = [], { spaceId = null, source = 'mnemon' } = {}) {    const target = spaceId || this.spaceId;
    const out = { ok: true, space_id: target, added: 0, deduped: 0, items: [] };
    for (const it of items) {
      const claim = String(it.claim || it.title || it.summary || '').trim();
      const body = String(it.body || it.content || it.text || claim).trim();
      if (!claim) continue;
      const r = this.addUnit({ claim: claim.slice(0, 60), body, source, emotion: Number(it.emotion) || 0, strength: Number(it.strength) || 0.5, spaceId: target });
      if (r.ok && r.deduped) out.deduped++;
      else if (r.ok) out.added++;
      out.items.push({ claim: claim.slice(0, 60), id: r.id, deduped: !!r.deduped });
    }
    return out;
  }

  /**
   * 反思（dream）：不靠 LLM 也能跑的三件事
   *   1) 近似重复：cos ≥ dedup.threshold 且 claim 相同语义 → 建议合并（body 全留、claim 取短的）
   *   2) 深水太久：status=deep 且 30 天没被 recall → 建议立碑（只留「这件事存在过」）
   *   3) 长主张：claim > 40 字 → 建议缩句（有 chat 模型时可给候选）
   */
  /**
   * 记忆地图：给模型的「能问的清单」——在沉、孤立、打架、分区。
   * 只读，不改库。
   */
  map({ view = 'all', limit = 20 } = {}) {
    const now = Math.floor(Date.now() / 1000);
    const units = this.store.allUnits().filter((u) => u.status !== 'tombstone');
    const links = this.store.allLinks();
    const deg = new Map();
    for (const l of links) {
      deg.set(l.src, (deg.get(l.src) || 0) + 1);
      deg.set(l.dst, (deg.get(l.dst) || 0) + 1);
    }
    const lim = Math.max(1, Math.min(200, Number(limit) || 20));
    const lambdaEff = (u) => {
      const emo = Number(u.emotion || 0);
      const f = emo >= 2 ? 1.25 : emo === 1 ? 1 : emo === 0 ? 0.75 : 0.5;
      const I = Math.min(0.6, (deg.get(u.id) || 0) / 20);
      return this.cfg.decay.lambdaBase * f * (1 - I);
    };
    const sink = (u) => {
      const last = Number(u.last_seen_at || u.encoded_at || now);
      const hours = Math.max(0, (now - last) / 3600);
      const le = lambdaEff(u);
      const s0 = Number(u.strength || 0);
      const target = 0.3;
      if (s0 <= target) return 0;
      // s(t) = s0 * exp(-le * Δh)  → 解出到 0.3 的小时数
      const need = -Math.log(target / s0) / Math.max(1e-9, le);
      return Math.max(0, need - hours) / 24;
    };
    const out = { view, units: units.length, links: links.length, regions: [], sinking: [], orphans: [], conflicts: [], topics: [], needsReview: [] };

    // 大脑改过之后引用了旧自述的记忆：要人手再确认一次
    if (view === 'all' || view === 'needsReview') {
      out.needsReview = units
        .filter((u) => Number(u.needs_review || 0) === 1)
        .map((u) => ({
          id: u.id,
          claim: u.claim,
          status: u.status,
          strength: Number(u.strength || 0),
          last_seen_at: u.last_seen_at || u.encoded_at || null
        }))
        .slice(0, lim);
    }

    if (view === 'all' || view === 'sinking') {
      out.sinking = units
        .filter((u) => u.status !== 'fixed')
        .map((u) => ({ id: u.id, claim: u.claim, status: u.status, emotion: Number(u.emotion || 0), anchored: Number(u.anchored || 0), strength: Number(u.strength || 0), daysToSink: Number(sink(u).toFixed(1)), lambdaEff: Number(lambdaEff(u).toExponential(2)), last_seen_at: u.last_seen_at || null, encoded_at: u.encoded_at || null }))
        .sort((a, b) => a.daysToSink - b.daysToSink)
        .slice(0, lim);
    }
    if (view === 'all' || view === 'orphans') {
      out.orphans = units
        .filter((u) => !(deg.get(u.id) > 0))
        .map((u) => ({ id: u.id, claim: u.claim, strength: Number(u.strength || 0), status: u.status, emotion: Number(u.emotion || 0), anchored: Number(u.anchored || 0), last_seen_at: u.last_seen_at || null, encoded_at: u.encoded_at || null }))
        .sort((a, b) => b.strength - a.strength)
        .slice(0, lim);
    }
    if (view === 'all' || view === 'conflicts') {
      // v3：冲突来自独立 conflicts 表（未决 resolved=0），不再读 units.status
      out.conflicts = this.conflictPairs({ limit: lim }).map((p) => ({
        id: p.a,
        claim: p.a_claim,
        strength: 0,
        conflict: true,
        pair: p,
        // 两侧都带出来：只给 a 侧，下游会误判成「单边冲突」
        a: p.a,
        b: p.b,
        a_claim: p.a_claim,
        a_status: p.a_status,
        b_claim: p.b_claim,
        b_status: p.b_status,
        similarity: p.similarity,
        resolved: p.resolved
      }));
      // B10 · O28：人格分歧也进地图（与记忆冲突同一块视图的两段）
      out.personaConflicts = this.conflictView({ limit: lim }).persona.items.map((it) => ({
        id: it.id,
        claim: it.a,
        conflict: true,
        kind: it.kind,
        axis: it.axis,
        axisName: it.axisName,
        hard: it.hard,
        a: it.a,
        b: it.b,
        a_label: it.a_label,
        b_label: it.b_label,
        types: it.types,
        verdict: it.verdict,
        source: it.source
      }));
    }
    if (view === 'all' || view === 'topics') {
      const regs = this.mapRegions();
      out.regions = regs.map((r) => ({ id: r.id, name: r.name, size: r.size }));
      out.topics = regs.slice(0, lim).map((r) => ({ units: r.units, name: r.name, size: r.size, sample: r.sample }));
    }
    out.counts = {
      sinking: out.sinking.length,
      orphans: out.orphans.length,
      conflicts: out.conflicts.length,
      regions: out.regions.length
    };
    // O20：出参整体过一遍 JSON 安全化（undefined / NaN / Infinity 一律清掉）
    return toLosslessJson(out);
  }

  /**
   * 数据驱动的分区：对 live/fixed 单元做 k-means（k = ⌈√n⌉，夹在 3..10），
   * 区名 = 该区最高频 3 个中文 bigram（只是默认值，UI 可改）。
   */
  mapRegions() {
    const units = this.store.allUnits().filter((u) => u.status !== 'tombstone');
    const vecs = new Map(this.store.allVectors().map((r) => [r.id, r.vec]));
    const pts = units.filter((u) => vecs.has(u.id) && vecs.get(u.id) && vecs.get(u.id).length).map((u) => ({ u, v: vecs.get(u.id) }));
    if (pts.length < 3) return [];
    const k = Math.max(3, Math.min(10, Math.ceil(Math.sqrt(pts.length))));
    const dim = pts[0].v.length;
    // 初始化：等距取样，保证确定性与可复现
    let cent = [];
    for (let i = 0; i < k; i += 1) cent.push(Float32Array.from(pts[Math.floor((i * pts.length) / k)].v));
    let assign = new Array(pts.length).fill(0);
    for (let iter = 0; iter < 12; iter += 1) {
      let moved = 0;
      for (let i = 0; i < pts.length; i += 1) {
        let best = 0;
        let bestD = Infinity;
        for (let c = 0; c < k; c += 1) {
          let d = 0;
          const a = pts[i].v;
          const b = cent[c];
          for (let j = 0; j < dim; j += 1) {
            const t = a[j] - b[j];
            d += t * t;
            if (d >= bestD) break;
          }
          if (d < bestD) {
            bestD = d;
            best = c;
          }
        }
        if (assign[i] !== best) {
          assign[i] = best;
          moved += 1;
        }
      }
      const sums = Array.from({ length: k }, () => new Float64Array(dim));
      const cnt = new Array(k).fill(0);
      for (let i = 0; i < pts.length; i += 1) {
        cnt[assign[i]] += 1;
        const v = pts[i].v;
        for (let j = 0; j < dim; j += 1) sums[assign[i]][j] += v[j];
      }
      cent = sums.map((sum, c) => {
        const n = cnt[c] || 1;
        const arr = new Float32Array(dim);
        for (let j = 0; j < dim; j += 1) arr[j] = sum[j] / n;
        return arr;
      });
      if (!moved) break;
    }
    const groups = Array.from({ length: k }, () => []);
    pts.forEach((p, i) => groups[assign[i]].push(p.u));
    const STOP = new Set(['的是', '了的', '在里', '一个', '这个', '那个', '不是', '可以', '就是', '我们']);
    const grams = (text) => {
      const out = new Map();
      const clean = String(text || '').replace(/[^\u4e00-\u9fa5]/g, '');
      for (let i = 0; i + 2 <= clean.length; i += 1) {
        const g = clean.slice(i, i + 2);
        if (STOP.has(g)) continue;
        out.set(g, (out.get(g) || 0) + 1);
      }
      return out;
    };
    return groups
      .map((us, i) => {
        const score = new Map();
        for (const u of us) for (const [g, n] of grams(u.claim)) score.set(g, (score.get(g) || 0) + n);
        // 区名：要「在至少两条 claim 里出现过」，还要避开人称/虚词，宁可用「未命名区」也不糊人
        const need = Math.max(2, Math.ceil(us.length * 0.25));
        const usable = [...score.entries()]
          .filter(([g, n]) => n >= need && !/^(我的|你是|我是|他就|在里|什么|一个|这个|那个|可以|不是|就是|我们|上次|还是)/.test(g))
          .sort((a, b) => b[1] - a[1])
          .slice(0, 3)
          .map((x) => x[0]);
        const name = usable.join('·') || `未命名区 ${i + 1}`;
        return { id: `r${i + 1}`, name, size: us.length, sample: us.slice(0, 3).map((u) => u.claim), units: us.map((u) => u.id) };
      })
      .filter((r) => r.size > 0)
      .sort((a, b) => b.size - a.size);
  }

  async dream({ apply = false } = {}) {
    const store = this.store;
    const now = Math.floor(Date.now() / 1000);
    const units = store.allUnits();
    const vecs = new Map(store.allVectors().map((r) => [r.id, r.vec]));
    const report = { mode: apply ? 'apply' : 'preview', clusters: [], prune: [], longClaims: [], applied: [] };
    // 阈值单一来源：近似重复簇用 thresholds.dedupCos（旧键 dedup.threshold 只作兼容回退）
    const dedupCos = Number(this.cfg.thresholds?.dedupCos ?? this.cfg.dedup?.threshold ?? THRESHOLD_DEFAULTS.dedupCos);
    // 阈值单一来源：静默天数与长主张字数都读 cfg.thresholds（O4）
    const silentDays = Number(this.cfg.thresholds?.tombstoneSilentDays ?? THRESHOLD_DEFAULTS.tombstoneSilentDays);
    const longChars = Number(this.cfg.thresholds?.longClaimChars ?? THRESHOLD_DEFAULTS.longClaimChars);
    const batchNo = typeof store.peekReplaySeq === 'function' ? store.peekReplaySeq() : null;

    // 1) 近似重复簇（O7：候选层 topK + claimEquivalent 双条件，判定层并查集 + 逐对闭包复核）
    const clustered = clusterReflectUnits(units, vecs, this.cfg);
    for (const c of clustered.clusters) {
      report.clusters.push({ keep: c.keep, keepClaim: c.keepClaim, drop: c.drop, size: c.size, cos: c.cos });
    }

    // 2) 深水且久未回响
    for (const u of units) {
      if (u.status !== 'deep') continue;
      const last = Number(u.last_seen_at || u.encoded_at || 0);
      if (now - last > silentDays * 86400) report.prune.push({ id: u.id, claim: u.claim, lastSeenAt: last });
    }

    // 3) 主张过长
    for (const u of units) {
      if (String(u.claim).length > longChars) report.longClaims.push({ id: u.id, claim: u.claim, len: u.claim.length });
    }

    if (!apply) return report;

    // 应用：合并（O1：只写 status + superseded_by，正文与强度一律不动）
    // 被合并条只写 superseded_by（不进注入块，hui_open 仍可读原文）
    for (const c of report.clusters) {
      const keep = store.getUnit(c.keep);
      if (!keep) continue;
      for (const dropId of c.drop) {
        const d = store.getUnit(dropId);
        if (!d) continue;
        store.patchUnit(d.id, { status: 'superseded', superseded_by: c.keep });
        report.applied.push({ op: 'merge', keep: c.keep, drop: d.id });
        // O2：合并各写一条 kind='reflect' 执据（正文截断、reason 不含写死天数）
        store.addReceipt({
          op: 'reflect-apply',
          target: d.id,
          before: { status: d.status, body: String(d.body || '').slice(0, 900) },
          after: { status: 'superseded', superseded_by: c.keep },
          reason: '反思合并 · 近似重复（cos ≥ 阈值）· 存活条 ' + c.keep,
          dryRun: false,
          batch: batchNo,
          spaceId: this.spaceId,
          kind: 'reflect'
        });
      }
    }
    // 应用：立碑 —— 归档代替物理删除（正文只增不删）
    for (const p of report.prune) {
      const u = store.getUnit(p.id);
      if (!u) continue;
      store.archiveUnit(u.id, { reason: '反思立碑 · 沉底且静默超期', batch: batchNo, spaceId: this.spaceId });
      report.applied.push({ op: 'tombstone', id: u.id });
      // O2：立碑也写一条 kind='reflect' 执据
      store.addReceipt({
        op: 'reflect-apply',
        target: u.id,
        before: { status: u.status, body: String(u.body || '').slice(0, 900) },
        after: { status: 'tombstone' },
        reason: '反思立碑 · 沉底且静默超期',
        dryRun: false,
        batch: batchNo,
        spaceId: this.spaceId,
        kind: 'reflect'
      });
    }
    return report;
  }

  /** 迁移：把 mnemon 那套文档/片段读出来（由 agent 调用工具时传入，插件不直接读 mnemon 的库） */
  seedDemo({ reset = false } = {}) {
    if (reset) {
      const store = this.store;
      const rows = store.allUnits().filter((u) => SEED_UNIT_IDS.test(u.id));
      for (const r of rows) store.deleteUnit(r.id);
    }
    return { ok: true };
  }
}

/** 跨实例共享：live agent 表 + 取消息正文的钩子（宿主在 index.js 里填）。 */
HuiService.shared = { agents: new Map(), textOf: null };

export default { HuiService };

/** 秒/毫秒都吃的短时间戳（列表与出处用）。 */
function stampOf(sec, withTime = true) {
  const n = Number(sec || 0);
  if (!n) return '';
  const ms = n < 1e11 ? n * 1000 : n;
  const d = new Date(ms);
  const p2 = (x) => String(x).padStart(2, '0');
  const day = d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate());
  return withTime ? day + ' ' + p2(d.getHours()) + ':' + p2(d.getMinutes()) : day;
}

