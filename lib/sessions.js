/**
 * 本地会话窗口：列目录、读正文。
 *
 * 参照 dsh-fish-memory 的读法（lib/生成档案.js 的 列会话 / 取会话头 / 取标题），
 * 这里是精简重写版，只做「列出来 + 读正文进资料库」两件事。
 *
 * 三个坑：
 *   1) 目录名是编码的：`D:\DSH-work\长记忆存储开发` → `--D-DSH-work-~957F~8BB0…--`
 *      （ASCII 原样、分隔符变 `-`、其余写 `~%04X`）
 *   2) `session.v4.jsonl.zstd` 是**多帧追加**的（一个 turn 一帧），
 *      Node 的 zstdDecompressSync 只解第一帧 → 必须按魔数切开逐帧解。
 *   3) 文件名带版本号（v3 / v4 / 无版本），同一目录可能并存 → 取版本最高的那个。
 */
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { zstdDecompressSync } from 'node:zlib';

const MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);

/** 大文件不做完整计数（7MB 的会话解一遍要几百毫秒） */
const COUNT_LIMIT_BYTES = 3 * 1024 * 1024;
/** 找标题最多翻多少帧 */
const TITLE_FRAME_CAP = 400;

export function encodeWorkspaceDir(cwd) {
  const p = String(cwd || '').replace(/\\/g, '/').replace(/\/+$/, '');
  let out = '';
  for (const ch of p) {
    if (/[A-Za-z0-9_]/.test(ch)) out += ch;
    else if (ch === ':' || ch === '/' || ch === ' ' || ch === '-') out += '-';
    else out += '~' + ch.codePointAt(0).toString(16).toUpperCase().padStart(4, '0');
  }
  return `--${out.replace(/-+/g, '-')}--`;
}

export function decodeWorkspaceDir(dir) {
  let out = dir.replace(/^--|--$/g, '').replace(/~([0-9A-Fa-f]{4,5})/g, (_, h) => String.fromCodePoint(parseInt(h, 16)));
  // 盘符：编码时 ':' 变成了 '-'（'D-DSH-work-…' → 'D:/DSH/work/…'）
  out = out.replace(/^([A-Za-z])-/, '$1:/').replace(/-/g, '/');
  return out;
}

function frameOffsets(buf) {
  const offs = [];
  let i = 0;
  while (i < buf.length) {
    const k = buf.indexOf(MAGIC, i);
    if (k < 0) break;
    offs.push(k);
    i = k + 4;
  }
  return offs;
}

/** 多帧 zstd → utf8 文本 */
export function decodeZstdFrames(buf) {
  const offs = frameOffsets(buf);
  if (!offs.length) return '';
  let out = '';
  for (let n = 0; n < offs.length; n += 1) {
    const seg = buf.subarray(offs[n], offs[n + 1] ?? buf.length);
    try {
      out += zstdDecompressSync(seg).toString('utf8');
    } catch {
      /* 最后一帧可能还没写完 */
    }
  }
  return out;
}

/** 文件名 → 版本号（session.v4.jsonl.zstd = 4，session.jsonl.zstd = 0） */
function fileVersion(name) {
  const m = /^session(?:\.v(\d+))?\.jsonl\.zstd$/i.exec(name);
  return m ? Number(m[1] || 0) : -1;
}

function pickFile(dir) {
  let names;
  try {
    names = readdirSync(dir);
  } catch {
    return null;
  }
  const cands = names.filter((f) => fileVersion(f) >= 0).sort((a, b) => fileVersion(b) - fileVersion(a));
  return cands.length ? join(dir, cands[0]) : null;
}

/** 只解第一帧拿会话头（快） */
function readHead(buf) {
  try {
    const text = zstdDecompressSync(buf).toString('utf8');
    for (const line of text.split('\n')) {
      if (line.indexOf('"session"') < 0) continue;
      try {
        const o = JSON.parse(line);
        if (o && o.type === 'session') return o;
      } catch {
        /* 半行 */
      }
    }
  } catch {
    /* 空文件 / 坏帧 */
  }
  return {};
}

/** 逐帧扫标题（只找 session/title，不整份 parse） */
function readTitle(buf) {
  const offs = frameOffsets(buf).slice(0, TITLE_FRAME_CAP);
  let title = '';
  for (let k = 0; k < offs.length; k += 1) {
    const seg = buf.subarray(offs[k], offs[k + 1] ?? buf.length);
    let text;
    try {
      text = zstdDecompressSync(seg).toString('utf8');
    } catch {
      continue;
    }
    if (text.indexOf('session/title') < 0) continue;
    for (const line of text.split('\n')) {
      if (line.indexOf('session/title') < 0) continue;
      try {
        const o = JSON.parse(line);
        if (o && o.type === 'session/title' && o.data && o.data.title) title = String(o.data.title);
      } catch {
        /* 半行 */
      }
    }
  }
  return title;
}

function readEvents(file) {
  let raw = '';
  try {
    raw = decodeZstdFrames(readFileSync(file));
  } catch {
    return [];
  }
  const out = [];
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line));
    } catch {
      /* 半行 */
    }
  }
  return out;
}

function textOfEvent(ev) {
  const d = ev.data || ev;
  const content = d.content ?? ev.content;
  if (typeof content === 'string') return content.trim();
  if (Array.isArray(content)) {
    return content
      .filter((c) => c && (c.type === 'text' || c.type === 'input_text' || typeof c === 'string'))
      .map((c) => (typeof c === 'string' ? c : c.text || ''))
      .join('\n')
      .trim();
  }
  return '';
}

/** 一条会话的元信息（不解全文：头 + 标题 + 大小/时间） */
function readMeta(dir, { workspace } = {}) {
  const file = pickFile(dir);
  if (!file) return null;
  let st;
  let buf;
  try {
    st = statSync(file);
    buf = readFileSync(file);
  } catch {
    return null;
  }
  const head = readHead(buf);
  const title = readTitle(buf) || '';
  let messages = null;
  if (st.size <= COUNT_LIMIT_BYTES) {
    const evs = readEvents(file);
    messages = evs.filter((e) => e.type === 'user/message' || e.type === 'assistant/message').length;
    if (!title) {
      const firstUser = evs.find((e) => e.type === 'user/message' && textOfEvent(e));
      if (firstUser) return finish({ id: head.id || dir, dir, file, st, head, title: textOfEvent(firstUser).slice(0, 24), messages, workspace });
    }
  }
  return finish({ id: head.id || dir, dir, file, st, head, title, messages, workspace });
}

function finish({ id, dir, file, st, head, title, messages, workspace }) {
  return {
    id,
    dir,
    file,
    bytes: st.size,
    mtime: Math.round(st.mtimeMs / 1000),
    cwd: head.cwd || '',
    origin: head.origin || 'main',
    delegationDepth: Number(head.delegationDepth) || 0,
    parentSession: head.parentSession || '',
    archived: !!head.archived,
    workspace: head.cwd || workspace || '',
    title: title || '',
    messages
  };
}

/**
 * 列会话。
 * - 默认 `all: true`：扫这台机器上**所有工作区**（跟 fish-memory 一样，用户能挑到任意一条）
 * - `cwd` 给定时只列该工作区
 */
export function listSessions(sessionsRoot, cwd, { limit = 60, includeSubagent = false, all = true } = {}) {
  if (!existsSync(sessionsRoot)) return { found: false, dirs: 0, total: 0, sessions: [] };
  const dirs = all
    ? readdirSync(sessionsRoot).filter((d) => {
        try {
          return statSync(join(sessionsRoot, d)).isDirectory();
        } catch {
          return false;
        }
      })
    : [encodeWorkspaceDir(cwd)];
  const out = [];
  let scanned = 0;
  for (const ws of dirs) {
    const root = join(sessionsRoot, ws);
    if (!existsSync(root)) continue;
    scanned += 1;
    let names;
    try {
      names = readdirSync(root);
    } catch {
      continue;
    }
    for (const name of names) {
      const m = readMeta(join(root, name), { workspace: ws });
      if (!m) continue;
      if (!includeSubagent && (m.origin === 'subagent' || m.delegationDepth > 0 || m.parentSession)) continue;
      out.push(m);
    }
  }
  out.sort((a, b) => b.mtime - a.mtime);
  return { found: out.length > 0, dirs: scanned, total: out.length, sessions: out.slice(0, limit) };
}

/** 兼容旧调用：只列某个工作区 */
export function listWorkspaceSessions(sessionsRoot, cwd, opts = {}) {
  return listSessions(sessionsRoot, cwd, { ...opts, all: false });
}

/** 系统/插件注入的「不是对话」的东西 —— 不进资料库 */
function isInjected(text) {
  const s = String(text || '').trim();
  if (!s) return true;
  if (/^\[(meow|fish|dsh|hui)[-_a-z]*\]/i.test(s)) return true;
  if (/^(记忆整理任务|记忆封存|记忆反思|记忆要点)/.test(s)) return true;
  if (/^Current runtime context\./.test(s)) return true;
  if (/^Current DSH file policy:/.test(s)) return true;
  if (/^Current working directory:/.test(s)) return true;
  if (/^Approval prompts are disabled/.test(s)) return true;
  if (/^Environment change notice/.test(s)) return true;
  if (/^=+\s*\S+\s*=+$/.test(s.split('\n')[0] || '')) return true;
  if (/^<[a-z-]+>/.test(s) && /system-reminder|runtime context|command-name/i.test(s.slice(0, 120))) return true;
  return false;
}

/**
 * 消息内部混进来的注入块：整块切掉，别把 USER.md / 洄注入 / 运行时上下文导进资料库。
 * 只删「明显是系统塞进来的」行与区块，真人说的话一字不动。
 */
function stripInjectedBlocks(text) {
  let s = String(text || '');
  // 成块的：<project_instructions>…</project_instructions>、<runtime-memory-file>…</runtime-memory-file>
  s = s.replace(/<project_instructions>[\s\S]*?<\/project_instructions>/gi, '');
  s = s.replace(/<runtime-memory-file[^>]*>[\s\S]*?<\/runtime-memory-file>/gi, '');
  s = s.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi, '');
  // 行内标记：运行时上下文、文件策略、审批提示、im_start 头、洄的注入块
  const drop = [
    /^Current runtime context\./i,
    /^Current DSH file policy:/i,
    /^Current working directory:/i,
    /^Current DeepSeek Harness/i,
    /^Approval prompts are disabled/i,
    /^Browser time zone for this request/i,
    /^Time sampled while preparing/i,
    /^Elapsed since the preceding/i,
    /^\s*<\|im_start\|>/,
    /^\s*<\|im_end\|>/,
    /^=====\s*洄\s*·/,
    /^=====\s*MNEMON/i,
    /^\[MNEMON/i,
    /^USER\.md\s*$/i,
    /^MEMORY\.md\s*$/i,
    /^Current instructions win/i
  ];
  s = s
    .split('\n')
    .filter((line) => !drop.some((re) => re.test(line)))
    .join('\n');
  // 收掉多余空行
  s = s.replace(/\n{3,}/g, '\n\n').trim();
  return s;
}

/** 会话正文：user / assistant 的文本，给导入资料库用 */
export function readSessionText(file, { maxChars = 200000, userOnly = true } = {}) {
  const evs = readEvents(file);
  const parts = [];
  let messages = 0;
  let len = 0;
  let title = '';
  for (const ev of evs) {
    if (ev.type !== 'user/message' && ev.type !== 'assistant/message') continue;
    if (userOnly && ev.type !== 'user/message') continue;
    const text = textOfEvent(ev);
    if (!text) continue;
    const src = (ev.data && ev.data.source) || {};
    const kind = String(src.kind || '');
    if (/approval|sandbox|permission|system|plugin/i.test(kind)) continue;
    if (isInjected(text)) continue;
    const clean = stripInjectedBlocks(text);
    if (!clean || clean.length < 2) continue;
    if (!title && ev.type === 'user/message') title = clean.replace(/\s+/g, ' ').slice(0, 24);
    messages += 1;
    const line = `${ev.type === 'user/message' ? '我' : '洄'}：${clean}`;
    parts.push(line);
    len += line.length + 2;
    if (len > maxChars) break;
  }
  let text = parts.join('\n\n');
  if (text.length > maxChars) text = text.slice(0, maxChars) + '\n\n…（后文已截断）';
  return { text, messages, title };
}

/** 只估算，不写库：返回这次导入会灌多少字、多少条 */
export function estimateImport(files, { maxChars = 200000, userOnly = true } = {}) {
  let chars = 0;
  let messages = 0;
  let docs = 0;
  for (const f of files) {
    const got = readSessionText(f.file, { maxChars, userOnly });
    if (!got.text) continue;
    docs += 1;
    chars += got.text.length;
    messages += got.messages;
  }
  return { docs, messages, chars };
}
