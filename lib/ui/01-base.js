/* ──────────────────────────────────────────────────────────────
 * 洄 · 客户端公共件（纯 DOM，无构建）
 * 这个文件由 tools/build-client.mjs 拼进 lib/client.js，不要单独加载。
 * 作用域里已有：require / module / exports / React
 * ────────────────────────────────────────────────────────────── */

/** 建元素：h('div', {class:'x', onclick:fn, style:{}}, child...) */
function h(tag, props, ...children) {
  const el = document.createElement(tag);
  const p = props || {};
  for (const [k, v] of Object.entries(p)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class' || k === 'className') el.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k === 'text') el.textContent = String(v);
    else if (k === 'html') el.textContent = String(v); // 不允许以动态字符串插入 HTML
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, String(v));
  }
  for (const c of children.flat(3)) {
    if (c === null || c === undefined || c === false) continue;
    el.appendChild(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c);
  }
  return el;
}

const div = (cls, text) => h('div', { class: cls, text });
const textSpan = (cls, text) => h('span', { class: cls, text });

function clear(el) {
  for (const node of el.querySelectorAll('.hui-seg')) node.__huiDispose?.();
  while (el.firstChild) el.removeChild(el.firstChild);
  return el;
}

function fmtTime(sec) {
  if (!sec) return '—';
  const d = new Date(Number(sec) * 1000);
  const now = Date.now();
  const diff = now - d.getTime();
  if (diff < 60e3) return '刚刚';
  if (diff < 3600e3) return `${Math.floor(diff / 60e3)} 分钟前`;
  if (diff < 86400e3) return `${Math.floor(diff / 3600e3)} 小时前`;
  if (diff < 30 * 86400e3) return `${Math.floor(diff / 86400e3)} 天前`;
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** 摘句：按字符截断，不切半个字 */
function snippet(text, max = 80) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  return t.slice(0, max) + '…';
}

const STATUS_TEXT = { fixed: '固化', live: '活跃', conflict: '冲突', deep: '深水', tombstone: '已忘', superseded: '已更正' };
const STATUS_COLOR = { fixed: '#ffffff', live: '#9aa3ad', conflict: '#ffb454', deep: '#6c7176', tombstone: '#3c3f43', superseded: '#8b93a6' };

/** 后端接口：所有请求带 space，返回 JSON */
function makeApi(getSpace) {
  return async function api(path, { method = 'GET', body = null, space = true } = {}) {
    const qs = new URLSearchParams();
    if (space) {
      const sp = typeof getSpace === 'function' ? getSpace() : getSpace;
      if (sp) qs.set('space', sp);
    }
    const base = path.startsWith('/hui-memory') ? path : `/hui-memory${path}`;
    const qsStr = qs.toString();
    const url = `${base}${qsStr ? (base.includes('?') ? '&' : '?') + qsStr : ''}`;
    const res = await fetch(url, {
      method,
      headers: body ? { 'content-type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined
    });
    const data = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
    if (!res.ok || data.ok === false) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
  };
}
