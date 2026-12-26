/* 验收套件 DOC：资料模块 O1–O24 复验（V-D01–V-D26）+ 回归（R-D01–R-D10）
 *
 * 用法：node test/acceptance/run-all.mjs（套件名匹配 /^suite-[a-z][a-z0-9]*(-[a-z0-9]+)?\.mjs$/）
 * 约定：每条记录的 id 必须以 V- 开头（run-all 只统计 /^V-/ 开头的行）。
 *
 * 模板库：种子库首次开库要做 FTS 回填（943 块，回填已包事务，实测约 0.4s），
 * 这里先做一份模板，之后每个用例都从模板复制（秒级），避免每个用例都付一次回填的代价。
 */
import { rec, ROOT, OUT } from './_lib.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { HuiService } from '../../lib/service.js';
import { DEFAULTS } from '../../lib/config.js';
import { Documents } from '../../lib/documents.js';
import { Embedder } from '../../lib/embedder.js';
import * as engine from '../../lib/engine.js';

const BATCH = 'DOC';
const SRC_DB = process.env.DSH_HUI_TEST_FIXTURE || '';
const DOC_DIR = process.env.DSH_HUI_TEST_DOC_DIR || '';
const RUN_DIR = fs.mkdtempSync(path.join(ROOT, 'tmp/doc-suite-'));
const TPL = path.join(RUN_DIR, 'template.db');

/* ── 假 embedder：确定性哈希向量（1024 维，与库内维度一致，避免触发 dim mismatch） ── */
function hashVec(text, dim = 1024) {
  const v = new Array(dim).fill(0);
  const s = String(text || '');
  for (const ch of s) {
    let h = 0;
    for (const c of ch) h = (h * 31 + c.charCodeAt(0)) >>> 0;
    v[h % dim] += 1;
  }
  const n = Math.sqrt(v.reduce((a, b) => a + b * b, 0)) || 1;
  return v.map((x) => x / n);
}

function fakeEmbedder(dim = 1024) {
  const f = {
    dim,
    calls: 0,
    batchCalls: 0,
    texts: [],
    async embed(text, kind) {
      f.calls += 1;
      f.texts.push(String(text || ''));
      return hashVec(text, dim);
    },
    async embedBatch(texts, kind) {
      f.batchCalls += 1;
      const out = [];
      for (const t of texts) {
        f.calls += 1;
        f.texts.push(String(t || ''));
        out.push(hashVec(t, dim));
      }
      return out;
    },
    async probe() { return { ok: true, dim, model: 'fake', endpoint: 'fake', kind: 'ollama' }; }
  };
  return f;
}

/* 把假 embedder 接到 service 的唯一入口（embedderFor → this.embedder） */
function injectEmbedder(svc, fake) {
  const c = svc.embeddingConfig();
  svc._embedder = fake;
  svc._embedderKey = `${c.kind}|${c.endpoint}|${c.model}|${c.dim}|${c.apiKey ? 'k' : ''}`;
  fake.chatModel = c.chatModel;
  return svc;
}

/* ── 模板库 ── */
function ensureTemplate() {
  if (fs.existsSync(TPL)) return TPL;
  for (const s of ['', '-wal', '-shm']) { try { fs.unlinkSync(TPL + s); } catch {} }
  if (SRC_DB) fs.copyFileSync(SRC_DB, TPL);
  const svc = new HuiService({ ...DEFAULTS, dbPath: TPL, soulPath: null }, 'default');
  svc.docs.list();                    // 触发 FTS 回填 + 老库补列
  try { svc.base.db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch {}
  svc.close();
  return TPL;
}

let dbSeq = 0;
function mkSvc(overrides = {}, tag = '') {
  dbSeq += 1;
  const p = RUN_DIR + '/doc-suite-' + dbSeq + (tag ? '-' + tag : '') + '.db';
  for (const s of ['', '-wal', '-shm']) { try { fs.unlinkSync(p + s); } catch {} }
  fs.copyFileSync(TPL, p);
  for (const s of ['-wal', '-shm']) {
    if (fs.existsSync(TPL + s)) fs.copyFileSync(TPL + s, p + s);
  }
  const cfg = { ...DEFAULTS, dbPath: p, soulPath: null, ...overrides };
  return new HuiService(cfg, 'default');
}

/* 干净空库（V-D14 用：从没有过任何捕获活动） */
function mkEmptySvc(overrides = {}, tag = '') {
  dbSeq += 1;
  const p = RUN_DIR + '/doc-empty-' + dbSeq + (tag ? '-' + tag : '') + '.db';
  for (const s of ['', '-wal', '-shm']) { try { fs.unlinkSync(p + s); } catch {} }
  return new HuiService({ ...DEFAULTS, dbPath: p, soulPath: null, ...overrides }, 'default');
}

function counts(svc) {
  const db = svc.base.db;
  const one = (sql) => Number((db.prepare(sql).get() || {}).c || 0);
  return {
    documents: one('SELECT COUNT(*) c FROM documents'),
    chunks: one('SELECT COUNT(*) c FROM doc_chunks'),
    vectors: one('SELECT COUNT(*) c FROM doc_vectors'),
    lineage: one('SELECT COUNT(*) c FROM doc_lineage')
  };
}

async function t(id, name, fn) {
  try {
    const r = await fn();
    rec(BATCH, id, name, r?.skip ? 'SKIP' : !!r && r.ok !== false, r && r.detail !== undefined ? r.detail : JSON.stringify(r));
  } catch (e) {
    rec(BATCH, id, name, false, 'EXCEPTION ' + String(e && e.message ? e.message : e));
  }
}

const para = (i, ch) => '第' + i + '段。' + '甲乙丙丁戊己庚辛壬癸子丑寅卯辰巳午未申酉戌亥'.repeat(Math.ceil(ch / 22)).slice(0, ch);

ensureTemplate();

/* ═══ V-D01 老库补列（O1）═══ */
/* 原口径依赖「真库迁移前缺全部六列」，但真库早前已被迁移过（前置已失效，改断言等于改事实）。
   这里改成自造一个「迁移前老库」来验迁移本身，真库现状只如实记录、不作断言。 */
const OLD_LIB_DDL = `CREATE TABLE documents (
  id          TEXT PRIMARY KEY,
  space_id    TEXT NOT NULL DEFAULT 'default',
  title       TEXT NOT NULL,
  source      TEXT,
  bytes       INTEGER NOT NULL DEFAULT 0,
  sha         TEXT NOT NULL,
  chunks      INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);
CREATE TABLE doc_chunks (
  id        TEXT PRIMARY KEY,
  doc_id    TEXT NOT NULL,
  space_id  TEXT NOT NULL DEFAULT 'default',
  ord       INTEGER NOT NULL,
  text      TEXT NOT NULL,
  bytes     INTEGER NOT NULL DEFAULT 0
);`;
await t('V-D01', '老库补列：documents 六列 + doc_chunks 两列 + idx_documents_archived',
  async () => {
    const { DatabaseSync } = await import('node:sqlite');
    const need = ['version', 'supersedes_id', 'superseded_by', 'archived_at', 'embed_state', 'embed_error'];
    const chunkNeed = ['embed_state', 'embed_error'];
    // 造「迁移前」老库：documents 六列、doc_chunks 两列、三个索引都没有
    const oldPath = ROOT + '/tmp/doc-oldlib-d01.db';
    for (const s of ['', '-wal', '-shm']) { try { fs.unlinkSync(oldPath + s); } catch {} }
    const oldDb = new DatabaseSync(oldPath);
    oldDb.exec(OLD_LIB_DDL);
    const before = oldDb.prepare('PRAGMA table_info(documents)').all().map((r) => r.name);
    const cBefore = oldDb.prepare('PRAGMA table_info(doc_chunks)').all().map((r) => r.name);
    const idxBefore = oldDb.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name LIKE 'idx_documents%'").all().map((r) => r.name);
    oldDb.close();
    // 迁移后：走真实服务构造路径（ensureDocSchema）
    const svc = new HuiService({ ...DEFAULTS, dbPath: oldPath, soulPath: null }, 'default');
    const after = svc.base.db.prepare('PRAGMA table_info(documents)').all().map((r) => r.name);
    const ccols = svc.base.db.prepare('PRAGMA table_info(doc_chunks)').all().map((r) => r.name);
    const idx = svc.base.db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name IN ('idx_documents_archived','idx_documents_title','idx_documents_supersedes')").all().map((r) => r.name);
    svc.close();
    // 幂等：再开一次不报错、列集合不变
    const svc2 = new HuiService({ ...DEFAULTS, dbPath: oldPath, soulPath: null }, 'default');
    const after2 = svc2.base.db.prepare('PRAGMA table_info(documents)').all().map((r) => r.name);
    svc2.close();
    // 真库现状（如实记录，不作断言）
    let realCols = null;
    if (SRC_DB) {
      const raw = new DatabaseSync(SRC_DB, { readOnly: true });
      realCols = raw.prepare('PRAGMA table_info(documents)').all().map((r) => r.name);
      raw.close();
    }
    const ok = need.every((c) => !before.includes(c))
      && chunkNeed.every((c) => !cBefore.includes(c))
      && need.every((c) => after.includes(c))
      && chunkNeed.every((c) => ccols.includes(c))
      && idx.includes('idx_documents_archived')
      && idx.includes('idx_documents_title')
      && idx.includes('idx_documents_supersedes')
      && after2.length === after.length;
    return { ok, detail: JSON.stringify({
      oldLib: { missingBefore: need.filter((c) => !before.includes(c)), missingChunkBefore: chunkNeed.filter((c) => !cBefore.includes(c)), idxBefore },
      afterHas: need.filter((c) => after.includes(c)),
      chunkCols: ccols.filter((c) => chunkNeed.includes(c)),
      idx, idempotent: after2.length === after.length,
      realLibAlreadyMigrated: realCols ? need.every((c) => realCols.includes(c)) : 'SKIP: fixture not supplied',
    }) };
  });

/* ═══ V-D02 溯源闭环（O4）═══ */
await t('V-D02', '溯源闭环：带 sourceDocId 的记忆写后血缘双向可查',
  async () => {
    const svc = mkSvc({}, 'd02');
    injectEmbedder(svc, fakeEmbedder());
    const tok = 'lin' + Math.random().toString(36).slice(2, 9);
    const d = await svc.docAdd({ title: '溯源样本 ' + tok, text: '溯源样本正文 ' + tok + '。', source: 'probe', embed: false });
    const claim = '溯源主张 ' + tok;
    const u = await svc.addUnit({ claim, body: '溯源正文 ' + tok, sourceDocId: d.id, sourceChunkOrd: 0 });
    const forUnit = svc.docLineageForUnit(u.id);
    const forDoc = svc.docLineageForDoc(d.id);
    const ok = u && u.ok && forUnit.length === 1
      && String(forUnit[0].doc_id) === String(d.id)
      && Number(forUnit[0].chunk_ord) === 0
      && String(forUnit[0].claim) === claim
      && forDoc.length === 1
      && String(forDoc[0].unit_id) === String(u.id);
    svc.close();
    return { ok, detail: JSON.stringify({ unitId: u.id, forUnit, forDoc }) };
  });

/* ═══ V-D03 归档代替删除（O2）═══ */
await t('V-D03', '归档代替删除：三表行数不减、archived_at!=0、块文本仍可读、检索仍命中带 archived',
  async () => {
    const svc = mkSvc({}, 'd03');
    injectEmbedder(svc, fakeEmbedder());
    const tok = '牦牛酸奶探针' + Math.random().toString(36).slice(2, 5);
    const d = await svc.docAdd({ title: '归档样本 ' + tok, text: '这家店的' + tok + '很好喝，位置在街角。', source: 'probe', embed: true });
    const before = counts(svc);
    const arch = svc.docArchive(d.id, { reason: 'probe-archive' });
    const after = counts(svc);
    const row = svc.base.db.prepare('SELECT archived_at FROM documents WHERE id=?').get(d.id);
    const doc = svc.docs.get(d.id);
    const hit = await svc.docSearch(tok, { minCos: 0.2, mode: 'rrf', k: 10 });
    const mine = (hit.passages || []).filter((p) => String(p.docId) === String(d.id));
    const ok = arch && arch.ok === true
      && after.documents === before.documents && after.chunks === before.chunks && after.vectors === before.vectors
      && Number(row && row.archived_at) > 0
      && doc && String(doc.text || '').includes(tok)
      && mine.length >= 1 && mine[0].archived === true;
    svc.close();
    return { ok, detail: JSON.stringify({ before, after, archived_at: row && row.archived_at, textKept: String(doc && doc.text || '').includes(tok), hits: mine }) };
  });

/* ═══ V-D04 版本链（O3）═══ */
await t('V-D04', '版本链：同标题改内容后旧篇仍在且归档，新篇 version+1 / supersedes_id / superseded_by 齐全',
  async () => {
    const svc = mkSvc({}, 'd04');
    const tok = 'ver' + Math.random().toString(36).slice(2, 6);
    const title = '版本链样本 ' + tok;
    const v1 = await svc.docAdd({ title, text: '第一版内容 ' + tok + '。', source: 'probe', embed: false });
    const v2 = await svc.docAdd({ title, text: '第二版内容改过了 ' + tok + '。', source: 'probe', embed: false });
    const old = svc.docs.get(v1.id);
    const cur = svc.docs.get(v2.id);
    // 链无悬空：supersedes_id / superseded_by 互指
    const ok = v2.replaced === v1.id
      && Number(cur.version) === Number(old.version) + 1
      && String(cur.supersedes_id) === String(v1.id)
      && String(old.superseded_by) === String(v2.id)
      && Number(old.archived_at) > 0
      && svc.base.db.prepare('SELECT COUNT(*) c FROM documents WHERE id=?').get(v1.id).c === 1;
    svc.close();
    return { ok, detail: JSON.stringify({ v1: { id: v1.id, version: old.version, archived_at: old.archived_at, superseded_by: old.superseded_by }, v2: { id: v2.id, version: cur.version, supersedes_id: cur.supersedes_id, replaced: v2.replaced } }) };
  });

/* ═══ V-D05 口径修正（O7）═══ */
await t('V-D05', '口径修正：回放开发文档 C13 已按 O2/O3 改为「一致（O2/O3 已落地）」并指向本轮验收',
  async () => {
    const p = path.join(DOC_DIR, '记忆系统-回放模块-开发文档.md');
    if (!DOC_DIR || !fs.existsSync(p)) return {skip:true, detail:'需 DSH_HUI_TEST_DOC_DIR 中的项目私有开发文档'};
    const txt = fs.readFileSync(p, 'utf8');
    const line = txt.split(/\r?\n/).find((l) => /\|\s*C13\s*\|/.test(l)) || '';
    const ok = /一致（O2\/O3 已落地）/.test(line)
      && /O2\/O3/.test(line)
      && /V-D03/.test(line) && /V-D04/.test(line);
    return { ok, detail: JSON.stringify({ file: path.basename(p), c13: line.trim(), note: '与原验收表措辞「不再判一致，改为不一致（待 O2/O3 落地）」不同：O2/O3 已落地，现状判「一致（O2/O3 已落地）」' }) };
  });

/* ═══ V-D06 提炼不空转（O5）═══ */
await t('V-D06', '提炼不空转：无 claim 无 empty 拒打戳；血缘写不进去整体回滚；empty:true 显式声明才打戳',
  async () => {
    const svc = mkSvc({}, 'd06');
    const tok = 'dig' + Math.random().toString(36).slice(2, 6);
    const d = await svc.docAdd({ title: '提炼样本 ' + tok, text: '提炼样本正文 ' + tok + '。', source: 'probe', embed: false });
    const digestedOf = (id) => Number((svc.base.db.prepare('SELECT digested_at FROM documents WHERE id=?').get(id) || {}).digested_at || 0);
    // (a) 无 claim 无 empty
    const a = await svc.docDigestDone(d.id, '空转尝试', false, [], false);
    const aOk = a && a.ok === false && a.error === 'doc_digest_no_claim' && digestedOf(d.id) === 0;
    // (b) 有 claims 但原文不存在 → 血缘写不进去 → 整体回滚
    const beforeLineage = counts(svc).lineage;
    const b = await svc.docDigestDone('doc_missing_' + tok, '血缘缺失', false, [{ claim: '孤儿主张 ' + tok, chunkOrd: 0 }], false);
    const afterLineage = counts(svc).lineage;
    const bOk = b && b.ok === false && b.error === 'doc_lineage_missing' && afterLineage === beforeLineage && digestedOf(d.id) === 0;
    // (c) empty:true → 打戳 + doc-digest-empty 执据
    const c = await svc.docDigestDone(d.id, '明确声明不值得记', false, [], true);
    const receipts = svc.base.receipts(50, { kind: 'doc' });
    const hasEmpty = receipts.some((r) => r.op === 'doc-digest-empty' && String(r.target) === String(d.id));
    const cOk = c && c.ok === true && digestedOf(d.id) > 0 && hasEmpty;
    svc.close();
    return { ok: aOk && bOk && cOk, detail: JSON.stringify({ a: { error: a && a.error, digested: digestedOf(d.id) }, b: { error: b && b.error, lineageBefore: beforeLineage, lineageAfter: afterLineage }, c: { ok: c && c.ok, digested: digestedOf(d.id), hasEmptyReceipt: hasEmpty } }) };
  });

/* ═══ V-D07 待提炼可搜（O12）═══ */
await t('V-D07', '待提炼可搜：embedPolicy=on-read 读完即语义命中；none 时读完仍搜不到且不调嵌入',
  async () => {
    const out = {};
    // (a) on-read
    {
      const svc = mkEmptySvc({ capture: { ...DEFAULTS.capture, embedPolicy: 'on-read' } }, 'd07a');
      const fake = fakeEmbedder();
      injectEmbedder(svc, fake);
      const sid = 'session-d07-' + Math.random().toString(36).slice(2, 8);
      const session = { id: sid, ts: Date.now() };
      svc.noteCapture(session, { seq: 1, type: 'user/message', data: { message: { content: [{ type: 'text', text: '我下周要去成都出差，要住宽窄巷子附近那家川菜馆。' }] } } });
      svc.noteCapture(session, { seq: 2, type: 'turn/end', data: {} });
      await svc.sealCaptures();
      const pend = svc.docPending({ limit: 200 });
      const mine = (pend.pending || []).find((d) => String(d.source || '') === 'session:' + sid);
      const rf = await svc.docReadFull(String(mine.id));
      const hits = await svc.docSearch('成都川菜馆宽窄巷子', { minCos: 0.2, mode: 'vector', k: 20 });
      const mineHits = (hits.passages || []).filter((p) => String(p.docId) === String(mine.id));
      out.onRead = { embedState: rf.embedState, vectors: rf.vectors, hits: mineHits.length, cos: mineHits[0] && mineHits[0].cos };
      svc.close();
    }
    // (b) none
    {
      const svc = mkEmptySvc({ capture: { ...DEFAULTS.capture, embedPolicy: 'none' } }, 'd07b');
      const fake = fakeEmbedder();
      injectEmbedder(svc, fake);
      const sid = 'session-d07n-' + Math.random().toString(36).slice(2, 8);
      const session = { id: sid, ts: Date.now() };
      svc.noteCapture(session, { seq: 1, type: 'user/message', data: { message: { content: [{ type: 'text', text: '另一段会话原文，讲的是青海湖的环湖路线。' }] } } });
      svc.noteCapture(session, { seq: 2, type: 'turn/end', data: {} });
      await svc.sealCaptures();
      const pend = svc.docPending({ limit: 200 });
      const mine = (pend.pending || []).find((d) => String(d.source || '') === 'session:' + sid);
      const before = fake.calls;
      const rf = await svc.docReadFull(String(mine.id));
      const afterRead = fake.calls;
      const hits = await svc.docSearch('青海湖环湖路线', { minCos: 0.2, mode: 'vector', k: 20 });
      const mineHits = (hits.passages || []).filter((p) => String(p.docId) === String(mine.id));
      out.none = { skipped: rf.vectors && rf.vectors.skipped, reason: rf.vectors && rf.vectors.reason, embedCallsDuringRead: afterRead - before, hits: mineHits.length };
      svc.close();
    }
    const ok = out.onRead.hits >= 1 && out.onRead.embedState === 'ok'
      && out.none.skipped === true && out.none.reason === 'embed_policy_none'
      && out.none.embedCallsDuringRead === 0 && out.none.hits === 0;
    return { ok, detail: JSON.stringify(out) };
  });

/* ═══ V-D08 注入可溯（O16/O21）═══ */
await t('V-D08', '注入可溯：资料块带 #doc尾6位 + 段号 + 「已归档」，总量 ≤ docBlockBytes，与命中池不重复',
  async () => {
    const svc = mkSvc({}, 'd08');
    const docId = 'doc_probe123456789';
    const inj = await engine.buildInjection(svc.store, svc.engineCfg, {
      query: 'probe_token_d08',
      queries: ['probe_token_d08'],
      docPassages: [{ title: '可溯资料', ord: 0, cos: 0.95, text: '可溯资料正文 probe_token_d08 与命中池重复的句子。', docId, archived: true }]
    });
    const docBlock = ((inj && inj.blocks) || []).find((x) => x.kind === 'docs');
    const text = String(docBlock?.text || '');
    const segs = text.split('\n').filter((l) => l.includes('［'));
    const label = segs[0] || '';
    const srcTagOk = label.includes('#' + docId.slice(-6));
    const ordOk = /第1段/.test(label);
    const archOk = label.includes('已归档');
    const bytesOk = Number(docBlock?.bytes || 0) <= Number(svc.engineCfg.inject.docBlockBytes || 1200);
    // 池间去重：同一段原文已在命中池给过 → 资料池不再给
    const claim = '这句不该在资料池里重复出现';
    const id = 'u_d08_' + Math.random().toString(36).slice(2, 10);
    svc.store.insertUnit({ id, space_id: 'default', claim, body: '记忆正文提到 probe_token_d08 这个词用来验池间去重。', body_sha: 'sha_d08_' + id, strength: 0.6, emotion: 0, status: 'live' });
    const inj2 = await engine.buildInjection(svc.store, svc.engineCfg, {
      query: 'probe_token_d08',
      queries: ['probe_token_d08'],
      docPassages: [{ title: '重复资料', ord: 0, cos: 0.95, text: claim + '，后面还有更多内容。' }]
    });
    const hitBlock = ((inj2 && inj2.blocks) || []).find((x) => x.kind === 'hits');
    const docBlock2 = ((inj2 && inj2.blocks) || []).find((x) => x.kind === 'docs');
    const leaked = String(docBlock2?.text || '').includes(claim);
    const inHit = String(hitBlock?.text || '').includes(claim);
    svc.close();
    const ok = Boolean(docBlock) && srcTagOk && ordOk && archOk && bytesOk && inHit && !leaked;
    return { ok, detail: JSON.stringify({ segs: segs.length, label, srcTagOk, ordOk, archOk, bytes: docBlock?.bytes, budget: svc.engineCfg.inject.docBlockBytes, inHitPool: inHit, leakedToDocPool: leaked }) };
  });

/* ═══ V-D09 阈值单源（O8）═══ */
await t('V-D09', '阈值单源：自检不报、lib/ 下无 minCos 字面量、工具层与 HTTP 层同取 cfg.thresholds.docLoose',
  async () => {
    const svc = mkSvc({}, 'd09');
    const self = svc.selfCheck();
    const chk = (self.checks || []).find((c) => c.id === 'threshold-single-source');
    // lib/ 下（除 config.js）不得出现作为 minCos 默认的字面量
    const libDir = path.join(ROOT, 'lib');
    const offenders = [];
    const walk = (dir) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) { walk(full); continue; }
        if (!e.name.endsWith('.js') || e.name === 'config.js') continue;
        fs.readFileSync(full, 'utf8').split(/\r?\n/).forEach((l, i) => {
          if (/minCos/.test(l) && /\b0\.(34|42|5|7)\b/.test(l)) offenders.push(path.basename(full) + ':' + (i + 1) + ': ' + l.trim().slice(0, 100));
        });
      }
    };
    walk(libDir);
    // 工具层默认门槛 = cfg.thresholds.docLoose
    const searched = await svc.docSearch('dsh-hui-memory', { k: 2 });
    const toolMin = Number(searched.minCos);
    const cfgLoose = Number(svc.cfg.thresholds.docLoose);
    // HTTP 层：routes.js 读 svc.cfg.thresholds.docLoose
    const routes = fs.readFileSync(path.join(ROOT, 'lib/routes.js'), 'utf8');
    const httpSameSource = /ths\.docLoose/.test(routes) && /svc\.cfg[^\n]*thresholds/.test(routes);
    const ok = chk && chk.ok === true && offenders.length === 0 && toolMin === cfgLoose && httpSameSource;
    svc.close();
    return { ok, detail: JSON.stringify({ selfCheckOk: chk && chk.ok, selfCheckDetail: chk && chk.detail, offenders, toolMin, cfgLoose, httpSameSource }) };
  });

/* ═══ V-D10 维度显式（O9）═══ */
await t('V-D10', '维度显式：doc_vectors.dim 改错 → doc_embedding_dim_mismatch + reindex 指引且不落关键词；恢复后正常命中',
  async () => {
    const svc = mkSvc({}, 'd10');
    injectEmbedder(svc, fakeEmbedder());
    const tok = '青稞酒酿探针' + Math.random().toString(36).slice(2, 5);
    const d = await svc.docAdd({ title: '维度样本 ' + tok, text: '维度样本正文 ' + tok + '。', source: 'probe', embed: true });
    const good = await svc.docSearch(tok, { minCos: 0.2, mode: 'rrf', k: 10 });
    const goodHit = (good.passages || []).some((p) => String(p.docId) === String(d.id));
    const chunk = svc.base.db.prepare('SELECT id FROM doc_chunks WHERE doc_id=? LIMIT 1').get(d.id);
    svc.base.db.prepare('UPDATE doc_vectors SET dim=999 WHERE chunk_id=?').run(chunk.id);
    const bad = await svc.docSearch(tok, { minCos: 0.2, mode: 'rrf', k: 10 });
    svc.base.db.prepare('UPDATE doc_vectors SET dim=1024 WHERE chunk_id=?').run(chunk.id);
    const restored = await svc.docSearch(tok, { minCos: 0.2, mode: 'rrf', k: 10 });
    const restoredHit = (restored.passages || []).some((p) => String(p.docId) === String(d.id));
    svc.close();
    const ok = goodHit
      && bad && bad.error === 'doc_embedding_dim_mismatch' && /reindex/.test(String(bad.reindex || ''))
      && (bad.passages || []).length === 0 && bad.via === 'none'
      && restoredHit;
    return { ok, detail: JSON.stringify({ goodHit, badError: bad && bad.error, badVia: bad && bad.via, badPassages: (bad.passages || []).length, reindex: bad && bad.reindex, restoredHit }) };
  });

/* ═══ V-D11 FTS 可用（O10）═══ */
await t('V-D11', 'FTS 可用：中文查询命中 via=fts，老库首开后 doc_fts 行数 = doc_chunks 行数',
  async () => {
    const svc = mkSvc({}, 'd11');
    if (!SRC_DB) await svc.docAdd({title:'合成 FTS 样本',text:'中文记忆检索应能够命中这个样本。',embed:false});
    const docs = svc.docs;
    const ftsRows = Number(svc.base.db.prepare('SELECT COUNT(*) c FROM doc_fts').get().c);
    const chunkRows = Number(svc.base.db.prepare('SELECT COUNT(*) c FROM doc_chunks').get().c);
    const lex = docs.searchLexical('记忆', 10);
    const via = lex.via;
    const ok = ftsRows === chunkRows && via === 'fts' && lex.rows.length >= 1;
    svc.close();
    return { ok, detail: JSON.stringify({ ftsRows, chunkRows, via, hits: lex.rows.length, note: 'FTS5 unicode61 + 自建中文 bigram 表（doc_fts_bigram）' }) };
  });

/* ═══ V-D11P FTS 相对 LIKE 的量级改善（O10 性能子项）═══ */
await t('V-D11P', 'FTS 相对 LIKE 有量级改善：20k 块库稀有词场景下 FTS 明显快于 LIKE（命中数一致）',
  async () => {
    const svc = mkSvc({}, 'd11p');
    const db = svc.base.db;
    const RARE = 'zzprobe' + Math.random().toString(36).slice(2, 8);
    db.prepare('INSERT INTO documents (id,space_id,title,source,bytes,sha,chunks,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)')
      .run('syn_d11p', 'default', '合成大库', 'probe', 0, 'syn_sha_doc_d11p', 20000, Math.floor(Date.now() / 1000), Math.floor(Date.now() / 1000));
    const ins = db.prepare('INSERT INTO doc_chunks (id,doc_id,space_id,ord,text,bytes,sha,archived) VALUES (?,?,?,?,?,?,?,0)');
    db.exec('BEGIN');
    for (let i = 0; i < 20000; i += 1) {
      const rare = i === 137 ? ' ' + RARE + ' ' : ' ';
      ins.run('syn_d11p_c' + i, 'syn_d11p', 'default', i, 'synthetic row ' + i + rare + 'filler content for scale', 64, 'syn_sha_d11p_' + i);
    }
    db.exec('COMMIT');
    const docs = svc.docs;
    let f = 0, l = 0;
    for (let i = 0; i < 5; i += 1) {
      const a = Date.now(); docs.searchLexical(RARE, 20); f += Date.now() - a;
      const b = Date.now(); docs.keyword(RARE, 20); l += Date.now() - b;
    }
    const avgFts = f / 5, avgLike = l / 5;
    const lex = docs.searchLexical(RARE, 20);
    const likeN = docs.keyword(RARE, 20).length;
    const chunks = Number(db.prepare('SELECT COUNT(*) c FROM doc_chunks').get().c);
    svc.close();
    const ratio = avgLike > 0 ? avgLike / Math.max(avgFts, 0.1) : 0;
    const ok = lex.via === 'fts' && lex.rows.length === likeN && likeN >= 1 && ratio >= 2;
    return { ok, detail: JSON.stringify({ chunks, avgFtsMs: avgFts, avgLikeMs: avgLike, ratio: Number(ratio.toFixed(2)), ftsHits: lex.rows.length, likeHits: likeN, note: '常见词场景 FTS 未必更快（要排 rank）；稀有词同命中数下 FTS 显著快于 LIKE' }) };
  });

/* ═══ V-D12 RRF 融合（O11）═══ */
await t('V-D12', 'RRF 融合：语义近 + 词面同两类命中都在、按 RRF 分值排序；单路命中也不出空',
  async () => {
    const svc = mkSvc({}, 'd12');
    injectEmbedder(svc, fakeEmbedder());
    const a = await svc.docAdd({ title: '语义样本甲', text: '这座城市以高迪的建筑闻名，穹顶与马赛克外墙是它的招牌。', source: 'probe', embed: true });
    const b = await svc.docAdd({ title: '词面样本乙', text: '项目编号 ZX7741 的验收记录存放在这里。', source: 'probe', embed: true });
    const q = '高迪建筑 ZX7741';
    const rrf = await svc.docSearch(q, { minCos: 0.2, mode: 'rrf', k: 10 });
    const ids = (rrf.passages || []).map((p) => String(p.docId));
    const rrfScores = (rrf.passages || []).map((p) => Number(p.rrf || 0));
    const sorted = rrfScores.every((v, i) => i === 0 || rrfScores[i - 1] >= v);
    const hasA = ids.includes(String(a.id));
    const hasB = ids.includes(String(b.id));
    const single = await svc.docSearch('ZX7741', { minCos: 0.2, mode: 'keyword', k: 10 });
    const singleOk = (single.passages || []).length >= 1;
    svc.close();
    const ok = rrf.via === 'rrf' && hasA && hasB && sorted && singleOk && rrfScores.every((v) => v > 0);
    return { ok, detail: JSON.stringify({ via: rrf.via, ids, rrfScores, sorted, hasA, hasB, singlePathHits: (single.passages || []).length }) };
  });

/* ═══ V-D13 归档可标（O24）═══ */
await t('V-D13', '归档可标：检索命中带 archived=true，但 docPassagesFor 不返回归档篇',
  async () => {
    const svc = mkSvc({}, 'd13');
    injectEmbedder(svc, fakeEmbedder());
    const tok = '归档标记探针' + Math.random().toString(36).slice(2, 5);
    const d = await svc.docAdd({ title: '标记样本 ' + tok, text: '标记样本正文 ' + tok + '。', source: 'probe', embed: true });
    svc.docArchive(d.id, { reason: 'probe' });
    const hit = await svc.docSearch(tok, { minCos: 0.2, mode: 'rrf', k: 10 });
    const mine = (hit.passages || []).filter((p) => String(p.docId) === String(d.id));
    const passages = await svc.docPassagesFor(tok);
    const inInjection = (passages || []).some((p) => String(p.docId) === String(d.id));
    svc.close();
    const ok = mine.length >= 1 && mine[0].archived === true && !inInjection;
    return { ok, detail: JSON.stringify({ hits: mine.map((p) => ({ cos: p.cos, archived: p.archived, version: p.version })), docPassagesFor: passages.length, inInjection }) };
  });

/* ═══ V-D14 空闲保护（O6）═══ */
await t('V-D14', '空闲保护：idleOnly 时最近 10 分钟有活动不触发 seal；从未有活动可触发（按 index.js 同一判定式复算）',
  async () => {
    const svc = mkSvc({}, 'd14');
    const indexSrc = fs.readFileSync(path.join(ROOT, 'lib/index.js'), 'utf8');
    const gateSrc = /if \(lastAt > 0 && Date\.now\(\) - lastAt < idleMs\) return;/.test(indexSrc);
    const idleMs = Number((svc.cfg.capture && svc.cfg.capture.idleMs) || 600000);
    // (a) 最近有活动 → 不触发（onTurnEnd=true 让轮次立刻落 capture_turns，lastAt 才有值）
    const svcA = mkSvc({ capture: { ...DEFAULTS.capture, onTurnEnd: true } }, 'd14a');
    const sid = 'session-d14-' + Math.random().toString(36).slice(2, 8);
    const session = { id: sid, ts: Date.now() };
    svcA.noteCapture(session, { seq: 1, type: 'user/message', data: { message: { content: [{ type: 'text', text: '刚说的一句话，用来制造最近活动。' }] } } });
    svcA.noteCapture(session, { seq: 2, type: 'turn/end', data: {} });
    const statActive = svcA.captureStats();
    const lastAt = Number(statActive.lastAt || 0);
    const skipActive = !!(lastAt > 0 && Date.now() - lastAt < idleMs);
    // (b) 从未有过活动（干净库）→ 视为空闲，可触发
    const svc2 = mkEmptySvc({}, 'd14b');
    const statIdle = svc2.captureStats();
    const lastAt2 = Number(statIdle.lastAt || 0);
    const skipIdle = !!(lastAt2 > 0 && Date.now() - lastAt2 < idleMs);
    svcA.close(); svc2.close();
    const ok = gateSrc && skipActive === true && skipIdle === false && idleMs === 600000;
    return { ok, detail: JSON.stringify({ gateSrc, idleMs, activeLastAt: lastAt, skipActive, idleLastAt: lastAt2, skipIdle, note: '判定式与 lib/index.js capture 定时器完全一致（lastAt>0 且 now-lastAt<idleMs 才跳过）' }) };
  });

/* ═══ V-D15 工具结果全留（O13）═══ */
await t('V-D15', '工具结果全留：toolOutput=full 一回合 3 次工具调用全留；=last 只留一次',
  async () => {
    const run = (mode) => {
      const svc = mkSvc({ capture: { ...DEFAULTS.capture, toolOutput: mode, onTurnEnd: true } }, 'd15-' + mode);
      const sid = 'session-d15-' + mode + '-' + Math.random().toString(36).slice(2, 8);
      const session = { id: sid, ts: Date.now() };
      // seq 必须严格递增（capture 有水位线，seq 不递增的事件会被当重投丢掉）
      svc.noteCapture(session, { seq: 1, type: 'user/message', data: { message: { content: [{ type: 'text', text: '这一轮调用三个工具。' }] } } });
      let seq = 2;
      for (let i = 1; i <= 3; i += 1) {
        svc.noteCapture(session, { seq: seq++, type: 'tool/call', data: { name: 'tool' + i, args: { i } } });
        svc.noteCapture(session, { seq: seq++, type: 'tool/result', data: { text: '结果' + i + '内容' } });
      }
      svc.noteCapture(session, { seq: seq++, type: 'turn/end', data: {} });
      const row = svc.base.db.prepare('SELECT text FROM capture_turns WHERE sid=? ORDER BY id DESC LIMIT 1').get(sid);
      const text = String((row && row.text) || '');
      const outs = (text.match(/\[输出\]/g) || []).length;
      const has1 = text.includes('结果1内容');
      const has2 = text.includes('结果2内容');
      const has3 = text.includes('结果3内容');
      svc.close();
      return { outs, has1, has2, has3, text: text.slice(0, 400) };
    };
    const full = run('full');
    const last = run('last');
    const ok = full.outs === 3 && full.has1 && full.has2 && full.has3
      && last.outs === 1 && last.has3;
    return { ok, detail: JSON.stringify({ full, last, note: 'full = 每次调用的结果都在；last = 只留最后一次的结果' }) };
  });

/* ═══ V-D16 无死配置（O14）═══ */
await t('V-D16', '无死配置：自检 config_key_unused 不报；capture 键每个都有行为说明；onTurnEnd=true 回合结束即落库',
  async () => {
    const svc = mkSvc({}, 'd16');
    const self = svc.selfCheck();
    const chk = (self.checks || []).find((c) => c.id === 'config_key_unused');
    // 每个 capture 键都要有行为说明：开发文档点名（§3.6 O14 定案表 / §6.1 配置表）或 config.js 旁有注释
    const cfgSrc = fs.readFileSync(path.join(ROOT, 'lib/config.js'), 'utf8').split(/\r?\n/);
    const devPath = path.join(DOC_DIR, '记忆系统-资料模块-开发文档.md');
    const devSrc = DOC_DIR && fs.existsSync(devPath) ? fs.readFileSync(devPath, 'utf8') : '';
    const KEYS = ['enabled', 'onTurnEnd', 'catchUpOnStart', 'maxTextChars', 'toolOutput', 'embedPolicy', 'sealTimer', 'idleOnly', 'idleMs', 'intervalMs', 'extractBatch', 'blobDedupe'];
    const undocumented = [];
    for (const k of KEYS) {
      const inDoc = devSrc.includes('capture.' + k) || devSrc.includes('| ' + k + ' |') || devSrc.includes('| ' + k + ' ');
      const idx = cfgSrc.findIndex((l) => new RegExp('(^|[\\s{,])' + k + ':').test(l));
      if (idx < 0) { undocumented.push(k + ':配置里没有这个键'); continue; }
      const ctx = cfgSrc.slice(Math.max(0, idx - 4), idx + 2).join('\n');
      const commented = ctx.includes('//');
      if (!inDoc && !commented) undocumented.push(k);
    }
    // onTurnEnd=true → 回合结束即有 capture_turns 行
    const svc2 = mkSvc({ capture: { ...DEFAULTS.capture, onTurnEnd: true } }, 'd16b');
    const sid = 'session-d16-' + Math.random().toString(36).slice(2, 8);
    svc2.noteCapture({ id: sid, ts: Date.now() }, { seq: 1, type: 'user/message', data: { message: { content: [{ type: 'text', text: '回合结束时应该已经落库。' }] } } });
    svc2.noteCapture({ id: sid, ts: Date.now() }, { seq: 2, type: 'turn/end', data: {} });
    const rows = svc2.base.db.prepare('SELECT COUNT(*) c FROM capture_turns WHERE sid=?').get(sid).c;
    svc.close(); svc2.close();
    const ok = chk && chk.ok === true && undocumented.length === 0 && Number(rows) === 1;
    return { ok, detail: JSON.stringify({ selfCheckOk: chk && chk.ok, selfCheckDetail: chk && chk.detail, undocumented, captureTurnsAfterTurnEnd: rows }) };
  });

/* ═══ V-D17 截断可见（O15）═══ */
await t('V-D17', '截断可见：12000 字单轮截到 6000，头/尾/省略标记可见，truncated 与原始长度可查',
  async () => {
    const svc = mkSvc({ capture: { ...DEFAULTS.capture, onTurnEnd: true } }, 'd17');
    const sid = 'session-d17-' + Math.random().toString(36).slice(2, 8);
    const long = '头' + '甲乙丙丁戊己庚辛壬癸'.repeat(2400) + '尾';
    svc.noteCapture({ id: sid, ts: Date.now() }, { seq: 1, type: 'user/message', data: { message: { content: [{ type: 'text', text: long }] } } });
    svc.noteCapture({ id: sid, ts: Date.now() }, { seq: 2, type: 'turn/end', data: {} });
    const row = svc.base.db.prepare('SELECT text, truncated, original_length FROM capture_turns WHERE sid=? ORDER BY id DESC LIMIT 1').get(sid);
    const text = String((row && row.text) || '');
    const headOk = text.startsWith('我：头');
    const tailOk = text.includes('尾');
    const markerOk = /……（原文共 \d+ 字，此处省略 \d+ 字）……/.test(text);
    const truncOk = Number(row && row.truncated) === 1;
    const origOk = Number(row && row.original_length) >= 12000;
    const lenOk = text.length <= 6100;
    svc.close();
    const ok = headOk && tailOk && markerOk && truncOk && origOk && lenOk;
    return { ok, detail: JSON.stringify({ headOk, tailOk, markerOk, truncOk, original_length: row && row.original_length, storedLen: text.length, lenOk, tail: text.slice(-40) }) };
  });

/* ═══ V-D18 embedder 单一入口（O22）═══ */
await t('V-D18', 'embedder 单一入口：资料与记忆同一 embedder；改一处配置两端同时生效；预留注释块写明拆分步骤',
  async () => {
    const svc = mkSvc({}, 'd18');
    const same = svc.docs.embedder === svc.embedder;
    const beforeModel = svc.embedder.model;
    svc.cfg.embedding.model = 'bge-m3-probe';
    const afterModel = svc.embedder.model;
    const docsModel = svc.docs.embedder.model;
    const bothChanged = afterModel === 'bge-m3-probe' && docsModel === 'bge-m3-probe';
    svc.cfg.embedding.model = beforeModel;
    // 预留注释块
    const src = fs.readFileSync(path.join(ROOT, 'lib/service.js'), 'utf8');
    const hasBlock = /预留：后期拆两路的改动点/.test(src);
    const hasSteps = /这里按用途分流/.test(src) && /缓存键要带上用途/.test(src) && /换模型后资料向量要 reindex/.test(src);
    const docSrc = fs.readFileSync(path.join(ROOT, 'lib/documents.js'), 'utf8');
    const ctorInDocs = /new Embedder\(/.test(docSrc);
    const ctorInService = (src.match(/new Embedder\(/g) || []).length;
    const singleEntry = /embedderFor\(spaceId = null\)/.test(src) && !ctorInDocs && ctorInService <= 2;
    svc.close();
    const ok = same && bothChanged && hasBlock && hasSteps && singleEntry;
    return { ok, detail: JSON.stringify({ sameInstance: same, beforeModel, afterModel, docsModel, bothChanged, hasBlock, hasSteps, singleEntry, ctorInDocs, ctorInService, note: '唯一构造点 = service.js 的 get embedder（另一处是 testProvider 探针实例）；documents.js 不自己 new Embedder' }) };
  });

/* ═══ V-D19 二次确认 + 端点分离（O20/O23）═══ */
await t('V-D19', '二次确认 + 端点分离：预检给 token/摘要/警告且不改数据；无错 token 拒删；正确 token 才物理删；默认关闭；doc-delete 只归档',
  async () => {
    const out = {};
    // 默认 allowPurge=false
    {
      const svc = mkSvc({}, 'd19a');
      const tok = 'pur' + Math.random().toString(36).slice(2, 6);
      const d = await svc.docAdd({ title: '清除样本 ' + tok, text: '清除样本正文 ' + tok + '。', source: 'probe', embed: false });
      const before = counts(svc);
      const r = svc.docPurge(d.id, { reason: 'test', confirmToken: 'x' });
      const after = counts(svc);
      out.disabled = { error: r && r.error, unchanged: after.documents === before.documents && after.chunks === before.chunks };
      svc.close();
    }
    // allowPurge=true：预检 / 错 token / 正确 token
    {
      const svc = mkSvc({ doc: { ...DEFAULTS.doc, allowPurge: true } }, 'd19b');
      const tok = 'pur' + Math.random().toString(36).slice(2, 6);
      const d = await svc.docAdd({ title: '清除样本 ' + tok, text: '清除样本正文 ' + tok + '。', source: 'probe', embed: false });
      const before = counts(svc);
      const pre = svc.docPurgePrecheck(d.id);
      const afterPre = counts(svc);
      const noToken = svc.docPurge(d.id, { reason: 'test' });
      const wrongToken = svc.docPurge(d.id, { reason: 'test', confirmToken: 'pur_wrong_token' });
      const afterWrong = counts(svc);
      const right = svc.docPurge(d.id, { reason: 'test', confirmToken: pre.confirmToken });
      const afterRight = counts(svc);
      const receipts = svc.base.receipts(50, { kind: 'doc' });
      const purgeReceipt = receipts.find((r) => r.op === 'doc-purge' && String(r.target) === String(d.id));
      svc.close();
      out.enabled = {
        preOk: pre && pre.ok === true && !!pre.token && !!pre.confirmToken && !!pre.summary && /不可恢复/.test(String(pre.warning || '')),
        preUnchanged: afterPre.documents === before.documents && afterPre.chunks === before.chunks,
        noTokenError: noToken && noToken.error,
        wrongTokenError: wrongToken && wrongToken.error,
        wrongUnchanged: afterWrong.documents === before.documents && afterWrong.chunks === before.chunks,
        purged: right && right.ok === true && right.purged === true,
        purgedGone: afterRight.documents === before.documents - 1 && afterRight.chunks === before.chunks - 1,
        receipt: purgeReceipt ? { op: purgeReceipt.op, kind: purgeReceipt.kind, reason: purgeReceipt.reason, after: purgeReceipt.after } : null
      };
    }
    // doc-delete 只归档（老接口 docRemove + HTTP 端点源码）
    {
      const svc = mkSvc({}, 'd19c');
      const tok = 'del' + Math.random().toString(36).slice(2, 6);
      const d = await svc.docAdd({ title: '删除样本 ' + tok, text: '删除样本正文 ' + tok + '。', source: 'probe', embed: false });
      const before = counts(svc);
      const r = svc.docRemove(d.id);
      const after = counts(svc);
      const row = svc.base.db.prepare('SELECT archived_at FROM documents WHERE id=?').get(d.id);
      const routes = fs.readFileSync(path.join(ROOT, 'lib/routes.js'), 'utf8');
      const deleteBlock = routes.split('/hui-memory/doc-delete')[1] || '';
      const archiveOnly = /docArchive\(/.test(deleteBlock.slice(0, 600));
      svc.close();
      out.delete = { removed: r === true, unchanged: after.documents === before.documents && after.chunks === before.chunks, archived_at: row && row.archived_at, routeArchiveOnly: archiveOnly };
    }
    const e = out.enabled;
    const ok = out.disabled.error === 'doc_purge_disabled' && out.disabled.unchanged
      && e.preOk && e.preUnchanged
      && e.noTokenError === 'doc_purge_confirm_required' && e.wrongTokenError === 'doc_purge_confirm_required' && e.wrongUnchanged
      && e.purged && e.purgedGone && !!e.receipt && e.receipt.kind === 'doc'
      && out.delete.removed && out.delete.unchanged && Number(out.delete.archived_at) > 0 && out.delete.routeArchiveOnly;
    return { ok, detail: JSON.stringify(out) };
  });

/* ═══ V-D20 执据分流（O19）═══ */
await t('V-D20', '执据分流：receipts 按 kind=doc 可单独筛出；after 含 sha/embed_state/version；资料动作不标 kind=replay',
  async () => {
    const svc = mkSvc({}, 'd20');
    const tok = 'rcp' + Math.random().toString(36).slice(2, 6);
    const d = await svc.docAdd({ title: '执据样本 ' + tok, text: '执据样本正文 ' + tok + '。', source: 'probe', embed: false });
    svc.docArchive(d.id, { reason: 'probe' });
    const docReceipts = svc.base.receipts(500, { kind: 'doc' });
    // 全库口径：资料动作（op 以 doc- 开头）一条都不能留在 kind='replay'（老库已回填，见 db.js）
    const misfiled = Number((svc.base.db
      .prepare("SELECT COUNT(*) AS c FROM receipts WHERE op LIKE 'doc-%' AND (kind IS NULL OR kind <> 'doc')")
      .get() || {}).c || 0);
    // 新产生的执据必须带 sha / embed_state / version（老库里的旧执据是老格式，不算）
    const fresh = docReceipts.filter((r) => String(r.target || '') === String(d.id));
    const withFields = fresh.filter((r) => r.after && r.after.sha !== undefined && r.after.embed_state !== undefined && r.after.version !== undefined);
    // 自检不报「资料动作标 kind=replay」
    const self = svc.selfCheck();
    const chk = (self.checks || []).find((c) => c.id === 'doc-action-kind');
    const ok = docReceipts.length >= 2 && misfiled === 0
      && fresh.length >= 2 && withFields.length === fresh.length
      && docReceipts.every((r) => String(r.kind) === 'doc')
      && !!chk && chk.ok === true;
    svc.close();
    return { ok, detail: JSON.stringify({ docReceipts: docReceipts.length, misfiled, freshOps: fresh.map((r) => r.op), withShaEmbedVersion: withFields.length, selfCheckDocKind: chk && { ok: chk.ok, detail: chk.detail }, sample: fresh[0] && fresh[0].after }) };
  });

/* ═══ V-D21 嵌入批量化（O18）═══ */
await t('V-D21', '嵌入批量化：20 块走批量（批量请求 1 次 ≤3）；3 块仍逐条；batch 返回顺序与输入顺序一致',
  async () => {
    // (a) 20 块 → 批量
    const svc = mkSvc({}, 'd21a');
    const fake = fakeEmbedder();
    injectEmbedder(svc, fake);
    const text20 = Array.from({ length: 20 }, (_, i) => para(i, 300)).join('\n\n');
    const d20 = await svc.docAdd({ title: '批量样本', text: text20, source: 'probe', embed: true });
    const a = { chunks: d20.chunks, embedBatchCalls: fake.batchCalls, embedCalls: fake.calls };
    svc.close();
    // (b) 3 块 → 逐条
    const svc2 = mkSvc({}, 'd21b');
    const fake2 = fakeEmbedder();
    injectEmbedder(svc2, fake2);
    const text3 = Array.from({ length: 3 }, (_, i) => para(i, 350)).join('\n\n');
    const d3 = await svc2.docAdd({ title: '逐条样本', text: text3, source: 'probe', embed: true });
    const b = { chunks: d3.chunks, embedBatchCalls: fake2.batchCalls, embedCalls: fake2.calls };
    svc2.close();
    // (c) embedBatch 保序（用真 Embedder + 乱序延迟的 embed）
    const emb = new Embedder({ endpoint: 'http://localhost:11434', model: 'bge-m3', dim: 4 });
    const inputs = ['a', 'slow-1', 'b', 'slow-2', 'c'];
    emb.embed = async (t) => {
      await new Promise((r) => setTimeout(r, String(t).startsWith('slow') ? 60 : 1));
      return [String(t).length, 1, 1, 1];
    };
    const out = await emb.embedBatch(inputs, 'document');
    const ordered = out.every((v, i) => v[0] === inputs[i].length);
    const ok = a.chunks === 20 && a.embedBatchCalls === 1 && a.embedBatchCalls <= 3
      && b.chunks === 3 && b.embedBatchCalls === 0 && b.embedCalls === 3
      && ordered;
    return { ok, detail: JSON.stringify({ a, b, ordered, note: '批量路径由 embedChunks 走 embedBatch（todo≥8），<8 逐条；embedBatch 按索引回填保序' }) };
  });

/* ═══ V-D22 资料层零物理删（O2/O3）═══ */
await t('V-D22', '资料层零物理删：走 doc-add / doc-archive / 正常替换后，documents/doc_chunks/doc_vectors 行数只增不减',
  async () => {
    const svc = mkSvc({}, 'd22');
    const before = counts(svc);
    const tok = 'nod' + Math.random().toString(36).slice(2, 6);
    const title = '零删样本 ' + tok;
    const d1 = await svc.docAdd({ title, text: '第一版 ' + tok, source: 'probe', embed: false });
    const d2 = await svc.docAdd({ title, text: '第二版 ' + tok, source: 'probe', embed: false });
    svc.docArchive(d1.id, { reason: 'probe' });
    const d3 = await svc.docAdd({ title: '零删样本三 ' + tok, text: '第三版 ' + tok, source: 'probe', embed: false });
    const after = counts(svc);
    const ok = after.documents === before.documents + 3
      && after.chunks === before.chunks + 3
      && after.vectors === before.vectors;
    svc.close();
    return { ok, detail: JSON.stringify({ before, after, docs: [d1.id, d2.id, d3.id] }) };
  });

/* ═══ V-D23 归档不进注入（O24/O21）═══ */
await t('V-D23', '归档不进注入：归档篇不出现在注入候选（docPassagesFor）里',
  async () => {
    const svc = mkSvc({}, 'd23');
    injectEmbedder(svc, fakeEmbedder());
    const tok = '注入归档探针' + Math.random().toString(36).slice(2, 5);
    const d = await svc.docAdd({ title: '注入样本 ' + tok, text: '注入样本正文 ' + tok + '。', source: 'probe', embed: true });
    const before = await svc.docPassagesFor(tok);
    svc.docArchive(d.id, { reason: 'probe' });
    const after = await svc.docPassagesFor(tok);
    const ok = before.some((p) => String(p.docId) === String(d.id)) && !after.some((p) => String(p.docId) === String(d.id));
    svc.close();
    return { ok, detail: JSON.stringify({ beforeIds: before.map((p) => p.docId), afterIds: after.map((p) => p.docId), docId: d.id }) };
  });

/* ═══ V-D24 阈值四入口一致（O8）═══ */
await t('V-D24', '阈值四入口一致：工具层 / HTTP 层 / 注入层 / 引擎层取同一 cfg.thresholds 键且值相同',
  async () => {
    const svc = mkSvc({}, 'd24');
    const ths = svc.cfg.thresholds;
    const tool = await svc.docSearch('dsh-hui-memory', { k: 2 });
    const toolMin = Number(tool.minCos);
    const routes = fs.readFileSync(path.join(ROOT, 'lib/routes.js'), 'utf8');
    const indexSrc = fs.readFileSync(path.join(ROOT, 'lib/index.js'), 'utf8');
    const serviceSrc = fs.readFileSync(path.join(ROOT, 'lib/service.js'), 'utf8');
    const engineSrc = fs.readFileSync(path.join(ROOT, 'lib/engine.js'), 'utf8');
    const httpUsesLoose = /ths\.docLoose/.test(routes) && /svc\.cfg/.test(routes);
    // 工具层不写死 minCos：它只调 svc.docSearch（默认阈值由服务层从 cfg.thresholds.docLoose 取）
    const toolBlock = indexSrc.split('hui_doc_search')[1]?.slice(0, 1800) || '';
    const toolUsesService = /svc\.docSearch\(/.test(indexSrc)
      && !/minCos\s*:\s*0\./.test(toolBlock)
      && /loose/.test(toolBlock);
    const injectUsesDocMin = /ths\.docMinCos \?\? THRESHOLD_DEFAULTS\.docMinCos/.test(serviceSrc);
    const engineUsesDocMin = /ths\.docMinCos \?\? THRESHOLD_DEFAULTS\.docMinCos/.test(engineSrc);
    const engTh = engine.effectiveThresholds(svc.cfg);
    const ok = toolMin === Number(ths.docLoose)
      && Number(engTh.docMinCos) === Number(ths.docMinCos)
      && httpUsesLoose && toolUsesService && injectUsesDocMin && engineUsesDocMin;
    svc.close();
    return { ok, detail: JSON.stringify({ toolMin, cfgDocLoose: Number(ths.docLoose), cfgDocMinCos: Number(ths.docMinCos), engineDocMinCos: Number(engTh.docMinCos), httpUsesLoose, toolUsesService, injectUsesDocMin, engineUsesDocMin }) };
  });

/* ═══ V-D25 注入侧设计未变 ═══ */
await t('V-D25', '注入侧设计未变：资料块 ≤2 段 / 每段 ≤320 字 / ≤1200B；三池额度独立；池间去重仍生效',
  async () => {
    const svc = mkSvc({}, 'd25');
    const mk = (i, cos) => ({ title: '未变样本', ord: i, cos, text: '第' + i + '段' + '甲'.repeat(500), docId: 'doc_d25_' + i });
    const inj = await engine.buildInjection(svc.store, svc.engineCfg, { query: '', docPassages: [mk(0, 0.9), mk(1, 0.85), mk(2, 0.8)] });
    const docBlock = ((inj && inj.blocks) || []).find((x) => x.kind === 'docs');
    const text = String(docBlock?.text || '');
    const segs = text.split('\n').filter((l) => l.includes('［'));
    const segLens = segs.map((l) => l.slice(l.indexOf('］') + 1).trim().length);
    const budgets = (inj && inj.budgets) || {};
    const poolBytes = (inj && inj.poolBytes) || {};
    const threePools = Number(budgets.soul) > 0 && Number(budgets.hit) > 0 && Number(budgets.doc) > 0
      && Number(budgets.hit) !== Number(budgets.soul)
      && Number(poolBytes.doc || 0) <= Number(budgets.doc || 0);
    // 池间去重
    const claim = '未变样本不该在资料池重复出现';
    const id = 'u_d25_' + Math.random().toString(36).slice(2, 10);
    svc.store.insertUnit({ id, space_id: 'default', claim, body: '记忆正文带 token_d25 用来验去重。', body_sha: 'sha_d25_' + id, strength: 0.6, emotion: 0, status: 'live' });
    const inj2 = await engine.buildInjection(svc.store, svc.engineCfg, { query: 'token_d25', queries: ['token_d25'], docPassages: [{ title: '重复', ord: 0, cos: 0.95, text: claim + '，后面还有内容。' }] });
    const hitBlock = ((inj2 && inj2.blocks) || []).find((x) => x.kind === 'hits');
    const docBlock2 = ((inj2 && inj2.blocks) || []).find((x) => x.kind === 'docs');
    const dedupOk = String(hitBlock?.text || '').includes(claim) && !String(docBlock2?.text || '').includes(claim);
    svc.close();
    const ok = Boolean(docBlock) && segs.length <= 2 && segLens.every((n) => n <= 321)
      && Number(docBlock.bytes) <= 1200 && threePools && dedupOk;
    return { ok, detail: JSON.stringify({ segs: segs.length, segLens, bytes: docBlock?.bytes, budgets, poolBytes, threePools, dedupOk }) };
  });

/* ═══ V-D26 前端批可对接（服务端部分）═══ */
await t('V-D26', '前端批可对接：返回体含 embed_state / archived / version / lineageCount / confirmToken',
  async () => {
    const svc = mkSvc({ doc: { ...DEFAULTS.doc, allowPurge: true } }, 'd26');
    const tok = 'fe' + Math.random().toString(36).slice(2, 6);
    const d = await svc.docAdd({ title: '前端样本 ' + tok, text: '前端样本正文 ' + tok + '。', source: 'probe', embed: false });
    const list = svc.docList();
    const row = (list.documents || []).find((x) => String(x.id) === String(d.id));
    const get = svc.docGet(d.id);
    const rf = await svc.docReadFull(d.id);
    const pre = svc.docPurgePrecheck(d.id);
    const listOk = row && 'embed_state' in row && 'archived_at' in row && 'version' in row && 'lineageCount' in row;
    const getOk = get && 'embed_state' in get && 'archived_at' in get && 'version' in get && 'lineageCount' in get;
    const readOk = rf && 'embedState' in rf && 'archived' in rf && 'version' in rf && 'lineageCount' in rf;
    const preOk = pre && pre.ok === true && typeof pre.confirmToken === 'string' && pre.confirmToken.length > 0 && !!pre.summary && !!pre.warning;
    svc.close();
    const ok = listOk && getOk && readOk && preOk;
    return { ok, detail: JSON.stringify({ listOk, getOk, readOk, preOk, listFields: row && Object.keys(row).filter((k) => ['embed_state', 'archived_at', 'version', 'lineageCount'].includes(k)), readFields: rf && { embedState: rf.embedState, archived: rf.archived, version: rf.version, lineageCount: rf.lineageCount } }) };
  });

/* ═══ 回归 R-D01–R-D10 ═══ */
await t('V-R-D01', 'R-D01 老库打开不报错：迁移后 docList / docGet 正常',
  async () => {
    if (!SRC_DB) return {skip:true,detail:'需 DSH_HUI_TEST_FIXTURE 原始数据库验证兼容性'};
    const svc = mkSvc({}, 'r01');
    const list = svc.docList();
    const first = (list.documents || [])[0];
    const get = first ? svc.docGet(first.id) : null;
    const ok = Array.isArray(list.documents) && list.documents.length > 0 && !!get && Number(get.chunkCount) >= 0;
    svc.close();
    return { ok, detail: JSON.stringify({ docs: (list.documents || []).length, firstId: first && first.id }) };
  });

await t('V-R-D02', 'R-D02 已有资料仍可读：docReadFull 返回正文与段数',
  async () => {
    if (!SRC_DB) return {skip:true,detail:'需 DSH_HUI_TEST_FIXTURE 原始数据库验证兼容性'};
    const svc = mkSvc({}, 'r02');
    const list = svc.docList();
    let picked = null;
    for (const d of list.documents || []) {
      const full = await svc.docReadFull(d.id);
      if (full && String(full.text || '').length > 0) { picked = { id: d.id, len: String(full.text || '').length, chunkCount: full.chunkCount }; break; }
    }
    svc.close();
    return { ok: !!picked, detail: JSON.stringify({ picked }) };
  });

await t('V-R-D03', 'R-D03 已有记忆仍可注入：注入块含 hits 且有内容',
  async () => {
    if (!SRC_DB) return {skip:true,detail:'需 DSH_HUI_TEST_FIXTURE 原始数据库验证兼容性'};
    const svc = mkSvc({}, 'r03');
    const inj = await svc.injection({ firstTurn: true, query: 'dsh-hui-memory', queries: ['dsh-hui-memory'] });
    const hits = ((inj && inj.blocks) || []).find((x) => x.kind === 'hits');
    const ok = !!hits && Number(hits.bytes || 0) > 0 && String(hits.text || '').length > 0;
    svc.close();
    return { ok, detail: JSON.stringify({ hitsBytes: hits && hits.bytes, budgets: inj && inj.budgets }) };
  });

await t('V-R-D04', 'R-D04 已有向量仍可用：embedding_vectors 维度与当前 embedder 一致且能召回',
  async () => {
    if (!SRC_DB) return {skip:true,detail:'需 DSH_HUI_TEST_FIXTURE 原始数据库验证兼容性'};
    const svc = mkSvc({}, 'r04');
    const dims = svc.base.db.prepare('SELECT dim, COUNT(*) c FROM embedding_vectors GROUP BY dim').all();
    const cfgDim = Number(svc.embeddingConfig().dim);
    const rec = await svc.recall('dsh-hui-memory');
    const hits = (rec.hits || []).length;
    const ok = dims.length >= 1 && dims.every((d) => Number(d.dim) === cfgDim) && hits >= 1;
    svc.close();
    return { ok, detail: JSON.stringify({ dims, cfgDim, recallHits: hits }) };
  });

await t('V-R-D05', 'R-D05 注入块预算不破：资料块 ≤ docBlockBytes，命中块 ≤ blockMaxBytes',
  async () => {
    const svc = mkSvc({}, 'r05');
    const inj = await svc.injection({ firstTurn: true, query: 'dsh-hui-memory', queries: ['dsh-hui-memory'] });
    const pb = inj.poolBytes || {};
    const b = inj.budgets || {};
    const ok = Number(pb.doc || 0) <= Number(b.doc || 0) && Number(pb.hit || 0) <= Number(b.hit || 0)
      && Number(pb.soul || 0) <= Number(b.soul || 0);
    svc.close();
    return { ok, detail: JSON.stringify({ poolBytes: pb, budgets: b }) };
  });

await t('V-R-D06', 'R-D06 池间不重复：同一段原文不同时出现在命中池与资料池',
  async () => {
    const svc = mkSvc({}, 'r06');
    const claim = '回归用的同一段原文';
    const id = 'u_r06_' + Math.random().toString(36).slice(2, 10);
    svc.store.insertUnit({ id, space_id: 'default', claim, body: '正文 token_r06 验证池间不重复。', body_sha: 'sha_r06_' + id, strength: 0.6, emotion: 0, status: 'live' });
    const inj = await engine.buildInjection(svc.store, svc.engineCfg, { query: 'token_r06', queries: ['token_r06'], docPassages: [{ title: '回归资料', ord: 0, cos: 0.95, text: claim + '，后面还有一些内容。' }] });
    const hitBlock = ((inj && inj.blocks) || []).find((x) => x.kind === 'hits');
    const docBlock = ((inj && inj.blocks) || []).find((x) => x.kind === 'docs');
    const inHit = String(hitBlock?.text || '').includes(claim);
    const inDoc = String(docBlock?.text || '').includes(claim);
    svc.close();
    const ok = inHit && !inDoc;
    return { ok, detail: JSON.stringify({ inHit, inDoc }) };
  });

await t('V-R-D07', 'R-D07 阈值自检不报：threshold-single-source 为绿',
  async () => {
    const svc = mkSvc({}, 'r07');
    const self = svc.selfCheck();
    const chk = (self.checks || []).find((c) => c.id === 'threshold-single-source');
    svc.close();
    return { ok: !!chk && chk.ok === true, detail: JSON.stringify({ ok: chk && chk.ok, detail: chk && chk.detail }) };
  });

await t('V-R-D08', 'R-D08 三池自检不报：persona-pool-isolated 为绿',
  async () => {
    const svc = mkSvc({}, 'r08');
    const self = svc.selfCheck();
    const chk = (self.checks || []).find((c) => c.id === 'persona-pool-isolated');
    svc.close();
    return { ok: !!chk && chk.ok === true, detail: JSON.stringify({ ok: chk && chk.ok, detail: chk && chk.detail }) };
  });

await t('V-R-D09', 'R-D09 捕获不崩：一串事件 + 封存全程不抛错',
  async () => {
    const svc = mkSvc({}, 'r09');
    const sid = 'session-r09-' + Math.random().toString(36).slice(2, 8);
    const session = { id: sid, ts: Date.now() };
    let err = null;
    try {
      svc.noteCapture(session, { seq: 1, type: 'user/message', data: { message: { content: [{ type: 'text', text: '回归捕获测试。' }] } } });
      svc.noteCapture(session, { seq: 2, type: 'tool/call', data: { name: 'x', args: { a: 1 } } });
      svc.noteCapture(session, { seq: 3, type: 'tool/result', data: { text: 'ok' } });
      svc.noteCapture(session, { seq: 4, type: 'turn/end', data: {} });
      await svc.sealCaptures();
    } catch (e) { err = String(e && e.message); }
    const stat = svc.captureStats();
    svc.close();
    const ok = !err && stat && stat.enabled === true;
    return { ok, detail: JSON.stringify({ err, stat }) };
  });

await t('V-R-D10', 'R-D10 执据不丢：资料动作都留下 kind=doc 的 receipts',
  async () => {
    const svc = mkSvc({}, 'r10');
    const tok = 'r10' + Math.random().toString(36).slice(2, 6);
    const d = await svc.docAdd({ title: '执据回归 ' + tok, text: '执据回归正文 ' + tok + '。', source: 'probe', embed: false });
    svc.docArchive(d.id, { reason: 'probe' });
    const docReceipts = svc.base.receipts(100, { kind: 'doc' });
    const ops = docReceipts.map((r) => r.op);
    const ok = ops.includes('doc-add') && ops.includes('doc-archive');
    svc.close();
    return { ok, detail: JSON.stringify({ ops }) };
  });

console.log('DOC suite done');
