/* ── 3D 星图：three.js 分区轨道 + 心光/心流 ───────────────────── */

const NODE_VERT = `
attribute float size;
attribute vec3 vcolor;
attribute float alpha;
varying vec3 vColor;
varying float vAlpha;
void main(){
  vColor = vcolor;
  vAlpha = alpha;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_PointSize = size * (320.0 / max(1.0, -mv.z));
  gl_Position = projectionMatrix * mv;
}`;

const NODE_FRAG = `
varying vec3 vColor;
varying float vAlpha;
void main(){
  vec2 uv = gl_PointCoord - vec2(0.5);
  float d = length(uv);
  if (d > 0.5) discard;
  float core = smoothstep(0.5, 0.06, d);
  float glow = smoothstep(0.5, 0.0, d) * 0.55;
  float halo = smoothstep(0.5, 0.18, d) * 0.18;
  gl_FragColor = vec4(vColor, clamp(core * 0.95 + glow + halo, 0.0, 1.0) * vAlpha);
}`;

function hashSeed(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
  return h >>> 0;
}

// 不对每对节点施加斥力。分区沿 3D 球壳斐波那契分布，区内按球面体积展开，避免自转侧视塌平。
function hubPoint(i, n, radius) {
  if (n === 1) return { x: 78, y: 24, z: 54 };
  const golden = Math.PI * (3 - Math.sqrt(5));
  const yNorm = 1 - ((i + 0.5) / n) * 1.64;
  const rHoriz = Math.sqrt(Math.max(0.15, 1 - yNorm * yNorm));
  const theta = i * golden + 0.35;
  const shell = radius * (0.94 + 0.14 * ((i % 3) - 1));
  return {
    x: Math.cos(theta) * rHoriz * shell * 1.08,
    y: yNorm * shell * 0.88,
    z: Math.sin(theta) * rHoriz * shell * 1.08
  };
}

function orbitRadius(n) { return Math.min(128, 32 + Math.sqrt(n) * 12); }

function layout3d(nodes, edges, centerId, { regionOf, hubPos }) {
  const pos = new Float32Array(nodes.length * 3);
  const index = new Map(nodes.map((u, i) => [u.id, i]));
  const ordinal = new Map();
  for (const region of new Set(regionOf.values())) region.ids.forEach((id, i) => ordinal.set(id, i));
  nodes.forEach((u, i) => {
    const anchor = hubPos.get(u.id);
    if (anchor) { pos.set([anchor.x, anchor.y, anchor.z], i * 3); return; }
    const region = regionOf.get(u.id);
    const center = hubPos.get(region.hubId);
    const slot = ordinal.get(u.id);
    const count = Math.max(1, region.size);
    const uY = 1 - 2 * (((slot + 0.5) / count) * 0.86 + 0.07);
    const ringR = Math.sqrt(Math.max(0.08, 1 - uY * uY));
    const az = slot * 2.399963229728653 + (hashSeed(region.key) % 360) * Math.PI / 180;
    const rad = 24 + orbitRadius(count) * Math.cbrt((slot + 1) / count) * 0.9;
    const jitter = (((hashSeed(u.id) % 1000) / 1000) - 0.5) * 12;
    pos.set([
      center.x + Math.cos(az) * ringR * rad + jitter * 0.5,
      center.y + uY * rad * 0.9 + jitter * 0.4,
      center.z + Math.sin(az) * ringR * rad - jitter * 0.5
    ], i * 3);
  });
  const shift = new Float32Array(pos.length);
  const weights = new Float32Array(nodes.length);
  for (const edge of edges) {
    const a = index.get(edge.src), b = index.get(edge.dst);
    if (a == null || b == null || !(edge.w > 0)) continue;
    const force = edge.w * (regionOf.get(edge.src) === regionOf.get(edge.dst) ? 0.16 : 0.035);
    for (let d = 0; d < 3; d++) {
      const delta = (pos[b * 3 + d] - pos[a * 3 + d]) * force;
      shift[a * 3 + d] += delta;
      shift[b * 3 + d] -= delta;
    }
    weights[a] += edge.w;
    weights[b] += edge.w;
  }
  for (let i = 0; i < pos.length; i++) pos[i] += shift[i] / Math.max(1, weights[Math.floor(i / 3)]);
  return pos;
}

class Scene3D {
  constructor(container, opts = {}) {
    this.container = container;
    this.onBlank = opts.onBlank;
    this.onPick = opts.onPick || (() => {});
    this.onHover = opts.onHover || (() => {});
    this.data = { nodes: [], edges: [], attention: [], flow: [], center: null };
    this.rot = { x: 0.34, y: 0.52 };
    this.zoom = 1;
    this.dragging = false;
    this.auto = false;
    this.hoverNode = null;
    this.selectedId = null;
    this.manualPos = new Map();
    this.onNodeMoved = opts.onNodeMoved || (() => {});
    this._screen = [];
    this._raf = 0;
    this._build();
    this._bind();
    this._loop();
  }

  _build() {
    const w = this.container.clientWidth || 800;
    const hgt = this.container.clientHeight || 600;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    this.renderer.setSize(w, hgt, false);
    this.renderer.setClearColor(0x0a1425, 0);
    this.reducedMotion = !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    this.canvas = this.renderer.domElement;
    this.container.appendChild(this.canvas);

    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.FogExp2(0x0b172d, 0.001);
    this.camera = new THREE.PerspectiveCamera(52, w / hgt, 1, 3000);
    this.camera.position.set(0, 48, 330);
    this.camera.lookAt(0, 0, 0);

    this.group = new THREE.Group();
    this.scene.add(this.group);

    this.overlay = div('hui-scene-layer');
    this.tip = div('hui-tip');
    this.container.appendChild(this.overlay);
    this.container.appendChild(this.tip);

    // 背景星尘
    const dustN = 2800;
    const dpos = new Float32Array(dustN * 3);
    for (let i = 0; i < dustN; i++) {
      const r = 380 + Math.random() * 900;
      const th = Math.random() * Math.PI * 2;
      const ph = Math.acos(2 * Math.random() - 1);
      dpos[i * 3] = r * Math.sin(ph) * Math.cos(th);
      dpos[i * 3 + 1] = r * Math.cos(ph) * 0.7;
      dpos[i * 3 + 2] = r * Math.sin(ph) * Math.sin(th);
    }
    const dg = new THREE.BufferGeometry();
    dg.setAttribute('position', new THREE.BufferAttribute(dpos, 3));
    this.dust = new THREE.Points(dg, new THREE.PointsMaterial({
      size: 2.7, color: 0x9ebdff, transparent: true, opacity: 0.62, sizeAttenuation: true, depthWrite: false
    }));
    this.scene.add(this.dust);
  }

  _bind() {
    const st = this.canvas.style;
    st.cursor = 'grab';
    let lx = 0;
    let ly = 0;
    this.canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    this.canvas.addEventListener('pointerdown', (e) => {
      this.auto = false;
      this._viewTarget = null;
      lx = e.clientX;
      ly = e.clientY;
      this.canvas.setPointerCapture(e.pointerId);
      this._downAt = { x: e.clientX, y: e.clientY };
      if (e.button === 2) {
        this.panning = { ox: this.group.position.x, oy: this.group.position.y };
        this.dragging = false;
        this.dragNode = null;
        this.canvas.style.cursor = 'grabbing';
        return;
      }
      // 区心（主核心 / 副核心）不让人拖：它们是骨架。其余记忆点可以拖走。
      const hit = this._pick(e.clientX, e.clientY);
      if (hit && !hit.virtual) {
        this.dragNode = hit;
        this._dragMoved = false;
        this.dragging = false;
        this.canvas.style.cursor = 'move';
        return;
      }
      this.dragging = true;
      this.canvas.style.cursor = 'grabbing';
    });
    this.canvas.addEventListener('pointermove', (e) => {
      if (this.panning) {
        this.group.position.x = this.panning.ox + (e.clientX - lx) * 0.6;
        this.group.position.y = this.panning.oy - (e.clientY - ly) * 0.6;
        return;
      }
      if (this.dragNode) {
        const dx = e.clientX - lx;
        const dy = e.clientY - ly;
        lx = e.clientX;
        ly = e.clientY;
        if (Math.abs(dx) + Math.abs(dy) > 1.5) this._dragMoved = true;
        if (this._dragMoved) this._moveNode(this.dragNode.id, dx, dy);
        return;
      }
      if (this.dragging) {
        const dx = e.clientX - lx;
        const dy = e.clientY - ly;
        lx = e.clientX;
        ly = e.clientY;
        this.rot.y += dx * 0.006;
        // 上下不再限位：可以一直转到球背面（360°），只在 ±π 处归一化避免数值无限增长
        this.rot.x += dy * 0.0055;
        if (this.rot.x > Math.PI) this.rot.x -= Math.PI * 2;
        if (this.rot.x < -Math.PI) this.rot.x += Math.PI * 2;
        if (this.rot.y > Math.PI) this.rot.y -= Math.PI * 2;
        if (this.rot.y < -Math.PI) this.rot.y += Math.PI * 2;
        return;
      }
      const hit = this._pick(e.clientX, e.clientY);
      if (hit !== this.hoverNode) {
        this.hoverNode = hit;
        this.onHover(hit);
        this._renderTip(hit, e.clientX, e.clientY);
        this.canvas.style.cursor = hit ? (hit.virtual ? 'pointer' : 'move') : 'grab';
      } else if (hit) this._renderTip(hit, e.clientX, e.clientY);
    });
    this.canvas.addEventListener('pointerup', (e) => {
      const moved = this._dragMoved || !!this.panning;
      this.panning = null;
      if (this._dragMoved && this.dragNode && !this.data.path) this.onNodeMoved(this.dragNode.id, this.manualPos.get(this.dragNode.id));
      this.dragNode = null;
      this._dragMoved = false;
      this.dragging = false;
      this.canvas.style.cursor = 'grab';
      if (moved) return;
      if (this._downAt && Math.hypot(e.clientX - this._downAt.x, e.clientY - this._downAt.y) < 5) {
        const hit = this._pick(e.clientX, e.clientY);
        if (hit) {
          this.selectedId = hit.id;
          this.onPick(hit);
        } else this.onBlank?.();
      }
    });
    this.canvas.addEventListener('pointercancel', () => {
      this.panning = this.dragNode = this._downAt = null;
      this.dragging = this._dragMoved = false;
      this.canvas.style.cursor = 'grab';
    });
    this.canvas.addEventListener('pointerleave', () => {
      this.hoverNode = null;
      this.tip.classList.remove('show');
    });
    this.canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.zoom = Math.max(0.35, Math.min(3.4, this.zoom * (e.deltaY > 0 ? 1.08 : 0.925)));
    }, { passive: false });
    this.canvas.addEventListener('dblclick', () => {
      this.resetView();
      this.auto = !this.reducedMotion;
    });
  }

  /** 取景：把镜头转到这一颗星的正前方，并让它更近一点。 */
  _focusCamera(id) {
    const list = this.nodeList || [];
    const i = list.findIndex((n) => n && n.id === id);
    if (i < 0 || !this.posArray) return;
    const dir = new THREE.Vector3(this.posArray[i * 3], this.posArray[i * 3 + 1], this.posArray[i * 3 + 2]);
    if (dir.length() < 1e-3) return;
    dir.normalize();
    const e = { x: Math.asin(Math.max(-1, Math.min(1, dir.y))), y: -Math.atan2(dir.x, dir.z) };
    // 走最短路：别绕一整圈
    let rx = e.x;
    let ry = e.y;
    while (rx - this.rot.x > Math.PI) rx -= Math.PI * 2;
    while (rx - this.rot.x < -Math.PI) rx += Math.PI * 2;
    while (ry - this.rot.y > Math.PI) ry -= Math.PI * 2;
    while (ry - this.rot.y < -Math.PI) ry += Math.PI * 2;
    this.auto = false;
    if (this.reducedMotion) {
      this.rot = { x: rx, y: ry };
      this.zoom = 1;
    } else this._viewTarget = { rx, ry, zoom: 1 };
  }

  getView() {
    return { rx: this.rot.x, ry: this.rot.y, zoom: this.zoom };
  }

  setView(v) {
    if (!v) return;
    if (Number.isFinite(v.rx)) this.rot.x = v.rx;
    if (Number.isFinite(v.ry)) this.rot.y = v.ry;
    if (Number.isFinite(v.zoom)) this.zoom = v.zoom;
  }

  /** 聚焦某颗星：它和主核心亮着，其余（含别的副核心）暗下去。传 null 复原。 */
  setFocus(id) {
    this.focusId = id || null;
    if (!id) this._viewTarget = null;
    this._applyFocus();
    if (id) this._focusCamera(id);
  }

  _applyFocus() {
    if (!this.points || !this.baseSizes || !this.baseColors) return;
    const geo = this.points.geometry;
    const sz = geo.getAttribute('size');
    const col = geo.getAttribute('color') || geo.getAttribute('vcolor');
    const al = geo.getAttribute('alpha');
    if (!sz || !col) return;
    const fid = this.focusId;
    const near = new Set(this.index?.get(fid)?.map(n => n.id));
    const attention = new Set(this.data.attention?.map(n => n.id));
    const mainId = 'hub:main';
    const list = this.nodeList || [];
    for (let i = 0; i < list.length; i += 1) {
      const node = list[i];
      const keep = node.id === mainId || node.id === this.centerId ||
        (fid ? node.id === fid || near.has(node.id) : !this.highlightOn || node.virtual || attention.has(node.id));
      sz.array[i] = this.baseSizes[i] * (!keep ? 0.42 : node.id === fid || (this.highlightOn && attention.has(node.id)) ? 1.4 : 1);
      const k = keep ? 1 : 0.26;
      col.array[i * 3] = this.baseColors[i * 3] * k;
      col.array[i * 3 + 1] = this.baseColors[i * 3 + 1] * k;
      col.array[i * 3 + 2] = this.baseColors[i * 3 + 2] * k;
      if (al) al.array[i] = keep ? this.baseAlphas[i] || 1 : (this.baseAlphas[i] || 1) * 0.4;
    }
    for (const attr of [sz, col, al]) if (attr) attr.needsUpdate = true;
    // 暗下去的时候别让标签糊住视线：只保留聚焦相关的标签
    for (const L of this.labels || []) {
      const keep = !fid || L.node.id === fid || L.node.virtual || near.has(L.node.id);
      L.el.classList.toggle('faded', !keep);
    }
  }

    _worldPerPixel() {
    const fov = (this.camera.fov * Math.PI) / 180;
    const dist = (this.camera.position.length() || 400) * (this.zoom || 1);
    const h = this.canvas.clientHeight || 900;
    return (2 * Math.tan(fov / 2) * dist) / h;
  }

  /** 拖动一颗记忆点：沿「屏幕平面」移动，区心固定不动。 */
  _moveNode(id, dx, dy) {
    const list = this.nodeList || [];
    const i = list.findIndex((n) => n && n.id === id);
    if (i < 0 || !this.posArray) return;
    const s = this._worldPerPixel();
    const m = new THREE.Matrix4().makeRotationFromEuler(this.group.rotation).invert();
    const right = new THREE.Vector3(1, 0, 0).applyMatrix4(m);
    const up = new THREE.Vector3(0, 1, 0).applyMatrix4(m);
    const nx = this.posArray[i * 3] + right.x * dx * s - up.x * dy * s;
    const ny = this.posArray[i * 3 + 1] + right.y * dx * s - up.y * dy * s;
    const nz = this.posArray[i * 3 + 2] + right.z * dx * s - up.z * dy * s;
    this.posArray[i * 3] = nx;
    this.posArray[i * 3 + 1] = ny;
    this.posArray[i * 3 + 2] = nz;
    const attr = this.points && this.points.geometry && this.points.geometry.attributes.position;
    if (attr && attr.count > i) {
      attr.setXYZ(i, nx, ny, nz);
      attr.needsUpdate = true;
    }
    if (!this.data.path) this.manualPos.set(id, { x: nx, y: ny, z: nz });
    // 拖动时只改与该点相接的线端和心流，不重建场景。
    for (const [attr, slot] of this.lineEnds.get(id) || []) {
      attr.setXYZ(slot, nx, ny, nz);
      attr.needsUpdate = true;
    }
    for (const [k, seg] of (this.flowSegs || []).entries()) {
      if (this.flowPath[k] === i) Object.assign(seg, { ax: nx, ay: ny, az: nz });
      if (this.flowPath[k + 1] === i) Object.assign(seg, { bx: nx, by: ny, bz: nz });
    }
  }

    _renderTip(node, cx, cy) {
    if (!node) {
      this.tip.classList.remove('show');
      return;
    }
    const rect = this.container.getBoundingClientRect();
    this.tip.innerHTML = '';
    if (node.virtual) {
      this.tip.appendChild(div('t', node.hubKind === 'main' ? '主核心 · 全部记忆' : `副核心 · ${node.claim}`));
      this.tip.appendChild(
        div('m', `${node.degree || 0} 条记忆${node.keywords?.length ? ` · ${node.keywords.join(' / ')}` : ''}`)
      );
    } else {
      this.tip.appendChild(div('t', node.claim));
      this.tip.appendChild(
        div('m', `${STATUS_TEXT[node.status] || node.status} · 强度 ${Number(node.strength).toFixed(2)} · ${node.degree || 0} 条连接`)
      );
    }
    this.tip.style.left = `${Math.max(6, Math.min(rect.width - 275, cx - rect.left + 14))}px`;
    this.tip.style.top = `${Math.min(rect.height - 90, Math.max(8, cy - rect.top + 12))}px`;
    this.tip.classList.add('show');
  }

  _pick(cx, cy) {
    const rect = this.container.getBoundingClientRect();
    const x = cx - rect.left;
    const y = cy - rect.top;
    let best = null;
    let bestD = 26;
    let hub = null;
    let hubD = 26;
    this._project(true);
    for (const s of this._screen) {
      const d = Math.hypot(s.x - x, s.y - y);
      const r = Math.max(12, s.r);
      if (d > r + 8) continue;
      // 点击正中时优先最近的点，避免密集分区里的真实记忆被区心遮住。
      if (s.node.virtual) {
        if (d < hubD) {
          hub = s.node;
          hubD = d;
        }
      } else if (d < bestD) {
        best = s.node;
        bestD = d;
      }
    }
    return bestD < hubD ? best : hub || best;
  }

  setData(data) {
    this.data = data || this.data;
    const nodes = this.data.nodes || [];
    const regions = graphRegions(nodes, this.data.edges, this.data.regions);
    const path = this.data.path;
    this.index = this.data.index || relationIndex(nodes, this.data.edges);
    this.lineEnds = new Map();
    if (!nodes.length) {
      this.regions = regions;
      this._clear();
      return;
    }
    const bind = (id, mesh, slot) => {
      if (!this.lineEnds.has(id)) this.lineEnds.set(id, []);
      this.lineEnds.get(id).push([mesh.geometry.attributes.position, slot]);
    };
    this._regionColor = new Map();
    for (const rg of regions.list) for (const id of rg.ids) this._regionColor.set(id, rg.color);
    this.regions = regions;

    // 主核心 + 副核心：虚拟节点，参与布局、可点、不写库
    const hubs = [];
    const hubPos = new Map();
    if (!path && regions.list.length) {
      hubs.push({
        id: 'hub:main',
        claim: '主核心',
        virtual: true,
        hubKind: 'main',
        status: 'hub',
        strength: 1,
        degree: regions.list.length,
        regionKey: null
      });
      hubPos.set('hub:main', { x: 0, y: 0, z: 0 });
      const R = 135 + 11 * regions.list.length;
      regions.list.forEach((r, i) => {
        hubs.push({
          id: r.hubId,
          claim: r.label,
          virtual: true,
          hubKind: 'region',
          status: 'hub',
          strength: Math.min(1, 0.45 + r.size / Math.max(6, nodes.length)),
          degree: r.size,
          regionKey: r.key,
          color: r.color,
          keywords: r.keywords
        });
        hubPos.set(r.hubId, hubPoint(i, regions.list.length, R));
      });
    }
    const all = nodes.concat(hubs);
    const slotOf = new Map(all.map((u, i) => [u.id, i]));
    const realCenterId = nodes.slice().sort((a, b) => (b.anchored ? 1 : 0) - (a.anchored ? 1 : 0) || b.degree - a.degree)[0]?.id;
    const centerId = hubs.length ? 'hub:main' : realCenterId;
    this.centerId = realCenterId;
    const pos = path ? new Float32Array(all.length * 3) : this.data.positions || layout3d(all, this.data.edges, centerId, { regionOf: regions.byId, hubPos });
    // 沿路径顺序展开，在窄屏中竖排，区心不作为路径的一部分。
    if (path) {
      const vertical = this.container.clientWidth < 540;
      path.ids.forEach((id, i) => {
        const along = (i / Math.max(1, path.ids.length - 1) - 0.5) * 390;
        const offset = (i % 2 ? -1 : 1) * 36;
        pos.set(vertical ? [offset, -along, 0] : [along, offset, 0], slotOf.get(id) * 3);
      });
    }
    // 手动拖过的点：位置要留住，不能被下一次布局抹掉
    if (!path) for (const [id, mp] of this.manualPos.entries()) {
      const mi = slotOf.get(id);
      if (mi === undefined) continue;
      pos[mi * 3] = mp.x;
      pos[mi * 3 + 1] = mp.y;
      pos[mi * 3 + 2] = mp.z;
    }
    this._clear();

    const attention = new Set((this.data.attention || []).map((a) => a.id));
    const colors = new Float32Array(all.length * 3);
    const sizes = new Float32Array(all.length);
    const alphas = new Float32Array(all.length);
    const tmp = new THREE.Color();
    all.forEach((u, i) => {
      const isCenter = u.id === centerId;
      const col = u.virtual ? u.color || '#ffffff' : (this._regionColor && this._regionColor.get(u.id)) || (isCenter ? '#ffffff' : STATUS_COLOR[u.status] || '#9aa3ad');
      tmp.set(col).toArray(colors, i * 3);
      if (u.virtual) {
        sizes[i] = u.hubKind === 'main' ? 135 : 52 + Math.min(22, (u.degree || 0) * 1.0);
        alphas[i] = 1;
        return;
      }
      const base = (path ? 23 : 5.5) + Math.pow(Math.max(0.05, Number(u.strength) || 0.1), 1.1) * 17;
      const scale = path ? 1 : Math.max(0.29, Math.min(1, Math.sqrt(500 / nodes.length)));
      sizes[i] = isCenter ? base + 26 : (base + Math.min(9, (u.degree || 0) * 1.1)) * scale;
      alphas[i] = u.status === 'deep' ? 0.5 : 1;
    });

    const addPoints = (position, color, size, alpha) => {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(position, 3));
      geometry.setAttribute('vcolor', new THREE.BufferAttribute(color, 3));
      geometry.setAttribute('size', new THREE.BufferAttribute(size, 1));
      geometry.setAttribute('alpha', new THREE.BufferAttribute(alpha, 1));
      const points = new THREE.Points(geometry, new THREE.ShaderMaterial({
        vertexShader: NODE_VERT, fragmentShader: NODE_FRAG,
        transparent: true, depthWrite: false, blending: THREE.AdditiveBlending
      }));
      this.group.add(points);
      return points;
    };
    this.points = addPoints(pos, colors, sizes, alphas);
    this.posArray = pos;
    this.nodeList = all;
    // 数据换了以后，原来聚焦的那颗可能已经不存在了
    if (this.focusId && !all.some((u) => u.id === this.focusId)) this.focusId = null;
    this.baseColors = colors.slice();
    this.baseAlphas = alphas.slice();
    this.baseSizes = sizes.slice();

    // 心光：额外一层脉冲光环
    const attIdx = nodes.map((u, i) => (attention.has(u.id) ? i : -1)).filter((i) => i >= 0);
    if (attIdx.length) {
      const apos = new Float32Array(attIdx.length * 3);
      const asz = new Float32Array(attIdx.length);
      const aco = new Float32Array(attIdx.length * 3);
      const aal = new Float32Array(attIdx.length);
      attIdx.forEach((i, k) => {
        apos.set(pos.subarray(i * 3, i * 3 + 3), k * 3);
        asz[k] = 44;
        tmp.set('#ffe6a8').toArray(aco, k * 3);
        aal[k] = 0.5;
      });
      this.attentionPts = addPoints(apos, aco, asz, aal);
      attIdx.forEach((i, k) => bind(all[i].id, this.attentionPts, k));
    }

    // 连线
    const idx = slotOf;
    const addLines = (positions, colors, opacity) => {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(positions), 3));
      geometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array(colors), 3));
      const lines = new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({
        vertexColors: true, transparent: true, opacity, depthWrite: false, blending: THREE.AdditiveBlending
      }));
      this.group.add(lines);
      return lines;
    };
    // 概览抽样关系线。索引与路径一直使用完整边集。
    const stride = path ? 1 : Math.max(1, Math.ceil(this.data.edges.length / 1800));
    const visible = (this.data.edges || []).filter(e => idx.has(e.src) && idx.has(e.dst) &&
      (stride === 1 || hashSeed(e.src + e.dst) % stride === 0));
    if (visible.length) {
      const linePos = new Float32Array(visible.length * 6);
      const lineCol = new Float32Array(linePos.length);
      visible.forEach((e, i) => {
        for (const [k, id] of [e.src, e.dst].entries()) {
          const j = idx.get(id) * 3, offset = i * 6 + k * 3;
          linePos.set(pos.subarray(j, j + 3), offset);
          const color = this.data.path ? '#ffdd93' : this._regionColor.get(id);
          tmp.set(color).lerp(new THREE.Color(0xd9eaff), 0.35).multiplyScalar(0.35 + e.w * 0.65).toArray(lineCol, offset);
        }
      });
      this.lines = addLines(linePos, lineCol, this.data.path ? 1 : Math.max(0.009, Math.min(0.45, 145 / visible.length)));
      visible.forEach((e, i) => {
        bind(e.src, this.lines, i * 2);
        bind(e.dst, this.lines, i * 2 + 1);
      });
    }

    // 区光环：每个副核心套两圈很淡的彩色星轨，一眼看出「这是一片区域」
    this.nebulas = new THREE.Group();
    regions.list.forEach((r, ri2) => {
      const hi = idx.get(r.hubId);
      if (hi === undefined) return;
      const col = new THREE.Color(r.color);
      const rad = orbitRadius(r.size) + 22;
      for (let k = 0; k < 2; k += 1) {
        const seg = 72;
        const arr = new Float32Array(seg * 3);
        const tiltX = k === 0 ? 0.35 : -0.55;
        const tiltY = k === 0 ? 0.2 : 1.1 + ri2 * 0.15;
        for (let i = 0; i < seg; i += 1) {
          const a = (i / seg) * Math.PI * 2;
          const x0 = Math.cos(a) * rad;
          const y0 = Math.sin(a) * rad;
          const x1 = x0 * Math.cos(tiltY) - y0 * Math.sin(tiltY) * Math.cos(tiltX);
          const y1 = y0 * Math.cos(tiltX) + x0 * Math.sin(tiltY) * 0.4;
          const z1 = y0 * Math.sin(tiltX) + x0 * Math.sin(tiltY);
          arr[i * 3] = pos[hi * 3] + x1;
          arr[i * 3 + 1] = pos[hi * 3 + 1] + y1;
          arr[i * 3 + 2] = pos[hi * 3 + 2] + z1;
        }
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.BufferAttribute(arr, 3));
        const ring = new THREE.LineLoop(geo, new THREE.LineBasicMaterial({
          color: col, transparent: true, opacity: k === 0 ? 0.16 : 0.08,
          depthWrite: false, blending: THREE.AdditiveBlending
        }));
        this.nebulas.add(ring);
      }
    });
    if (this.nebulas.children.length) this.group.add(this.nebulas);

    // 区线：主核心 → 副核心 → 区里的点（很淡，只用来「看得出这个点属于哪一区」）
    if (hubs.length) {
      const spokePos = [], spokeIds = [];
      const spokeCol = [];
      const spinePos = [];
      const spineCol = [];
      const mainIdx = idx.get('hub:main');
      const cMain = new THREE.Color('#ffd9ec');
      regions.list.forEach((r) => {
        const ri = idx.get(r.hubId);
        if (ri === undefined || mainIdx === undefined) return;
        // 主轴：主核心 → 副核心（要看得见，用区色的亮版本）
        const up = new THREE.Color(r.color).lerp(new THREE.Color('#ffffff'), 0.35);
        spinePos.push(pos[mainIdx * 3], pos[mainIdx * 3 + 1], pos[mainIdx * 3 + 2], pos[ri * 3], pos[ri * 3 + 1], pos[ri * 3 + 2]);
        spineCol.push(cMain.r, cMain.g, cMain.b, up.r, up.g, up.b);
        const c = new THREE.Color(r.color);
        const dim = new THREE.Color().setRGB(c.r * 0.5, c.g * 0.5, c.b * 0.5);
        const every = Math.max(1, Math.ceil(r.ids.length / 90));
        for (let k = 0; k < r.ids.length; k += every) {
          const id = r.ids[k];
          const mi = idx.get(id);
          if (mi === undefined) continue;
          spokeIds.push(id);
          spokePos.push(pos[ri * 3], pos[ri * 3 + 1], pos[ri * 3 + 2], pos[mi * 3], pos[mi * 3 + 1], pos[mi * 3 + 2]);
          spokeCol.push(c.r, c.g, c.b, dim.r, dim.g, dim.b);
        }
      });
      if (spokePos.length) this.hubLines = addLines(spokePos, spokeCol, Math.min(0.13, 38 / nodes.length));
      spokeIds.forEach((id, i) => bind(id, this.hubLines, i * 2 + 1));
      if (spinePos.length) this.spineLines = addLines(spinePos, spineCol, 31 / 50);
    }

    // 心流：沿最重路径的「边」跑的光点（必须落在连线上，不能钉在节点上）
    const flowPath = (this.data.flow || []).map((id) => idx.get(id)).filter((i) => i !== undefined);
    this.flowPath = flowPath;
    this.flowSegs = null;
    this.flowPhase = null;
    this.flowPer = 1;
    if (flowPath.length > 1) {
      const segs = [];
      for (let k = 0; k < flowPath.length - 1; k += 1) {
        const a = flowPath[k];
        const b = flowPath[k + 1];
        segs.push({
          ax: pos[a * 3],
          ay: pos[a * 3 + 1],
          az: pos[a * 3 + 2],
          bx: pos[b * 3],
          by: pos[b * 3 + 1],
          bz: pos[b * 3 + 2]
        });
      }
      const per = 4; // 每条边 4 个点、错开相位，连起来才像一条流动的光
      const count = segs.length * per;
      const fp = new Float32Array(count * 3);
      const fs = new Float32Array(count).fill(9);
      const fc = new Float32Array(count * 3);
      const fa = new Float32Array(count).fill(0.92);
      const phase = new Float32Array(count);
      tmp.set('#ffe9b0');
      for (let k = 0; k < count; k++) {
        phase[k] = (k % per) / per;
        const s = segs[Math.floor(k / per)];
        fp[k * 3] = s.ax;
        fp[k * 3 + 1] = s.ay;
        fp[k * 3 + 2] = s.az;
        fc[k * 3] = tmp.r;
        fc[k * 3 + 1] = tmp.g;
        fc[k * 3 + 2] = tmp.b;
      }
      this.flowSegs = segs;
      this.flowPhase = phase;
      this.flowPer = per;
      this.flowPts = addPoints(fp, fc, fs, fa);
    }

    this._makeLabels(all);
    if (this.labelsOn === false) this.setLabelsVisible(false);
    if (this.focusId || this.highlightOn) this._applyFocus();
    this._fit();
    this.auto = false;
  }

  _makeLabels(nodes, pos) {
    clear(this.overlay);
    this.labels = [];
    const hubs = nodes.filter((u) => u.virtual);
    // 每个副核心只标最强的一条，全局再挑几条连接最多的：
    // 全标出来会糊成一团，谁也读不清。
    const byId = new Map(nodes.map((u) => [u.id, u]));
    const regions = (this.regions?.list) || [];
    const rank = (u) => Number(u.strength) + (Number(u.degree) || 0) * 0.02;
    const perRegion = [];
    for (const r of regions) {
      const top = r.ids.map((id) => byId.get(id)).filter(Boolean).sort((a, b) => rank(b) - rank(a))[0];
      if (top) perRegion.push(top);
    }
    const globals = nodes
      .filter((u) => !u.virtual)
      .slice()
      .sort((a, b) => (Number(b.degree) || 0) - (Number(a.degree) || 0) || Number(b.strength) - Number(a.strength))
      .slice(0, 8);
    const picked = [];
    for (const u of [...perRegion, ...globals]) if (u && !picked.includes(u)) picked.push(u);
    for (const u of hubs) {
      const hubClass = 'hui-label hub ' + (u.hubKind === 'main' ? 'main' : '');
      const el = div(hubClass, u.claim);
      if (u.color) el.style.color = u.color;
      this.overlay.appendChild(el);
      this.labels.push({ el, i: nodes.indexOf(u), node: u });
    }
    const path = this.data.path;
    const annotated = path ? path.ids.slice(0, 24).map(id => byId.get(id)) : picked.slice(0, 16);
    for (const [num, u] of annotated.entries()) {
      const short = u.claim.length > 14 ? u.claim.slice(0, 14) + '…' : u.claim;
      const el = div('hui-label', path ? (num + 1) + ' · ' + short : short);
      this.overlay.appendChild(el);
      this.labels.push({ el, i: nodes.indexOf(u), node: u });
    }
  }

  _fit() {
    if (!this.posArray || !this.posArray.length) return;
    let maxR = 40;
    for (let i = 0; i < this.posArray.length; i += 3) {
      const r = Math.hypot(this.posArray[i], this.posArray[i + 1], this.posArray[i + 2]);
      if (r > maxR) maxR = r;
    }
    const fov = (this.camera.fov * Math.PI) / 180;
    const extent = this.data.path ? (this.container.clientWidth < 540 ? 1.5 : 1.75) : 1.1;
    const ratio = this.data.path && this.container.clientWidth < 540 ? 1 : Math.min(1.12, Math.max(0.32, this.camera.aspect));
    const dist = maxR * extent / Math.tan(fov / 2) / ratio;
    this.baseDist = Math.max(120, Math.min(1800, dist));
    this.camera.position.z = this.baseDist;
  }

  _clear() {
    clear(this.overlay);
    this.labels = [];
    for (const obj of [this.points, this.lines, this.hubLines, this.spineLines, this.nebulas, this.attentionPts, this.flowPts]) {
      if (obj) {
        this.group.remove(obj);
        obj.geometry?.dispose?.();
        obj.material?.dispose?.();
        for (const c of obj.children || []) { c.geometry?.dispose?.(); c.material?.dispose?.(); }
      }
    }
    this.points = this.lines = this.hubLines = this.spineLines = this.nebulas = this.attentionPts = this.flowPts = null;
    this.flowSegs = null;
    this.flowPhase = null;
    this.posArray = null;
    this._screen = [];
    this.nodeList = [];
  }

  resize() {
    const w = this.container.clientWidth;
    const hgt = this.container.clientHeight;
    if (!w || !hgt) return;
    this.renderer.setSize(w, hgt, false);
    this.camera.aspect = w / hgt;
    this.camera.updateProjectionMatrix();
    this._fit();
  }

  _loop() {
    const render = () => {
      this._raf = requestAnimationFrame(render);
      if (document.hidden || !this.container.clientWidth) return;
      const now = performance.now();
      const interval = this.dragging || this.dragNode || this._viewTarget ? 0 : this.reducedMotion ? 100 : 32;
      if (now - (this.lastDraw || 0) < interval) return;
      this.lastDraw = now;
      const t = this.reducedMotion ? 0 : now / 1000;
      if (this.auto) this.rot.y += 0.0011;
      this.group.rotation.x = this.rot.x;
      this.group.rotation.y = this.rot.y;
      this.dust.rotation.y = t * 0.008;
      const dist = (this.baseDist || 330) * this.zoom;
      this.camera.position.z += (dist - this.camera.position.z) * 0.12;
      this.camera.position.y = 44 + Math.sin(t * 0.18) * 6;
      this.camera.lookAt(0, 0, 0);

      // 选中高亮：只改点尺寸，不缩放整组（缩放会让点漂离节点）
      if (this.attentionPts) {
        const sz = this.attentionPts.geometry.getAttribute('size');
        if (sz) {
          const v = 13 + Math.sin(t * 2.2) * 2.2;
          for (let i = 0; i < sz.array.length; i++) sz.array[i] = v;
          sz.needsUpdate = true;
        }
      }
      // 心流光点：每帧沿各自那条边前进（点在线上，位置才是真的在走）
      if (this.flowPts && this.flowSegs && this.flowSegs.length) {
        const attr = this.flowPts.geometry.getAttribute('position');
        if (attr) {
          const arr = attr.array;
          const per = this.flowPer || 1;
          const n0 = arr.length / 3;
          for (let k = 0; k < n0; k++) {
            const s = this.flowSegs[Math.floor(k / per)];
            if (!s) continue;
            const f = (t * 0.42 + this.flowPhase[k]) % 1;
            arr[k * 3] = s.ax + (s.bx - s.ax) * f;
            arr[k * 3 + 1] = s.ay + (s.by - s.ay) * f;
            arr[k * 3 + 2] = s.az + (s.bz - s.az) * f;
          }
          attr.needsUpdate = true;
          this.flowPts.geometry.boundingSphere = null;
        }
      }

      // 相机动画：点击记忆点时把镜头转到它正面
      if (this._viewTarget) {
        const k = 0.14;
        this.rot.x += (this._viewTarget.rx - this.rot.x) * k;
        this.rot.y += (this._viewTarget.ry - this.rot.y) * k;
        if (this._viewTarget.zoom) this.zoom += (this._viewTarget.zoom - this.zoom) * k;
        if (Math.abs(this._viewTarget.rx - this.rot.x) < 0.002 && Math.abs(this._viewTarget.ry - this.rot.y) < 0.002) {
          this.rot.x = this._viewTarget.rx;
          this.rot.y = this._viewTarget.ry;
          if (this._viewTarget.zoom) this.zoom = this._viewTarget.zoom;
          this._viewTarget = null;
        }
      }

      this.renderer.render(this.scene, this.camera);
      this.canvas.huiFrames = this.renderer.info.render.frame;
      this._project();
    };
    this._raf = requestAnimationFrame(render);
  }

  _project(pick = false) {
    if (!this.nodeList || !this.nodeList.length) return;
    const w = this.container.clientWidth;
    const hgt = this.container.clientHeight;
    const base = this.baseDist || 330;
    const v = new THREE.Vector3();
    const world = new THREE.Vector3();
    this._screen.length = this.nodeList.length;
    const att = new Set((this.data.attention || []).map((a) => a.id));
    // 只有命中测试才投影所有星点，普通动画帧只更新有限个标签。
    const count = pick ? this.nodeList.length : this.labels?.length || 0;
    for (let j = 0; j < count; j++) {
      const i = pick ? j : this.labels[j].i;
      world.set(this.posArray[i * 3], this.posArray[i * 3 + 1], this.posArray[i * 3 + 2]);
      world.applyMatrix4(this.group.matrixWorld);
      v.copy(world).project(this.camera);
      const x = (v.x * 0.5 + 0.5) * w;
      const y = (-v.y * 0.5 + 0.5) * hgt;
      // 归一化景深：0 = 最近，1 = 最远
      const camDist = world.distanceTo(this.camera.position);
      const rel = Math.max(0, Math.min(1, (camDist - base * 0.45) / (base * 1.05)));
      const nd = this.nodeList[i];
      const pt = this._screen[i] ??= {};
      pt.x = x; pt.y = y; pt.rel = rel; pt.node = nd;
      pt.r = nd.virtual ? (nd.hubKind === 'main' ? 24 : 16) : 12 - rel * 5;
    }
    if (pick) return;
    const width = w;
    if (this.labels && this.labelsOn !== false) {
      const boxes = []; /* 左上海面卡占位，标签不压上去 */
      const ordered = this.labels
        .map((L) => ({ L, sp: this._screen[L.i] }))
        .filter((o) => o.sp)
        .sort((a, b) => {
          const wa = att.has(a.L.node.id) ? 1e6 : 0;
          const wb2 = att.has(b.L.node.id) ? 1e6 : 0;
          // 先按景深：前面的先占位，后面的文字分不到地方就藏起来——不再互相压字
          return Number(!!b.L.node.virtual) - Number(!!a.L.node.virtual) || wb2 - wa || a.sp.rel - b.sp.rel || (b.L.node.degree || 0) - (a.L.node.degree || 0);
        });
      for (const o of ordered) {
        const { L, sp } = o;
        const hubLabel = L.el.classList.contains('hub');
        const w = hubLabel ? Math.max(60, L.el.textContent.length * 15 + 20) : Math.max(46, L.el.textContent.length * 11.4);
        const h = hubLabel ? 30 : 22;
        const bx = sp.x - w / 2;
        const by = sp.y - sp.r - h - 3;
        const clash = boxes.some((b) => !(bx + w < b.x || bx > b.x + b.w || by + h < b.y || by > b.y + b.h));
        if ((!hubLabel && !this.data.path && width < 580) || clash || by < 8 || by > hgt - 22 || sp.x < 0 || sp.x > width) {
          L.el.style.display = 'none';
          continue;
        }
        boxes.push({ x: bx, y: by, w, h });
        L.el.style.display = '';
        const halfW = w / 2 + 6;
        const cx = Math.max(halfW, Math.min(width - halfW, sp.x));
        L.el.style.left = `${cx}px`;
        L.el.style.top = `${by + h}px`;
        const isAtt = att.has(L.node.id);
        L.el.classList.toggle('att', isAtt);
        L.el.classList.toggle('dim', !isAtt && sp.rel > 0.5);
        L.el.style.opacity = hubLabel ? '1' : String(1 - sp.rel * 0.4);
      }
    }
  }


  /* 标签总开关 */
  setLabelsVisible(on) {
    this.labelsOn = !!on;
    for (const L of this.labels || []) L.el.style.display = on ? '' : 'none';
    if (on && this._project) this._project();
  }

  /* 视角复位：回到默认 3/4 俯视立体角度 + 默认距离 */
  resetView() {
    this.rot = { x: 0.34, y: 0.52 };
    this.zoom = 1;
    if (this.group) this.group.position.set(0, 0, 0);
    this._viewTarget = null;
    this.focusId = null;
    this.setFocus(null);
  }

  /* 高亮焦点：attention 的点亮、其余压暗；再点一次复原 */
  toggleHighlight() {
    this.highlightOn = !this.highlightOn;
    this._applyFocus();
    return this.highlightOn;
  }

  focus(id) {
    if (id && !this.index?.has(id)) return false;
    this.setFocus(id);
    return true;
  }

  dispose() {
    cancelAnimationFrame(this._raf);
    this._clear();
    this.lineEnds?.clear();
    this.dust?.geometry.dispose();
    this.dust?.material.dispose();
    this.renderer?.dispose?.();
    this.canvas?.remove?.();
    this.overlay?.remove?.();
    this.tip?.remove?.();
  }
}
