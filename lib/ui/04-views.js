/* ── 视图：星图 / 记忆 / 双链 / Soul / 服务 / 反思 ───────────── */

const TAB_LIST = [
  { id: 'graph', label: '星图', desc: '全部记忆连成一张图：点大小=强度，线粗细=连接强度。点一颗星看它的详情，拖动可挪位置。' },
  { id: 'memory', label: '记忆', desc: '一条记忆=一句主张+原文。紧凑表格，点一行看原文、权重和邻居。' },
  { id: 'replay', label: '回放', desc: '唯一能改权重的地方：结算、衰减、连边、合并。默认只试算，落库要你点。' },
  { id: 'spaces', label: '记忆空间', desc: '一个库里放几套互不干扰的记忆：各自有单元、连接、大脑和嵌入模型。默认空间不能删。' },
  { id: 'soul', label: '大脑', desc: '我是谁、性格、情绪基调。这段会原样出现在每次会话开头（花 token），所以有预算。' },
  { id: 'docs', label: '资料', desc: '原文都在这里：点一篇看内容，可删。' },
  { id: 'reflect', label: '反思', desc: '定期把碎点收拢：合并重复、清掉沉底点、记录还没闭合的问题。默认只看不改，可看运行日志。' },
  { id: 'provider', label: '设置', desc: '跑在本机 Ollama；换嵌入模型必须重建向量。' }
];

const LAYER_LEGEND = [
  { k: 'brain', t: '大脑 · 自我', d: 'Soul 与最固化的几条，居中' },
  { k: 'point', t: '记忆 · 每件事', d: '一颗点就是一条单元' },
  { k: 'light', t: '心光 · 此刻', d: '最近被召回/提及的点在呼吸' },
  { k: 'flow', t: '心流 · 下一步', d: '一个念头牵出的路径在走' },
  { k: 'fade', t: '遗忘 · 深水', d: '强度掉下去的点会往外沉' }
];

function statusChip(u) {
  return h('span', {
    class: `hui-chip s-${u.status}`,
    text: STATUS_TEXT[u.status] || u.status
  });
}

function byteBadge(bytes, budget) {
  const pct = Math.min(100, Math.round((bytes / budget) * 100));
  return h('span', { class: `hui-chip ${pct > 92 ? 'warn' : ''}`, text: `Soul ${bytes}/${budget} B · ${pct}%` });
}

/* ── 星图 ─────────────────────────────────────────────── */

function viewGraph(wb) {
  const box = h('div', { class: 'hui-stage' });
  const canvasBox = h('div', { class: 'hui-canvas-wrap' });
  box.appendChild(canvasBox);

  /* 记忆海统计卡：数字走 ui.stat，数据更新走 ui.countTo（主操作反馈的那处动效） */
  const sea = h('div', { class: 'hui-sea-card' });
  const stats = () => {
    const g = wb.state.graph || { nodes: [], edges: [] };
    const real = (g.nodes || []).filter((n) => !String(n.id).startsWith('hub:'));
    const lines = (g.edges || []).length;
    const times = real
      .map((n) => new Date(n.encoded_at || n.last_seen_at || 0).getTime())
      .filter((t) => Number.isFinite(t) && t > 1e11);
    const span = times.length ? Math.max(1, Math.round((Date.now() - Math.min(...times)) / 86400000)) : 0;
    const focusN = (g.attention || []).length;
    return { points: real.length, lines, span, focusN };
  };
  const graphSpanFmt = (v) => {
    const d = Math.round(Number(v) || 0);
    return d > 0 ? d + ' 天' : '今天';
  };
  const seaRow = h('div', { class: 'sea-nums' });
  const stPoints = ui.stat('点', 0, { title: '这个空间里的记忆单元数（不含区心）' });
  const stLines = ui.stat('线', 0, { title: '记忆之间的连接条数' });
  const stSpan = ui.stat('跨度', graphSpanFmt(0), { title: '最早一条记忆距今的天数' });
  seaRow.appendChild(stPoints);
  seaRow.appendChild(stLines);
  seaRow.appendChild(stSpan);
  sea.appendChild(h('div', { class: 'sea-title', text: '记忆海' }));
  sea.appendChild(h('div', { class: 'sea-sub', text: '每一条记忆，都是一个点' }));
  sea.appendChild(seaRow);
  const paintSea = () => {
    const s = stats();
    const last = wb.__seaStats;
    if (last) {
      /* 重渲染时以上一次的值当起点，数字滚到新值，而不是每次从 0 重来 */
      stPoints.__num.textContent = String(last.points);
      stLines.__num.textContent = String(last.lines);
      stSpan.__num.textContent = graphSpanFmt(last.span);
    }
    ui.countTo(stPoints, s.points);
    ui.countTo(stLines, s.lines);
    ui.countTo(stSpan, s.span, { format: graphSpanFmt });
    wb.__seaStats = { points: s.points, lines: s.lines, span: s.span };
  };
  paintSea();
  box.appendChild(sea);

  /* 工具条：四个动作语义不变，全部沿用 sea-tool，一屏不设 primary（玫瑰位留给当前选中的那颗星） */
  const tools = h('div', { class: 'hui-sea-tools' });
  box.appendChild(tools);
  const hintLine = h('div', { class: 'sea-hint', text: '滚轮拉近拉远 · 左键拖动旋转 · 右键拖动平移 · 点一颗星看原文' });
  box.appendChild(hintLine);

  /* 五层图例：展开/收起走 ui.link（文字链，不再伪装成 chip） */
  const legend = h('div', { class: 'hui-legend' });
  legend.appendChild(h('span', { class: 'lg-title', text: '五层' }));
  const lgItems = h('span', { class: 'lg-items-inline' });
  const paintLegend = (all) => {
    clear(lgItems);
    const items = all ? LAYER_LEGEND : LAYER_LEGEND.slice(0, 3);
    for (const item of items) lgItems.appendChild(h('span', { class: 'lg-item', title: item.d, text: item.t }));
    if (LAYER_LEGEND.length > 3) {
      lgItems.appendChild(
        ui.link(all ? '收起' : `+${LAYER_LEGEND.length - 3}`, (ev) => {
          ev.stopPropagation();
          paintLegend(!all);
        }, { title: all ? '只看前三层' : '展开全部五层' })
      );
    }
  };
  paintLegend(false);
  legend.appendChild(lgItems);
  box.appendChild(legend);

  // 搜索：输入主张片段 → 候选 → 回车/点击 → 镜头飞过去并选中
  const search = h('div', { class: 'hui-gsearch' });
  const input = ui.input({
    cls: 'hui-gsearch-input',
    placeholder: '搜一句记忆，回车定位…',
    value: wb.state.graphQuery || '',
    aria: '在星图里搜记忆',
    title: '输入主张片段，回车定位到那颗星'
  });
  const list = h('div', { class: 'hui-gsearch-list' });
  const hits = () => {
    const q = String(wb.state.graphQuery || '').trim().toLowerCase();
    const nodes = (wb.state.graph && wb.state.graph.nodes) || [];
    if (!q) return [];
    return nodes.filter((n) => String(n.claim || '').toLowerCase().indexOf(q) >= 0).slice(0, 8);
  };
  const go = (node) => {
    if (!node) return;
    list.innerHTML = '';
    wb.state.graphQuery = node.claim;
    input.value = node.claim;
    try {
      const ok = wb.scene?.focus?.(node.id);
      if (!ok) wb.toast('这个点在星图里没找到位置');
    } catch (err) {
      reportClientError('graph focus', err);
    }
    wb.select(node.id, 'detail');
  };
  const paint = () => {
    list.innerHTML = '';
    const rows = hits();
    if (!rows.length) return;
    rows.forEach((n, i) => {
      list.appendChild(
        h('div', {
          class: `hui-gsearch-item ${i === 0 ? 'active' : ''}`,
          text: snippet(n.claim, 34),
          title: n.claim,
          onclick: (e) => {
            e.stopPropagation();
            go(n);
          }
        })
      );
    });
  };
  input.oninput = (e) => {
    wb.state.graphQuery = e.target.value;
    paint();
  };
  input.onkeydown = (e) => {
    if (e.key === 'Escape') {
      wb.state.graphQuery = '';
      input.value = '';
      list.innerHTML = '';
      return;
    }
    if (e.key !== 'Enter') return;
    const rows = hits();
    if (rows.length) go(rows[0]);
  };
  input.onfocus = () => paint();
  search.appendChild(input);
  search.appendChild(list);
  box.appendChild(search);

  if (!wb.state.graph || !wb.state.graph.nodes.length) {
    box.appendChild(
      h('div', {
        class: 'hui-empty-center',
        text: '这个空间还没有记忆点。可以先「接纳」mnemon 的条目，或让 agent 用 hui_remember 写一条。'
      })
    );
    ui.reveal(box, [sea, search, hintLine], { max: 3 });
    return box;
  }

  try {
    wb.scene = new Scene3D(canvasBox, {
      onPick: (u) => {
        if (u && u.virtual) wb.showRegion(u);
        else wb.pickUnit(u.id);
      },
      onHover: () => {},
      onNodeMoved: (id, p) => wb.saveNodePos(id, p)
    });
    if (wb.view) wb.scene.setView(wb.view);
    // 上一个会话拖过的位置要接上（区心不参与，永远按算法摆）
    const saved = wb.loadNodePos ? wb.loadNodePos() : {};
    for (const [id, p] of Object.entries(saved || {})) {
      if (p && Number.isFinite(p.x)) wb.scene.manualPos.set(id, p);
    }
  } catch (err) {
    reportClientError('graph scene', err);
    canvasBox.appendChild(h('div', { class: 'hui-empty', text: '星图初始化失败：' + (err && err.message) }));
    return box;
  }
  const bindTools = () => {
    clear(tools);
    tools.appendChild(ui.button('高亮焦点', {
      cls: 'sea-tool',
      title: '只把最近/被关注的几个点亮起来，其余压暗',
      onclick: () => {
        const on = wb.scene && wb.scene.toggleHighlight && wb.scene.toggleHighlight();
        wb.toast(on ? '已高亮焦点' : '已复原');
      }
    }));
    tools.appendChild(ui.button('标签', {
      cls: 'sea-tool',
      title: '显示/隐藏星点上的文字',
      onclick: () => {
        const next = wb.scene ? wb.scene.labelsOn === false : true;
        wb.state.labelsOn = next;
        if (wb.scene) wb.scene.setLabelsVisible(next);
        writeStore('hui-memory:labels', next ? '1' : '0');
        wb.toast(next ? '已显示标签' : '已隐藏标签');
      }
    }));
    tools.appendChild(ui.button('最近 ' + (wb.state.graphLimit || 300), {
      cls: 'sea-tool',
      title: '只显示最近的一批记忆点',
      onclick: async () => {
        const opts = [100, 300, 600];
        const cur = wb.state.graphLimit || 300;
        wb.state.graphLimit = opts[(opts.indexOf(cur) + 1) % opts.length];
        await wb.reload();
      }
    }));
    tools.appendChild(ui.button('复位', {
      cls: 'sea-tool',
      title: '视角回到默认角度与距离',
      onclick: () => {
        wb.scene && wb.scene.resetView();
      }
    }));
  };
  bindTools();

  wb.scene.labelsOn = wb.state.labelsOn !== false;
  wb.scene.setData({
    nodes: wb.state.graph.nodes,
    edges: wb.state.graph.edges,
    attention: wb.state.graph.attention || [],
    flow: wb.state.graph.flow || [],
    regions: wb.state.regions || null
  });
  wb.resizeObserver?.disconnect?.();
  wb.resizeObserver = new ResizeObserver(() => wb.scene?.resize());
  wb.resizeObserver.observe(canvasBox);
  // 刚挂载时容器可能还是 0 高（面板/overlay 刚入 DOM），补两次量尺再定尺寸
  setTimeout(() => {
    try {
      wb.scene?.resize?.();
    } catch (err) {
      reportClientError('scene resize (t1)', err);
    }
  }, 140);
  setTimeout(() => {
    try {
      wb.scene?.resize?.();
    } catch (err) {
      reportClientError('scene resize (t2)', err);
    }
  }, 720);
  ui.reveal(box, [sea, search, tools, legend, hintLine], { max: 5 });
  return box;
}

/* ── 记忆卡（oil-ui 迁移：控件走 ui.* 工厂，不再手写 class 串）── */

function viewMemory(wb) {
  const box = h('div', { class: 'hui-scroll' });

  /* 页头 + 搜索 + 筛选：互斥的筛选用一块会滑的指示底板，不做「旧的熄灭新的点亮」 */
  const head = h('div', { class: 'hui-listhead' });
  head.appendChild(ui.input({
    placeholder: '搜主张 / 原文…',
    value: wb.state.query || '',
    aria: '搜索记忆',
    oninput: (e) => {
      wb.state.query = e.target.value;
      clearTimeout(wb._qTimer);
      wb._qTimer = setTimeout(() => wb.reload(), 220);
    }
  }));

  // 前四个是「该看一眼」的视图（走 /hui-memory/map），后三个按状态筛。互斥，不叠两行。
  const FILTERS = [
    { id: 'all', label: '全部', kind: 'view', title: '不筛；按强度×情绪排序' },
    { id: 'fixed', label: '固化', kind: 'status', title: '强度够且情绪 ≥1，回放里焊住的那批（不再衰减）' },
    { id: 'live', label: '活跃', kind: 'status', title: '正常参与召回的普通记忆' },
    { id: 'conflicts', label: '冲突', kind: 'view', title: '和别的记忆数值或路径对不上，标了 conflict 的' },
    { id: 'orphans', label: '孤立', kind: 'view', title: '一条连接都没有，扩散也带不起来' },
    { id: 'sinking', label: '触底', kind: 'view', title: '按当前衰减速度，还能撑几天（少的排前面）' },
    { id: 'deep', label: '沉底', kind: 'status', title: '强度掉到低位、已经很难被召回的' }
  ];
  const curView = wb.state.memView || 'all';
  const curStatus = wb.state.statusFilter || 'all';
  const activeFilter = curView !== 'all' ? curView : curStatus;
  const seg = ui.seg(FILTERS.map((f) => ({ id: f.id, label: f.label, title: f.title || '不筛' })), {
    value: activeFilter,
    aria: '筛选记忆',
    onchange: (id) => {
      const f = FILTERS.find((x) => x.id === id);
      if (f && f.kind === 'view') {
        wb.state.memView = id;
        wb.state.statusFilter = 'all';
      } else {
        wb.state.memView = 'all';
        wb.state.statusFilter = id;
      }
      Promise.resolve(wb.reload()).then(() => wb.render());
    }
  });
  head.appendChild(seg);
  box.appendChild(head);

  const mv = wb.state.memView || 'all';
  const mapList = mv !== 'all' ? (wb.state.mapData && wb.state.mapData[mv]) || [] : null;

  /* 冲突视图（B10 · O28）：人格分歧 + 记忆冲突合并成一块，两段小标题 */
  if (mv === 'conflicts') {
    const cv = wb.state.conflictView || null;
    const personaItems = cv && cv.persona && Array.isArray(cv.persona.items) ? cv.persona.items : [];
    const memoryItems =
      cv && cv.memory && Array.isArray(cv.memory.items)
        ? cv.memory.items
        : (mapList || []).map((c) => c.pair).filter(Boolean);
    const wrap = h('div', { class: 'conflict-list' });
    wrap.appendChild(ui.section('人格分歧', { hint: personaItems.length ? personaItems.length + ' 条' : '没有分歧' }));
    if (!personaItems.length) {
      wrap.appendChild(ui.empty('人格层没有分歧', { hint: '自述新旧两版没打架，固化事实也跟自述对得上。' }));
    }
    for (const it of personaItems) {
      const card = h('div', { class: 'conflict-card' });
      const hd = h('div', { class: 'conflict-head' });
      hd.appendChild(ui.chip(it.axisName ? '轴 ' + it.axis + ' · ' + it.axisName : '人格'));
      hd.appendChild(ui.chip(it.kind === 'persona_fact' ? '自述 ↔ 固化事实' : '新旧两版'));
      if (it.hard) hd.appendChild(ui.chip('硬轴', { tone: 'conflict' }));
      for (const t of (it.types || [])) hd.appendChild(ui.chip(t));
      card.appendChild(hd);
      const side = (text, label) =>
        h('div', { class: 'conflict-side static' }, [
          h('div', { class: 'conflict-claim', text: text, title: text }),
          h('div', { class: 'conflict-sub', text: label })
        ]);
      card.appendChild(side(it.a, it.a_label));
      card.appendChild(h('div', { class: 'conflict-vs', text: 'VS' }));
      card.appendChild(side(it.b, it.b_label));
      wrap.appendChild(card);
    }
    wrap.appendChild(ui.section('记忆冲突', { hint: memoryItems.length ? memoryItems.length + ' 条待裁决' : '没有待裁决' }));
    if (!memoryItems.length) {
      wrap.appendChild(ui.empty('没有未决的冲突', { hint: '数值 / 路径对不上的记忆对会自动标到这里。' }));
    }
    for (const p of memoryItems) {
      const card = h('div', { class: 'conflict-card' });
      const hd = h('div', { class: 'conflict-head' });
      hd.appendChild(ui.chip('相似 ' + (Number(p.similarity) * 100).toFixed(0) + '%'));
      hd.appendChild(ui.chip('待裁决', { tone: 'conflict' }));
      card.appendChild(hd);
      const side = (id, claim, status) =>
        ui.row({
          cls: 'conflict-side',
          onclick: () => wb.select(id, 'memory'),
          children: [
            h('div', { class: 'conflict-claim', text: claim, title: claim }),
            h('div', { class: 'conflict-sub', text: (STATUS_TEXT[status] || status) + ' · ' + id })
          ]
        });
      card.appendChild(side(p.a, p.a_claim, p.a_status));
      card.appendChild(h('div', { class: 'conflict-vs', text: 'VS' }));
      card.appendChild(side(p.b, p.b_claim, p.b_status));
      card.appendChild(
        ui.button('标记已裁决', {
          variant: 'primary',
          cls: 'conflict-act',
          onclick: async () => {
            try {
              await wb.api('/hui-memory/conflict-resolve', { method: 'POST', body: { a: p.a, b: p.b } });
              wb.toast('已裁决：这对冲突不再提示');
              if (wb.reloadConflicts) await wb.reloadConflicts();
              wb.reloadMap('conflicts').then(() => wb.render());
            } catch (err) {
              wb.toast('裁决失败：' + (err && err.message ? err.message : err));
            }
          }
        })
      );
      wrap.appendChild(card);
    }
    box.appendChild(wrap);
    uiReveal(box, [head, ...wrap.children], { max: 7 });
    return box;
  }

  const units = mapList || wb.state.units || [];
  const table = h('div', { class: 'mem-table' });
  const hr = h('div', { class: 'mem-row mem-head' });
  for (const [t, cls] of [['主张', 'c-claim'], ['状态', 'c-st'], ['强度', 'c-s'], ['情绪', 'c-emo'], ['最后出现', 'c-time']]) {
    hr.appendChild(h('div', { class: 'mem-cell ' + cls, text: t }));
  }
  table.appendChild(hr);

  if (!units.length) {
    table.appendChild(!wb.state.status ? ui.skeleton(6) : ui.empty('没有匹配的记忆', { hint: '换个筛选或清空搜索看看。' }));
  }
  for (const u of units) {
    const row = h('div', {
      class: 'mem-row' + (wb.state.sel === u.id ? ' sel' : ''),
      role: 'button',
      tabindex: '0',
      title: u.claim,
      onclick: () => wb.select(u.id, 'detail')
    });
    row.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); wb.select(u.id, 'detail'); }
    });
    const claim = h('div', { class: 'mem-cell c-claim' });
    claim.appendChild(h('span', { class: 'mem-claim', text: u.claim }));
    if (u.anchored) claim.appendChild(ui.chip('锚定', { tone: 'pin' }));
    row.appendChild(claim);
    row.appendChild(h('div', { class: 'mem-cell c-st' }, statusChip(u)));
    const sCell = h('div', { class: 'mem-cell c-s' });
    sCell.appendChild(ui.meter(u.strength, { label: '强度 ' + Number(u.strength || 0).toFixed(2) }));
    sCell.appendChild(ui.num(Number(u.strength || 0).toFixed(2), { cls: 'mem-num' }));
    row.appendChild(sCell);
    row.appendChild(
      h('div', {
        class: 'mem-cell c-emo',
        title: '情绪权重：+2 衰减打五折，−1 放大到 1.25 倍',
        text: (u.emotion > 0 ? '+' : '') + u.emotion
      })
    );
    const timeText =
      mv === 'sinking' && u.daysToSink != null
        ? relTime(u.last_seen_at || u.encoded_at) + ' · ' + u.daysToSink + ' 天后沉'
        : mv === 'orphans'
          ? '孤立'
          : relTime(u.last_seen_at || u.encoded_at);
    row.appendChild(h('div', { class: 'mem-cell c-time', text: timeText }));
    table.appendChild(row);
  }
  box.appendChild(table);
  uiReveal(box, [head, table], { max: 3 });
  return box;
}

function relTime(iso) {
  if (!iso) return '—';
  let t = typeof iso === 'number' ? (iso < 1e12 ? iso * 1000 : iso) : new Date(iso).getTime();
  if (!Number.isFinite(t) || t < 1e11) return '—';
  if (!Number.isFinite(t)) return '—';
  const d = (Date.now() - t) / 1000;
  if (d < 60) return '刚刚';
  if (d < 3600) return Math.round(d / 60) + ' 分钟前';
  if (d < 86400) return Math.round(d / 3600) + ' 小时前';
  if (d < 86400 * 30) return Math.round(d / 86400) + ' 天前';
  return new Date(t).toISOString().slice(0, 10);
}

function cardFor(wb, u) {
  const el = h('div', {
    class: `hui-note s-${u.status}`,
    onclick: () => wb.select(u.id, 'detail')
  });
  const top = h('div', { class: 'note-top' });
  top.appendChild(h('div', { class: 'note-claim', text: u.claim }));
  if (u.anchored) top.appendChild(ui.chip('锚定', { cls: 'pin', title: '锚定的记忆不参与沉底统计' }));
  el.appendChild(top);
  el.appendChild(h('div', { class: 'note-body', text: snippet(u.snippet || u.body || '', 96), title: u.claim }));
  const foot = h('div', { class: 'note-foot' });
  foot.appendChild(ui.chip(STATUS_TEXT[u.status] || u.status, { tone: u.status }));
  foot.appendChild(
    ui.chip(`情绪 ${u.emotion > 0 ? '+' : ''}${u.emotion}`, {
      title: '情绪权重：+2 衰减打五折，−1 放大到 1.25 倍'
    })
  );
  foot.appendChild(ui.meter(u.strength, { cls: 'hui-bar', label: '强度 ' + Number(u.strength || 0).toFixed(2) }));
  foot.appendChild(ui.num(u.strength, { cls: 'note-s', text: Number(u.strength).toFixed(2), title: '强度 0–1' }));
  el.appendChild(foot);
  return el;
}

/* ── 双链（3D 定位 + 右侧链接）────────────────────────── */

function viewLinks(wb) {
  const u = wb.state.detail;
  if (!u) {
    return ui.empty('还没有选中记忆', {
      hint: '在「记忆」里点一条，或直接在星图上点一颗点，这里会展开它的双向链接。'
    });
  }
  const wrap = h('div', { class: 'hui-links2' });
  const left = h('div', { class: 'hui-note-lg' });
  const head = h('div', { class: 'note-top' });
  head.appendChild(h('div', { class: 'note-claim', text: u.claim }));
  head.appendChild(ui.chip(STATUS_TEXT[u.status] || u.status, { tone: u.status }));
  left.appendChild(head);
  left.appendChild(h('div', { class: 'note-meta', text: `强度 ${Number(u.strength).toFixed(2)} · 情绪 ${u.emotion} · 成熟度 ${Number(u.maturity || 0).toFixed(2)} · 编码 ${fmtTime(u.encoded_at)}` }));
  left.appendChild(h('div', { class: 'note-body-lg', text: u.body || u.snippet || '' }));
  wrap.appendChild(left);

  const right = h('div', { class: 'hui-linkcols' });
  const group = (title, list, hint) => {
    const g = h('div', { class: 'linkgroup' });
    g.appendChild(h('div', { class: 'linkgroup-h', text: `${title} · ${list.length}` }));
    if (!list.length) g.appendChild(h('div', { class: 'linkgroup-empty', text: hint || '暂无' }));
    for (const l of list) {
      g.appendChild(
        ui.row({
          cls: 'linkrow',
          title: l.claim,
          onclick: () => wb.select(l.id, 'links'),
          children: [
            h('span', { class: 'lr-claim', text: l.claim }),
            ui.num(l.w, { cls: 'lr-w', text: Number(l.w || 0).toFixed(2) })
          ]
        })
      );
    }
    return g;
  };
  right.appendChild(group('出链 · 它连向谁', u.outgoing || []));
  right.appendChild(group('反链 · 谁连到它', u.incoming || []));
  right.appendChild(group('语义邻居 · 向量最近', (u.semantic || []).map((s) => ({ id: s.id, claim: `${s.claim}（cos ${Number(s.cos).toFixed(2)}）`, w: s.cos }))));
  wrap.appendChild(right);
  ui.reveal(wrap, [left, right], { max: 2 });
  return wrap;
}

/* ── Soul（只读给 AI，写只给人）────────────────────────── */

function secTitle(text, hint) {
  return ui.section(text, { hint });
}

function viewSoul(wb) {
  const box = h('div', { class: 'hui-scroll' });
  const soul = wb.state.soul || { text: '', bytes: 0, budget: 3072, parts: [], cards: 0 };

  /* ── 自述：这一屏唯一的主动作是「保存大脑」 ── */
  box.appendChild(ui.section('自述', { hint: '每次会话开头原样注入；agent 也能改，但要过三道自检' }));

  const ta = ui.textarea({
    rows: 6,
    aria: '大脑正文',
    title: '大脑正文：原样注入每次会话开头，占预算',
    placeholder: '我是谁 · 性格 · 情绪基调…'
  });
  ta.spellcheck = false;
  ta.value = String(soul.soulText ?? soul.text ?? '').replace(/\s+$/, '');

  const autosizeSoul = () => {
    const lines = Math.min(16, Math.max(6, ta.value.split('\n').length + 1));
    ta.style.height = Math.round(lines * 22 + 26) + 'px';
  };
  const counter = ui.num(`${new TextEncoder().encode(ta.value).length} B`, {
    cls: 'card-count',
    title: '当前正文的 UTF-8 字节数'
  });
  ta.addEventListener('input', () => {
    autosizeSoul();
    counter.textContent = `${new TextEncoder().encode(ta.value).length} B`;
  });
  setTimeout(autosizeSoul, 0);

  const save = ui.button('保存大脑', {
    variant: 'primary',
    title: 'POST /hui-memory/soul',
    onclick: async () => {
      save.disabled = true;
      const r = await wb.api('/hui-memory/soul', { method: 'POST', body: { text: ta.value } });
      save.disabled = false;
      if (!r.ok && r.code === 'over_budget') {
        const lines = (r.suggest || []).map((x) => '第 ' + x.i + ' 行 · ' + x.n + ' B · ' + x.t).join('；');
        wb.toast(r.error + (lines ? ' ｜ 最长的几行：' + lines : ''));
      } else {
        wb.toast(r.ok ? `已保存 · ${r.bytes}/${r.budget} B` : r.error || '保存失败');
      }
      wb.reload();
    }
  });

  const cardsCount = soul.cardsCount ?? (Array.isArray(soul.cards) ? soul.cards.length : 0);
  const themeHint = h(
    'span',
    { class: 'card-hint' },
    '主题卡 ',
    ui.num(cardsCount, { title: '主题卡张数' }),
    ' 张 · 合计预算 ',
    ui.num(soul.budget, { title: '大脑预算（字节）' }),
    ' B'
  );

  const parts =
    soul.parts && soul.parts.length
      ? h(
          'div',
          { class: 'card-parts' },
          soul.parts.map((p) =>
            ui.chip(`${String(p.name || p.id || '段').replace(/soul|Soul/g, '自述')} ${p.bytes} B`, {
              title: '这一段占用 ' + p.bytes + ' B'
            })
          )
        )
      : null;

  const soulCard = ui.card({
    title: '我是谁 · 性格 · 情绪基调',
    right: byteBadge(soul.bytes, soul.budget),
    hint: '手改随你；agent 改要走自检——不超预算、不和现在逐字相同、旧自述不能丢太多。',
    children: [
      ui.meter(Math.min(100, Math.round((soul.bytes / soul.budget) * 100)) / 100, {
        cls: 'hui-bar big',
        label: `大脑已用 ${soul.bytes}/${soul.budget} B`
      }),
      ta,
      parts,
      h('div', { class: 'card-foot' }, counter, themeHint, save)
    ]
  });
  box.appendChild(soulCard);

  /* ── 预算 / 审核：两栏 ── */
  const st = (wb.state.status && wb.state.status.settings) || wb.state.settings || {};
  const twoCol = h('div', { class: 'grid-2' });
  const budgetWrap = h('div', { class: 'col' });
  const reviewWrap = h('div', { class: 'col' });
  twoCol.appendChild(budgetWrap);
  twoCol.appendChild(reviewWrap);
  box.appendChild(twoCol);

  /* ── 预算：三档 + 自定义，改完立刻告诉你「会变成什么样」 ── */
  budgetWrap.appendChild(ui.section('预算', { hint: '常驻提示的成本：1 汉字 ≈ 1.5 B ≈ 1 token' }));

  const GEARS = [3072, 4096, 8192];
  const current = Number(soul.budget || st.soulBudget || 3072);
  const numInput = ui.input({
    type: 'number',
    value: String(current),
    aria: '自定义大脑预算字节',
    title: '直接填字节数（512 – 32768）'
  });
  numInput.style.maxWidth = '110px';

  const estBytes = ui.num(current, { title: '预算字节' });
  const estChars = ui.num(Math.round(current / 1.5), { title: '约合汉字数' });
  const estTokens = ui.num(Math.round(current * 0.95), { title: '大约多少 token' });
  const estimate = h('span', { class: 'card-hint' }, estBytes, ' B ≈ ', estChars, ' 汉字常驻 · ', estTokens, ' token 上下');

  const clampGear = () => Math.max(512, Math.min(32768, Math.round(Number(numInput.value) || current)));

  const budgetSeg = ui.seg(
    GEARS.map((g) => ({
      id: String(g),
      label: g >= 4096 ? `${g} B` : `${g} B（默认）`,
      title: `把预算设为 ${g} B`
    })),
    {
      aria: '预算档位',
      onchange: (id) => {
        numInput.value = String(id);
        repaintEstimate();
      }
    }
  );

  const repaintEstimate = () => {
    const n = clampGear();
    estBytes.textContent = String(n);
    estChars.textContent = String(Math.round(n / 1.5));
    estTokens.textContent = String(Math.round(n * 0.95));
    soulSegPick(budgetSeg, GEARS.indexOf(n));
  };
  numInput.addEventListener('input', repaintEstimate);
  repaintEstimate();

  const applyBudget = ui.button('应用预算', {
    title: 'POST /hui-memory/settings',
    onclick: async () => {
      const n = clampGear();
      applyBudget.disabled = true;
      const r = await wb.api('/hui-memory/settings', { method: 'POST', body: { soulBudgetBytes: n } });
      applyBudget.disabled = false;
      wb.toast(r.ok ? `预算已改为 ${n} B（≈ ${Math.round(n / 1.5)} 汉字）` : r.error || '失败');
      wb.reload();
    }
  });

  budgetWrap.appendChild(
    ui.card({
      title: '大脑能占多少字节',
      hint: '3072 B ≈ 2000 字常驻；调到 8192 B 注入会明显变长。超出的按行截断。',
      foot: soulFoot(budgetSeg, numInput, estimate, applyBudget)
    })
  );

  /* ── 审核：谁点头才算改大脑 ── */
  reviewWrap.appendChild(ui.section('审核', { hint: '我改大脑之前，要不要你先看一眼' }));

  const mode = String(st.brainReview || 'first');
  const MODES = [
    ['first', '首次审核（默认）', '第一次（或从没点过「以后不审」）挡一下，点过之后就走直通'],
    ['always', '每次都审', '我每改一版都等你点头'],
    ['never', '不审', '我自己判断，直接落库']
  ];
  const modeSeg = ui.seg(
    MODES.map(([id, label, hint]) => ({ id, label, title: hint })),
    {
      value: mode,
      aria: '审核策略',
      onchange: async (id) => {
        const picked = MODES.find((m) => m[0] === id);
        const r = await wb.api('/hui-memory/settings', { method: 'POST', body: { brainReview: id } });
        if (r.ok) {
          wb.toast(`审核模式：${picked ? picked[1] : id}`);
          wb.reload();
        } else wb.toast(r.error || '失败');
      }
    }
  );

  const pending = (wb.state.status && wb.state.status.brainPending) || wb.state.brainPending || null;

  const reviewCard = ui.card({
    title: '改之前，要不要你先看一眼',
    children: [
      modeSeg,
      h('div', {
        class: 'card-hint',
        text:
          mode === 'never'
            ? '现在是直通模式：我过完三道自检就写。'
            : mode === 'always'
              ? '现在每次都要你点头，不点不写。'
              : st.brainReviewAcked
                ? '首次审核你已经点过「以后不审」，现在是直通。'
                : '第一次改大脑会停在这里等你点。'
      })
    ]
  });

  if (pending) {
    const approveRemember = ui.button('写入，并且以后不审', {
      title: 'POST /hui-memory/brain-approve（remember: true）',
      onclick: async () => {
        approveRemember.disabled = true;
        const r = await wb.api('/hui-memory/brain-approve', { method: 'POST', body: { remember: true } });
        approveRemember.disabled = false;
        wb.toast(r.ok ? '已写入，审核模式 → 不审' : r.error || '失败');
        wb.reload();
      }
    });
    const approveOnce = ui.button('只写这次', {
      variant: 'ghost',
      title: 'POST /hui-memory/brain-approve（remember: false）',
      onclick: async () => {
        approveOnce.disabled = true;
        const r = await wb.api('/hui-memory/brain-approve', { method: 'POST', body: { remember: false } });
        approveOnce.disabled = false;
        wb.toast(r.ok ? '已写入这次，下次还会问你' : r.error || '失败');
        wb.reload();
      }
    });
    const rejectPending = ui.button('丢弃', {
      variant: 'danger',
      title: 'POST /hui-memory/brain-reject',
      onclick: async () => {
        rejectPending.disabled = true;
        const r = await wb.api('/hui-memory/brain-reject', { method: 'POST', body: { why: '界面否决' } });
        rejectPending.disabled = false;
        wb.toast(r.ok ? '已丢弃' : r.error || '失败');
        wb.reload();
      }
    });

    reviewCard.appendChild(
      ui.card({
        cls: 'inner',
        title: `等你点头 · ${pending.bytes}/${pending.budget} B`,
        children: [ui.pre(String(pending.preview || '').slice(0, 1200))],
        foot: soulFoot(approveRemember, approveOnce, rejectPending)
      })
    );
  }

  reviewWrap.appendChild(reviewCard);

  /* ── 历史：谁在什么时候改过大脑 ── */
  box.appendChild(ui.section('历史', { hint: '最近改过大脑的人（你 / agent）' }));

  const hisList = h('div', { class: 'his-list' });
  const hisBtn = ui.button('看最近 12 条', {
    variant: 'ghost',
    title: 'GET /hui-memory/receipts?limit=200',
    onclick: async () => {
      hisBtn.disabled = true;
      clear(hisList);
      const r = await wb.api('/hui-memory/receipts?limit=200');
      const rows = (r.receipts || []).filter((x) => /brain|soul/i.test(x.op || '')).slice(0, 12);
      if (!rows.length) {
        hisList.appendChild(
          ui.empty('还没有改过。', {
            hint: '保存一次大脑，或让 agent 改一版后点「写入」，这里会按时间列出每次改动的操作和理由。'
          })
        );
      }
      for (const x of rows) {
        const row = h('div', { class: 'his-row' });
        row.appendChild(h('span', { class: 'his-t', text: String(x.at || '').replace('T', ' ').slice(5, 16) }));
        row.appendChild(h('span', { class: 'his-op', text: x.op || '' }));
        row.appendChild(h('span', { class: 'his-why', text: x.reason || '' }));
        hisList.appendChild(row);
      }
      hisBtn.disabled = false;
      hisBtn.textContent = '刷新历史';
    }
  });

  const hisCard = ui.card({ children: [hisBtn, hisList] });
  box.appendChild(hisCard);

  /* ── V-UI-1..6 人格四区块：轴表面板 / 一致性视图 / 版本列表 / 待复核清单 ── */

  const axisPanel = h('div', { class: 'persona-axes' });
  const axisCard = ui.card({
    title: '轴表结构',
    hint: '核心区 = 轴 1 叙事身份 + 轴 2 规范承诺 + 轴 4 价值与仲裁；描述区是风格与倾向，不进核心预算。',
    children: [axisPanel]
  });

  const consistBox = h('div', { class: 'persona-consist' });
  const consistCard = ui.card({
    title: '一致性视图',
    hint: '矛盾处会标出来；覆盖缺口只是弱提示，不自动改自述。',
    children: [consistBox]
  });

  const verBox = h('div', { class: 'persona-versions' });
  const verCard = ui.card({
    title: '版本',
    hint: '只留当前版和上一版；更早的已物理清理。还原会重跑全部闸门。',
    children: [verBox]
  });

  const revBox = h('div', { class: 'persona-review' });
  const revCard = ui.card({
    title: '待复核',
    hint: '大脑改写后引用过旧自述的条目、或与自述冲突的固化事实。逐条认了就好。',
    children: [revBox]
  });

  const personaZone = h('div', { class: 'persona-zone' });
  personaZone.appendChild(axisCard);
  personaZone.appendChild(consistCard);
  personaZone.appendChild(verCard);
  personaZone.appendChild(revCard);
  const loadPersona = async () => {
    clear(axisPanel); clear(consistBox); clear(verBox); clear(revBox);
    let p = null;
    try { p = await wb.api('/hui-memory/persona'); } catch (e) { p = null; }
    if (!p) {
      axisPanel.appendChild(ui.empty('读不到轴表结构。', { hint: '自述还是旧格式的话，先跑一次迁移。' }));
      return;
    }
    const axes = (p.axes && p.axes.axes) || {};
    const core = p.core || {};
    const axisRows = [];
    for (let k = 1; k <= 6; k += 1) {
      const a = axes[String(k)];
      const bytes = a ? Number(a.bytes || 0) : 0;
      axisRows.push(ui.row({
        children: [
          ui.chip('轴 ' + k, { tone: a && a.hard ? 'pin' : '', title: a && a.hard ? '硬轴：改动必须过审核门' : '描述轴' }),
          h('span', { class: 'axis-name', text: (a && a.name) || ('轴 ' + k) }),
          h('span', { class: 'axis-sum', text: (a && a.summary) || '（空）' }),
          ui.num(bytes, { title: '这一轴占 ' + bytes + ' 字节' })
        ]
      }));
    }
    axisPanel.appendChild(ui.list(axisRows));
    /* 元区：只模型自己写，不计核心预算、不算 G8 分母 */
    const metaBox = (p.axes && p.axes.meta) || '';
    if (metaBox) {
      axisPanel.appendChild(ui.row({
        children: [
          ui.chip('元区', { title: '模型自认：不计核心预算，不进 G8 分母' }),
          h('span', { class: 'axis-sum', text: String(metaBox).slice(0, 80) })
        ]
      }));
    }
    axisPanel.appendChild(ui.meter(core.budget ? Math.min(1, Number(core.bytes || 0) / Number(core.budget)) : 0, {
      label: '核心区 ' + (core.bytes || 0) + '/' + (core.budget || 0) + ' B'
    }));
    if (core.over) {
      axisPanel.appendChild(ui.note('核心区超 ' + core.over + ' 字节：写进去了，但注入时非核心可能被略去。'));
    }

    const colSoul = h('div', { class: 'col' });
    colSoul.appendChild(ui.section('自述正文', { hint: (wb.state.soul && wb.state.soul.soulText) ? String(wb.state.soul.soulText).slice(0, 200) : '' }));
    const colAxes = h('div', { class: 'col' });
    colAxes.appendChild(ui.section('轴表结构', { hint: Object.keys(axes).length + ' 个轴有内容' }));
    const colFacts = h('div', { class: 'col' });
    colFacts.appendChild(ui.section('固化事实', { hint: ((p.facts || []).length) + ' 条进入对照集' }));
    for (const c of p.conflicts || []) {
      colFacts.appendChild(ui.note('冲突 · ' + (c.axisName || ('轴' + c.axis)) + '：自述「' + String(c.personaLine || '').slice(0, 36) + '」 vs 事实「' + String(c.factLine || '').slice(0, 36) + '」'));
    }
    for (const g of p.gaps || []) {
      colFacts.appendChild(ui.note('缺口 · ' + String(g.factClaim || '').slice(0, 44) + '（自述没写，不是写反）'));
    }
    const colCards = h('div', { class: 'col' });
    const soulState0 = wb.state.soul || {};
    const cardList = Array.isArray(soulState0.cards) ? soulState0.cards : [];
    colCards.appendChild(ui.section('主题卡', { hint: ((wb.state.soul && wb.state.soul.cardsCount) || 0) + ' 张' }));
    for (const c of cardList) {
      colCards.appendChild(ui.row({
        children: [
          ui.chip(c.status || 'live', { title: 'strength ' + (c.strength != null ? Number(c.strength).toFixed(3) : '?') }),
          h('span', { class: 'axis-sum', text: String(c.short || c.claim || '') })
        ]
      }));
    }
    if (!cardList.length) colCards.appendChild(ui.note('还没有主题卡。'));
    const grid4 = h('div', { class: 'grid-4' });
    grid4.appendChild(colSoul); grid4.appendChild(colAxes); grid4.appendChild(colFacts); grid4.appendChild(colCards);
    consistBox.appendChild(grid4);
    let vs = [];
    try { const r = await wb.api('/hui-memory/soul-versions?limit=10'); vs = (r && r.versions) || []; } catch (e) { vs = []; }
    const shown = vs.filter((v) => v.state === 'visible' || v.state === 'archived').slice(0, 2);
    if (!shown.length) {
      verBox.appendChild(ui.empty('还没有版本快照。', { hint: '改一次大脑就会自动留一版可还原的快照。' }));
    }
    for (const v of shown) {
      const diffRows = [];
      for (const ad of (v.axisDiff || [])) {
        if (!ad.changed) continue;
        diffRows.push(ui.row({ children: [
          ui.chip('轴 ' + ad.axis, { tone: ad.hard ? 'pin' : '' }),
          h('span', { class: 'axis-name', text: ad.name }),
          h('span', { class: 'axis-sum', text: '旧「' + String(ad.oldSummary || '').slice(0, 24) + '」 → 新「' + String(ad.newSummary || '').slice(0, 24) + '」' })
        ] }));
      }
      const restoreBtn = v.restorable
        ? ui.button('还原这一版', {
            title: 'POST /hui-memory/soul-versions（走全部闸门）',
            onclick: async () => {
              restoreBtn.disabled = true;
              let r = null;
              try { r = await wb.api('/hui-memory/soul-versions', { method: 'POST', body: { version: v.version, by: 'human' } }); } catch (e) { r = { ok: false, gateCode: (e && e.message) || '没过闸门' }; }
              restoreBtn.disabled = false;
              wb.toast(r && r.ok ? '已还原到版本 ' + v.version : '还原被门拦下：' + ((r && (r.gateCode || r.code)) || '没过闸门'));
              wb.reload();
            }
          })
        : ui.chip('归档 · 只能取证', { title: '归档版不提供还原按钮' });
      verBox.appendChild(ui.card({
        cls: 'inner',
        title: '版本 ' + v.version + ' · ' + v.bytes + ' B · ' + (v.reason || v.op || ''),
        children: diffRows.length ? ui.list(diffRows) : ui.note('与当前版没有轴级差异'),
        foot: restoreBtn
      }));
    }

    let items = [];
    try { const r = await wb.api('/hui-memory/review'); items = (r && r.items) || []; } catch (e) { items = []; }
    if (!items.length) {
      revBox.appendChild(ui.empty('没有待复核的条目。'));
    }
    const pendingIds = [];
    for (const it of items) {
      pendingIds.push(it.id);
      const btn = ui.button('认了这条', {
        variant: 'ghost',
        title: 'POST /hui-memory/review（清 needs_review）',
        onclick: async () => {
          btn.disabled = true;
          try { await wb.api('/hui-memory/review', { method: 'POST', body: { ids: [it.id], decision: 'accepted' } }); } catch (e) { /* 已在下面提示 */ }
          btn.disabled = false;
          wb.toast('已清：' + (it.claim || it.id));
          wb.reload();
        }
      });
      revBox.appendChild(ui.card({
        cls: 'inner',
        title: String(it.claim || it.id),
        hint: '打标理由：' + (it.reason || '—') + ' · 挂起 ' + (it.days === null || it.days === undefined ? '—' : it.days) + ' 天',
        children: [ui.pre(String(it.id))],
        foot: btn
      }));
    }
    if (items.length > 1) {
      const allBtn = ui.button('全部认了（' + items.length + ' 条）', {
        title: 'POST /hui-memory/review（批量）',
        onclick: async () => {
          allBtn.disabled = true;
          try { await wb.api('/hui-memory/review', { method: 'POST', body: { ids: pendingIds, decision: 'accepted' } }); } catch (e) { /* 忽略 */ }
          allBtn.disabled = false;
          wb.toast('已清 ' + pendingIds.length + ' 条');
          wb.reload();
        }
      });
      revBox.appendChild(ui.card({ cls: 'inner', children: [], foot: allBtn }));
    }
  };

  const personaBtn = ui.button('展开结构 / 版本 / 待复核', {
    variant: 'ghost',
    title: 'GET /hui-memory/persona · /hui-memory/soul-versions · /hui-memory/review',
    onclick: async () => {
      personaBtn.disabled = true;
      await loadPersona();
      personaBtn.disabled = false;
      personaZone.style.display = 'block';
    }
  });
  personaZone.style.display = 'none';
  box.appendChild(ui.section('结构 · 版本 · 待复核', { right: personaBtn }));
  box.appendChild(personaZone);
  ui.reveal(box, [soulCard, twoCol, hisCard], { max: 6 });
  return box;
}

/* ── 服务（Provider / 嵌入模型）────────────────────────── */

function fmtStamp(v) {
  if (!v) return '还没跑过';
  let t = typeof v === 'number' ? (v < 1e12 ? v * 1000 : v) : new Date(v).getTime();
  if (!Number.isFinite(t) || t < 1e11) return '还没跑过';
  return new Date(t).toLocaleString('zh-CN', { hour12: false });
}

/** 回放设置块（设置页） */
function viewReplayBlock(wb, st) {
  const card = ui.card({
    title: '回放（唯一改权重的入口）',
    hint: '回放会结算待处理的命中记录、做衰减与合并。点「试算一轮」只出报告不改任何权重；点「跑一轮」才真落库。'
  });

  const runRow = h('div', { class: 'card-foot run-row' });
  const resultLine = h('div', { class: 'log-box', style: { minHeight: '42px' } });
  const paintResult = (text, bad) => {
    clear(resultLine);
    resultLine.appendChild(ui.logLine(text, bad ? 'err' : 'ok'));
  };
  const runOnce = (dry) =>
    ui.button(dry ? '试算一轮' : '跑一轮（落库）', {
      variant: dry ? 'ghost' : 'primary',
      title: dry ? '只算不写：只出报告，不改任何权重' : '真落库：结算命中记录、做衰减与合并，并留一条执据',
      onclick: async (ev) => {
        const btn = ev.currentTarget;
        btn.disabled = true;
        btn.textContent = dry ? '试算中…' : '执行中…';
        try {
          const r = await wb.api('/hui-memory/replay', { method: 'POST', body: { dryRun: dry } });
          const rp = (r && r.report) || {};
          const sc = rp.summary || {};
          paintResult(
            (dry ? '试算完成（没写库）' : '已落库') +
              ' · 变更 ' + (sc.changes ?? '?') +
              ' · 结算 ' + (rp.settlement ?? '?') +
              ' · 衰减 ' + (rp.decayed ?? '?') +
              ' · 清理 ' + (rp.pruned ?? '?') +
              ' · ' + new Date().toLocaleTimeString('zh-CN', { hour12: false }),
            false
          );
          wb.toast(dry ? '试算完成（没写库）' : '已落库');
          if (wb.refreshReplayLog) wb.refreshReplayLog();
          wb.reload();
        } catch (err) {
          paintResult('执行失败：' + (err && err.message ? err.message : err), true);
        } finally {
          btn.disabled = false;
          btn.textContent = dry ? '试算一轮' : '跑一轮（落库）';
        }
      }
    });
  runRow.appendChild(runOnce(true));
  runRow.appendChild(runOnce(false));
  runRow.appendChild(h('span', { class: 'card-hint', text: '手动跑一次不受「空闲」限制，也不用等定时器' }));
  card.appendChild(runRow);
  card.appendChild(resultLine);

  /* 数值一览 */
  const rows = h('div', { class: 'sum-list' });
  const addRow = (k, val) => {
    const line = h('div', { class: 'sum-row' });
    line.appendChild(h('span', { class: 'sum-k', text: k }));
    line.appendChild(ui.num(val, { cls: 'sum-v', text: String(val) }));
    rows.appendChild(line);
  };
  addRow('空闲多久算空闲', (st.idleMinutes || 30) + ' 分钟');
  addRow('一天最多', (st.maxPerDay || 6) + ' 次');
  addRow('今天已回放', (st.replaysToday || 0) + ' 次');
  addRow('错过多久内补跑', (st.catchUpHours || 6) + ' 小时');
  addRow('上次落库回放', fmtStamp(st.lastReplayAt));
  addRow('上次模式', st.lastReplayMode || '（还没落库过）');
  card.appendChild(rows);

  /* 空闲自动回放 */
  const autoOn = ui.toggle({
    on: !!st.autoReplay,
    label: '',
    title: '空闲够久自动跑一轮「落库」'
  });
  const autoRow = h('div', { class: 'card-foot auto-row' });
  autoRow.appendChild(autoOn);
  autoRow.appendChild(h('span', { class: 'card-hint', text: '空闲够久自动跑一轮「落库」；关着就只能手动点（默认关）' }));
  autoRow.appendChild(
    ui.button('保存', {
      onclick: async () => {
        const r = await wb.api('/hui-memory/settings', {
          method: 'POST',
          body: { autoReplay: autoOn.querySelector('input').checked, autoMode: autoOn.querySelector('input').checked ? 'on' : 'off' }
        });
        wb.toast(r.ok ? (autoOn.querySelector('input').checked ? '空闲回放：开' : '空闲回放：关') : r.error || '失败');
        wb.reload();
      }
    })
  );
  card.appendChild(h('div', { class: 'card-sep', text: '空闲时自动回放' }));
  card.appendChild(autoRow);
  card.appendChild(
    h('div', { class: 'card-hint', text: '空闲判定用「上次落库回放」的时间；只要真回放一次，计时就重来。每次跑过都会写进下面的运行日志。' })
  );
  return card;
}

function kvRow(k, v) {
  return h('div', { class: 'kv-row' }, h('span', { class: 'kv-k', text: k }), h('span', { class: 'kv-v', text: String(v == null ? '—' : v) }));
}

function viewProvider(wb) {
  const box = h('div', { class: 'hui-scroll' });

  /* 工作台读的库 */
  {
    const cinfo = wb.state.cwd || (wb.state.status && { current: wb.state.status.cwd, dbPath: wb.state.status.dbPath, pinned: wb.state.status.pinnedCwd, recent: wb.state.status.recentCwd }) || {};
    const card = ui.card({
      title: '工作台读的库',
      hint: '插件按工作区各存一份库；下面写的就是这个页面现在读的那份。选一个工作区钉住，宿主下一次请求就改读那份库（不用重启），刷新页面后界面数字同步。'
    });
    const rows = h('div');
    rows.appendChild(kvRow('工作区', cinfo.current || '—'));
    rows.appendChild(kvRow('库文件', cinfo.dbPath || '—'));
    rows.appendChild(kvRow('钉住', cinfo.pinned || '跟随最近一次会话'));
    card.appendChild(rows);

    const recent = Array.isArray(cinfo.recent) ? cinfo.recent : [];
    const sel = ui.select(
      [{ value: '', label: '跟随最近一次会话' }].concat(
        recent.length ? recent.map((r) => ({ value: r.cwd, label: r.cwd })) : [{ value: cinfo.current || '', label: cinfo.current || '（还没记录过工作区）' }]
      ),
      { value: cinfo.pinned || '', title: '选一个工作区钉住；选「跟随最近」就不钉', aria: '选择要钉住的工作区库' }
    );
    const saveBtn = ui.button('钉住这个工作区', {
      variant: 'primary',
      onclick: async () => {
        try {
          await wb.api('/hui-memory/pin-cwd', { method: 'POST', body: { cwd: sel.value || null } });
          wb.toast && wb.toast(sel.value ? '已钉住 ' + sel.value + '，库已切换（刷新页面同步界面）' : '已改为跟随最近一次会话');
          await wb.reload();
        } catch (err) {
          wb.toast && wb.toast('保存失败：' + (err && err.message ? err.message : err));
        }
      }
    });
    const row = h('div', { class: 'row-inline' });
    row.appendChild(sel);
    row.appendChild(saveBtn);
    card.appendChild(row);
    box.appendChild(card);
  }

  const st = (wb.state.status && wb.state.status.settings) || wb.state.settings || {};

  /* 本机面板 */
  const localPane = ui.card({
    title: '本机 · Ollama',
    hint: '地址默认 http://localhost:11434；模型要事先 ollama pull 下来。'
  });
  const lhost = ui.input({ placeholder: 'http://localhost:11434', value: st.localEndpoint || 'http://localhost:11434', aria: '本机 Ollama 地址' });
  const lmodel = ui.input({ placeholder: '嵌入模型，例如 bge-m3', value: st.localModel || 'bge-m3', aria: '嵌入模型名' });
  const ltest = ui.button('试一下', { title: '真的打一次 /api/embeddings，确认模型在' });
  const lmsg = h('span', { class: 'card-hint', text: '' });
  ltest.addEventListener('click', async () => {
    ltest.disabled = true;
    lmsg.textContent = '正在试…';
    const r = await wb.api('/hui-memory/provider-test', { method: 'POST', body: { id: 'pv_ollama' } });
    lmsg.textContent = r.ok ? `可用 · ${(r.models || []).length} 个模型` : `失败 · ${r.error || '未知错误'}`;
    ltest.disabled = false;
  });
  localPane.appendChild(lhost);
  localPane.appendChild(lmodel);
  const lrow = h('div', { class: 'card-foot' });
  lrow.appendChild(ltest);
  lrow.appendChild(lmsg);
  localPane.appendChild(lrow);

  const saveRow = h('div', { class: 'card-foot' });
  const saveBtn = ui.button('保存设置', {
    onclick: async () => {
      saveBtn.disabled = true;
      const r = await wb.api('/hui-memory/settings', { method: 'POST', body: { mode: 'local' } });
      saveBtn.disabled = false;
      wb.toast(r.ok ? '已保存' : r.error || '失败');
      wb.reload();
    }
  });
  saveRow.appendChild(saveBtn);
  saveRow.appendChild(h('span', { class: 'card-hint', text: '换嵌入模型后要去「大脑」页点重建向量，否则召回会被拒绝。' }));

  box.appendChild(localPane);
  box.appendChild(saveRow);

  /* 当前跑法摘要 */
  const stt = wb.state.status || {};
  const emb = stt.embedding || {};
  const stats = stt.stats || {};
  const sum = ui.card({ title: '当前跑法' });
  const sumList = h('div', { class: 'sum-list' });
  const sumRows = [
    ['模式', '全部在本机'],
    ['嵌入模型', (emb.model || 'bge-m3') + ' · ' + (emb.dim || emb.configuredDim || 0) + ' 维'],
    ['向量覆盖', (emb.vectors || 0) + ' / ' + (stats.units || 0) + ' 条' + (emb.vectors && stats.units && emb.vectors < stats.units ? '（缺的要去大脑页重建）' : '')],
    ['库', (stats.units || 0) + ' 单元 · ' + (stats.links || 0) + ' 连接'],
    ['上次回放', fmtStamp(stt.replay && stt.replay.lastAt)],
    ['界面版本', window.__HUI_BUILD || '—']
  ];
  for (const [k, v] of sumRows) {
    const line = h('div', { class: 'sum-row' });
    line.appendChild(h('span', { class: 'sum-k', text: k }));
    line.appendChild(ui.num(String(v), { cls: 'sum-v', text: String(v) }));
    sumList.appendChild(line);
  }
  sum.appendChild(sumList);
  const probe = ui.button('体检一次', {
    title: '体检嵌入服务',
    cls: 'sum-btn',
    onclick: async () => {
      probe.disabled = true;
      const r = await wb.api('/hui-memory/embed', { method: 'POST', body: { probe: true } });
      probe.disabled = false;
      wb.toast(r.ok ? '服务可用' + (r.dim ? ' · ' + r.dim + ' 维' : '') : r.error || '连不上');
    }
  });
  probe.style.width = 'auto';
  probe.style.alignSelf = 'flex-start';
  probe.style.marginTop = '10px';
  sum.appendChild(probe);
  box.appendChild(sum);

  ui.reveal(box, [box.firstChild, localPane, saveRow, sum].filter(Boolean), { max: 5 });
  return box;
}

/* ── 记忆空间（原「空间」卡独立成页）────────────────────── */
function viewSpaces(wb) {
  const box = h('div', { class: 'hui-scroll' });
  const spaces = wb.state.spaces || [];
  const totalUnits = spaces.reduce((a, s) => a + (s.units || 0), 0);
  const totalLinks = spaces.reduce((a, s) => a + (s.links || 0), 0);

  const head = h('div', { class: 'space-hero' });
  const hl = h('div');
  hl.appendChild(h('div', { class: 'space-hero-t', text: '记忆空间' }));
  hl.appendChild(
    h('div', {
      class: 'space-hero-s',
      text: spaces.length + ' 个空间 · ' + totalUnits + ' 单元 · ' + totalLinks + ' 连接'
    })
  );
  head.appendChild(hl);
  head.appendChild(
    ui.button('+ 新建空间', {
      variant: 'primary',
      size: 'tiny',
      onclick: () => wb.createSpacePrompt()
    })
  );
  box.appendChild(head);

  if (!spaces.length) {
    box.appendChild(ui.empty('还没有记忆空间', { hint: '点右上角「新建空间」为不同项目或话题分开记忆。' }));
    ui.reveal(box, [head, box.lastChild], { max: 2 });
    return box;
  }

  const grid = h('div', { class: 'space-grid' });
  for (const sp of spaces) {
    const on = sp.id === wb.state.spaceId;
    const injectOn = sp.id === ((wb.state.settings && wb.state.settings.injectSpace) || 'default');
    const card = h('div', { class: 'space-tile' + (on ? ' on' : '') });
    const topRow = h('div', { class: 'space-tile-top' });
    topRow.appendChild(h('span', { class: 'space-dot', style: { background: sp.color || '#8b7fd0' } }));
    topRow.appendChild(h('div', { class: 'space-tile-name', text: sp.name || sp.id }));
    if (on) topRow.appendChild(ui.chip('当前', { tone: 'pin', on: true }));
    if (injectOn) topRow.appendChild(ui.chip('注入', { tone: 'live' }));
    card.appendChild(topRow);

    if (sp.description) card.appendChild(h('div', { class: 'space-tile-desc', text: sp.description }));
    const meta = h('div', { class: 'space-tile-meta' });
    for (const [k, val] of [
      ['单元', sp.units || 0],
      ['连接', sp.links || 0],
      ['模型', sp.embed_model || '跟默认'],
      ['维度', sp.embed_dim || '—'],
      ['自述', (sp.soulBytes || 0) + ' B']
    ]) {
      const m = h('div', { class: 'space-kv' });
      m.appendChild(h('span', { class: 'k', text: k }));
      m.appendChild(ui.num(String(val), { cls: 'v', text: String(val) }));
      meta.appendChild(m);
    }
    card.appendChild(meta);

    const acts = h('div', { class: 'space-tile-acts' });
    if (!on) {
      acts.appendChild(
        ui.button('切到这个空间', {
          size: 'tiny',
          onclick: () => wb.setSpace(sp.id)
        })
      );
    }
    if (!injectOn) {
      acts.appendChild(
        ui.button('设为注入', {
          size: 'tiny',
          title: '每轮常驻注入读哪个空间',
          onclick: async () => {
            const r = await wb.api('/hui-memory/settings', { method: 'POST', body: { injectSpace: sp.id } });
            if (!r.ok) return wb.toast(r.error || '失败');
            wb.toast('注入已切到「' + (sp.name || sp.id) + '」');
            wb.reload();
          }
        })
      );
    }
    acts.appendChild(
      ui.button('改名', {
        size: 'tiny',
        onclick: () =>
          wb.modal({
            title: '重命名空间',
            fields: [{ key: 'name', label: '名字', value: sp.name || sp.id }],
            onSubmit: async (val) => {
              const r = await wb.api('/hui-memory/space-update', {
                method: 'POST',
                body: { id: sp.id, name: String(val.name || '').trim() }
              });
              if (!r.ok) {
                wb.toast(r.error || '失败');
                return false;
              }
              wb.toast('已改名');
              wb.reload();
            }
          })
      })
    );
    if (sp.id !== 'default') {
      acts.appendChild(
        ui.button('删除', {
          size: 'tiny',
          variant: 'danger',
          onclick: () =>
            wb.modal({
              title: '删除「' + (sp.name || sp.id) + '」？',
              note: '这个空间里的 ' + (sp.units || 0) + ' 条记忆会一起删掉，不可恢复。',
              fields: [],
              confirmText: '确认删除',
              onSubmit: async () => {
                const r = await wb.api('/hui-memory/space-delete', { method: 'POST', body: { id: sp.id } });
                if (!r.ok) {
                  wb.toast(r.error || '失败');
                  return false;
                }
                wb.toast('已删除');
                if (wb.state.spaceId === sp.id) wb.setSpace('default');
                else wb.reload();
              }
            })
        })
      );
    }
    card.appendChild(acts);
    grid.appendChild(card);
  }
  box.appendChild(grid);

  const tip = h('div', { class: 'space-tip' });
  tip.appendChild(
    h('div', {
      class: 'card-hint',
      text: '「注入」= 每轮对话开头常驻读哪个空间；「当前」= 星图/记忆页正在看的空间。两者可以不同。'
    })
  );
  box.appendChild(tip);
  ui.reveal(box, [head, grid, tip], { max: 4 });
  return box;
}

/* ── 反思（dream）─────────────────────────────────────── */

function reflectForeground(wb, dryRun) {
  wb.api('/hui-memory/reflect-brief', { method: 'POST', body: { dryRun } }).then((r) => {
    if (!r || r.ok === false) return wb.toast(r && r.error ? r.error : '生成任务失败');
    const pre = ui.pre(r.prompt);
    const row = h('div', { class: 'card-foot' });
    row.appendChild(
      ui.button('复制提示词', {
        size: 'tiny',
        onclick: async () => {
          try {
            await navigator.clipboard.writeText(r.prompt);
            wb.toast('已复制，粘到会话里执行');
          } catch {
            wb.toast('复制失败，手动选中上面的文字');
          }
        }
      })
    );
    row.appendChild(h('span', { class: 'card-hint', text: '这一步只是把任务交给你；真正跑的时候你在会话里看得见。' }));
    wb.modal({ title: dryRun ? '反思任务（只试算）' : '反思任务', body: [pre, row] });
  });
}

function viewReplayPage(wb) {
  const box = h('div', { class: 'hui-scroll' });
  const replayCard = viewReplayBlock(wb, (wb.state.settings && wb.state.settings.settings) || wb.state.settings || {});

  /* 上一轮跑出来的数字：ui.stat + ui.countTo，主操作完成后滚到新值 */
  const numSt = (wb.state.status && wb.state.status.replay) || {};
  const nums = h('div', { class: 'dream-stats' });
  const cellSettle = replayCountCell('结算', numSt.settlement);
  const cellDecay = replayCountCell('衰减', numSt.decayed);
  const cellPrune = replayCountCell('清理', numSt.pruned);
  nums.appendChild(cellSettle);
  nums.appendChild(cellDecay);
  nums.appendChild(cellPrune);
  nums.appendChild(ui.field('空闲判定线（分钟）', ui.input({ type: 'number', min: 1, max: 720, value: Number(numSt.idleMinutes) || 30, title: '距上次落库回放超过这个时长才算空闲' })));
  nums.appendChild(ui.field('一天最多（次）', ui.input({ type: 'number', min: 0, max: 96, value: Number(numSt.maxPerDay) || 6, title: '自动回放每天的次数上限' })));
  nums.appendChild(ui.field('错过多久内补跑（小时）', ui.input({ type: 'number', min: 1, max: 168, value: Number(numSt.catchUpHours) || 6, title: '到点后在这个窗口内还能补跑一次' })));
  replayCard.appendChild(nums);
  if (Number.isFinite(Number(numSt.settlement))) ui.countTo(cellSettle, Number(numSt.settlement));
  if (Number.isFinite(Number(numSt.decayed))) ui.countTo(cellDecay, Number(numSt.decayed));
  if (Number.isFinite(Number(numSt.pruned))) ui.countTo(cellPrune, Number(numSt.pruned));

  box.appendChild(replayCard);

  /* 运行日志：过去跑过的回放（含自动跑的）都列出来，宿主据此确认「到底跑没跑」 */
  const logHead = ui.section('运行日志', { hint: '每次回放（手动或空闲自动）都会留一条执据：时间、模式（试算/落库）、结算多少条、衰减多少条、清理多少条。' });
  const logWrap = ui.card({ cls: '', children: [logHead] });
  const logBox = h('div', { class: 'log-box' });
  const logCount = ui.num('—', { title: '本次取到的日志条数' });
  const logSeg = ui.seg(
    [
      { id: 'replay', label: '回放', title: '只看回放（手动 + 空闲自动）' },
      { id: 'reflect', label: '反思', title: '只看反思（含试算留痕）' },
      { id: 'refine', label: '资料提炼', title: '只看资料提炼' }
    ],
    { value: 'replay', aria: '日志来源', onchange: () => reloadLog() }
  );
  logHead.appendChild(ui.seg([], {}));
  logToolsHead();
  function logToolsHead() {
    logHead.appendChild(ui.chip('最近 20 条', { title: '每次刷新都只取最近 20 条执行记录' }));
  }
  logHead.appendChild(logSeg);
  logHead.appendChild(logCount);
  logWrap.appendChild(logBox);

  const paintLog = (data) => {
    clear(logBox);
    const lines = (data && data.lines) || [];
    logCount.textContent = String(lines.length);
    if (!lines.length) {
      logBox.appendChild(ui.logLine('还没有回放记录。点上面的「跑一轮」或「只试算」就会留一条。', 'warn'));
      return;
    }
    for (const l of lines) {
      const head = `${l.at} · ${l.name || l.kind}${l.dry ? ' · 试算' : ''}`;
      logBox.appendChild(ui.logLine(head + (l.text ? ' — ' + l.text : ''), String(l.text).startsWith('失败') ? 'err' : 'step'));
    }
    logBox.scrollTop = 0;
  };
  const reloadLog = async () => {
    const kinds = (logSeg.querySelector('.hui-seg-item.on') || {}).textContent;
    const kindId = kinds === '反思' ? 'reflect' : kinds === '资料提炼' ? 'refine' : 'replay';
    try {
      paintLog(await wb.api('/hui-memory/run-log?kinds=' + kindId + '&limit=20'));
    } catch (err) {
      const msg = String(err && err.message ? err.message : err);
      paintLog({
        lines: [
          {
            at: '—',
            name: '暂时读不到日志',
            text: /404/.test(msg) ? '宿主还没重启，`/hui-memory/run-log` 这个接口还没生效；重启后这里会自动出记录。' : msg
          }
        ]
      });
    }
  };
  const logTools = h('div', { class: 'log-tools' });
  logTools.appendChild(ui.button('刷新日志', { variant: 'ghost', size: 'tiny', onclick: reloadLog }));
  logTools.appendChild(h('span', { class: 'card-hint', text: '日志只读最近 20 条；跑完一轮会自动刷新，也可以手动点。' }));
  logWrap.appendChild(logTools);
  wb.refreshReplayLog = reloadLog;
  reloadLog();
  box.appendChild(logWrap);

  /* E 批：批次账本（按批次折叠）+ 归档清单 */
  const batchCard = viewReplayBatches(wb);
  const archiveCard = viewArchivedList(wb);
  box.appendChild(batchCard);
  box.appendChild(archiveCard);
  ui.reveal(box, [replayCard, logWrap, batchCard, archiveCard], { max: 6 });
  return box;
}


/* ─── E 批：按批次折叠的执据账本 + 归档清单 ───────────────── */
function viewReplayBatches(wb) {
  const wrap = ui.card({
    title: '批次账本',
    hint: '每落库一次回放就是一个批次号（只增不减）。点一行展开，看这一批到底改了哪些动作。'
  });
  const box = h('div', { class: 'log-box' });
  const count = ui.num('—', { title: '取到的批次数' });
  wrap.appendChild(box);
  const tools = h('div', { class: 'log-tools' });
  const reload = async () => {
    try {
      const data = await wb.api('/hui-memory/batches?limit=30');
      paint(data);
    } catch (err) {
      clear(box);
      box.appendChild(ui.logLine('读不到批次账本：' + (err && err.message ? err.message : err), 'warn'));
    }
  };
  const paint = (data) => {
    clear(box);
    const items = (data && data.items) || [];
    count.textContent = String(items.length);
    if (!items.length) {
      box.appendChild(ui.empty('还没有批次', { hint: '跑一轮「落库」回放后，这里会出现第一条批次记录。' }));
      return;
    }
    for (const b of items) {
      const head = h('div', { class: 'log-line t-step', style: { cursor: 'pointer' } });
      head.textContent =
        '#' + b.batch + ' · ' + new Date((b.at || 0) * 1000).toLocaleString('zh-CN', { hour12: false }) +
        ' · ' + b.changes + ' 条执据' + (b.dry ? '（含试算）' : '') + ' · ' + (b.kind || 'replay');
      const detail = h('div', { class: 'log-box', style: { display: 'none', marginTop: '6px' } });
      head.addEventListener('click', () => {
        const show = detail.style.display === 'none';
        detail.style.display = show ? 'block' : 'none';
        if (show && !detail.__filled) {
          detail.__filled = true;
          if (!b.ops || !b.ops.length) {
            detail.appendChild(ui.logLine('这一批没有分项动作。', 'warn'));
          }
          for (const o of b.ops || []) {
            detail.appendChild(ui.logLine(o.op + ' × ' + o.n + (o.dry ? '（其中试算 ' + o.dry + '）' : ''), 'step'));
          }
        }
      });
      box.appendChild(head);
      box.appendChild(detail);
    }
  };
  tools.appendChild(ui.button('刷新批次', { variant: 'ghost', size: 'tiny', onclick: reload }));
  tools.appendChild(count);
  wrap.appendChild(tools);
  reload();
  return wrap;
}

function viewArchivedList(wb) {
  const wrap = ui.card({
    title: '归档清单',
    hint: '归档条目的正文仍在库里（hui_open 按 id 能打开原话），只是不再进召回与注入。'
  });
  const box = h('div', { class: 'log-box' });
  const count = ui.num('—', { title: '归档条数' });
  wrap.appendChild(box);
  const reload = async () => {
    try {
      const data = await wb.api('/hui-memory/archived?limit=50');
      clear(box);
      const items = (data && data.items) || [];
      count.textContent = String(items.length);
      if (!items.length) {
        box.appendChild(ui.empty('还没有归档条目', { hint: '条目衰减触底或被合并时才会进归档清单。' }));
        return;
      }
      for (const it of items) {
        box.appendChild(
          ui.logLine(
            '#' + it.id + ' · ' + (it.claim || '').slice(0, 60) + ' · ' + (it.reason || it.why || '') +
              ' · 正文' + (it.bodyKept ? '仍在' : '缺失'),
            it.bodyKept ? 'ok' : 'warn'
          )
        );
      }
    } catch (err) {
      clear(box);
      box.appendChild(ui.logLine('读不到归档清单：' + (err && err.message ? err.message : err), 'warn'));
    }
  };
  const tools = h('div', { class: 'log-tools' });
  tools.appendChild(ui.button('刷新归档', { variant: 'ghost', size: 'tiny', onclick: reload }));
  tools.appendChild(count);
  wrap.appendChild(tools);
  reload();
  return wrap;
}

function viewReflect(wb) {
  const box = h('div', { class: 'hui-scroll' });
  const card = ui.card({
    title: '反思 · 把碎的点收拢',
    hint: '合并语义重复、清掉沉到底又没人再想起的点、标出过长的主张。默认只出建议，你确认后才会落库。'
  });

  const selfBox = h('div', { class: 'dream-stats' });
  selfBox.style.alignItems = 'flex-end';
  const paintSelf = (r) => {
    clear(selfBox);
    if (!r) {
      selfBox.appendChild(ui.chip('还没自检'));
      return;
    }
    selfBox.appendChild(ui.chip(r.ok ? '自检：全过' : '自检：有问题', { tone: r.ok ? 'fixed' : 'conflict' }));
    for (const c of r.checks || []) {
      if (c.ok) continue;
      selfBox.appendChild(reflectChip(c));
    }
  };
  paintSelf(wb.state.selfCheck);
  card.appendChild(selfBox);
  card.appendChild(
    ui.button('检查我自己的逻辑', {
      variant: 'ghost',
      cls: 'check-btn',
      onclick: async () => {
        const r = await wb.api('/hui-memory/self-check');
        wb.state.selfCheck = r;
        paintSelf(r);
        wb.toast(r.ok ? '六项不变量全过' : '有项没过，看下面的红条');
      }
    })
  );

  // 到点反思：设定每天几点跑，host 每分钟看一次表
  const st2 = (wb.state.status && wb.state.status.settings) || {};
  const timeInput = ui.input({ placeholder: '03:30', value: st2.reflectAt || '03:30', title: '每天自动反思的时刻（HH:MM）' });
  let reflectOn = st2.reflectEnabled !== false;
  const reflectToggle = ui.toggle({
    on: reflectOn,
    label: '到点自动反思',
    title: '到点后在后台跑一轮试算，不落库',
    onchange: (v) => {
      reflectOn = v;
      reflectToggle.classList.toggle('on', v);
      reflectToggle.setAttribute('aria-checked', v ? 'true' : 'false');
    }
  });
  const sched = h('div', { class: 'card-foot' });
  sched.appendChild(ui.field('到点自动反思', timeInput, { hint: '这一行改完要用右边「保存时刻」才生效；自动那一轮只试算，不落库。' }));
  sched.appendChild(reflectToggle);
  sched.appendChild(
    ui.button('保存时刻', {
      onclick: async () => {
        const r = await wb.api('/hui-memory/settings', {
          method: 'POST',
          body: { reflectAt: reflectTimeVal(timeInput.value), reflectEnabled: reflectOn, autoReflect: reflectOn, autoMode: reflectOn ? 'on' : 'off' }
        });
        wb.toast(r.ok ? '已保存' : r.error || '失败');
      }
    })
  );
  sched.appendChild(
    ui.button('生成反思任务（前台）', {
      onclick: () => reflectForeground(wb, true)
    })
  );
  card.appendChild(sched);

  const out = reflectDreamView(wb.state.dream);
  card.appendChild(out);

  const runRow = h('div', { class: 'card-foot run-row' });
  const runBtn = (label, variant, apply, title) =>
    ui.button(label, {
      variant,
      title,
      onclick: async (ev) => {
        const btn = ev.currentTarget;
        if (apply) {
          const ok = await wb.confirm({
            title: '应用反思结果（落库）？',
            note: '会把建议里勾上的合并与遗忘真写进库：被并入的主张会立碑并删除，不可一键回滚。',
            confirmText: '确认落库'
          });
          if (!ok) {
            wb.toast('已取消：没写库');
            return;
          }
        }
        btn.disabled = true;
        btn.textContent = apply ? '应用中…' : '试算中…';
        try {
          const r = await wb.api('/hui-memory/dream', { method: 'POST', body: { apply } });
          wb.state.dream = r;
          const replaced = reflectDreamView(r);
          out.replaceWith(replaced);
          replaced.scrollIntoView({ block: 'nearest' });
          wb.toast(apply ? '已落库' : '试算完成（没写库）');
          if (wb.reloadReflectLog) wb.reloadReflectLog();
        } catch (err) {
          wb.toast('执行失败：' + (err && err.message ? err.message : err));
        } finally {
          btn.disabled = false;
          btn.textContent = apply ? '应用（落库）' : '试算（只出建议）';
        }
      }
    });
  runRow.appendChild(runBtn('试算（只出建议）', '', false, '只算不写：出建议清单，一条都不改'));
  runRow.appendChild(runBtn('应用（落库）', 'primary', true, '真写库：按建议合并与遗忘，点下去会再确认一次'));
  runRow.appendChild(h('span', { class: 'card-hint', text: '一屏只有这一个会写库的按钮；试算不写任何东西。' }));
  card.appendChild(runRow);

  /* 反思日志：读服务端的执行记录，试运行也留痕（dry_run 标出来） */
  const logBox = h('div', { class: 'log-box' });
  const logWrap = ui.card({ title: '反思日志 · 启动 / 过程 / 结果', children: [logBox] });
  const paintLog = (data) => {
    clear(logBox);
    const lines = (data && data.lines) || [];
    if (!lines.length) {
      logBox.appendChild(ui.logLine('还没有日志。', 'warn'));
      return;
    }
    for (const l of lines) logBox.appendChild(ui.logLine(l.text, replayT(l.t)));
    logBox.scrollTop = logBox.scrollHeight;
  };
  const reloadLog = async () => {
    try {
      paintLog(await wb.api('/hui-memory/reflect-log?limit=40'));
    } catch (err) {
      paintLog({ lines: [{ t: 'err', text: '读日志失败：' + (err && err.message) }] });
    }
  };
  const logTools = h('div', { class: 'log-tools' });
  logTools.appendChild(ui.button('刷新日志', { variant: 'ghost', size: 'tiny', onclick: reloadLog }));
  logTools.appendChild(ui.button('生成试运行任务（前台）', { size: 'tiny', onclick: () => reflectForeground(wb, true) }));
  logTools.appendChild(h('span', { class: 'card-hint', text: '试运行只算不写，执行记录会标「试算」' }));
  logWrap.appendChild(logTools);
  if (!wb.state.reflectLog) reloadLog();
  else paintLog(wb.state.reflectLog);
  wb.reloadReflectLog = reloadLog;
  wb._reflectLogWrap = logWrap;
  card.appendChild(logWrap);
  box.appendChild(card);

  /* ── 还没闭合的问题（open_loops）：默认只有人能关 ── */
  const loopCard = ui.card({
    title: '未闭合清单（还没决定完的事）',
    hint:
      '这里不是记忆，是待办：反思时发现的坑、说到一半没做完的事都记在这。\n' +
      '· 和「记忆」的区别：记忆自己会变淡，这里不会，只能人点头才算关掉。\n' +
      '· 和「反思日志」的区别：这里是还没完的事（每轮会带进注入提醒我）；日志是每次跑完留下的记录。\n' +
      '默认只有你能关；想让 agent 自己判断解决就关，打开下面那个开关。'
  });
  const loopState = wb.state.loops || { loops: [], autoClose: false, count: { open: 0 } };
  let autoCloseOn = !!loopState.autoClose;
  const autoToggle = ui.toggle({
    on: autoCloseOn,
    label: '允许 agent 自己关闭未闭合问题',
    title: '打开后 agent 在判断解决时可以自己关；默认只由人关',
    onchange: (v) => {
      autoCloseOn = v;
      autoToggle.classList.toggle('on', v);
      autoToggle.setAttribute('aria-checked', v ? 'true' : 'false');
    }
  });
  const autoRow = h('div', { class: 'card-foot' });
  autoRow.appendChild(autoToggle);
  autoRow.appendChild(h('span', { class: 'card-hint', text: '允许 agent 在判断解决后自己关闭（默认关）' }));
  autoRow.appendChild(
    ui.button('保存', {
      onclick: async () => {
        const r = await wb.api('/hui-memory/settings', { method: 'POST', body: { loopAutoClose: autoCloseOn } });
        wb.toast(r.ok ? (autoCloseOn ? '已交给 agent 判断' : '只由人关') : r.error || '失败');
      }
    })
  );
  autoRow.appendChild(
    ui.chip('开着的 ' + (loopState.count && loopState.count.open != null ? loopState.count.open : (loopState.loops || []).length) + ' 条', {
      title: '当前状态为 open 的未闭合问题条数'
    })
  );
  loopCard.appendChild(autoRow);

  const loopList = h('div', { class: 'dream-list' });
  const loops = loopState.loops || [];
  if (!loops.length) {
    loopList.appendChild(
      ui.empty('现在没有开着的未闭合问题', {
        hint: '反思时发现的坑、说到一半没做完的事记在这里；记忆会自己变淡，这里不会。',
        action: ui.button('记一条', { size: 'tiny', onclick: () => claimIn.focus() })
      })
    );
  }
  for (const l of loops) {
    loopList.appendChild(
      ui.row({
        cls: 'dream-row',
        title: l.detail || l.claim,
        children: [
          h('span', { class: 'dr-t', text: l.claim }),
          ui.chip(l.source || 'reflect', { cls: 'dr-d' }),
          h('span', { class: 'dr-d', text: reflectLoopDate(l) }),
          ui.button('已解决', {
            size: 'tiny',
            title: '标成 closed 并记一次由人关闭',
            onclick: async (ev) => {
              ev.currentTarget.disabled = true;
              const r = await wb.api('/hui-memory/loop-close', { method: 'POST', body: { id: l.id, by: 'human' } });
              wb.toast(r.ok ? '已闭合' : r.error || '失败');
              wb.reload();
            }
          })
        ]
      })
    );
  }
  ui.reveal(loopList, [...loopList.children], { max: 6 });
  loopCard.appendChild(loopList);

  const addRow = h('div', { class: 'card-foot' });
  const claimIn = ui.input({ placeholder: '还有什么没闭合？（一句话）', title: '记一条待办：只写这一句，细节留在原话题里' });
  claimIn.style.flex = '1';
  addRow.appendChild(claimIn);
  addRow.appendChild(
    ui.button('记一条', {
      onclick: async () => {
        const claim = reflectTimeVal(claimIn.value);
        if (!claim) return;
        const r = await wb.api('/hui-memory/loop-add', { method: 'POST', body: { claim, source: 'human' } });
        wb.toast(r.ok ? '已记下' : r.error || '失败');
        claimIn.value = '';
        wb.reload();
      }
    })
  );
  loopCard.appendChild(addRow);
  box.appendChild(loopCard);
  return box;
}

/* ── 资料（吸收 mnemon 的 Documents 引擎） ─────────────── */

function viewAutoBlock(wb, opts = {}) {
  const st = (wb.state.settings && wb.state.settings.settings) || wb.state.settings || {};
  const mode = st.autoMode || 'off';
  const modeLabel = mode === 'on' ? '已开' : mode === 'paused' ? '暂停中' : '默认关';

  /* 总闸：三选一互斥 → 一块会滑的指示底板 */
  const seg = ui.seg(
    [
      { id: 'off', label: '全关', title: '三个自动任务都不跑（默认）' },
      { id: 'on', label: '全开', title: '下面勾上的会自动跑' },
      { id: 'paused', label: '暂停', title: '下一轮开始都不跑，手动仍可用' }
    ],
    {
      value: mode,
      aria: '自动任务总闸',
      onchange: async (m) => {
        const label = m === 'on' ? '全开' : m === 'paused' ? '暂停' : '全关';
        const r = await wb.api('/hui-memory/settings', { method: 'POST', body: { autoMode: m } });
        wb.toast(r.ok ? '自动任务：' + label : r.error || '失败');
        wb.reload();
      }
    }
  );

  /* 三个独立开关 */
  const list = ui.list(
    [
      ['autoReflect', '到点反思', '每天到点在后台算一轮（只试算）'],
      ['autoReplay', '空闲回放', '空闲够久自动落库一轮回放'],
      ['autoDigest', '资料提炼', '每天让 agent 提炼一轮资料要点']
    ].map(
      ([key, label, hint]) =>
        ui.field(
          label,
          ui.toggle({
            on: !!st[key],
            label,
            title: hint,
            onchange: async (val) => {
              const r = await wb.api('/hui-memory/settings', { method: 'POST', body: { [key]: val } });
              wb.toast(r.ok ? label + (val ? '：已开' : '：已关') : r.error || '失败');
            }
          }),
          { hint }
        )
    ),
    { cls: 'auto-list' }
  );

  /* 总闸原来就在开关列表上面：保持原位，包进 card-foot */
  const modeRow = h('div', { class: 'card-foot' });
  modeRow.appendChild(seg);

  const card = ui.card({
    title: '自动任务（默认全关）',
    right: ui.chip(modeLabel),
    hint: 'agent 的判断和执行都必须在你看得见的地方发生：自动任务关着时，插件不会自己调模型。开了之后每次运行都写进「反思日志」，可随时暂停。余额插件看不到，所以每个开关默认关。',
    children: [modeRow, list],
    cls: opts.wide ? 'wide' : ''
  });
  card.appendChild(
    h('div', {
      class: 'card-hint',
      text: st.lastAutoAt ? `上次自动运行：${st.lastAutoWhat || ''} · ${relTime(st.lastAutoAt)}` : '还没自动跑过。'
    })
  );
  return card;
}

function viewDocs(wb) {
  const box = h('div', { class: 'docs-wrap' });
  const grid = h('div', { class: 'docs-2col' });
  const leftCol = h('div', { class: 'docs-col' });
  const rightCol = h('div', { class: 'docs-col' });
  grid.appendChild(leftCol);
  grid.appendChild(rightCol);
  box.appendChild(grid);

  const docs = (wb.state.docs && wb.state.docs.documents) || [];
  const pending = (wb.state.docs && wb.state.docs.pending) || [];
  const pendingSet = new Set(pending.map((d) => d.id));
  const dstats = (wb.state.docs && wb.state.docs.stats) || null;

  /* 左列 1：正在读的那篇（没有选中就给空态） */
  const r = wb.state.reading;
  let readCard;
  if (r) {
    const acts = h('div', { class: 'card-acts' });
    acts.appendChild(
      ui.button('收起', {
        variant: 'ghost',
        size: 'tiny',
        onclick: () => {
          wb.state.reading = null;
          wb.render();
        }
      })
    );
    acts.appendChild(
      ui.button('删除', {
        variant: 'danger',
        size: 'tiny',
        title: '删除这篇原文：原文和它的切片会一起删掉',
        onclick: () => docsDeleteDoc(wb, r)
      })
    );
    const chunkN = r.chunkCount ?? (Array.isArray(r.chunks) ? r.chunks.length : (r.chunks || 0));
    const meta = h('div', { class: 'card-hint' });
    meta.appendChild(h('span', { text: fmtStamp(r.created_at) + ' · ' }));
    meta.appendChild(ui.num(r.bytes || 0, { text: (r.bytes || 0) + ' B', title: '原文字节数' }));
    meta.appendChild(h('span', { text: ' · ' }));
    meta.appendChild(ui.num(chunkN, { text: chunkN + ' 段', title: '切片数' }));
    if (r.source) meta.appendChild(h('span', { text: ' · ' + r.source }));
    readCard = ui.card({
      title: r.title || '(无题)',
      right: acts,
      children: [meta, ui.pre(String(r.text || '').slice(0, 12000))]
    });
  } else {
    readCard = ui.card({
      title: '看内容',
      cls: 'docs-empty',
      children: [ui.empty('点右边任意一篇，原文会显示在这里。', { hint: '这一页只放原文；要变成记忆点还得先提炼。' })]
    });
  }
  leftCol.appendChild(readCard);

  /* 左列 2：待提炼（还没被 agent 提炼成记忆点的原文） */
  const pendList = ui.list(
    pending.map((d) =>
      ui.row({
        cls: 'doc-row',
        on: !!(wb.state.reading && wb.state.reading.id === d.id),
        title: '点一下看原文',
        onclick: () => docsOpenDoc(wb, d),
        children: [
          h('div', { class: 'doc-main' }, [
            h('div', { class: 'doc-title' }, [h('span', { text: d.title || '(无题)' })]),
            (() => {
              const m = h('div', { class: 'doc-meta' });
              m.appendChild(ui.num(d.bytes || 0, { text: (d.bytes || 0) + ' B', title: '原文字节数' }));
              m.appendChild(h('span', { text: ' · ' }));
              m.appendChild(ui.num(d.chunks || 0, { text: (d.chunks || 0) + ' 段', title: '切片数' }));
              m.appendChild(h('span', { text: ' · ' + fmtStamp(d.created_at) }));
              return m;
            })()
          ])
        ]
      })
    ),
    { cls: 'doc-list' }
  );
  const pendCard = ui.card({
    title: '待提炼',
    right: ui.chip(pending.length + ' 篇', { tone: pending.length ? 'live' : '', warn: pending.length > 0 }),
    hint: '点一篇看原文。整理完由 agent 标 done，就不会重复读它。',
    children: [
      pending.length
        ? pendList
        : ui.empty('当前没有待提炼的资料。', { hint: '新喂进来的原文会先进这个队列，提炼过就离开。' })
    ]
  });
  leftCol.appendChild(pendCard);

  /* 左列 3：喂原文（本页唯一 primary） */
  const feedCard = docsFeedCard(wb);
  leftCol.appendChild(feedCard);

  /* 右列：全部资料 */
  const sortSeg = ui.seg(
    [
      { id: 'new', label: '新→旧', title: '按入库时间倒序' },
      { id: 'old', label: '旧→新', title: '按入库时间正序' },
      { id: 'title', label: '按标题', title: '按标题拼音排序' },
      { id: 'pending', label: '待提炼优先', title: '没提炼的排前面' }
    ],
    {
      value: wb.state.docSort || 'new',
      aria: '资料排序',
      onchange: (id) => {
        wb.state.docSort = id;
        wb.render();
      }
    }
  );

  const rows = [...docs];
  const sortKey = wb.state.docSort || 'new';
  if (sortKey === 'old') rows.sort((x, y) => (x.created_at || 0) - (y.created_at || 0));
  else if (sortKey === 'title') rows.sort((x, y) => String(x.title || '').localeCompare(String(y.title || ''), 'zh'));
  else if (sortKey === 'pending') rows.sort((x, y) => (pendingSet.has(y.id) ? 1 : 0) - (pendingSet.has(x.id) ? 1 : 0) || (y.created_at || 0) - (x.created_at || 0));
  else rows.sort((x, y) => (y.created_at || 0) - (x.created_at || 0));

  const list = ui.list(rows.map((d) => docsRow(wb, d, pendingSet)), { cls: 'doc-list' });
  if (!rows.length) {
    list.appendChild(
      ui.empty('还没有资料。', { hint: '在左边「喂原文」贴一段，或让 agent 用 hui_doc_add 存进资料库。' })
    );
  }

  const bar = h('div', { class: 'doc-bar' });
  bar.appendChild(h('span', { class: 'card-hint', text: '排序' }));
  bar.appendChild(sortSeg);

  const listCard = ui.card({
    title: '全部资料',
    right: ui.chip(docs.length + ' 篇'),
    children: [
      bar,
      dstats
        ? (() => {
            const s = h('div', { class: 'card-hint' });
            s.appendChild(h('span', { text: '库内 ' }));
            s.appendChild(ui.num(dstats.chunks || 0, { text: (dstats.chunks || 0) + ' 段', title: '切片总数' }));
            s.appendChild(h('span', { text: ' · ' }));
            s.appendChild(ui.num(dstats.vectors || 0, { text: (dstats.vectors || 0) + ' 向量', title: '向量总数' }));
            s.appendChild(h('span', { text: ' · ' }));
            s.appendChild(ui.num(dstats.bytes || 0, { text: (dstats.bytes || 0) + ' B', title: '原文总字节' }));
            return s;
          })()
        : null,
      list
    ]
  });
  rightCol.appendChild(listCard);

  ui.reveal(box, [readCard, pendCard, feedCard, listCard], { max: 6 });
  return box;
}

function renderRail(wb) {
  const rail = h('div', { class: 'hui-rail' });
  const cur = wb.state.space || {};
  const head = h('div', { class: 'rail-head' });
  const headText = h('div', {});
  headText.appendChild(h('div', { class: 'rail-title', text: cur.name || '记忆空间' }));
  const st = wb.state.status || {};
  const nUnits = (st.stats && st.stats.units) || (wb.state.graph && wb.state.graph.nodes ? wb.state.graph.nodes.length : 0);
  const nLinks = (st.stats && st.stats.links) || (wb.state.graph && wb.state.graph.edges ? wb.state.graph.edges.length : 0);
  const sub = h('div', { class: 'rail-sub' });
  sub.appendChild(ui.num(nUnits, { text: nUnits + ' 单元', title: '记忆单元数' }));
  sub.appendChild(h('span', { text: ' · ' }));
  sub.appendChild(ui.num(nLinks, { text: nLinks + ' 连接', title: '连接数' }));
  headText.appendChild(sub);
  head.appendChild(headText);
  head.appendChild(
    h('button', {
      class: 'rail-close',
      title: '收起右栏（顶栏 ▤ 可再打开）',
      'aria-label': '收起右栏（顶栏 ▤ 可再打开）',
      text: '✕',
      onclick: () => {
        wb.state.railOpen = false;
        writeStore('hui-memory:rail-open', '0');
        wb.render();
      }
    })
  );
  rail.appendChild(head);

  /* 非星图页：一句说明 */
  if (wb.state.tab !== 'graph') {
    const tips = {
      memory: '点一行看它的原文、权重和邻居。状态列点顶部筛选。',
      soul: '自述会被原样注入；预算和审核决定我改它的成本。',
      provider: '本机 Ollama 的地址与嵌入模型；换模型后要重建向量。',
      docs: '你喂的原文在这里，要变成记忆点得先提炼。',
      reflect: '把碎点收拢：合并重复、清沉底点、记没闭合的问题。'
    };
    const tip = h('div', { class: 'rail-block' });
    tip.appendChild(h('div', { class: 'rail-h', text: '这一页' }));
    tip.appendChild(h('div', { class: 'card-hint', text: tips[wb.state.tab] || '切换页签看不同视图。' }));
    rail.appendChild(tip);
  }

  /* 星图：分区信息 */
  if (wb.state.tab === 'graph') {
    const reg = wb.state.region;
    if (reg) {
      const rbox = h('div', { class: 'rail-block' });
      rbox.appendChild(h('div', { class: 'rail-h', text: reg.key ? `副核心 · ${reg.label}` : '主核心 · 全部记忆' }));
      const regHint = h('div', { class: 'card-hint' });
      regHint.appendChild(ui.num(reg.size || 0, { text: (reg.size || 0) + ' 条记忆', title: '该分区记忆条数' }));
      if (reg.keywords && reg.keywords.length) {
        regHint.appendChild(h('span', { text: ' · ' + reg.keywords.join(' / ') }));
      }
      rbox.appendChild(regHint);
      const rows = h('div', { class: 'rail-region' });
      const all = (wb.state.graph && wb.state.graph.nodes) || [];
      const ids = reg.key ? reg.ids || [] : all.map((n) => n.id);
      ids.slice(0, 14).forEach((id) => {
        const u = all.find((n) => n.id === id);
        if (!u) return;
        rows.appendChild(
          h('div', { class: 'rg-row', onclick: () => wb.select(u.id, 'detail') }, [
            h('span', { class: 'rg-dot', style: { background: reg.color || '#fff' } }),
            h('span', { class: 'rg-claim', text: u.claim, title: u.claim }),
            ui.num(Number(u.strength) || 0, { cls: 'rg-s', text: (Number(u.strength) || 0).toFixed(2), title: '强度' })
          ])
        );
      });
      rbox.appendChild(rows);
      rbox.appendChild(
        ui.button('收起', {
          size: 'tiny',
          onclick: () => {
            wb.state.region = null;
            wb.render();
          }
        })
      );
      rail.appendChild(rbox);
    }
  }

  /* 选中一条记忆：详情 */
  const det = wb.state.detail;
  if (det) {
    const box = h('div', { class: 'rail-block' });
    const top = h('div', { class: 'rail-h' });
    top.appendChild(h('span', { text: '这一条' }));
    top.appendChild(
      h('button', {
        class: 'rail-close',
        title: '取消选中',
        'aria-label': '取消选中',
        text: '✕',
        onclick: () => {
          wb.state.detail = null;
          if (wb.scene && wb.scene.clearFocus) wb.scene.clearFocus();
          wb.refreshRail();
        }
      })
    );
    box.appendChild(top);
    box.appendChild(h('div', { class: 'rail-claim', text: det.claim }));
    const meta = h('div', { class: 'card-hint' });
    meta.appendChild(statusChip(det));
    meta.appendChild(
      h('span', {
        text:
          ' · s=' + (Number(det.strength || 0).toFixed(2)) +
          ' · 情绪 ' + (det.emotion > 0 ? '+' : '') + det.emotion +
          (det.anchored ? ' · 锚定' : '')
      })
    );
    box.appendChild(meta);
    const whyBox = h('div', { class: 'why-box' });
    whyBox.appendChild(
      ui.button('为什么在这儿', {
        variant: 'ghost',
        size: 'tiny',
        title: '这条为什么还在、什么时候会沉',
        onclick: async () => {
          try {
            const r = await wb.api('/hui-memory/why?id=' + encodeURIComponent(det.id));
            if (!r || !r.ok) throw new Error((r && r.error) || 'no data');
            clear(whyBox);
            whyBox.appendChild(h('div', { class: 'why-line', text: r.why || '' }));
            whyBox.appendChild(h('div', { class: 'why-line dim', text: 'λeff ' + r.lambdaEff + '/h · 干扰 ' + Math.round((r.interference || 0) * 100) + '% · ' + r.degree + ' 条连接 · ' + r.daysSinceSeen + ' 天没被提起' }));
            whyBox.appendChild(h('div', { class: 'why-line dim', text: (r.daysToSink > 0 ? '按现在速度 ' + r.daysToSink + ' 天后沉到底' : '已经在底上了') + ' · 当前 s=' + r.strengthNow }));
            whyBox.appendChild(h('div', { class: 'why-line dim', text: '最近被用 ' + (r.recentObservations || []).length + ' 次 · 回放记录 ' + (r.recentReceipts || []).length + ' 条' }));
          } catch (err) {
            whyBox.appendChild(h('div', { class: 'why-line bad', text: '读不到：' + (err && err.message ? err.message : err) }));
          }
        }
      })
    );
    box.appendChild(whyBox);
    if (det.body) box.appendChild(ui.pre(String(det.body).slice(0, 900)));
    const nb = det.neighbors || [];
    if (nb.length) {
      box.appendChild(h('div', { class: 'rail-h', text: `邻居 ${nb.length}` }));
      const nbBox = h('div', { class: 'rail-region' });
      for (const n of nb.slice(0, 6)) {
        nbBox.appendChild(
          h('div', { class: 'rg-row', onclick: () => wb.select(n.id, 'detail') }, [
            h('span', { class: 'rg-claim', text: n.claim || n.id, title: n.claim || n.id }),
            ui.num(Number(n.w) || 0, { cls: 'rg-s', text: (Number(n.w) || 0).toFixed(2), title: '连接权重' })
          ])
        );
      }
      box.appendChild(nbBox);
    }
    rail.appendChild(box);
  } else if (wb.state.tab === 'graph' && !wb.state.region) {
    rail.appendChild(
      h('div', { class: 'rail-ph', text: '点一颗星看它的原文、权重和邻居；圈住一片看分区。' })
    );
  }

  /* 星图操作：右栏是辅助区，一律默认态（不给 primary） */
  if (wb.state.tab === 'graph') {
    const ops = h('div', { class: 'rail-block ops' });
    ops.appendChild(h('div', { class: 'rail-h', text: '操作' }));
    ops.appendChild(
      ui.button('复位拖动', {
        title: '把拖过的记忆点放回算法位置（区心本来就固定）',
        onclick: () => {
          wb.resetNodePos();
          wb.toast('已复位');
        }
      })
    );
    ops.appendChild(
      ui.button('回放一轮（试算）', {
        title: '只算不写：看这一轮回放会怎么改权重',
        onclick: async () => {
          const r = await wb.api('/hui-memory/replay', { method: 'POST', body: { dryRun: true } });
          wb.toast(r.ok ? `试算完成 · ${(r.changes || []).length} 处变更` : r.error || '失败');
          wb.reload();
        }
      })
    );
    ops.appendChild(
      ui.button('重建向量', {
        title: '换了嵌入模型或维度不对时，全库重算向量',
        onclick: async () => {
          wb.toast('正在重建…');
          const r = await wb.api('/hui-memory/embed', { method: 'POST', body: { force: true } });
          wb.toast(r.ok ? `已重建 ${r.filled} 条` : r.error || '失败');
          wb.reload();
        }
      })
    );
    rail.appendChild(ops);
  }

  return rail;
}

function fmtBytes(n) {
  const v = Number(n) || 0;
  if (v < 1024) return v + ' B';
  if (v < 1024 * 1024) return (v / 1024).toFixed(1) + ' KB';
  return (v / 1024 / 1024).toFixed(2) + ' MB';
}

function soulFoot(...nodes) {
  const f = document.createDocumentFragment();
  for (const n of nodes) if (n) f.appendChild(n);
  return f;
}

function soulSegPick(host, index) {
  if (!host) return host;
  const items = host.querySelectorAll('.hui-seg-item');
  for (let i = 0; i < items.length; i++) {
    const on = i === index;
    items[i].classList.toggle('on', on);
    items[i].setAttribute('aria-selected', on ? 'true' : 'false');
  }
  ui.segMove(host);
  return host;
}

function replayT(t) {
  if (t === 'err' || t === 'ok' || t === 'warn' || t === 'start' || t === 'step') return t;
  return 'step';
}

function replayHasCount(v) {
  return v !== null && v !== undefined;
}

function replayCountCell(label, value) {
  const n = Number(value);
  return ui.stat(label, Number.isFinite(n) ? n : '—');
}

function replayNumCell(label, value) {
  const n = Number(value);
  return ui.num(Number.isFinite(n) ? n : '?', { title: label });
}

function reflectChip(r) {
  return ui.chip(`${r.id} · ${r.detail}`, { warn: true });
}

function reflectNumCell(label, value) {
  return ui.stat(label, value);
}

function reflectStatCell(label, value) {
  return ui.stat(label, value);
}

function reflectAppliedCount(r, op, key) {
  const a = r.applied;
  if (Array.isArray(a)) return a.filter((x) => x && x.op === op).length;
  return Number((a || {})[key]) || 0;
}

function reflectLoopDate(l) {
  return new Date(Number(l.created_at) || Date.now()).toLocaleDateString('zh-CN');
}

function reflectTimeVal(v) {
  return String(v == null ? '' : v).trim();
}

function reflectDreamView(r) {
  const out = h('div', { class: 'dream-out' });
  if (!r) {
    out.appendChild(ui.empty('还没跑过反思', { hint: '点下面「试算（只出建议）」看看会收拢哪些点；确认后才用「应用（落库）」。' }));
    return out;
  }
  const merges = r.merges || [];
  const forgotten = r.forgotten || [];
  const longClaims = r.longClaims || [];
  const sizeOf = (v) => (Array.isArray(v) ? v.length : Number(v) || 0);

  const stats = h('div', { class: 'dream-stats' });
  const cellMerges = reflectNumCell('可合并（簇）', merges.length);
  const cellForgot = reflectNumCell('可遗忘（条）', forgotten.length);
  const cellLong = reflectNumCell('长主张（条）', longClaims.length);
  stats.appendChild(cellMerges);
  stats.appendChild(cellForgot);
  stats.appendChild(cellLong);
  out.appendChild(stats);
  ui.countTo(cellMerges, merges.length);
  ui.countTo(cellForgot, forgotten.length);
  ui.countTo(cellLong, longClaims.length);

  const list = h('div', { class: 'dream-list' });
  for (const m of merges) {
    const absorbed = sizeOf(m.absorbed);
    list.appendChild(
      ui.row({
        cls: 'dream-row',
        title: m.claim,
        children: [h('span', { class: 'dr-t', text: m.claim }), ui.chip('候选合并 · 并入 ' + absorbed + ' 条', { cls: 'dr-d' })]
      })
    );
  }
  for (const f of forgotten) {
    list.appendChild(
      ui.row({
        cls: 'dream-row dim',
        title: f.claim,
        children: [
          h('span', { class: 'dr-t', text: f.claim }),
          ui.chip('沉底遗忘', { tone: 'deep', cls: 'dr-d' }),
          h('span', { class: 'dr-d', text: '强度 ' }),
          ui.num(Number(f.strength).toFixed(2), { title: '当前强度：越暗越沉' }),
          h('span', { class: 'dr-d', text: ` · ${f.days} 天没被想起` })
        ]
      })
    );
  }
  for (const lc of longClaims) {
    list.appendChild(
      ui.row({
        cls: 'dream-row',
        title: lc.claim,
        children: [
          h('span', { class: 'dr-t', text: lc.claim }),
          ui.chip('主张过长', { warn: true, cls: 'dr-d' }),
          ui.num(lc.len, { title: '主张字节数' })
        ]
      })
    );
  }
  if (!list.children.length) list.appendChild(ui.empty('这一轮没有要收拢的点', { hint: '语义重复、沉底、过长都归零；下一轮再跑会重新算。' }));
  out.appendChild(list);

  if (r.applied) {
    const nMerged = reflectAppliedCount(r, 'merge', 'merged');
    const nTomb = reflectAppliedCount(r, 'tombstone', 'tombstoned');
    const line = h('div', { class: 'card-foot' });
    line.appendChild(h('span', { class: 'card-hint', text: '已落库：合并' }));
    line.appendChild(ui.num(nMerged, { title: '本轮被合并掉的条数' }));
    line.appendChild(h('span', { class: 'card-hint', text: '· 遗忘' }));
    line.appendChild(ui.num(nTomb, { title: '本轮立碑遗忘的条数' }));
    out.appendChild(line);
  }
  return out;
}

function docsOpenDoc(wb, d) {
  return wb.api('/hui-memory/doc-get?id=' + encodeURIComponent(d.id)).then((out) => {
    if (!out.ok) {
      wb.toast(out.error || '读取失败');
      return;
    }
    wb.state.reading = out.document || out.doc || d;
    if (!wb.state.reading.text && d.preview) wb.state.reading.text = d.preview;
    wb.render();
  });
}

function docsDeleteDoc(wb, d) {
  return wb.modal({
    title: '删除「' + (d.title || '这篇文章') + '」？',
    note: '原文和它的切片会一起删掉，不可恢复。',
    fields: [],
    confirmText: '确认删除',
    onSubmit: async () => {
      const out = await wb.api('/hui-memory/doc-delete', { method: 'POST', body: { id: d.id } });
      if (!out.ok) {
        wb.toast(out.error || '删除失败');
        return false;
      }
      if (wb.state.reading && wb.state.reading.id === d.id) wb.state.reading = null;
      wb.toast('已删除');
      await wb.reloadDocs();
      wb.render();
    }
  });
}

function docsRow(wb, d, pendingSet) {
  const main = h('div', { class: 'doc-main' });
  const t = h('div', { class: 'doc-title' });
  t.appendChild(h('span', { text: d.title || '(无题)' }));
  if (pendingSet.has(d.id)) t.appendChild(h('span', { class: 'doc-tag', text: '待提炼' }));
  main.appendChild(t);
  const meta = h('div', { class: 'doc-meta' });
  meta.appendChild(ui.num(d.bytes || 0, { text: (d.bytes || 0) + ' B', title: '原文字节数' }));
  meta.appendChild(h('span', { text: ' · ' }));
  meta.appendChild(ui.num(d.chunks || 0, { text: (d.chunks || 0) + ' 段', title: '切片数' }));
  meta.appendChild(h('span', { text: ' · ' + fmtStamp(d.created_at) }));
  main.appendChild(meta);
  return ui.row({
    cls: 'doc-row',
    on: !!(wb.state.reading && wb.state.reading.id === d.id),
    title: '点一下看原文',
    onclick: () => docsOpenDoc(wb, d),
    children: [
      main,
      ui.button('删除', {
        variant: 'danger',
        size: 'tiny',
        title: '删除「' + (d.title || '这篇') + '」：原文和切片一起删掉，不可恢复',
        onclick: (ev) => {
          ev.stopPropagation();
          docsDeleteDoc(wb, d);
        }
      })
    ]
  });
}

function docsFeedCard(wb) {
  const titleIn = ui.input({ placeholder: '标题（可留空，自动取开头）', aria: '原文标题' });
  const ta = ui.textarea({ placeholder: '把原文贴在这里…', rows: 8, aria: '原文正文' });
  const btn = ui.button('存进资料库', {
    variant: 'primary',
    title: '整段原文入库：切片与向量化由插件做，提炼成记忆点由 agent 判断',
    onclick: async (ev) => {
      if (!ta.value.trim()) {
        wb.toast('先贴点东西');
        return;
      }
      ev.currentTarget.disabled = true;
      const r = await wb.api('/hui-memory/doc-add', {
        method: 'POST',
        body: { title: titleIn.value.trim() || undefined, text: ta.value }
      });
      ev.currentTarget.disabled = false;
      wb.toast(r.ok ? (r.doc && r.doc.deduped ? '这段已经存过了' : '已存入') : r.error || '失败');
      ta.value = '';
      titleIn.value = '';
      wb.reload();
    }
  });
  return ui.card({
    title: '喂原文',
    hint: '原文整段贴进来，不加工；切片与向量化由插件做，提炼成记忆点由 agent 判断。',
    children: [
      ui.field('标题', titleIn, { hint: '留空则自动取正文开头一句' }),
      ui.field('原文', ta, { hint: '同标题视为同一篇：内容没变会跳过，变了会覆盖旧篇' })
    ],
    foot: btn
  });
}
