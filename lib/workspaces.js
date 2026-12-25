/**
 * 工作区登记表（问题单 #10）。
 *
 * 插件是按「工作区」各存一份库的，但宿主进程本身只有一个 cwd（profile 目录），
 * 定时器和 HTTP 路由都取不到「这次请求属于哪个会话」。这里记两样东西：
 *   - recent：最近真正跑过插件的会话工作区（由 agent/pre-step 写入，最多 12 个）
 *   - pinned：用户手动钉住的那个（有就用它，忽略 recent）
 * 页面顶上把「现在读的是哪个库」写出来，避免多会话混用看不出来。
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';

export const WS_MAX = 12;

/** 同一个目录可能以 `D:/a/b` 和 `D:\\a\\b` 两种写法进来，统一成一种再比较。 */
export function normalizeCwd(p) {
  if (!p) return '';
  let out = String(p).replace(/\//g, '\\').replace(/\\+$/, '');
  if (/^[a-z]:\\/i.test(out)) out = out[0].toUpperCase() + out.slice(1);
  return out;
}

/** 去重：同一个目录的两种写法只留最新的一条。 */
function dedupeRecent(list) {
  const seen = new Set();
  const out = [];
  for (const item of list) {
    if (!item || !item.cwd) continue;
    const dir = normalizeCwd(item.cwd);
    // 只收 `X:...` 或 `\servershare` 这种像目录的，避免测试写进来的脏值
    // 只收 X:\... 或 \\server\share 这种像目录的，避免脏值混进来
    const looksLikeDir = /^[A-Za-z]:[\\/]/.test(dir) || /^\\\\/.test(dir);
    if (!looksLikeDir) continue;
    const key = dir.toLowerCase();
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
        pinned: typeof raw.pinned === 'string' && raw.pinned ? raw.pinned : null,
        recent: dedupeRecent(Array.isArray(raw.recent) ? raw.recent : [])
      };
    } catch {
      return { pinned: null, recent: [] };
    }
  };

  const write = (state) => {
    try {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(
        file,
        JSON.stringify({ pinned: state.pinned || null, recent: state.recent.slice(0, WS_MAX) }, null, 2)
      );
    } catch {}
  };

  const recordCwd = (dir) => {
    if (!dir) return;
    const st = read();
    const norm = normalizeCwd(dir);
    const rest = st.recent.filter((x) => normalizeCwd(x.cwd).toLowerCase() !== norm.toLowerCase());
    st.recent = dedupeRecent([{ cwd: norm, at: new Date().toISOString() }, ...rest]);
    write(st);
    last = dir;
  };

  const cwdInfo = () => {
    const st = read();
    const current = normalizeCwd(st.pinned || last || (st.recent[0] && st.recent[0].cwd) || defaultCwd || process.cwd());
    let dbPath = null;
    try {
      dbPath = typeof dbPathOf === 'function' ? dbPathOf(current) : null;
    } catch {}
    return { current, pinned: st.pinned, recent: st.recent, dbPath, file };
  };

  const pinCwd = (dir) => {
    const st = read();
    st.pinned = dir && String(dir).trim() ? String(dir).trim() : null;
    write(st);
    return cwdInfo();
  };

  const currentCwd = () => cwdInfo().current;

  return { recordCwd, cwdInfo, pinCwd, currentCwd, file };
}
