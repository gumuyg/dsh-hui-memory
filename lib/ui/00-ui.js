/* ──────────────────────────────────────────────────────────────
 * 洄 · 组件基座（oil-ui 规范化：控件是一套语法）
 *
 * 这里只放「造元素」的工厂函数和动效原语，不放业务逻辑。
 * 所有工厂返回真实 DOM 节点，沿用 .hui-* 类名，因此可以和尚未迁移的
 * 老代码混在同一页里；迁移一个页面就是把该页手写的 h(...) 换成 ui.*(…)。
 *
 * 语法约定（在 02-css.js 里一一对应，不要在页面里再写 style 覆盖）：
 *   button   primary=主动作（每屏最多一个）· 默认=次级 · ghost=弱化 · danger=不可逆
 *   chip     tone=语义状态（fixed/live/conflict/deep/pin）· on=被选中
 *   seg      分段控件：一块底板滑到新位置，不做「旧的熄灭新的点亮」
 *   card     一个信息块；section 是块内的小标题；viewHead 是页头
 *   row      可点行（整行是点击区，不塞嵌套按钮）
 *   meter    权重条：明度=强度，一眼分强弱
 * 动效三处：press（按下反馈）· reveal（首次入场，按阅读顺序）· countTo（数字滚到新值）
 * ────────────────────────────────────────────────────────────── */

const UI_MOTION = {
  /* 减少动效：直接到位，内容一样不少 */
  reduced() {
    try {
      return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    } catch {
      return false;
    }
  }
};

/** 首次入场：主角先到，其余按阅读顺序跟上（只在首次进入播放） */
function uiReveal(container, items, opts = {}) {
  if (!container || UI_MOTION.reduced()) return;
  const step = opts.step != null ? opts.step : 45;
  const max = opts.max != null ? opts.max : 8;
  const list = (items || []).slice(0, max);
  for (let i = 0; i < list.length; i++) {
    const el = list[i];
    if (!el || !el.style) continue;
    el.style.setProperty('--hui-reveal-delay', Math.round(i * step) + 'ms');
    el.classList.add('hui-reveal');
  }
}

/** 数字滚到新值：主操作完成后的反馈（如「已重建 33 条」） */
function uiCountTo(el, to, opts = {}) {
  const target = Number(to) || 0;
  const dur = opts.duration != null ? opts.duration : 420;
  const fmt = opts.format || ((v) => String(Math.round(v)));
  if (!el || UI_MOTION.reduced()) {
    if (el) el.textContent = fmt(target);
    return;
  }
  const from = Number(String(el.textContent).replace(/[^\d.-]/g, '')) || 0;
  if (from === target) {
    el.textContent = fmt(target);
    return;
  }
  const t0 = performance.now();
  const tick = (now) => {
    const p = Math.min(1, (now - t0) / dur);
    const e = 1 - Math.pow(1 - p, 3);
    el.textContent = fmt(from + (target - from) * e);
    if (p < 1) requestAnimationFrame(tick);
    else el.textContent = fmt(target);
  };
  requestAnimationFrame(tick);
}

/** 视图切换：只变形状/位置时不做交叉淡化，用一块会移动的指示底板 */
function uiSegHost(cls = '') {
  const host = h('div', { class: ('hui-seg ' + cls).trim(), role: 'tablist' });
  const thumb = h('span', { class: 'hui-seg-thumb' });
  host.appendChild(thumb);
  host.__thumb = thumb;
  return host;
}

function uiSegMove(host, opts = {}) {
  if (!host || !host.__thumb || UI_MOTION.reduced()) return;
  const on = host.querySelector('.hui-seg-item.on');
  const t = host.__thumb;
  if (!on || !host.isConnected) {
    t.style.opacity = '0';
    return;
  }
  /* 首次显示 / 窗口缩放 / 字体加载完成后直接放到位，不从 0 宽度长出来 */
  const first = opts.first || !host.__segPlaced;
  if (first) t.style.transition = 'none';
  t.style.opacity = '1';
  t.style.transform = `translateX(${on.offsetLeft}px)`;
  t.style.width = on.offsetWidth + 'px';
  if (first) {
    t.getBoundingClientRect();
    t.style.transition = '';
    host.__segPlaced = true;
  }
}

/** 挂载后自动归位 + 跟随窗口尺寸（指示底板不能停在 0 宽，也不能从 0 长出来） */
function uiSegAuto(host) {
  const place = () => uiSegMove(host, { first: true });
  requestAnimationFrame(place);
  if (typeof ResizeObserver === 'function') {
    const ro = new ResizeObserver(place);
    ro.observe(host);
  } else {
    window.addEventListener('resize', place);
  }
  return host;
}

/* ── 控件 ─────────────────────────────────────────────── */

const ui = {
  /** 按钮。variant: primary | ghost | danger；size: sm | tiny；on=开关打开态 */
  button(label, opts = {}) {
    const { variant = '', size = '', icon = false, on = false, title = '', aria = '',
      disabled = false, onclick = null, cls = '', type = 'button' } = opts;
    const parts = ['hui-btn'];
    if (variant) parts.push(variant);
    if (size) parts.push(size);
    if (icon) parts.push('icon');
    if (on) parts.push('on');
    if (cls) parts.push(cls);
    const el = h('button', {
      type,
      class: parts.join(' '),
      title: title || null,
      'aria-label': aria || null,
      disabled: disabled || null
    });
    if (label != null) el.appendChild(document.createTextNode(String(label)));
    if (onclick) el.addEventListener('click', onclick);
    return el;
  },

  /** 纯图标按钮：必须有可访问名称（aria/title），字形不承载语义时旁边给文字 */
  iconButton(glyph, opts = {}) {
    const { title = '', aria = '', on = false, onclick = null, cls = '' } = opts;
    return ui.button(glyph, { icon: true, on, title, aria: aria || title, onclick, cls });
  },

  /** 状态胶囊。tone: fixed | live | conflict | deep | superseded | tombstone | pin */
  chip(text, opts = {}) {
    const { tone = '', on = false, warn = false, title = '', onclick = null, cls = '' } = opts;
    const parts = ['hui-chip'];
    if (tone) parts.push('s-' + tone);
    if (on) parts.push('on');
    if (warn) parts.push('warn');
    if (cls) parts.push(cls);
    const el = h(onclick ? 'button' : 'span', {
      class: parts.join(' '),
      type: onclick ? 'button' : null,
      title: title || null
    }, text);
    if (onclick) el.addEventListener('click', onclick);
    return el;
  },

  /** 分段控件（页签 / 二选一）：一块底板滑到新位置 */
  seg(options, opts = {}) {
    const { value = '', onchange = null, cls = '', aria = '' } = opts;
    const host = uiSegHost(cls);
    if (aria) host.setAttribute('aria-label', aria);
    for (const o of options) {
      const it = o && typeof o === 'object' ? o : { id: o, label: o };
      const on = it.id === value;
      const el = h('button', {
        type: 'button',
        class: 'hui-seg-item' + (on ? ' on' : ''),
        role: 'tab',
        'aria-selected': on ? 'true' : 'false',
        title: it.title || it.desc || null,
        text: it.label
      });
      el.addEventListener('click', () => {
        if (on) return;
        for (const s of host.querySelectorAll('.hui-seg-item')) {
          s.classList.remove('on');
          s.setAttribute('aria-selected', 'false');
        }
        el.classList.add('on');
        el.setAttribute('aria-selected', 'true');
        uiSegMove(host);
        if (onchange) onchange(it.id);
      });
      host.appendChild(el);
    }
    return uiSegAuto(host);
  },

  input(opts = {}) {
    const { placeholder = '', value = '', type = 'text', oninput = null, onchange = null,
      onkeydown = null, title = '', cls = '', aria = '', disabled = false, min = null, max = null } = opts;
    return h('input', {
      class: ('hui-input ' + cls).trim(),
      type,
      placeholder: placeholder || null,
      title: title || null,
      'aria-label': aria || (placeholder || null),
      disabled: disabled || null,
      min, max,
      value,
      oninput, onchange, onkeydown
    });
  },

  textarea(opts = {}) {
    const { placeholder = '', value = '', rows = 6, oninput = null, title = '', cls = '',
      aria = '', maxlength = null, readonly = false } = opts;
    return h('textarea', {
      class: ('hui-textarea ' + cls).trim(),
      placeholder: placeholder || null,
      title: title || null,
      'aria-label': aria || (placeholder || null),
      rows,
      maxlength: maxlength || null,
      readonly: readonly || null,
      oninput
    });
  },

  /** 下拉：options = [{ value, label, selected }] 或 [字符串] */
  select(options, opts = {}) {
    const { value = '', onchange = null, title = '', cls = '', aria = '' } = opts;
    const sel = h('select', { class: ('hui-select ' + cls).trim(), title: title || null, 'aria-label': aria || null });
    for (const o of options || []) {
      const it = o && typeof o === 'object' ? o : { value: o, label: o };
      const op = h('option', { value: it.value, text: it.label != null ? String(it.label) : String(it.value) });
      if (it.selected || it.value === value) op.selected = true;
      sel.appendChild(op);
    }
    if (onchange) sel.addEventListener('change', (e) => onchange(e.target.value, e));
    return sel;
  },

  /** 开关：能点要看得出能点，按下区域不变大变小 */
  toggle(opts = {}) {
    const { on = false, onchange = null, label = '', title = '' } = opts;
    const btn = h('button', {
      type: 'button',
      class: 'hui-toggle' + (on ? ' on' : ''),
      role: 'switch',
      'aria-checked': on ? 'true' : 'false',
      'aria-label': label || title || '开关',
      title: title || null
    });
    if (onchange) btn.addEventListener('click', () => onchange(!on));
    return btn;
  },

  /** 复选（成组筛选用 ui.seg，单个确认用这个） */
  checkbox(label, opts = {}) {
    const { checked = false, onchange = null, title = '' } = opts;
    const box = h('label', { class: 'hui-check', title: title || null });
    const inp = h('input', { type: 'checkbox', checked: checked || null });
    if (onchange) inp.addEventListener('change', (e) => onchange(e.target.checked, e));
    box.appendChild(inp);
    box.appendChild(h('span', { text: label }));
    return box;
  },

  /** 权重条：明度=强度 */
  meter(ratio, opts = {}) {
    const v = Math.max(0, Math.min(1, Number(ratio) || 0));
    const bar = h('div', {
      class: ('hui-meter ' + (opts.cls || '')).trim(),
      role: 'img',
      'aria-label': opts.label || ('强度 ' + v.toFixed(2))
    });
    bar.appendChild(h('i', { style: { width: Math.round(v * 100) + '%' } }));
    return bar;
  },

  /** 数字 + 单位（等宽数字，用于比较与扫视） */
  num(value, opts = {}) {
    return h('span', { class: ('hui-num ' + (opts.cls || '')).trim(), title: opts.title || null },
      opts.text != null ? String(opts.text) : String(value));
  },

  /** 标签 + 控件：设置页与表单的统一行 */
  field(label, control, opts = {}) {
    const { hint = '', cls = '' } = opts;
    const row = h('div', { class: ('hui-field ' + cls).trim() });
    row.appendChild(h('label', { class: 'hui-field-k', text: label }));
    const v = h('div', { class: 'hui-field-v' });
    if (control) v.appendChild(control);
    if (hint) v.appendChild(h('div', { class: 'hui-field-h', text: hint }));
    row.appendChild(v);
    return row;
  },

  /** 键值对（只读） */
  kv(k, v, opts = {}) {
    const row = h('div', { class: 'hui-kv' });
    row.appendChild(h('span', { class: 'k', text: k }));
    row.appendChild(h('span', { class: 'v', title: opts.title || null, text: String(v == null ? '—' : v) }));
    return row;
  },

  /* ── 容器 ── */

  /** 信息块：一个块只做一件事；foot 放动作，hint 放解释 */
  card(opts = {}) {
    const { title = '', hint = '', foot = null, right = null, children = [], cls = '', onclick = null } = opts;
    const el = h('div', { class: ('hui-card ' + cls).trim(), onclick: onclick || null });
    if (title || right) {
      const head = h('div', { class: 'card-head' });
      if (title) head.appendChild(h('div', { class: 'card-title', text: title }));
      if (right) { const sp = h('div', { class: 'card-right' }); sp.appendChild(right); head.appendChild(sp); }
      el.appendChild(head);
    }
    if (hint) el.appendChild(h('div', { class: 'card-hint', text: hint }));
    for (const c of [].concat(children || [])) if (c) el.appendChild(c);
    if (foot) { const f = h('div', { class: 'card-foot' }); f.appendChild(foot); el.appendChild(f); }
    return el;
  },

  /** 块内小标题：一条细竖条 + 字距，不用一条横线再框一遍 */
  section(title, opts = {}) {
    const { hint = '', right = null } = opts;
    const el = h('div', { class: 'hui-sec' });
    el.appendChild(h('b', { text: title }));
    if (hint) el.appendChild(h('span', { class: 'sec-hint', text: hint }));
    if (right) { const sp = h('span', { class: 'sp' }); sp.appendChild(right); el.appendChild(sp); }
    return el;
  },

  /** 页头：这一屏是什么 + 一句人话说明 */
  viewHead(title, intro) {
    const el = h('div', { class: 'view-head' });
    el.appendChild(h('div', { class: 'view-title', text: title }));
    if (intro) el.appendChild(h('div', { class: 'view-intro', text: intro }));
    return el;
  },

  /** 可滚动内容区 */
  pane(children) {
    const el = h('div', { class: 'hui-pane' });
    for (const c of [].concat(children || [])) if (c) el.appendChild(c);
    return el;
  },

  /** 列表：纵向、行距由 gap 管 */
  list(children, opts = {}) {
    const el = h('div', { class: ('hui-list ' + (opts.cls || '')).trim() });
    for (const c of [].concat(children || [])) if (c) el.appendChild(c);
    return el;
  },

  /** 可点行：整行是点击区；on=当前项 */
  row(opts = {}) {
    const { children = [], onclick = null, on = false, cls = '', title = '' } = opts;
    const el = h('div', {
      class: ('hui-row-item' + (on ? ' on' : '') + (cls ? ' ' + cls : '')).trim(),
      role: onclick ? 'button' : null,
      tabindex: onclick ? '0' : null,
      title: title || null
    });
    for (const c of [].concat(children || [])) if (c) el.appendChild(c);
    if (onclick) {
      el.addEventListener('click', onclick);
      el.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onclick(e); }
      });
    }
    return el;
  },

  /** 记忆表：主张占大头，数值列右对齐等宽 */
  table(opts = {}) {
    const { columns = [], rows = [], cls = '', empty = null } = opts;
    const wrap = h('div', { class: ('hui-tbl-wrap ' + cls).trim() });
    const head = h('div', { class: 'hui-tbl-row hui-tbl-head' });
    for (const c of columns) {
      head.appendChild(h('div', { class: 'hui-tbl-cell ' + (c.cls || ''), text: c.label }));
    }
    wrap.appendChild(head);
    if (!rows.length && empty) wrap.appendChild(empty);
    for (const r of rows) wrap.appendChild(r);
    return wrap;
  },

  /** 空状态：说清「为什么是空的」和「下一步做什么」，不留一张白版 */
  empty(text, opts = {}) {
    const el = h('div', { class: 'hui-empty-state' });
    el.appendChild(h('b', { text: opts.title || text }));
    if (opts.hint) el.appendChild(h('span', { class: 'empty-hint', text: opts.hint }));
    if (opts.action) el.appendChild(opts.action);
    return el;
  },

  /** 骨架屏：加载时占住真实行高，不闪空白 */
  skeleton(rows = 5) {
    const el = h('div', { class: 'hui-list' });
    for (let i = 0; i < rows; i++) {
      const r = h('div', { class: 'hui-row-item' });
      r.appendChild(h('div', { class: 'hui-skel', style: { height: '13px', width: (62 - i * 5) + '%' } }));
      el.appendChild(r);
    }
    return el;
  },

  /** 统计块：大字是结论，小字是口径 */
  stat(label, value, opts = {}) {
    const cell = h('span', { class: 'hui-stat-num', title: opts.title || null });
    const b = h('b', { text: String(value) });
    cell.appendChild(b);
    cell.appendChild(h('i', { text: label }));
    cell.__num = b;
    return cell;
  },

  /** 提示条（页内常驻说明，和 toast 分开） */
  note(text, opts = {}) {
    return h('div', { class: ('hui-note-line ' + (opts.cls || '')).trim(), text });
  },

  /** 文字链：不是全宽按钮，用于「看历史」这类次要跳转 */
  link(text, onclick, opts = {}) {
    return h('button', {
      type: 'button',
      class: 'hui-link',
      title: opts.title || null,
      text,
      onclick: onclick || null
    });
  },

  /** 等宽文本块：原文、日志、报错 */
  pre(text, opts = {}) {
    return h('pre', { class: ('hui-pre ' + (opts.cls || '')).trim(), text: String(text == null ? '' : text) });
  },

  /** 日志行：t = start | step | ok | warn | err */
  logLine(text, t = 'step') {
    return h('div', { class: 'log-line t-' + t, text });
  },

  /** 动效：首次入场（只在首次进入播放） */
  reveal(container, items, opts) {
    uiReveal(container, items, opts);
    return container;
  },

  /** 动效：数字滚到新值 */
  countTo(el, to, opts) {
    if (el && el.__num) uiCountTo(el.__num, to, opts);
    else uiCountTo(el, to, opts);
  },

  /** 动效：分段控件的指示底板归位（渲染后调用） */
  segMove(host) {
    uiSegMove(host);
  },

  reduced: UI_MOTION.reduced
};
