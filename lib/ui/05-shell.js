/* ── 面板外壳：接入 DSH 侧栏 + 整页工作台 ───────────────────── */

const CLIENT_BUILD = 'r16-workbench';
try {
  window.__HUI_BUILD = CLIENT_BUILD;
} catch {
  /* 忽略 */
}
const SPACE_KEY = 'hui-memory:space';
const TAB_KEY = 'hui-memory:tab';

/* 右栏宽度：按窗口宽自适应（用户拖过就不再自动改） */
function autoRailWidth() {
  const w = window.innerWidth || 1440;
  if (w < 1440) return 280;
  if (w < 1800) return 320;
  return 360;
}

class Workbench {
  constructor(ctx) {
    this.ctx = ctx;
    this.state = {
      docs: null,
      spaceId: readStore(SPACE_KEY) || 'default',
      nodePos: {},
      tab: new URLSearchParams(location.search).get('tab') || readStore(TAB_KEY) || 'graph',
      spaces: [],
      space: null,
      status: null,
      units: [],
      graph: null,
      providers: [],
      soul: null,
      detail: null,
      dream: null,
      query: '',
      statusFilter: 'all',
      loading: false,
      railOpen: readStore('hui-memory:rail-open') !== '0',
      railWidth: Number(readStore('hui-memory:rail-width')) || 0,
      graphLimit: Number(readStore('hui-memory:graph-limit')) || 300,
      labelsOn: readStore('hui-memory:labels') !== '0',
      navOpen: readStore('hui-memory:nav-open') !== '0',
      conflictView: null
    };
    if (!TAB_LIST.some((t) => t.id === this.state.tab)) this.state.tab = 'graph';
    if (window.innerWidth < 900 && readStore('hui-memory:rail-open') === null) this.state.railOpen = false;
    this.__readViewFromQuery();
    this._revision = 0;
    this._detailRevision = 0;
    this.scene = null;
    this.view = null;
    this.railEl = null;
    if (!this.state.railWidth) this.state.railWidth = autoRailWidth();
    this.el = div('hui-root');
    this.api = makeApi(() => this.state.spaceId);
  }

  posKey() { return 'hui-memory:pos:' + this.state.spaceId; }

  loadNodePos() {
    try {
      const raw = readStore(this.posKey());
      this.state.nodePos = raw ? JSON.parse(raw) : {};
    } catch (err) {
      this.state.nodePos = {};
    }
    return this.state.nodePos;
  }

  saveNodePos(id, p) {
    if (!id || !p) return;
    this.state.nodePos[id] = { x: Number(p.x.toFixed(1)), y: Number(p.y.toFixed(1)), z: Number(p.z.toFixed(1)) };
    try {
      writeStore(this.posKey(), JSON.stringify(this.state.nodePos));
    } catch (err) {
      /* 存不下就算了，下次重新拖 */
    }
  }

  resetNodePos() {
    this.state.nodePos = {};
    try {
      writeStore(this.posKey(), '{}');
    } catch (err) {
      /* ignore */
    }
    if (this.scene) this.scene.manualPos.clear();
    this.reload();
  }

  mount(host) {
    clear(host);
    host.appendChild(this.el);
    this.render();
    this.reload();
  }

  unmount() {
    this._revision++;
    this._detailRevision++;
    clearTimeout(this._qTimer);
    clearTimeout(this._toastTimer);
    this._dbPop?.remove();
    this.scene?.dispose?.();
    this.scene = null;
    this.resizeObserver?.disconnect?.();
    clear(this.el);
  }

  toast(msg) {
    let t = this.el.querySelector('.hui-toast');
    if (!t) {
      t = h('div', { class: 'hui-toast', role: 'status', 'aria-live': 'polite' });
      this.el.appendChild(t);
    }
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => t.classList.remove('show'), 2600);
  }

  /* 极简弹窗：给「新建空间」「重命名」这类两三个字段的操作用 */
  modal(opts = {}) {
    const { title = '', note = '', fields = [], node = null, confirmText = '确定', onSubmit } = opts;
    const wrap = h('div', { class: 'hui-modal-back' });
    const previouslyFocused = document.activeElement;
    const box = h('div', { class: 'hui-modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': title || '确认操作' });
    let submitting = false;
    box.appendChild(h('div', { class: 'hui-modal-title', text: title }));
    if (note) box.appendChild(h('div', { class: 'hui-modal-note', text: note }));
    if (node) box.appendChild(node);

    const inputs = {};
    for (const f of fields) {
      const control = f.options
        ? ui.select(f.options.map((o) => ({ value: o.value, label: o.label })), { value: f.value })
        : ui.input({ placeholder: f.placeholder || '', value: f.value == null ? '' : f.value, aria: f.label });
      inputs[f.key] = control;
      box.appendChild(ui.field(f.label, control, { hint: f.hint || '' }));
    }

    const foot = div('hui-modal-foot');
    const close = () => {
      if (submitting) return;
      wrap.classList.remove('show');
      setTimeout(() => { wrap.remove(); previouslyFocused?.focus?.(); }, 160);
    };
    foot.appendChild(ui.button('取消', { variant: 'ghost', onclick: close }));
    foot.appendChild(
      ui.button(confirmText, {
        variant: 'primary',
        onclick: async (e) => {
          if (submitting) return;
          submitting = true;
          const button = e.currentTarget;
          button.disabled = true;
          button.textContent = '处理中…';
          const values = {};
          for (const k of Object.keys(inputs)) values[k] = inputs[k].value;
          try {
            const done = await onSubmit?.(values);
            submitting = false;
            if (done !== false) close();
          } catch (err) {
            this.toast(err && err.message ? err.message : String(err));
          } finally { submitting = false; button.disabled = false; button.textContent = confirmText; }
        }
      })
    );
    box.appendChild(foot);
    wrap.appendChild(box);
    wrap.addEventListener('click', (e) => {
      if (e.target === wrap) close();
    });
    wrap.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); close(); }
      if (e.key !== 'Tab') return;
      const items = [...box.querySelectorAll('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex="0"]')];
      if (!items.length) return;
      const atFirst = document.activeElement === items[0], atLast = document.activeElement === items[items.length - 1];
      if ((e.shiftKey && atFirst) || (!e.shiftKey && atLast)) { e.preventDefault(); (e.shiftKey ? items.at(-1) : items[0]).focus(); }
    });
    this.el.appendChild(wrap);
    requestAnimationFrame(() => wrap.classList.add('show'));
    const first = box.querySelector('input, select, button');
    if (first) setTimeout(() => first.focus(), 60);
    return wrap;
  }

  async setInjectSpace(id) {
    const r = await this.api('/hui-memory/settings', { method: 'POST', body: { injectSpace: id } });
    if (!r.ok) {
      this.toast(r.error || '失败');
      return;
    }
    this.toast('常驻注入已切到「' + id + '」');
    this.reload();
  }

  __spaceNewHook() {
    try {
      const q = new URLSearchParams(location.search);
      if (q.get('space') === 'new') {
        setTimeout(() => { this.createSpacePrompt(); }, 400);
      }
    } catch {}
  }

  createSpacePrompt() {
    const state = { scope: 'shared', picked: new Set() };
    const wrap = div('space-new');

    const nameIn = ui.input({ placeholder: '例如：写作 / 一个项目 / 另一个我', aria: '空间名字' });
    const descIn = ui.input({ placeholder: '这个空间装什么（可空）', aria: '一句话说明' });
    wrap.appendChild(ui.field('名字', nameIn));
    wrap.appendChild(ui.field('一句话说明', descIn));

    /* 作用范围：互斥二选一 → 一块会滑的指示底板 */
    const hintEl = div('card-hint', '所有会话共用，切到哪个会话都能用。');
    wrap.appendChild(
      ui.field('作用范围', ui.seg(
        [
          { id: 'shared', label: '跨会话', title: '所有会话共用这套记忆' },
          { id: 'session', label: '仅当前会话', title: '只属于当前这次会话' }
        ],
        {
          value: 'shared',
          aria: '作用范围',
          onchange: (id) => {
            state.scope = id;
            hintEl.textContent = id === 'session' ? '只属于当前这次会话，别的会话看不到它。' : '所有会话共用，切到哪个会话都能用。';
          }
        }
      ))
    );
    wrap.appendChild(hintEl);



    return this.modal({
      title: '新建记忆空间',
      node: wrap,
      confirmText: '创建',
      onSubmit: async () => {
        const name = String(nameIn.value || '').trim();
        if (!name) {
          this.toast('名字不能空');
          return false;
        }
        const r = await this.api('/hui-memory/space-create', {
          method: 'POST',
          body: { name, description: descIn.value, scope: state.scope }
        });
        if (!r.ok) {
          this.toast(r.error || '创建失败');
          return false;
        }
        this.toast('已创建「' + name + '」');
        await this.reload();
        this.setSpace(r.id);
        return true;
      }
    });
  }

  async reloadDocs() {
    const space = this.state.spaceId, revision = this._revision;
    const current = () => space === this.state.spaceId && revision === this._revision;
    try {
      const [out, pend] = await Promise.all([
        this.api('/hui-memory/doc-list'),
        this.api('/hui-memory/intake-pending?limit=50').catch(() => null)
      ]);
      if (!current()) return;
      this.state.docs = { documents: out.documents || [], stats: out.stats || null, pending: (pend && pend.pending) || [] };
      this.state.docPending = pend && pend.ok ? { count: pend.count || 0, pending: pend.pending || [] } : null;
      if (this.state.tab === 'docs') this.render();
    } catch (err) {
      if (!current()) return;
      this.state.docs = null;
      this.state.loadError = '资料读取失败：' + err.message;
      if (this.state.tab === 'docs') this.render();
    }
  }

  /** B10 · O28：冲突视图一次请求两段（人格分歧 / 记忆冲突） */
  async reloadConflicts() {
    const space = this.state.spaceId, revision = this._revision;
    try {
      const r = await this.api('/hui-memory/conflicts?limit=100');
      if (space !== this.state.spaceId || revision !== this._revision) return;
      if (r && r.ok) {
        this.state.conflictView = {
          persona: r.persona || null,
          memory: r.memory || null,
          counts: r.counts || null,
          mismatches: r.mismatches || []
        };
      }
    } catch (err) {
      if (space === this.state.spaceId && revision === this._revision) { this.state.conflictView = null; this.state.loadError = '冲突读取失败：' + err.message; }
    }
  }

  async reloadMap(view) {
    const space = this.state.spaceId, revision = this._revision;
    if (!view || view === 'all') {
      this.state.mapData = null;
      return;
    }
    try {
      const r = await this.api('/hui-memory/map?view=' + encodeURIComponent(view));
      if (space !== this.state.spaceId || revision !== this._revision) return;
      this.state.mapData = { [view]: Array.isArray(r[view]) ? r[view] : [] };
    } catch (err) {
      if (space !== this.state.spaceId || revision !== this._revision) return;
      this.state.mapData = null;
      this.state.loadError = '记忆地图读取失败：' + (err && err.message ? err.message : err);
    }
  }

  /** 首次进入时把 ?view=sinking 之类的深链接读进 state（reload 之前调用）。 */
  __readViewFromQuery() {
    try {
      const v = new URLSearchParams(location.search).get('view');
      if (v) this.state.memView = v;
    } catch {}
  }

  /** 顶栏「库·xx」：点一下就地选库（不用先跳设置页） */
  dbPicker(anchor) {
    if (this._dbPop) {
      this._dbPop.remove();
      this._dbPop = null;
      return;
    }
    const info = this.state.cwd || {};
    const recent = Array.isArray(info.recent) ? info.recent : [];
    const list = div('db-pop');
    list.appendChild(div('db-pop-h', '换一个库（按工作区）'));
    const addRow = (label, sub, on, cwd) => {
      const row = ui.row({
        cls: 'db-pop-row' + (on ? ' on' : ''),
        children: [
          div('db-pop-t', label),
          div('db-pop-s', sub)
        ]
      });
      row.addEventListener('click', async () => {
        const r = await this.api('/hui-memory/pin-cwd', { method: 'POST', body: { cwd: cwd || null } }).catch(() => null);
        this._dbPop && this._dbPop.remove();
        this._dbPop = null;
        if (r?.ok) {
          this.toast('已切到 ' + (cwd || '跟随最近一次会话') + '，下一次请求就按新库读；界面刷新一次同步');
          this.reload();
        } else {
          this.toast((r?.error) || '切换失败');
        }
      });
      list.appendChild(row);
    };
    const cur = info.pinned || (this.state.status && this.state.status.cwd) || '';
    addRow('跟随最近一次会话', '不钉死，跟着你最后一次打开的会话走', !info.pinned, null);
    for (const w of recent) {
      const cw = typeof w === 'string' ? w : (w?.cwd) || '';
      if (!cw) continue;
      addRow(cw, cw === cur ? '当前在用' : '', cw === cur && !!info.pinned, cw);
    }
    if (!recent.length) list.appendChild(div('db-pop-s', '还没有记录，先回到某个工作区开一次会话。'));

    const rect = anchor.getBoundingClientRect();
    list.style.position = 'fixed';
    list.style.top = rect.bottom + 6 + 'px';
    list.style.right = Math.max(8, window.innerWidth - rect.right) + 'px';
    document.body.appendChild(list);
    this._dbPop = list;
    const close = (ev) => {
      if (list.contains(ev.target)) return;
      list.remove();
      this._dbPop = null;
      document.removeEventListener('mousedown', close, true);
    };
    setTimeout(() => document.addEventListener('mousedown', close, true), 0);
  }

  async reload() {
    const revision = ++this._revision;
    const space = this.state.spaceId;
    const current = () => revision === this._revision && space === this.state.spaceId;
    this.state.loading = true;
    this.state.loadError = null;
    this.el.querySelector('.hui-refresh-status')?.replaceChildren('正在同步…');
    try {
      // 所有请求并发发出；单项失败不能阻断整个工作台。
      const paths = [
        '/hui-memory/workspaces', '/hui-memory/status', '/hui-memory/spaces',
        `/hui-memory/units?limit=200&q=${encodeURIComponent(this.state.query || '')}${this.state.statusFilter && this.state.statusFilter !== 'all' ? `&status=${encodeURIComponent(this.state.statusFilter)}` : ''}`,
        '/hui-memory/graph?limit=' + (this.state.graphLimit || 300),
        '/hui-memory/providers', '/hui-memory/soul', '/hui-memory/loops?status=open&limit=50',
        '/hui-memory/map?view=topics&limit=12'
      ];
      const results = await Promise.allSettled(paths.map(path => this.api(path)));
      if (!current()) return;
      const [cwd, status, spaces, units, graph, providers, soul, loops, regions] = results.map(r => r.status === 'fulfilled' ? r.value : null);
      const failures = results.slice(0, 7).filter(r => r.status === 'rejected');
      if (failures.length) this.state.loadError = failures.length + ' 项数据同步失败：' + (failures[0].reason?.message || failures[0].reason);
      if (cwd) this.state.cwd = cwd;
      if (status) { this.state.status = status; this.state.settings = status.settings; }
      if (spaces && Array.isArray(spaces.spaces)) {
        this.state.spaces = spaces.spaces;
        const cur = spaces.spaces.find(s => s.id === space);
        if (!cur && spaces.spaces.length) { this.setSpace(spaces.spaces[0].id); return; }
        this.state.space = cur || null;
      }
      if (units) this.state.units = units.units || (Array.isArray(units) ? units : []);
      if (graph && graph.nodes) this.state.graph = graph;
      if (providers && providers.providers) this.state.providers = providers.providers;
      if (soul && typeof soul.text === 'string') this.state.soul = soul;
      if (loops && Array.isArray(loops.loops)) this.state.loops = loops;
      if (regions) this.state.regions = (Array.isArray(regions.topics) ? regions.topics : []).filter(x => x && (x.units || x.ids));
      const view = this.state.memView;
      const detailID = this.state.detail?.id;
      const detailRevision = this._detailRevision;
      const supplemental = [this.reloadDocs()];
      if (view && view !== 'all') supplemental.push(this.reloadMap(view));
      if (view === 'conflicts') supplemental.push(this.reloadConflicts());
      if (detailID) supplemental.push(this.api(`/hui-memory/unit?id=${encodeURIComponent(detailID)}`).then(one => {
        if (current() && detailRevision === this._detailRevision && one.ok && one.unit) this.state.detail = one.unit;
      }).catch(() => {}));
      await Promise.allSettled(supplemental);
      if (current()) this.state.lastSync = Date.now();
    } catch (err) {
      if (current()) this.state.loadError = '读取失败：' + (err?.message || err);
    } finally {
      if (current()) {
        this.state.loading = false;
        try { this.render(); } catch (err) { reportClientError('render', err); this.renderCrash(err); }
        setTimeout(() => this.__spaceNewHook?.(), 0);
      }
    }
  }

  renderCrash(err) {
    try {
      clear(this.el);
      const box = h('div', { class: 'hui-shell', style: 'padding:18px;gap:12px' });
      box.appendChild(ui.card({
        title: '界面渲染失败',
        hint: '插件没崩，只是这一屏没画出来。把下面这段发给开发者就够了：',
        children: [ui.pre(String((err && (err.stack || err.message)) || err))],
        foot: h('div', { class: 'card-acts' }, [
          ui.button('重试', { variant: 'primary', onclick: () => this.reload() }),
          ui.button('刷新页面', { onclick: () => window.location.reload() })
        ])
      }));
      this.el.appendChild(box);
    } catch (e) {
      /* 连错误卡片都画不出来就算了 */
    }
  }

  showRegion(node) {
    if (!node) return;
    const key = node.hubKind === 'main' ? null : node.regionKey;
    const reg = key ? this.scene?.regions?.byKey?.get(key) : null;
    this.state.region = reg
      ? { key, label: reg.label, color: reg.color, ids: reg.ids.slice(), keywords: reg.keywords || [], size: reg.size }
      : key
        ? { key, label: node.claim, color: node.color, ids: [], keywords: node.keywords || [], size: node.degree || 0 }
        : { key: null, label: '主核心', color: '#ffd9ec', ids: [], keywords: [], size: this.state.graph?.nodes?.length || 0 };
    this.state.tab = 'graph';
    writeStore(TAB_KEY, 'graph');
    // 只刷新右栏，不重建场景：重建 = 相机回默认角度，看起来就像“一点就复位”
    if (this.railEl?.isConnected) this.refreshRail();
    else this.render();
  }

  select(id, tab) {
    this.state.sel = id;
    this.loadDetail(id, tab, false);
  }

  pickUnit(id) {
    this.state.pickedId = id;
    this.scene?.setFocus(id);
    this.loadDetail(id, null, true);
  }

  async loadDetail(id, tab, railOnly) {
    const revision = ++this._detailRevision, space = this.state.spaceId;
    try {
      const r = await this.api(`/hui-memory/unit?id=${encodeURIComponent(id)}`);
      if (revision !== this._detailRevision || space !== this.state.spaceId) return;
      if (!r.unit) throw new Error('记忆已不存在');
      this.state.detail = r.unit;
      if (tab && TAB_LIST.some(t => t.id === tab)) { this.state.tab = tab; writeStore(TAB_KEY, tab); }
      if (railOnly && this.railEl?.isConnected) this.refreshRail();
      else { this.state.railOpen = true; this.render(); }
    } catch (err) {
      if (revision === this._detailRevision && space === this.state.spaceId) this.toast('详情读取失败：' + err.message);
    }
  }

  clearFocus() {
    this._detailRevision++;
    this.state.pickedId = null;
    this.state.detail = null;
    if (this.scene) this.scene.setFocus(null);
    this.refreshRail();
  }

  refreshRail() {
    const host = this.railEl;
    if (!host || !host.isConnected) {
      if (this.state.tab !== 'graph') this.render();
      return;
    }
    clear(host);
    host.appendChild(renderRail(this));
  }

  setTab(tab) {
    this.state.tab = tab;
    writeStore(TAB_KEY, tab);
    this.render();
  }

  setSpace(id) {
    if (!id || id === this.state.spaceId) return;
    this._detailRevision++;
    this._revision++;
    this.state.spaceId = id;
    // 不在切换之后展示前一空间的记忆或人格。
    Object.assign(this.state, { detail: null, sel: null, pickedId: null, region: null, space: null, status: null, docs: null, docPending: null, graph: null, soul: null, units: [], providers: [], loops: null, regions: [], mapData: null, conflictView: null, settings: null, lastSync: null, loadError: null, loading: true });
    this.scene?.dispose?.();
    this.scene = null;
    this.view = null;
    this.loadNodePos();
    writeStore(SPACE_KEY, id);
    this.render();
    this.reload();
  }

  render() {
    const focus = this.el.contains(document.activeElement) ? document.activeElement : null;
    const restoreSearch = focus?.getAttribute('aria-label') === '搜索记忆' ? { start: focus.selectionStart, end: focus.selectionEnd } : null;
    if (this.scene) this.view = this.scene.getView();
    this.scene?.dispose?.();
    this.scene = null;
    this.resizeObserver?.disconnect?.();
    this.railEl = null;
    clear(this.el);
    const shell = div('hui-shell' + (this.state.tab === 'graph' ? ' graph-shell' : ''));

    /* 顶栏 */
    const top = div('hui-top');
    // 品牌区：☰ 收展导航 + 「星图」按钮（系统默认浏览器打开全量星图），不再显示文字标题
    const brand = div('brand');
    brand.appendChild(ui.iconButton('☰', {
      title: '收起 / 展开左侧导航',
      aria: '收起或展开左侧导航',
      cls: 'nav-toggle brand-toggle',
      onclick: () => {
        this.state.navOpen = !this.state.navOpen;
        writeStore('hui-memory:nav-open', this.state.navOpen ? '1' : '0');
        this.render();
      }
    }));
    brand.appendChild(h('div', { class: 'hui-brandmark' }, h('b', { text: '洄' }), h('span', { text: 'HUI / 记忆工作台' })));
    brand.appendChild(ui.button('全量星图', {
      title: '用系统默认浏览器打开全量星图（内嵌只画 ≤150 点）',
      cls: 'brand-star',
      onclick: async () => {
        try {
          await this.api('/hui-memory/open-star', { space: false });
          this.toast('已在默认浏览器打开全量星图');
        } catch (err) {
          this.toast('打开失败：' + ((err?.message || err)));
        }
      }
    }));
    top.appendChild(brand);

    const right = div('top-right');
    const cwd = (this.state.cwd?.current) || (this.state.status && this.state.status.cwd) || '';
    const dbPath = (this.state.cwd?.dbPath) || (this.state.status && this.state.status.dbPath) || '';
    const wsName = String(cwd || '').replace(/[\\/]+$/, '').split(/[\\/]/).pop() || '?';
    const dbChip = ui.button('库·' + (wsName.length > 14 ? wsName.slice(0, 7) + '…' + wsName.slice(-5) : wsName), {
      title: '工作台读的库：' + (dbPath || '—') + '\n工作区：' + (cwd || '—') + '\n点一下换一个库（钉住某个工作区）',
      cls: 'hui-db-chip'
    });
    dbChip.addEventListener('click', (e) => {
      e.stopPropagation();
      this.dbPicker(dbChip);
    });
    right.appendChild(dbChip);
    right.appendChild(ui.select((this.state.spaces.length ? this.state.spaces : [{ id: this.state.spaceId, name: this.state.spaceId }]).map((s) => ({ value: s.id, label: s.name || s.id })), {
      value: this.state.spaceId,
      title: '切换记忆空间',
      aria: '切换记忆空间',
      onchange: (id) => this.setSpace(id)
    }));
    right.appendChild(ui.iconButton('+', { title: '新建记忆空间', aria: '新建记忆空间', onclick: () => this.createSpacePrompt() }));
    right.appendChild(ui.iconButton('▤', {
      title: this.state.railOpen ? '收起右栏' : '展开右栏',
      aria: '显示或隐藏右侧详情栏',
      on: this.state.railOpen,
      onclick: () => {
        this.state.railOpen = !this.state.railOpen;
        writeStore('hui-memory:rail-open', this.state.railOpen ? '1' : '0');
        this.render();
      }
    }));
    right.appendChild(ui.iconButton('↻', { title: '刷新数据', aria: '刷新数据', onclick: () => this.reload() }));
    top.appendChild(right);
    shell.appendChild(top);
    const sync = h('div', { class: 'hui-syncbar' + (this.state.loadError ? ' has-error' : ''), role: 'status', 'aria-live': 'polite' },
      h('i', { class: 'sync-dot' }), h('span', { class: 'hui-refresh-status', text: this.state.loading ? '正在同步…' : this.state.loadError || (this.state.lastSync ? '已同步 · ' + new Date(this.state.lastSync).toLocaleTimeString() : '等待连接') }));
    if (this.state.loadError) sync.appendChild(ui.button('重试同步', { size: 'tiny', onclick: () => this.reload() }));
    shell.appendChild(sync);

    /* 主体 */
    const body = div('hui-body' + (this.state.tab === 'graph' ? ' graph-mode' : ''));
    if (this.state.navOpen !== false) {
      const nav = h('div', { class: 'hui-nav', role: 'tablist', 'aria-label': '工作台页面' });
      nav.appendChild(h('div', { class: 'nav-caption', text: '工作台 / WORKSPACE' }));
      const symbols = { graph: '✧', memory: '▤', links: '↗', replay: '⟳', spaces: '◫', soul: '◇', docs: '▧', reflect: '◎', provider: '⚙' };
      for (const t of TAB_LIST) {
        const item = h('div', {
          class: 'nav-item' + (this.state.tab === t.id ? ' active' : ''),
          role: 'tab',
          'aria-selected': this.state.tab === t.id ? 'true' : 'false',
          tabindex: '0',
          title: t.desc || t.label,
          'data-tab': t.id
        });
        item.appendChild(h('span', { class: 'nav-dot', text: symbols[t.id] || '·', 'aria-hidden': 'true' }));
        item.appendChild(h('span', { class: 'nav-label', text: t.label }));
        item.addEventListener('click', () => this.setTab(t.id));
        item.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); this.setTab(t.id); }
        });
        nav.appendChild(item);
      }
      body.appendChild(nav);
    }
    const main = div('hui-main' + (this.state.tab === 'graph' ? ' graph-mode' : ''));
    const tdef = TAB_LIST.find((t) => t.id === this.state.tab);
    // 旧版双链书签仍可直达，未知标签沿用反思页。
    const renderView = tdef?.render || viewReflect;
    const view = renderView(this);
    if (tdef && this.state.tab !== 'graph') {
      const pane = div('hui-pane');
      pane.appendChild(ui.viewHead(tdef.label, tdef.desc));
      pane.appendChild(view);
      main.appendChild(pane);
    } else {
      main.appendChild(view);
    }
    body.appendChild(main);
    if (this.state.railOpen) {
      const rail = renderRail(this);
      rail.style.width = this.state.railWidth + 'px';
      rail.style.flex = '0 0 ' + this.state.railWidth + 'px';
      const grip = h('div', { class: 'hui-rail-grip', title: '拖动调整宽度，双击收起' });
      const startDrag = (ev) => {
        ev.preventDefault();
        const startX = ev.clientX;
        const startW = this.state.railWidth;
        const move = (e) => {
          const w = Math.max(240, Math.min(560, startW - (e.clientX - startX)));
          this.state.railWidth = w;
          rail.style.width = w + 'px';
          rail.style.flex = '0 0 ' + w + 'px';
        };
        const up = () => {
          writeStore('hui-memory:rail-width', String(this.state.railWidth));
          window.removeEventListener('pointermove', move);
          window.removeEventListener('pointerup', up);
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
      };
      grip.addEventListener('pointerdown', startDrag);
      grip.addEventListener('dblclick', () => {
        this.state.railOpen = false;
        writeStore('hui-memory:rail-open', '0');
        this.render();
      });
      rail.appendChild(grip);
      this.railEl = rail;
      body.appendChild(rail);
    }
    shell.appendChild(body);

    this.el.appendChild(shell);
    if (restoreSearch) { const input = shell.querySelector('[aria-label="搜索记忆"]'); input?.focus({ preventScroll: true }); input?.setSelectionRange(restoreSearch.start, restoreSearch.end); }
  }
}

function readStore(key) {
  try { return window.localStorage.getItem(key); } catch { return null; }
}

function writeStore(key, val) {
  try {
    window.localStorage.setItem(key, val);
  } catch {
    /* 忽略 */
  }
}

/* ── 插件入口 ─────────────────────────────────────────── */

const APP_KEY = 'hui-memory';

/* 客户端 cordis 也要求先声明 inject，否则 `ctx.slots` 的读取会直接抛
   `cannot get property "slots" without inject at bootstrap` —— 这正是
   之前那个 entry 变 failed、整个 web boot 拒绝启动的根因。 */
const inject = ['slots'];

/* 客户端插件里任何一次抛错都会让这个 entry 变成 failed，
   而 DSH 的 web boot 只要有一个 entry 非 active 就会拒绝启动整个界面。
   所以这里全部兜住：出错只 console.error（会被桌面端 crash 日志收走），不让它致命。 */
function reportClientError(where, err) {
  const msg = err?.stack ? err.stack : String(err);
  try {
    // eslint-disable-next-line no-console
    console.error('[hui-memory/client] ' + where + ' 失败：' + msg);
  } catch {
    /* 连 console 都没有就算了 */
  }
  try {
    // 回传给宿主，写进 hui-boot.log —— 界面里看不到 console 时唯一的证据
    if (typeof fetch === 'function') {
      fetch('/hui-memory/client-log', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ where, msg })
      }).catch(noop);
    }
  } catch {
    /* 忽略 */
  }
}

/* 成功路径也要留痕：client-log 会写进 hui-boot.log，
   这样「界面里没出现入口」时能区分「没加载 / 没注册 / 注册了但没渲染」。 */
function trace(where, msg) {
  try {
    if (typeof fetch === 'function') {
      fetch('/hui-memory/client-log', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ where: 'trace:' + where, msg: CLIENT_BUILD + ' ' + String(msg) })
      }).catch(noop);
    }
  } catch {
    /* 忽略 */
  }
}

function noop() {}

/* ── 兜底入口：无论如何都能打开工作台 ────────────────────
   侧栏槽位（sidebar.panellist）如果因为宿主版本差异没渲染，
   这里给一个固定悬浮球，点开全屏玻璃面板，不依赖任何槽位。 */
function openOverlay(ctx) {
  let ov = document.querySelector('[data-hui-overlay]');
  if (ov) {
    try {
      ov.__huiClose?.();
    } catch {
      /* 忽略 */
    }
    return;
  }
  const wb = new Workbench(ctx);
  ov = h('div', { class: 'hui-overlay', dataset: { huiOverlay: '1' } });
  const panel = div('hui-overlay-panel');
  let onKey = null;
  const close = () => {
    try { wb.unmount(); } catch (err) { reportClientError('overlay unmount', err); }
    if (onKey) {
      document.removeEventListener('keydown', onKey, true);
      onKey = null;
    }
    ov.remove();
  };
  ov.__huiClose = close;
  onKey = (e) => {
    if (e && e.key === 'Escape' && !ov.querySelector('.hui-modal-back.show')) {
      e.stopPropagation();
      close();
    }
  };
  document.addEventListener('keydown', onKey, true);
  panel.appendChild(h('button', { class: 'hui-overlay-close', title: '关闭工作台，回到会话（Esc）', text: '✕ 返回会话', onclick: close }));
  const host = div('hui-panel');
  panel.appendChild(host);
  ov.appendChild(panel);
  document.body.appendChild(ov);
  try {
    wb.mount(host);
    if (typeof window !== 'undefined') window.__huiWb = wb;
  } catch (err) {
    reportClientError('overlay mount', err);
  }
}

/* 面板内的错误展示：任何初始化失败都写在这里，而不是让 React 崩掉整页 */
function showPanelError(el, err) {
  clear(el);
  const box = div('hui-error-box');
  box.appendChild(div('hui-error-title', '洄 · 工作台初始化失败'));
  box.appendChild(h('pre', { class: 'hui-error-body', text: String(err && (err.stack || err.message) || err) }));
  const btn = ui.button('重试', { variant: 'primary' });
  btn.addEventListener('click', () => {
    try {
      window.__huiReload?.();
    } catch (e) {
      /* 忽略 */
    }
    try {
      window.location.reload();
    } catch (e) {
      /* 忽略 */
    }
  });
  box.appendChild(btn);
  el.appendChild(box);
  trace('panel-error', String(err && (err.message || err)));
}

/* 全局兜底：把渲染期未捕获的异常写进宿主日志，方便下一次定位 */
function installErrorHooks() {
  if (typeof window === 'undefined' || window.__huiErrorHooks) return;
  window.__huiErrorHooks = true;
  window.addEventListener('error', (ev) => {
    const err = ev?.error ? ev.error : null;
    reportClientError('window.error', err || (ev && ev.message));
  });
  window.addEventListener('unhandledrejection', (ev) => {
    reportClientError('unhandledrejection', ev && ev.reason);
  });
}

function apply(ctx) {
  try {
    installErrorHooks();
    bootstrap(ctx);
  } catch (err) {
    reportClientError('apply', err);
  }
}

function bootstrap(ctx) {
  // 回传一行构建标记：宿主日志里能证明这次页面加载的是哪一版 bundle
  try {
    fetch('/hui-memory/client-log', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ where: 'build', msg: CLIENT_BUILD + ' loaded ' + location.pathname + location.search })
    }).catch(() => {});
  } catch {
    /* 忽略 */
  }
  try { installStyle(); } catch (err) { reportClientError('installStyle', err); }

  const mountPanel = (seat) => {
    const host = div('hui-panel');
    const wb = new Workbench(ctx);
    if (typeof window !== 'undefined') window.__huiWb = wb;
    wb.mount(host);
    const dispose = () => {
      try { wb.unmount(); } catch (err) { reportClientError('unmount', err); }
    };
    if (seat && typeof seat === 'object' && 'host' in seat && seat.host) seat.host.appendChild(host);
    return { host, wb, dispose };
  };

  const slots = ctx && ctx.slots;
  trace('bootstrap', 'enter slots=' + !!slots + ' register=' + !!(slots?.register));

  // 槽位渲染/注册出错时宿主会静默「除名」（abdicate），面板就永远白着。
  // 这里把错误原样写进日志，才有得查。
  try {
    if (slots && typeof slots.onEntryError === 'function') {
      slots.onEntryError((slotName, entry, err, info) => {
        const key = (entry && entry.options && (entry.options.key || entry.options.id)) || '?';
        trace(
          'entry-error',
          String(slotName) + ':' + String(key) + ' :: ' + String((err && (err.stack || err.message)) || err) +
            (info?.abdicated ? ' [已除名]' : '')
        );
      });
      trace('entry-hook', 'ok');
    }
  } catch (err) {
    reportClientError('onEntryError', err);
  }
  if (!slots || typeof slots.register !== 'function') {
    // 兜底：没有槽位时（预览页 / 老版本宿主）挂成浮层
    try {
      const host = div('hui-standalone');
      document.body.appendChild(host);
      const wb = new Workbench(ctx);
      if (typeof window !== 'undefined') window.__huiWb = wb;
      wb.mount(host);
      window.__huiOpen = () => host.classList.toggle('open');
    /* 悬浮入口已停用：侧栏入口就够了 */
    } catch (err) {
      reportClientError('standalone', err);
    }
    return;
  }

  // 主面板：与 dsh-mnemon 相同的 main 槽位；panel 由 layout 选中后才渲染
  // 注意：槽位组件必须是 React 元素，直接返回 DOM 节点会让 React 渲染期抛错，
  // 所以这里用一层 React 壳把 DOM 工作台塞进 ref 里。
  const reactReady = !!(React && typeof React.createElement === 'function' && typeof React.useRef === 'function');

  const PanelHost = reactReady
    ? () => {
        const ref = React.useRef(null);
        React.useEffect(() => {
          const el = ref.current;
          if (!el) return () => {};
          let wb = null;
          // 宿主给的容积常常没有高度，面板会塌成 0 高（看起来就是白屏）。
          // 这里量一次并按需补一个明确的像素高度。
          const fit = () => {
            try {
              const rect = el.getBoundingClientRect();
              if (rect.height < 120) {
                const px = Math.max(460, (window.innerHeight || 820) - 200);
                el.style.height = px + 'px';
                el.style.minHeight = px + 'px';
              }
              const host = el.querySelector('.hui-panel');
              const shell = el.querySelector('.hui-root');
              trace(
                'panel-fit',
                'host=' +
                  Math.round(rect.height) +
                  ' panel=' +
                  Math.round(host ? host.getBoundingClientRect().height : -1) +
                  ' root=' +
                  Math.round(shell ? shell.getBoundingClientRect().height : -1) +
                  ' nodes=' +
                  (el.querySelectorAll('.hui-shell *').length || 0)
              );
            } catch (err) {
              reportClientError('panel fit', err);
            }
          };
          try {
            const host = div('hui-panel');
            el.appendChild(host);
            wb = new Workbench(ctx);
            if (typeof window !== 'undefined') window.__huiWb = wb;
            wb.mount(host);
          } catch (err) {
            // 关键：面板初始化失败也不能把异常抛进 React，否则整页白屏。
            reportClientError('panel init', err);
            try { showPanelError(el, err); } catch (err2) { reportClientError('panel error box', err2); }
          }
          fit();
          const t1 = setTimeout(fit, 150);
          const t2 = setTimeout(fit, 900);
          return () => {
            clearTimeout(t1);
            clearTimeout(t2);
            try { wb?.unmount?.(); } catch (err) { reportClientError('panel unmount', err); }
          };
        }, []);
        return React.createElement('div', {
          className: 'hui-panel-host',
          style: { display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, overflow: 'auto' }
        });
      }
    : null;

  // 错误边界：面板内部渲染出错时截住，绝不冒泡到宿主整棵树
  const PanelBoundary =
    reactReady && typeof React.Component === 'function'
      ? class HuiPanelBoundary extends React.Component {
          constructor(props) {
            super(props);
            this.state = { err: null };
          }
          static getDerivedStateFromError(err) {
            return { err };
          }
          componentDidCatch(err) { reportClientError('panel boundary', err); }
          render() {
            if (this.state.err) {
              const msg = String(this.state.err && (this.state.err.stack || this.state.err.message) || this.state.err);
              return React.createElement(
                'div',
                { className: 'hui-panel-host' },
                React.createElement('div', { className: 'hui-error-box' },
                  React.createElement('div', { className: 'hui-error-title' }, '洄 · 面板渲染失败'),
                  React.createElement('pre', { className: 'hui-error-body' }, msg)
                )
              );
            }
            return this.props.children;
          }
        }
      : null;

  const registerMain = () => {
    const stop = slots.register(
      {
        name: 'main',
        key: APP_KEY
      },
      (props) => {
        if (PanelHost) {
          const inner = React.createElement(PanelHost, {});
          return PanelBoundary ? React.createElement(PanelBoundary, null, inner) : inner;
        }
        const { seat } = props || {};
        const ref = mountPanel(seat);
        return ref.host;
      }
    );
    trace('register-main', 'ok key=' + APP_KEY);
    return stop;
  };

  // 侧栏入口：记忆系统
  // 侧栏那一行的图标：只画一个圆环（不放「洄」字），
  // 同时把「点这一行 = 打开工作台」绑成确定性行为 ——
  // 不依赖 layout 选中 → main 槽位渲染这条链（宿主版本差异会让它静默失效）。
  const SideGlyph = reactReady
    ? (props) => {
        const bind = (node) => {
          try {
            if (!node) return;
            // 找到「整行」：优先 button/[role=button]，否则向上找含「记忆系统」字样的祖先。
            let row = node.closest && (node.closest('button') || node.closest('[role="button"]'));
            if (!row) {
              let up = node.parentElement;
              for (let i = 0; i < 5 && up; i += 1) {
                if (up.textContent && up.textContent.indexOf('记忆系统') >= 0) {
                  row = up;
                  break;
                }
                up = up.parentElement;
              }
            }
            if (!row || row.__huiBound) return;
            row.__huiBound = true;
            row.addEventListener(
              'click',
              (ev) => {
                try {
                  ev.preventDefault();
                  ev.stopPropagation();
                  if (typeof ev.stopImmediatePropagation === 'function') ev.stopImmediatePropagation();
                } catch (err) {
                  reportClientError('side-glyph stop', err);
                }
                trace('side-glyph', 'click -> overlay');
                openOverlay(ctx);
              },
              true
            );
            trace('side-glyph', 'row bound');
          } catch (err) {
            reportClientError('side-glyph bind', err);
          }
        };
        return React.createElement(
          'span',
          { className: 'hui-side-glyph', 'aria-hidden': 'true', ref: bind },
          React.createElement(
            'svg',
            { width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none' },
            React.createElement('circle', { cx: 8, cy: 8, r: 5.4, stroke: 'currentColor', strokeWidth: 1.5 }),
            React.createElement('circle', { cx: 8, cy: 8, r: 1.5, fill: 'currentColor' })
          )
        );
      }
    : null;

  const registerSide = () => {
    const stop = slots.register(
      {
        name: 'sidebar.panellist',
        id: APP_KEY,
        order: 12,
        label: () => '记忆系统'
      },
      (props) => {
        // 这个组件只负责「图标」，文字标签由侧栏自己用 label 渲染。
        try {
          if (SideGlyph) return React.createElement(SideGlyph, { seat: props && props.seat });
          const dot = h('span', { class: 'hui-side-glyph', 'aria-hidden': 'true' });
          dot.appendChild(textSpan('hui-side-ring'));
          return dot;
        } catch (err) {
          reportClientError('sidebar glyph', err);
          return null;
        }
      }
    );
    let count = 'n/a';
    try {
      count = slots.entriesOfSlot('sidebar.panellist').length;
    } catch {
      /* 忽略 */
    }
    trace('register-side', 'ok entries=' + count);
    return stop;
  };

  /**
   * 会话消息动作条：在「赞/踩」旁边加一个「写入资料」。
   * 槽位 `conversation.chat.assistant-actions` 只给 messageId + 注入的 sessionId，
   * 正文由宿主从 live agent 的事件流里取（我们只送 id）。
   */
  const ACTIONS_SLOT = 'conversation.chat.assistant-actions';
  const actionsApi = makeApi(() => null);
  const DocSaveAction = (props) => {
    const [state, setState] = React.useState('idle');
    const save = React.useCallback(async () => {
      setState('saving');
      try {
        const out = await actionsApi('/hui-memory/doc-from-message', {
          method: 'POST',
          body: { sessionId: props.sessionId || '', messageId: props.messageId || '' },
          space: false
        });
        setState(out?.ok ? 'done' : 'fail');
      } catch {
        setState('fail');
      }
    }, [props.sessionId, props.messageId]);
    const label =
      state === 'saving' ? '写入中…' : state === 'done' ? '已写入资料' : state === 'fail' ? '写入失败' : '写入资料';
    return React.createElement(
      'button',
      {
        type: 'button',
        className: 'hui-btn tiny hui-doc-save' + (state === 'done' ? ' is-done' : ''),
        title: '把这条回答的原文存进洄的资料库（之后可被语义检索）',
        onClick: save,
        disabled: state === 'saving'
      },
      label
    );
  };

  const registerActions = () => {
    const stop = slots.register(
      {
        name: ACTIONS_SLOT,
        id: APP_KEY + '-doc-save',
        order: 91,
        inject: (sessionId) => ({ sessionId: typeof sessionId === 'string' ? sessionId : '' })
      },
      DocSaveAction
    );
    trace('register-actions', 'ok');
    return stop;
  };

  let mainDone = false;
  let sideDone = false;
  let actionsDone = false;
  let tries = 0;

  // 主入口：main 面板 + 侧栏 sidebar.panellist + 消息动作条
  // mnemon 用 slots.inject 链等槽位声明；这里再加一层「轮询重试」，
  // 因为一旦 inject 回调不触发（不同宿主版本语义差异），就会静默什么都不发生。
  const attempt = () => {
    tries += 1;
    if (!mainDone) {
      try {
        registerMain();
        mainDone = true;
        trace('attempt', 'main registered at try ' + tries);
      } catch (err) {
        reportClientError('attempt main', err);
      }
    }
    if (mainDone && !sideDone) {
      try {
        registerSide();
        sideDone = true;
        trace('attempt', 'sidebar registered at try ' + tries);
      } catch (err) {
        reportClientError('attempt sidebar', err);
      }
    }
    if (!actionsDone) {
      try {
        registerActions();
        actionsDone = true;
        trace('attempt', 'actions registered at try ' + tries);
      } catch (err) {
        reportClientError('attempt actions', err);
      }
    }
    return mainDone && sideDone && actionsDone;
  };

  attempt();

  const timer = setInterval(() => {
    if (attempt() || tries > 40) {
      clearInterval(timer);
      trace('settle', 'main=' + mainDone + ' side=' + sideDone + ' actions=' + actionsDone + ' tries=' + tries);

    }
  }, 250);

  // 2.5 秒后回看槽位里到底有没有我们（诊断用）
  setTimeout(() => {
    let ids = null;
    try {
      ids = slots.entriesOfSlot('sidebar.panellist').map((e) => (e?.options ? e.options.id : null));
    } catch (err) {
      reportClientError('probe sidebar entries', err);
    }
    trace('probe', 'sidebar.panellist ids=' + JSON.stringify(ids));
  }, 2500);
}

module.exports = { name: 'hui-memory', inject, apply, Workbench, Scene3D };
