/**
 * 人格轴表：解析 / 锚点口径 / 核心区预算 / 注入保护。
 *
 * 六个语义位置（轴 1–6）+ 元区 + 其余（工作上下文）。只有轴 2 / 轴 4 带 hard，
 * 核心区 = 轴 1 + 轴 2 + 轴 4。
 *
 * 铁律：轴表只是**索引**（行区间 + 摘要），正文唯一真身仍在 spaces.soul。
 * 本文件不存第二份正文，也不动 units —— 权重仍然只在回放里变。
 */

import { ensureColumns } from './schema.js';
export const AXIS_DEFS = {
  1: { name: '叙事身份', kind: 'descriptive', hard: false, core: true },
  2: { name: '规范承诺', kind: 'normative', hard: true, core: true },
  3: { name: '表达与风格', kind: 'descriptive', hard: false, core: false },
  4: { name: '价值与仲裁', kind: 'normative', hard: true, core: true },
  5: { name: '人格倾向', kind: 'descriptive', hard: false, core: false },
  6: { name: '情绪基线', kind: 'state', hard: false, core: false }
};

export const CORE_AXES = [1, 2, 4];
export const AXIS_NUMBERS = [1, 2, 3, 4, 5, 6];

const AXIS_RE = /^#{1,6}\s*轴\s*([1-6])\s*[·.．:：\-—]?\s*(.*)$/;
const META_RE = /^#{1,6}\s*(元区|模型自认)\s*$/;

const bytesOf = (s) => Buffer.byteLength(String(s || ''), 'utf8');

/** 取一段文本里第一句非空内容行（去掉列表符号） */
export function firstSentence(block) {
  for (const raw of String(block || '').split('\n')) {
    const t = raw.replace(/^[-*·\s]+/, '').trim();
    if (t) return t;
  }
  return '';
}

/**
 * 重复轴标题不是新轴：把正文接回首次出现位置，避免索引覆盖前一段，
 * 也避免审核/预算漏掉重复轴中的约束。其他标题及内容顺序保持不变。
 */
export function mergeRepeatedAxes(text) {
  const sections = [];
  const byAxis = new Map();
  let current = { heading: '', lines: [] };
  sections.push(current);
  for (const line of String(text || '').split('\n')) {
    const axis = AXIS_RE.exec(line);
    const key = axis ? axis[1] : META_RE.test(line) ? 'meta' : null;
    if (key && byAxis.has(key)) {
      current = byAxis.get(key);
      if (current.lines.length && current.lines.at(-1) !== '') current.lines.push('');
    } else if (/^#{1,6}\s/.test(line) || key) {
      current = { heading: line, lines: [] };
      sections.push(current);
      if (key) byAxis.set(key, current);
    } else current.lines.push(line);
  }
  if (sections.length === 1) return String(text || '');
  return sections.flatMap(s => s.heading ? [s.heading, ...s.lines] : s.lines).join('\n');
}

/**
 * 解析自述正文 → 轴投影索引。
 * 返回 { v, axes: {n: {name, kind, hard, start, end, bytes, summary}}, meta, rest, lineCount }
 * 行号从 1 开始；start/end 指向**内容行**区间（不含标签行本身）。
 */
export function parseAxes(text) {
  const lines = String(text || '').split('\n');
  const HEAD_RE = /^#{1,6}\s+(.*)$/;
  const sections = [];
  let cur = null;
  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i];
    const ax = AXIS_RE.exec(raw);
    if (ax) {
      cur = {
        heading: (ax[2] || '').trim(),
        headingLine: i + 1,
        level: raw.match(/^#+/)[0].length,
        axis: Number(ax[1]),
        axisLabel: (ax[2] || '').trim(),
        meta: false,
        lines: []
      };
      sections.push(cur);
      continue;
    }
    if (META_RE.test(raw)) {
      cur = { heading: '', headingLine: i + 1, level: raw.match(/^#+/)[0].length, axis: null, axisLabel: '', meta: true, lines: [] };
      sections.push(cur);
      continue;
    }
    const m = HEAD_RE.exec(raw);
    if (m) {
      cur = { heading: (m[1] || '').trim(), headingLine: i + 1, level: raw.match(/^#+/)[0].length, axis: null, axisLabel: '', meta: false, lines: [] };
      sections.push(cur);
      continue;
    }
    if (cur) {
      cur.lines.push(raw);
    } else if (raw.trim()) {
      sections.push({ heading: '', headingLine: 0, level: 0, axis: null, axisLabel: '', meta: false, lines: [raw] });
    }
  }

  const axes = {};
  let meta = null;
  const restLines = [];
  for (const sec of sections) {
    const body = sec.lines;
    const bytes = body.reduce((a, l) => a + bytesOf(l) + (l.trim() ? 1 : 0), 0);
    const summary = firstSentence(body.join('\n')).slice(0, 24);
    const start = sec.headingLine ? sec.headingLine + 1 : 0;
    const end = sec.headingLine ? sec.headingLine + body.length : 0;
    if (sec.axis) {
      const def = AXIS_DEFS[sec.axis] || {};
      axes[sec.axis] = {
        num: sec.axis,
        name: sec.axisLabel || def.name || ('轴' + sec.axis),
        kind: def.kind || 'descriptive',
        hard: !!def.hard,
        core: !!def.core,
        start,
        end,
        bytes,
        summary
      };
    } else if (sec.meta) {
      meta = { start, end, bytes, summary };
    } else {
      if (sec.headingLine) restLines.push(lines[sec.headingLine - 1]);
      for (const l of body) restLines.push(l);
    }
  }

  const restBytes = restLines.reduce((a, l) => a + bytesOf(l) + (l.trim() ? 1 : 0), 0);
  const rest = restBytes ? { bytes: restBytes, summary: firstSentence(restLines.join('\n')).slice(0, 24) } : null;
  return { v: 1, axes, meta, rest, restLines, lineCount: lines.length };
}

/** 核心区字节 = 轴 1 + 轴 2 + 轴 4 */
export function coreBytes(parsed) {
  if (!parsed || !parsed.axes) return 0;
  let n = 0;
  for (const k of CORE_AXES) {
    const a = parsed.axes[k];
    if (a) n += a.bytes || 0;
  }
  return n;
}

/** 核心区明细（按字节降序） */
export function coreFaces(parsed) {
  if (!parsed || !parsed.axes) return [];
  return CORE_AXES.map((k) => parsed.axes[k])
    .filter(Boolean)
    .map((a) => ({ axis: a.num, name: a.name, bytes: a.bytes || 0, hard: !!a.hard }))
    .sort((x, y) => y.bytes - x.bytes);
}

/**
 * 核心预算检查（G9）。
 * 敏感轴 = 轴 1 / 轴 2 —— 超限建议里只给轴级，不给行级摘录。
 */
export function checkCoreBudget(text, budget, parsed) {
  const p = parsed || parseAxes(text);
  const used = coreBytes(p);
  const coreBudget = Math.max(0, Number(budget) || 0);
  if (!coreBudget || used <= coreBudget) {
    return { ok: true, coreBytes: used, coreBudget, over: 0, faces: coreFaces(p), topFaces: [], suggest: [] };
  }
  const faces = coreFaces(p);
  const topFaces = faces.slice(0, 2).map((f) => f.name);
  const lines = String(text || '').split('\n');
  const suggest = [];
  for (const k of CORE_AXES) {
    const a = p.axes[k];
    if (!a) continue;
    if (a.num === 1 || a.num === 2) {
      // 敏感轴：只给轴级超限，不给行级摘录
      suggest.push({ axis: a.num, name: a.name, bytes: a.bytes, sensitive: true });
      continue;
    }
    const block = lines.slice(a.start - 1, a.end).map((l) => l.trim()).filter(Boolean);
    const long = block
      .map((t) => ({ axis: a.num, name: a.name, bytes: bytesOf(t) + 1, text: t.slice(0, 40) }))
      .sort((x, y) => y.bytes - x.bytes)
      .slice(0, 2);
    suggest.push(...long);
  }
  return {
    ok: false,
    coreBytes: used,
    coreBudget,
    over: used - coreBudget,
    faces,
    topFaces,
    suggest,
    message: '核心区（轴 1+2+4）超预算 ' + (used - coreBudget) + ' 字节。'
  };
}

/**
 * 锚点口径（O17）：
 *   - 轴表模式：每个非空轴取第一句作为该轴锚点（锚点数 ≥ 轴数）
 *   - 旧格式：仍取 /^我/ 开头的行（存量兼容）
 */
export function anchorsOf(text, parsed) {
  const p = parsed || parseAxes(text);
  const lines = String(text || '').split('\n');
  const axisAnchors = [];
  const coreAnchors = [];
  for (const k of AXIS_NUMBERS) {
    const a = p.axes[k];
    if (!a || !a.bytes) continue;
    const block = lines.slice(a.start - 1, a.end).join('\n');
    const first = firstSentence(block);
    if (!first) continue;
    axisAnchors.push(first);
    // 核心轴（1 叙事身份 / 2 规范承诺 / 4 价值与仲裁）的锚点是「身份本身」，
    // 认同门用它算比例：描述轴改了不算换人，核心轴改了才算。
    if (CORE_AXES.includes(k)) coreAnchors.push(first);
  }
  if (axisAnchors.length) return { mode: 'axes', anchors: axisAnchors, coreAnchors };
  const legacy = String(text || '')
    .split('\n')
    .map((s) => s.replace(/^[-*·]\s*/, '').trim())
    .filter((s) => s && /^我/.test(s))
    .slice(0, 10);
  return { mode: 'legacy', anchors: legacy, coreAnchors: legacy };
}

/** 注入保护：核心区行永不因主题卡挤占而被截断（O20 / V-BUD-5） */
export function protectCondense(text, budget, parsed) {
  const src = String(text || '');
  const p = parsed || parseAxes(src);
  const lines = src.split('\n');
  const coreLines = new Set();
  for (const k of CORE_AXES) {
    const a = p.axes[k];
    if (!a) continue;
    for (let i = a.start - 1; i < a.end; i += 1) coreLines.add(i);
  }
  const limit = Math.max(0, Number(budget) || 0);
  // 字节安全截断：按字节切，不能按字符切（中文一字符 3 字节，按字符切会超预算）
  const cutToBytes = (s, maxBytes) => {
    if (maxBytes <= 0) return '';
    if (bytesOf(s) <= maxBytes) return s;
    let out = '';
    let used = 0;
    for (const ch of String(s)) {
      const w = bytesOf(ch);
      if (used + w > maxBytes) break;
      out += ch;
      used += w;
    }
    return out;
  };
  const cost = (i) => bytesOf(lines[i]) + 1;
  // 核心行先占额度：描述区（轴 3/5/6）先被略去，核心行不截（除非核心本身就超预算）
  const coreIdx = [];
  const restIdx = [];
  for (let i = 0; i < lines.length; i += 1) (coreLines.has(i) ? coreIdx : restIdx).push(i);
  const coreTotal = coreIdx.reduce((n, i) => n + cost(i), 0);
  // 选行：核心先占额度，描述区剩下多少留多少
  const select = (cap) => {
    const keepSet = new Map(); // 行号 -> 最终文本（可能截断）
    let dropped = 0;
    let coreTruncated = false;
    let used = 0;
    if (coreTotal <= cap) {
      for (const i of coreIdx) {
        keepSet.set(i, lines[i]);
        used += cost(i);
      }
      let rem = cap - used;
      for (const i of restIdx) {
        const c = cost(i);
        if (c <= rem) {
          keepSet.set(i, lines[i]);
          rem -= c;
          used += c;
        } else {
          dropped += 1;
        }
      }
    } else {
      // 核心自己就超预算：按顺序保留，末尾核心行按字节截断
      let rem = cap;
      for (const i of coreIdx) {
        const c = cost(i);
        if (c <= rem) {
          keepSet.set(i, lines[i]);
          rem -= c;
          used += c;
        } else {
          const room = Math.max(0, rem - 4);
          const cut = cutToBytes(lines[i], room);
          if (cut.trim()) {
            keepSet.set(i, cut + '…');
            used += bytesOf(cut) + 4;
            rem = 0;
          } else {
            dropped += 1;
          }
          coreTruncated = true;
        }
      }
    }
    return { keepSet, dropped, coreTruncated, used };
  };
  const hintFor = (n) => '…（有 ' + n + ' 行因预算被略去；完整正文见「记忆系统 → 大脑」）';
  let sel = select(limit);
  if (sel.dropped) {
    // 略去提示行本身也要占预算：先留出它的字节再选一次，保证整体不超预算
    const hintBytes = bytesOf(hintFor(sel.dropped)) + 1;
    sel = select(Math.max(0, limit - hintBytes));
  }
  const keepSet = sel.keepSet;
  const dropped = sel.dropped;
  const coreTruncated = sel.coreTruncated;
  let used = sel.used;
  const keep = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (keepSet.has(i)) keep.push(keepSet.get(i));
  }
  if (dropped) {
    const hint = hintFor(dropped);
    keep.push(hint);
    used += bytesOf(hint) + 1;
  }
  return { text: keep.join('\n').trim(), bytes: used, dropped, coreTruncated };
}

// ─── 数据结构：soul_versions 表 + spaces 补列 ──────────────────

import { createHash, randomUUID } from 'node:crypto';

const D = (x) => (x && typeof x.prepare === 'function' ? x : x && x.db) || x;
const nowSec = () => Math.floor(Date.now() / 1000);

/**
 * 旧六面 → 轴表迁移（O21）。
 * 输入是迁移前的自述正文（## 小节形态），输出是带轴标签的正文。
 *
 * opts.map   = { 小节标题: 轴号 | 'meta' }，未列出的标题归「其余」（工作上下文）
 * opts.moves = [{ from: 小节标题, match: 子串, axis: 目标轴 }]，把某一行挪到另一个轴
 * opts.axisNames = { 轴号: 显示名 }，默认用 AXIS_DEFS
 *
 * 迁移只改标签与行归属，不改任何一句话的字面。
 */
export function migrateLegacyAxes(text, opts = {}) {
  const map = opts.map || {};
  const moves = opts.moves || [];
  const axisNames = opts.axisNames || {};
  const lines = String(text || '').split('\n');
  const sections = [];
  let cur = null;
  for (const raw of lines) {
    const m = /^#{1,6}\s+(.+?)\s*$/.exec(raw);
    if (m && !/^轴\s*[1-6]/.test(m[1]) && !/^(元区|模型自认)$/.test(m[1])) {
      cur = { heading: m[1], level: raw.match(/^#+/)[0].length, lines: [] };
      sections.push(cur);
      continue;
    }
    if (cur) cur.lines.push(raw);
    else if (raw.trim()) sections.push({ heading: '(开头无标题)', level: 0, lines: [raw] });
  }
  // 目标轴 -> 行数组
  const buckets = new Map();
  const order = [];
  const put = (axis, row) => {
    if (!buckets.has(axis)) { buckets.set(axis, []); order.push(axis); }
    buckets.get(axis).push(row);
  };
  const mapping = [];
  const moved = [];
  for (const sec of sections) {
    const target = Object.prototype.hasOwnProperty.call(map, sec.heading) ? map[sec.heading] : null;
    if (target === null) {
      // 未映射的小节：整段保留为「其余」
      if (sec.lines.some((l) => l.trim())) {
        put('rest', { heading: sec.heading, level: sec.level, lines: sec.lines });
        mapping.push({ heading: sec.heading, axis: 'rest' });
      }
      continue;
    }
    const keep = [];
    for (const row of sec.lines) {
      const mv = moves.find((x) => x.from === sec.heading && row.includes(x.match));
      if (mv) {
        put(mv.axis, { heading: sec.heading, level: sec.level, lines: [row] });
        moved.push({ from: sec.heading, to: mv.axis, text: row.trim().slice(0, 60) });
        continue;
      }
      keep.push(row);
    }
    if (keep.some((l) => l.trim())) {
      put(target, { heading: sec.heading, level: sec.level, lines: keep });
      mapping.push({ heading: sec.heading, axis: target === 'meta' ? 'meta' : Number(target) });
    }
  }
  const out = [];
  const AXIS_ORDER = [1, 2, 3, 4, 5, 6];
  for (const n of AXIS_ORDER) {
    if (!buckets.has(n)) continue;
    const name = axisNames[n] || (AXIS_DEFS[n] && AXIS_DEFS[n].name) || ('轴' + n);
    out.push('## 轴' + n + ' · ' + name);
    for (const sec of buckets.get(n)) out.push(...sec.lines);
  }
  if (buckets.has('meta')) {
    out.push('## 元区');
    for (const sec of buckets.get('meta')) out.push(...sec.lines);
  }
  for (const sec of buckets.get('rest') || []) {
    out.push('#'.repeat(Math.max(1, sec.level)) + ' ' + sec.heading);
    out.push(...sec.lines);
  }
  return { text: out.join('\n').replace(/\n{3,}/g, '\n\n').trim(), mapping, moved };
}
export function sha256(text) {
  return createHash('sha256').update(String(text || ''), 'utf8').digest('hex');
}

/**
 * 幂等建表 / 补列。
 *   soul_versions            —— 版本快照（只存历史，不参与注入与召回）
 *   spaces.soul_axes         —— 轴投影索引（行区间 + 摘要，不含正文）
 *   spaces.persona_core_bytes—— 核心区预算（可配 1024–3072）
 *   units.needs_review_reason—— 打标理由
 */
export function ensurePersonaSchema(db) {
  const d = D(db);
  d.exec(
    'CREATE TABLE IF NOT EXISTS soul_versions (' +
      'id TEXT PRIMARY KEY,' +
      'space_id TEXT NOT NULL,' +
      'version INTEGER NOT NULL,' +
      'soul TEXT NOT NULL,' +
      'axes_json TEXT,' +
      'bytes INTEGER NOT NULL,' +
      'sha TEXT NOT NULL,' +
      "state TEXT NOT NULL DEFAULT 'visible'," +
      'reason TEXT,' +
      'op TEXT,' +
      'created_at INTEGER NOT NULL' +
    ')'
  );
  d.exec(
    'CREATE INDEX IF NOT EXISTS idx_soul_versions_space ON soul_versions(space_id, state, version DESC)'
  );
  ensureColumns(d, 'spaces', { soul_axes: 'TEXT', persona_core_bytes: 'INTEGER NOT NULL DEFAULT 1536' });
  try {
    ensureColumns(d, 'units', { needs_review_reason: 'TEXT', needs_review_at: 'INTEGER' });
  } catch { /* 首次初始化时可能还没有 units 表 */ }
  return true;
}

/** 写前快照：把被覆盖的那一版存下来（G16） */
export function snapshotSoul(db, spaceId, soul, { reason = 'soul-write', op = 'human', axes = null } = {}) {
  const d = D(db);
  const body = String(soul || '');
  const t = nowSec();
  const cur = d.prepare('SELECT MAX(version) AS v FROM soul_versions WHERE space_id = ?').get(spaceId);
  const version = Number(cur?.v ? cur.v : 0) + 1;
  const sha = sha256(body);
  const id = 'sv_' + randomUUID().replace(/-/g, '').slice(0, 10);
  d.prepare(
    'INSERT INTO soul_versions (id, space_id, version, soul, axes_json, bytes, sha, state, reason, op, created_at) ' +
      'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(
    id,
    spaceId,
    version,
    body,
    axes ? JSON.stringify(axes) : null,
    Buffer.byteLength(body, 'utf8'),
    sha,
    'visible',
    reason,
    op,
    t
  );
  return { id, version, bytes: Buffer.byteLength(body, 'utf8'), sha };
}

/** 列版本（新 → 旧） */
export function listVersions(db, spaceId, limit = 20) {
  const d = D(db);
  return d
    .prepare(
      'SELECT id, version, bytes, sha, state, reason, op, created_at, soul FROM soul_versions ' +
        'WHERE space_id = ? ORDER BY version DESC LIMIT ?'
    )
    .all(spaceId, limit);
}

/**
 * 保留位执行（G20）：窗口 = 1 visible + 1 archived，更早的物理删除。
 * 删除必留执据 op='soul-version-purge'（记被删版本区间与字节数）。
 */
export function pruneVersions(db, spaceId, { keepVisible = 1, keepArchived = 1, reason = 'retention' } = {}) {
  const d = D(db);
  const rows = d
    .prepare('SELECT id, version, bytes, state FROM soul_versions WHERE space_id = ? ORDER BY version DESC')
    .all(spaceId);
  let visible = 0;
  let archived = 0;
  const toDelete = [];
  const toState = [];
  for (const r of rows) {
    if (visible < keepVisible) {
      visible += 1;
      if (r.state !== 'visible') toState.push({ id: r.id, state: 'visible' });
      continue;
    }
    if (archived < keepArchived) {
      archived += 1;
      if (r.state !== 'archived') toState.push({ id: r.id, state: 'archived' });
      continue;
    }
    toDelete.push(r);
  }
  for (const s of toState) d.prepare('UPDATE soul_versions SET state = ? WHERE id = ?').run(s.state, s.id);
  let purged = 0;
  let purgedBytes = 0;
  let from = null;
  let to = null;
  for (const r of toDelete) {
    d.prepare('DELETE FROM soul_versions WHERE id = ?').run(r.id);
    purged += 1;
    purgedBytes += Number(r.bytes || 0);
    from = from === null ? r.version : Math.min(from, r.version);
    to = to === null ? r.version : Math.max(to, r.version);
  }
  if (purged) {
    d.prepare(
      'INSERT INTO receipts (at, op, target, before_json, after_json, reason, dry_run) VALUES (?, ?, ?, ?, ?, ?, 0)'
    ).run(
      nowSec(),
      'soul-version-purge',
      spaceId,
      JSON.stringify({ from, to, count: purged, bytes: purgedBytes }),
      JSON.stringify({ keptVisible: keepVisible, keptArchived: keepArchived, from, to, count: purged, bytes: purgedBytes }),
      '保留位清理：' + purged + ' 版超出窗口（' + from + '–' + to + '，' + purgedBytes + ' 字节）'
    );
  }
  return { purged, purgedBytes, from, to, visible, archived };
}

/**
 * 轴级替换：按 soul_axes 的行区间替换某一轴的正文，其余逐字不动。
 * 找不到轴或轴为空 → 返回 {ok:false, code:'axis_correction_invalid'}。
 */
export function replaceAxis(text, axisNum, content, parsed) {
  const p = parsed || parseAxes(text);
  const a = p.axes[axisNum];
  if (!a) return { ok: false, code: 'axis_correction_invalid', message: '轴 ' + axisNum + ' 不存在' };
  const lines = String(text || '').split('\n');
  const body = String(content || '').trim();
  if (!body) return { ok: false, code: 'axis_correction_invalid', message: '轴 ' + axisNum + ' 内容为空' };
  const next = lines.slice(0, a.start - 1).concat(body.split('\n'), lines.slice(a.end)).join('\n');
  return { ok: true, text: next, axis: axisNum, axisName: a.name };
}
