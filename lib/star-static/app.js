/* 洄 · 星图浏览器端渲染（three.js，r149）。
 * 视觉编码（规格 §10 + 图2 平铺样式）：
 *   布局 = 2D 平铺：主核心（圆角框）在中心；副核心按语义分区（记忆机制/工作/代码…）
 *           各占圆周一个方位，分区名 + 圆角框 + 成员节点围绕散布；
 *   节点 = 圆点（大小=strength，颜色=emotion/status）+ claim 文字标签；
 *   连线 = 细灰线（粗细跟随 w）；
 * 交互：左键拖动平移 · 滚轮缩放 · 点击节点聚焦（右栏详情面板）。
 */
(function () {
  'use strict';

  const host = location.origin;
  const COLOR = {
    '-1': 0x5f6b82, // 中性
    0: 0x8b93a6,    // 普通
    1: 0xf2b84b,    // 重要
    2: 0xf26d6d     // 深刻
  };
  // status 着色覆盖（冲突=红、fixed/固定层=金、deep=灰蓝）
  const STATUS_COLOR = {
    conflict: 0xff5f6e,
    fixed: 0xf2c14b,
    deep: 0x5b7fb0
  };

  // ── 语义分区规则（与插件内嵌 03-regions.js 同源；这里独立一份，不改图2） ──
  const REGION_RULES = [
    ['memory', '记忆机制', ['记忆', '单元', '连接', '权重', '衰减', '召回', '回放', '焊核', '注入', '主题卡', '双链', '星图', '强度', 'strength', '成熟度', '遗忘', '观察', '助记', '候选', 'cos', '向量', '锚定', '大脑', 'soul', 'moc', '重写', '冲突']],
    ['work', '工作与交付', ['项目', '插件', '部署', '宿主', '服务器', '端口', '路由', '接口', '构建', '安装', '测试', '报错', 'bug', 'profile', '版本', '发布', '交付', '文档', '验收', '脚本', '功能']],
    ['code', '代码与工具', ['代码', '函数', 'sqlite', 'three', 'react', 'node', 'ollama', 'embedding', 'json', 'api', 'git', '命令', '渲染', '布局', 'canvas', 'webgl', '数据库', '表结构']],
    ['lang', '语言与表达', ['措辞', '措词', '语气', '语调', '口吻', '表达', '表述', '中文', '英文', '句子', '语法', '说', '解释', '语速', '用词', '结论', '依据', '讲', '铺陈', '比喻']],
    ['life', '生活区', ['吃', '饭', '睡', '猫', '天气', '家', '衣服', '买', '钱', '医院', '累', '地铁', '房', '咖啡', '外卖', '周末']],
    ['mood', '情绪与关系', ['情绪', '开心', '难过', '压力', '焦虑', '喜欢', '心疼', '温柔', '生气', '害怕', '陪伴', '想你', '害羞']],
    ['plan', '计划与待办', ['计划', '明天', '下次', '待办', '目标', '要做', '安排', '复盘', '排期', '下周', '之后', '准备']],
    ['study', '学习与资料', ['教程', '视频', '报告', '阅读', '学习', '笔记', '文章', '资料', '文档库', '抖音', 'b站']],
    ['person', '人物', ['主人', '妈妈', '爸爸', '朋友', '孩子', '他', '她', '大家']]
  ];
  const REGION_COLORS = {
    memory: '#ff5ec8',
    work: '#4dd0ff',
    code: '#a78bfa',
    lang: '#5eead4',
    life: '#ffd166',
    mood: '#ff7b8a',
    plan: '#7ee787',
    study: '#c8f58f',
    person: '#ffb86b',
    other: '#8b93a7'
  };

  function scoreRegions(text) {
    const t = String(text || '').toLowerCase();
    let best = { key: '', score: 0, rank: 99 };
    REGION_RULES.forEach(([key, , words], rank) => {
      let hit = 0;
      for (const w of words) if (t.includes(w.toLowerCase())) hit += 1;
      if (hit > 0 && (hit > best.score || (hit === best.score && rank < best.rank))) {
        best = { key, score: hit, rank };
      }
    });
    return best;
  }

  const qs = new URLSearchParams(location.search);
  const SPACE = qs.get('space') || '';
  const token = qs.get('token') || '';

  const apiUrl = (params) => {
    const p = new URLSearchParams(params);
    if (SPACE) p.set('space', SPACE);
    if (token) p.set('token', token);
    return `${host}/hui-memory/star?${p.toString()}`;
  };

  // ── 固定种子哈希：同一批点每次布局一致 ──
  function hashStr(s) {
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0) / 4294967296; // [0,1)
  }

  const el = {
    stage: document.getElementById('stage'),
    nodes: document.getElementById('stat-nodes'),
    links: document.getElementById('stat-links'),
    skipped: document.getElementById('stat-skipped'),
    space: document.getElementById('stat-space'),
    panel: document.getElementById('panel'),
    panelClaim: document.getElementById('panel-claim'),
    panelMeta: document.getElementById('panel-meta'),
    panelClose: document.getElementById('panel-close'),
    hint: document.getElementById('hint'),
    errbox: document.getElementById('errbox')
  };

  /** 页面内可见错误框 */
  function showErr(title, msg) {
    if (!el.errbox) return;
    el.errbox.hidden = false;
    el.errbox.innerHTML = `<span class="errtitle">${title}</span>\n${String(msg || '')}`;
  }
  function clearErr() {
    if (el.errbox) {
      el.errbox.hidden = true;
      el.errbox.textContent = '';
    }
  }
  window.addEventListener('error', (e) => showErr('页面错误', (e && (e.message || e.error && e.error.message)) || '未知错误'));
  window.addEventListener('unhandledrejection', (e) => showErr('异步错误', (e && e.reason && (e.reason.message || e.reason)) || '未知拒绝'));

  // 关闭按钮：脚本开的窗口可 close；不行回退历史
  {
    const backBtn = document.getElementById('btn-back');
    if (backBtn) {
      backBtn.addEventListener('click', (e) => {
        e.preventDefault();
        try { window.close(); } catch { /* 忽略 */ }
        setTimeout(() => {
          if (!window.closed && window.history.length > 1) {
            try { window.history.back(); } catch { /* fallthrough */ }
          }
        }, 120);
      });
    }
  }

  let scene, camera, renderer;
  let nodeGroup, linkGroup, labelGroup, regionGroup;
  let nodes = [], links = [];
  const nodeMap = new Map(); // id -> {sprite, node}
  let raycaster, pointer;
  let lastData = null;
  let focusTarget = null;
  const rayTargets = [];

  function clamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }
  function emotionLabel(e) {
    return { '-1': '中性', 0: '普通', 1: '重要', 2: '深刻' }[String(e)] || '普通';
  }
  function emotionColorOf(n) {
    if (STATUS_COLOR[n.status]) return STATUS_COLOR[n.status];
    const e = Number(n.emotion);
    return COLOR[e] !== undefined ? COLOR[e] : COLOR[0];
  }
  function regionColorOf(key) {
    return REGION_COLORS[key] || REGION_COLORS.other;
  }

  // ── Canvas 纹理工具 ──
  function makeTextTexture(text, opts = {}) {
    const font = opts.font || '12px "PingFang SC", "Microsoft YaHei", sans-serif';
    const color = opts.color || '#c8d2e8';
    const pad = opts.pad != null ? opts.pad : 6;
    const bg = opts.bg || 'rgba(10,12,20,.85)';
    const border = opts.border || 'rgba(255,255,255,.16)';
    const radius = opts.radius || 8;
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    ctx.font = font;
    const w = Math.ceil(ctx.measureText(text).width) + pad * 2;
    const h = Math.ceil(parseInt(font, 10) * 1.6) + pad * 2;
    canvas.width = Math.max(8, w);
    canvas.height = Math.max(8, h);
    const c2 = canvas.getContext('2d');
    c2.font = font;
    // 圆角背景（roundRect 较新，老浏览器走矩形兜底）
    c2.beginPath();
    if (typeof c2.roundRect === 'function') {
      c2.roundRect(0, 0, canvas.width, canvas.height, radius);
    } else {
      c2.rect(0, 0, canvas.width, canvas.height);
    }
    c2.fillStyle = bg;
    c2.fill();
    c2.lineWidth = 1;
    c2.strokeStyle = border;
    c2.stroke();
    c2.fillStyle = color;
    c2.textBaseline = 'middle';
    c2.fillText(text, pad, canvas.height / 2 + 1);
    const tex = new THREE.CanvasTexture(canvas);
    tex.minFilter = THREE.LinearFilter;
    tex.generateMipmaps = false;
    return { tex, aspect: canvas.width / canvas.height };
  }

  function makeDotTexture(colorHex) {
    const size = 64;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    const grad = ctx.createRadialGradient(size / 2, size / 2, 1, size / 2, size / 2, size / 2);
    grad.addColorStop(0, '#ffffff');
    grad.addColorStop(0.25, '#' + colorHex.toString(16).padStart(6, '0'));
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
    const tex = new THREE.CanvasTexture(canvas);
    tex.minFilter = THREE.LinearFilter;
    return tex;
  }

  function spriteFromTex(tex, worldH) {
    const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false });
    const sp = new THREE.Sprite(mat);
    sp.scale.set(worldH * (tex.image ? tex.image.width / tex.image.height : 1), worldH, 1);
    return sp;
  }

  // ── 布局：2D 平铺（图2 样式） ──
  function layout(data) {
    const ns = (data.nodes || []).filter((n) => n && n.id);
    // 1) 分区：语义规则 → 无命中归 other
    const assign = new Map();
    for (const n of ns) {
      const s = scoreRegions(n.claim);
      assign.set(n.id, s.key || 'other');
    }
    // 邻居多数派兜底（和插件内一致）
    const adj = new Map();
    for (const l of data.links || []) {
      if (!adj.has(l.src)) adj.set(l.src, []);
      if (!adj.has(l.dst)) adj.set(l.dst, []);
      adj.get(l.src).push(l.dst);
      adj.get(l.dst).push(l.src);
    }
    for (const n of ns) {
      if (assign.get(n.id) !== 'other') continue;
      const tally = new Map();
      for (const nid of adj.get(n.id) || []) {
        const k = assign.get(nid);
        if (k && k !== 'other') tally.set(k, (tally.get(k) || 0) + 1);
      }
      let best = null;
      for (const [k, c] of tally) if (!best || c > best[1]) best = [k, c];
      if (best) assign.set(n.id, best[0]);
    }
    // 2) 分组
    const groups = new Map();
    for (const n of ns) {
      const k = assign.get(n.id) || 'other';
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(n);
    }
    for (const list of groups.values()) list.sort((a, b) => (b.strength || 0) - (a.strength || 0));

    // 3) 主核心 = 全局 strength 最高者（fixed/anchored 优先）
    const sorted = ns.slice().sort((a, b) =>
      (b.fixed - a.fixed) || (b.anchored - a.anchored) || (b.strength - a.strength)
    );
    const core = sorted[0] || null;
    const coreIds = new Set();
    if (core) coreIds.add(core.id);
    // 与主核心同区的 top 3 也圈进主核心（图2 主核心周围有一圈）
    if (core) {
      const coreKey = assign.get(core.id);
      const same = (groups.get(coreKey) || []).filter((n) => n.id !== core.id).slice(0, 3);
      same.forEach((n) => coreIds.add(n.id));
    }

    const regionEntries = [...groups.entries()].filter(([k]) => {
      const list = groups.get(k).filter((n) => !coreIds.has(n.id));
      return list.length > 0;
    });
    const order = ['memory', 'work', 'code', 'lang', 'life', 'mood', 'plan', 'study', 'person', 'other'];
    regionEntries.sort((a, b) => {
      const ia = order.indexOf(a[0]); const ib = order.indexOf(b[0]);
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
    });

    // 4) 坐标：世界单位 = 平面像素（正交相机）
    const pos = new Map();
    const R = Math.max(320, Math.sqrt(ns.length) * 46);
    // 主核心圈
    const coreMembers = sorted.filter((n) => coreIds.has(n.id));
    coreMembers.forEach((n, i) => {
      const ang = (i / Math.max(1, coreMembers.length)) * Math.PI * 2;
      const r = i === 0 ? 0 : 52 + (hashStr(n.id) * 26);
      pos.set(n.id, { x: Math.cos(ang) * r, y: Math.sin(ang) * r });
    });

    // 副核心：圆周均匀分布
    const N = regionEntries.length;
    regionEntries.forEach(([key, list], ri) => {
      const members = list.filter((n) => !coreIds.has(n.id));
      if (!members.length) return;
      const ang = (ri / Math.max(1, N)) * Math.PI * 2 - Math.PI / 2;
      const cx = Math.cos(ang) * R;
      const cy = Math.sin(ang) * R;
      const hub = members[0];
      pos.set(hub.id, { x: cx, y: cy });
      members.slice(1).forEach((n, i) => {
        const spread = 64 + Math.min(120, members.length * 8);
        const d = spread * (0.35 + hashStr(n.id) * 0.65);
        const a = hashStr(n.id + '!') * Math.PI * 2;
        pos.set(n.id, {
          x: cx + Math.cos(a) * d,
          y: cy + Math.sin(a) * d * 0.72
        });
      });
    });
    // 兜底
    ns.forEach((n, i) => {
      if (!pos.has(n.id)) {
        const a = hashStr('_' + i) * Math.PI * 2;
        pos.set(n.id, { x: Math.cos(a) * R * 1.25, y: Math.sin(a) * R * 1.25 });
      }
    });

    const regions = regionEntries.map(([key, list]) => {
      const members = list.filter((n) => !coreIds.has(n.id));
      const hub = members[0];
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const m of members) {
        const p = pos.get(m.id);
        if (p) {
          minX = Math.min(minX, p.x); minY = Math.min(minY, p.y);
          maxX = Math.max(maxX, p.x); maxY = Math.max(maxY, p.y);
        }
      }
      const label = REGION_RULES.find(([k]) => k === key) ? REGION_RULES.find(([k]) => k === key)[1] : (key === 'other' ? '其他' : key);
      return {
        key,
        label,
        color: regionColorOf(key),
        hub,
        members,
        box: {
          x: (minX + maxX) / 2,
          y: (minY + maxY) / 2,
          w: Math.max(150, maxX - minX + 90),
          h: Math.max(64, maxY - minY + 70)
        }
      };
    });

    // 坐标写回 node
    for (const n of ns) {
      const p = pos.get(n.id);
      n.__pos = p ? { x: p.x, y: p.y } : { x: 0, y: 0 };
    }
    return { pos, regions, core, coreMembers };
  }

  function init() {
    const w = el.stage.clientWidth || window.innerWidth;
    const h = el.stage.clientHeight || window.innerHeight;

    scene = new THREE.Scene();
    scene.background = new THREE.Color(0x05060b);

    // 正交相机：2D 平铺，zoom 控制缩放
    const aspect = w / h;
    const viewH = 1000;
    camera = new THREE.OrthographicCamera(-viewH * aspect / 2, viewH * aspect / 2, viewH / 2, -viewH / 2, -100, 100);
    camera.position.set(0, 0, 50);
    camera.lookAt(0, 0, 0);
    camera.zoom = 1;
    camera.updateProjectionMatrix();

    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    renderer.setSize(w, h);
    el.stage.appendChild(renderer.domElement);

    nodeGroup = new THREE.Group();
    linkGroup = new THREE.Group();
    labelGroup = new THREE.Group();
    regionGroup = new THREE.Group();
    scene.add(linkGroup, regionGroup, nodeGroup, labelGroup);

    raycaster = new THREE.Raycaster();
    raycaster.params.Points = { threshold: 1 };
    pointer = new THREE.Vector2();

    installControls(renderer.domElement);

    renderer.domElement.addEventListener('pointerdown', onPointerDown);
    renderer.domElement.addEventListener('pointermove', onPointerMove);
    window.addEventListener('resize', onResize);
    el.panelClose.addEventListener('click', () => { el.panel.hidden = true; });

    animate();
    fetchGraph();
    setInterval(fetchGraph, 5000);
  }

  // ── 2D 平移 + 缩放 ──
  function installControls(dom) {
    const state = { tx: 0, ty: 0, zoom: 1, dragging: false, px: 0, py: 0 };
    function apply() {
      camera.zoom = state.zoom;
      camera.updateProjectionMatrix();
      camera.position.x = state.tx;
      camera.position.y = state.ty;
      camera.lookAt(state.tx, state.ty, 0);
    }
    dom.addEventListener('contextmenu', (e) => e.preventDefault());
    dom.addEventListener('pointerdown', (e) => {
      if (e.button === 0 || e.button === 2) {
        state.dragging = true;
        state.px = e.clientX; state.py = e.clientY;
      }
    });
    window.addEventListener('pointermove', (e) => {
      if (!state.dragging) return;
      const dx = e.clientX - state.px, dy = e.clientY - state.py;
      state.px = e.clientX; state.py = e.clientY;
      // 屏幕像素 → 世界单位：视口高 / (2*zoom) = 世界半高
      const worldPerPixel = (camera.top - camera.bottom) / renderer.domElement.clientHeight / camera.zoom;
      state.tx -= dx * worldPerPixel;
      state.ty += dy * worldPerPixel;
      apply();
    });
    window.addEventListener('pointerup', () => { state.dragging = false; });
    dom.addEventListener('wheel', (e) => {
      e.preventDefault();
      state.zoom = clamp(state.zoom * (1 + Math.sign(e.deltaY) * -0.1), 0.2, 6);
      apply();
    }, { passive: false });
    apply();
    window.__focusNode = (pos) => {
      state.tx = pos.x;
      state.ty = pos.y;
      apply();
    };
  }

  function onPointerDown(e) {
    const rect = renderer.domElement.getBoundingClientRect();
    pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(pointer, camera);
    const hits = raycaster.intersectObjects(rayTargets, false);
    if (hits.length) {
      const hit = hits[0].object;
      const n = hit.userData && hit.userData.node;
      if (n) {
        showPanel(n);
        if (n.__pos) window.__focusNode && window.__focusNode(n.__pos);
      }
    } else {
      el.panel.hidden = true;
    }
  }

  function onPointerMove(e) {
    const rect = renderer.domElement.getBoundingClientRect();
    pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(pointer, camera);
    const hits = raycaster.intersectObjects(rayTargets, false);
    renderer.domElement.style.cursor = hits.length ? 'pointer' : 'grab';
  }

  function onResize() {
    const w = el.stage.clientWidth || window.innerWidth;
    const h = el.stage.clientHeight || window.innerHeight;
    const aspect = w / h;
    const viewH = 1000;
    camera.left = -viewH * aspect / 2;
    camera.right = viewH * aspect / 2;
    camera.top = viewH / 2;
    camera.bottom = -viewH / 2;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h);
  }

  function showPanel(node) {
    el.panel.hidden = false;
    el.panelClaim.textContent = node.claim;
    const rows = [
      ['强度', Number(node.strength).toFixed(3)],
      ['情绪', emotionLabel(node.emotion)],
      ['状态', node.status],
      ['锚定', node.anchored ? '是' : '否'],
      ['固定层', node.fixed ? '是' : '否']
    ];
    el.panelMeta.innerHTML = rows.map(([k, v]) => `<div><span class="k">${k}</span> ${v}</div>`).join('');
    // 面板放屏幕左上固定位（2D 平铺下跟随点击位置意义不大）
    el.panel.style.left = '16px';
    el.panel.style.top = '64px';
  }

  // ── 圆角矩形边框（Line） ──
  function roundedRectLine(x, y, w, h, colorHex, radius = 12) {
    const pts = [];
    const r = Math.min(radius, w / 2, h / 2);
    const cx0 = x - w / 2 + r, cx1 = x + w / 2 - r;
    const cy0 = y - h / 2 + r, cy1 = y + h / 2 - r;
    const seg = 6;
    const arc = (cx, cy, a0, a1) => {
      for (let i = 0; i <= seg; i++) {
        const a = a0 + (a1 - a0) * i / seg;
        pts.push(new THREE.Vector3(cx + Math.cos(a) * r, cy + Math.sin(a) * r, 0));
      }
    };
    // 上边
    for (let i = 0; i <= 8; i++) pts.push(new THREE.Vector3(cx0 + (cx1 - cx0) * i / 8, y + h / 2, 0));
    arc(cx1, cy1, Math.PI / 2, 0);
    for (let i = 0; i <= 8; i++) pts.push(new THREE.Vector3(cx1 + (cx0 - cx1) * i / 8, y - h / 2, 0));
    arc(cx0, cy0, Math.PI, Math.PI * 1.5);
    const geo = new THREE.BufferGeometry().setFromPoints(pts);
    const mat = new THREE.LineBasicMaterial({ color: colorHex, transparent: true, opacity: 0.75 });
    return new THREE.Line(geo, mat);
  }

  function rebuild(data) {
    const clearGroup = (g) => {
      while (g.children.length) {
        const m = g.children[0];
        g.remove(m);
        if (m.geometry) m.geometry.dispose();
        if (m.material) {
          if (Array.isArray(m.material)) m.material.forEach((x) => x.dispose());
          else m.material.dispose();
        }
      }
    };
    clearGroup(nodeGroup);
    clearGroup(linkGroup);
    clearGroup(labelGroup);
    clearGroup(regionGroup);
    rayTargets.length = 0;
    nodeMap.clear();

    nodes = data.nodes || [];
    links = data.links || [];
    const { pos, regions, core } = layout(data);

    // 边：细灰线（w 越高越亮）
    const linePts = [];
    for (const l of links) {
      const a = pos.get(l.src);
      const b = pos.get(l.dst);
      if (!a || !b) continue;
      linePts.push(new THREE.Vector3(a.x, a.y, 0), new THREE.Vector3(b.x, b.y, 0));
    }
    if (linePts.length) {
      const geo = new THREE.BufferGeometry().setFromPoints(linePts);
      const mat = new THREE.LineBasicMaterial({ color: 0x8899ff, transparent: true, opacity: 0.22 });
      linkGroup.add(new THREE.LineSegments(geo, mat));
    }

    // 分区框 + 分区名
    for (const reg of regions) {
      const bx = reg.box.x, by = reg.box.y, bw = reg.box.w, bh = reg.box.h;
      regionGroup.add(roundedRectLine(bx, by, bw, bh, new THREE.Color(reg.color).getHex()));
      const { tex, aspect } = makeTextTexture(`◈ ${reg.label}`, {
        font: 'bold 15px "PingFang SC", "Microsoft YaHei", sans-serif',
        color: reg.color,
        bg: 'rgba(8,10,16,.88)',
        border: reg.color,
        radius: 10
      });
      const sp = spriteFromTex(tex, 26);
      sp.position.set(bx, by + bh / 2 + 20, 1);
      regionGroup.add(sp);
    }

    // 主核心框
    if (core && regions.length) {
      const coreBox = { x: 0, y: 0, w: 240, h: 130 };
      regionGroup.add(roundedRectLine(coreBox.x, coreBox.y, coreBox.w, coreBox.h, 0x9aa3ad, 16));
      const { tex, aspect } = makeTextTexture('主核心', {
        font: 'bold 15px "PingFang SC", "Microsoft YaHei", sans-serif',
        color: '#e8ecf7',
        bg: 'rgba(8,10,16,.9)',
        border: 'rgba(255,255,255,.35)',
        radius: 10
      });
      const sp = spriteFromTex(tex, 24);
      sp.position.set(coreBox.x, coreBox.y + coreBox.h / 2 + 18, 1);
      regionGroup.add(sp);
    }

    // 节点：圆点 + 文字标签
    const dotCache = new Map();
    for (const n of nodes) {
      const p = pos.get(n.id);
      if (!p) continue;
      const scale = 10 + Math.pow(clamp(Number(n.strength) || 0.05, 0.05, 1), 0.6) * 26;
      const colorHex = emotionColorOf(n);
      let dotTex = dotCache.get(colorHex);
      if (!dotTex) {
        dotTex = makeDotTexture(colorHex);
        dotCache.set(colorHex, dotTex);
      }
      const dot = spriteFromTex(dotTex, scale * 2);
      dot.position.set(p.x, p.y, 2);
      dot.userData.node = n;
      nodeGroup.add(dot);
      nodeMap.set(n.id, dot);
      rayTargets.push(dot);

      // 标签（固定层/核心节点放大字号）
      const short = String(n.claim || '').length > 12 ? String(n.claim).slice(0, 12) + '…' : String(n.claim || '');
      if (short) {
        const big = n.status === 'fixed' || n.anchored;
        const { tex, aspect } = makeTextTexture(short, {
          font: (big ? 'bold 12px' : '11px') + ' "PingFang SC", "Microsoft YaHei", sans-serif',
          color: big ? '#ffffff' : '#aab4ca',
          bg: 'rgba(6,8,14,.62)',
          border: big ? 'rgba(255,255,255,.28)' : 'rgba(255,255,255,.10)',
          radius: 6
        });
        const sp2 = spriteFromTex(tex, 20);
        sp2.position.set(p.x + scale + 8, p.y, 3);
        labelGroup.add(sp2);
      }
    }
  }

  function fetchGraph() {
    const after = lastData && lastData.meta ? lastData.meta.generatedAt : 0;
    const url = apiUrl({ after });
    fetch(url)
      .then((r) => {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      })
      .then((data) => {
        if (!data || !Array.isArray(data.nodes)) throw new Error('数据形状不对：nodes 不是数组');
        clearErr();
        if (!lastData || !after) {
          lastData = data;
          rebuild(data);
        } else {
          mergeDelta(data);
        }
        updateHud(data);
      })
      .catch((err) => {
        showErr('数据拉取失败（会自动重试）', `${url}\n${(err && err.message) || err}`);
      });
  }

  function mergeDelta(delta) {
    const incoming = delta.nodes || [];
    if (!incoming.length && !(delta.links || []).length) return;
    const nodeById = new Map((lastData.nodes || []).map((n) => [n.id, n]));
    for (const n of incoming) nodeById.set(n.id, n);
    lastData = {
      nodes: [...nodeById.values()],
      links: [...(lastData.links || [])],
      meta: delta.meta || lastData.meta,
      skipped: delta.skipped || lastData.skipped || []
    };
    rebuild(lastData);
  }

  function updateHud(data) {
    el.nodes.textContent = `节点 ${data.meta ? data.meta.nodes : (data.nodes || []).length}`;
    el.links.textContent = `连接 ${data.meta ? data.meta.links : (data.links || []).length}`;
    el.space.textContent = SPACE || (data.meta && data.meta.space) || 'default';
    const skipped = (data.skipped || []).length;
    if (skipped > 0) {
      el.skipped.hidden = false;
      el.skipped.textContent = `隔离 ${skipped}`;
      el.skipped.title = data.skipped.slice(0, 8).map((s) => `${s.field}:${s.id}`).join('\n');
    } else {
      el.skipped.hidden = true;
    }
  }

  let lastT = 0;
  function animate(t) {
    requestAnimationFrame(animate);
    const dt = lastT ? Math.min(0.05, (t - lastT) / 1000) : 0.016;
    lastT = t;
    renderer.render(scene, camera);
    void dt;
  }

  try {
    init();
  } catch (err) {
    showErr('初始化失败', (err && err.message) || String(err));
  }
})();
