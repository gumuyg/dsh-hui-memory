/**
 * 工作区登记表：最近使用工作区 + 显式固定工作区。
 * 区分 Windows/UNC 与 POSIX，避免 Linux/macOS 路径被改写成反斜杠。
 */
import { readFileSync, writeFileSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { join, dirname, win32, posix } from 'node:path';
import { randomUUID } from 'node:crypto';

export const WS_MAX = 12;
const windowsPath = p => /^[a-z]:[\\/]/i.test(p) || /^(?:\\\\|\/\/)[^\\/]+[\\/][^\\/]+/.test(p);
const posixPath = p => p.startsWith('/');
const absolutePath = p => windowsPath(p) || posixPath(p);

export function normalizeCwd(value) {
  if (!value) return '';
  const p = String(value);
  if (windowsPath(p)) {
    const out = win32.normalize(p.replace(/\//g, '\\'));
    const root = win32.parse(out).root;
    const normalized = out === root ? out : out.replace(/\\+$/, '');
    return /^[a-z]:/i.test(normalized) ? normalized[0].toUpperCase()+normalized.slice(1) : normalized;
  }
  if (posixPath(p)) {
    const out = posix.normalize(p);
    return out === '/' ? out : out.replace(/\/+$/, '');
  }
  return ''; // 相对路径不能作为固定工作区，避免随进程 cwd 漂移
}

function pathKey(p) { return windowsPath(p) ? p.toLowerCase() : p; }
function dedupeRecent(list) {
  const seen = new Set(), out = [];
  for (const item of list) {
    if (!item?.cwd) continue;
    const dir = normalizeCwd(item.cwd);
    if (!dir) continue;
    const key = pathKey(dir);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ ...item, cwd: dir });
    if (out.length >= WS_MAX) break;
  }
  return out;
}

export function workspaceFile(home = process.env.USERPROFILE || process.env.HOME || '.') {
  return join(home, '.dsh', 'hui-workspaces.json');
}

export function createWorkspaceStore({ defaultCwd = null, dbPathOf = null, home } = {}) {
  const file = workspaceFile(home);
  let last = null;
  const read = () => {
    try {
      const raw = JSON.parse(readFileSync(file, 'utf8'));
      return {
        pinned: typeof raw.pinned === 'string' && normalizeCwd(raw.pinned) || null,
        recent: dedupeRecent(Array.isArray(raw.recent) ? raw.recent : [])
      };
    } catch { return { pinned: null, recent: [] }; }
  };
  const write = state => {
    const temp = `${file}.${randomUUID()}.tmp`;
    try {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(temp, JSON.stringify({ pinned: state.pinned || null, recent: state.recent.slice(0, WS_MAX) }, null, 2), { flag: 'wx' });
      renameSync(temp, file);
      return true;
    } catch { return false; }
    finally { try { rmSync(temp, { force: true }); } catch {} }
  };
  const recordCwd = dir => {
    const norm = normalizeCwd(dir);
    if (!norm) return;
    const st = read();
    const rest = st.recent.filter(x => pathKey(normalizeCwd(x.cwd)) !== pathKey(norm));
    st.recent = dedupeRecent([{ cwd: norm, at: new Date().toISOString() }, ...rest]);
    write(st); // 自动记录近期工作区失败不应打断宿主会话。
    last = norm;
  };
  const cwdInfo = () => {
    const st = read();
    const current = normalizeCwd(st.pinned || last || st.recent[0]?.cwd || defaultCwd) || normalizeCwd(process.cwd());
    let dbPath = null;
    try { dbPath = typeof dbPathOf === 'function' ? dbPathOf(current) : null; } catch {}
    return { current, pinned: st.pinned, recent: st.recent, dbPath, file };
  };
  const pinCwd = dir => {
    const st = read();
    const input = dir == null ? '' : String(dir).trim();
    if (input && !absolutePath(input)) throw Object.assign(new Error('工作区必须是绝对路径'), { statusCode: 400 });
    st.pinned = normalizeCwd(input) || null;
    if (!write(st)) throw new Error('工作区设置保存失败');
    return cwdInfo();
  };
  return { recordCwd, cwdInfo, pinCwd, currentCwd: () => cwdInfo().current, file };
}
