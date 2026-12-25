/* ── 3D 星图：three.js 力导向 + 心光/心流 ───────────────────── */

function softDotTexture() {
  const size = 128;
  const cv = document.createElement('canvas');
  cv.width = cv.height = size;
  const ctx = cv.getContext('2d');
  const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.28, 'rgba(255,255,255,.82)');
  g.addColorStop(0.55, 'rgba(255,255,255,.28)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.Texture(cv);
  tex.needsUpdate = true;
  return tex;
}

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

/** 副核心在球面上均匀铺开（Fibonacci 球），主核心留在原点 */
function hashSeed(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
  return h >>> 0;
}

/** 固定种子的伪随机：同一批点每次布局都一样，切页签/重渲染时星图不会乱跳 */
function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hubPoint(i, n, radius) {
  if (n <= 1) return { x: 0, y: 0, z: 0 };
  const y = 1 - ((i + 0.5) * 2) / n;
  const r = Math.sqrt(Math.max(0, 1 - y * y));
  const theta = i * Math.PI * (3 - Math.sqrt(5));
  return { x: Math.cos(theta) * r * radius, y: y * radius * 0.82, z: Math.sin(theta) * r * radius };
}

/** 三体式布局：主核心在原点，副核心各占一方，普通点被自己的副核心拉着 */
function layout3d(nodes, edges, centerId, opts = {}) {
  const n = nodes.length;
  const pos = new Float32Array(n * 3);
  const idx = new Map(nodes.map((u, i) => [u.id, i]));
  const hubPos = opts.hubPos || new Map();
  const regionOf = opts.regionOf || null;
  const isHub = (u) => !!(u && u.virtual);
  const rnd = mulberry32(hashSeed(nodes.map((u) => u.id).join("|")));
  const ringOf = (u) => (u.id === centerId ? 0 : u.status === 'fixed' ? 1 : u.status === 'conflict' ? 2 : u.status === 'deep' ? 3 : 2);

  for (let i = 0; i < n; i++) {
    const u = nodes[i];
    const hp = hubPos.get(u.id);
    if (hp) {
      pos[i * 3] = hp.x;
      pos[i * 3 + 1] = hp.y;
      pos[i * 3 + 2] = hp.z;
      continue;
    }
    const region = regionOf ? regionOf.get(u.id) : null;
    const rh = region ? hubPos.get(region.hubId) : null;
    if (rh) {
      // 区内的点先在区心附近散开，力导向再把它们摊平
      const r = 24 + rnd() * 46;
      const th = rnd() * Math.PI * 2;
      const ph = Math.acos(2 * rnd() - 1);
      pos[i * 3] = rh.x + r * Math.sin(ph) * Math.cos(th);
      pos[i * 3 + 1] = rh.y + r * Math.cos(ph) * 0.82;
      pos[i * 3 + 2] = rh.z + r * Math.sin(ph) * Math.sin(th);
      continue;
    }
    const ring = ringOf(u);
    const r = ring === 0 ? 0 : ring === 1 ? 52 + rnd() * 26 : ring === 3 ? 168 + rnd() * 60 : 108 + rnd() * 54;
    const theta = rnd() * Math.PI * 2;
    const phi = Math.acos(2 * rnd() - 1);
    pos[i * 3] = r * Math.sin(phi) * Math.cos(theta);
    pos[i * 3 + 1] = r * Math.cos(phi) * 0.78;
    pos[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta);
  }

  const links = edges.map((e) => [idx.get(e.src), idx.get(e.dst), Number(e.w) || 0.2]).filter((e) => e[0] !== undefined && e[1] !== undefined);
  const center = idx.get(centerId);
  const REP = 1500;
  const ITER = n > 220 ? 70 : 120;

  for (let step = 0; step < ITER; step++) {
    // 斥力（副核心是钉死的，不参与互推，否则区与区会挤成一团）
    for (let i = 0; i < n; i++) {
      const iHub = isHub(nodes[i]);
      for (let j = i + 1; j < n; j++) {
        const jHub = isHub(nodes[j]);
        if (iHub && jHub) continue;
        let dx = pos[i * 3] - pos[j * 3];
        let dy = pos[i * 3 + 1] - pos[j * 3 + 1];
        let dz = pos[i * 3 + 2] - pos[j * 3 + 2];
        let d2 = dx * dx + dy * dy + dz * dz;
        if (d2 < 0.01) {
          dx = (rnd() - 0.5) * 2;
          dy = (rnd() - 0.5) * 2;
          dz = (rnd() - 0.5) * 2;
          d2 = 1;
        }
        const f = (iHub || jHub ? REP * 2.2 : REP) / d2;
        const d = Math.sqrt(d2);
        if (!iHub) {
          pos[i * 3] += (dx / d) * f * 0.02;
          pos[i * 3 + 1] += (dy / d) * f * 0.02;
          pos[i * 3 + 2] += (dz / d) * f * 0.02;
        }
        if (!jHub) {
          pos[j * 3] -= (dx / d) * f * 0.02;
          pos[j * 3 + 1] -= (dy / d) * f * 0.02;
          pos[j * 3 + 2] -= (dz / d) * f * 0.02;
        }
      }
    }
    // 弹簧
    for (const [a, b, w] of links) {
      const aHub = isHub(nodes[a]);
      const bHub = isHub(nodes[b]);
      if (aHub && bHub) continue;
      const dx = pos[b * 3] - pos[a * 3];
      const dy = pos[b * 3 + 1] - pos[a * 3 + 1];
      const dz = pos[b * 3 + 2] - pos[a * 3 + 2];
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1;
      // 跨区的边只保留一点点拉力：否则它会把整簇拽散，区就糊在一起了
      const ra = regionOf ? regionOf.get(nodes[a].id) : null;
      const rb = regionOf ? regionOf.get(nodes[b].id) : null;
      const cross = ra && rb && !aHub && !bHub && ra.key !== rb.key;
      const target = cross ? 150 : 34 + (1 - Math.min(1, w)) * 62;
      const f = ((d - target) / d) * (cross ? 0.012 : 0.06) * (0.4 + w);
      if (!aHub) {
        pos[a * 3] += dx * f;
        pos[a * 3 + 1] += dy * f;
        pos[a * 3 + 2] += dz * f;
      }
      if (!bHub) {
        pos[b * 3] -= dx * f;
        pos[b * 3 + 1] -= dy * f;
        pos[b * 3 + 2] -= dz * f;
      }
    }
    // 副核心的引力：每个点被自己那个区心轻轻拉住
    if (regionOf) {
      for (let i = 0; i < n; i++) {
        const u = nodes[i];
        if (isHub(u)) continue;
        const region = regionOf.get(u.id);
        const hp = region ? hubPos.get(region.hubId) : null;
        if (!hp) continue;
        const dx = hp.x - pos[i * 3];
        const dy = hp.y - pos[i * 3 + 1];
        const dz = hp.z - pos[i * 3 + 2];
        const d = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1;
        const target = 30 + (u.status === 'deep' ? 22 : 0);
        const f = ((d - target) / d) * 0.085;
        pos[i * 3] += dx * f;
        pos[i * 3 + 1] += dy * f;
        pos[i * 3 + 2] += dz * f;
      }
    }
    // 向心 + 轻压扁（更像星盘）；区心不动。
    // 有分区时，向心要「朝向自己的区心」，否则所有区会一起塌到原点。
    for (let i = 0; i < n; i++) {
      if (isHub(nodes[i])) continue;
      const region = regionOf ? regionOf.get(nodes[i].id) : null;
      const hp = region ? hubPos.get(region.hubId) : null;
      if (hp) {
        pos[i * 3] = hp.x + (pos[i * 3] - hp.x) * 0.985;
        pos[i * 3 + 1] = hp.y + (pos[i * 3 + 1] - hp.y) * 0.978;
        pos[i * 3 + 2] = hp.z + (pos[i * 3 + 2] - hp.z) * 0.985;
        continue;
      }
      pos[i * 3] *= 0.994;
      pos[i * 3 + 1] *= 0.986;
      pos[i * 3 + 2] *= 0.994;
    }
    // 中心「大脑」钉死在原点：否则斥力会把它推离中心，星图就偏了
    if (center !== undefined) {
      pos[center * 3] = 0;
      pos[center * 3 + 1] = 0;
      pos[center * 3 + 2] = 0;
    }
  }
  return pos;
}

class Scene3D {
  constructor(container, opts = {}) {
    this.container = container;
    this.onPick = opts.onPick || (() => {});
    this.onHover = opts.onHover || (() => {});
    this.data = { nodes: [], edges: [], attention: [], flow: [], center: null };
    this.rot = { x: -0.18, y: 0.4 };
    this.zoom = 1;
    this.dragging = false;
    this.auto = true;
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
    this.renderer.setClearColor(0x040405, 1);
    this.canvas = this.renderer.domElement;
    this.container.appendChild(this.canvas);

    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.FogExp2(0x040405, 0.0034);
    this.camera = new THREE.PerspectiveCamera(52, w / hgt, 1, 3000);
    this.camera.position.set(0, 30, 330);
    this.camera.lookAt(0, 0, 0);

    this.group = new THREE.Group();
    this.scene.add(this.group);

    this.overlay = h('div', { class: 'hui-scene-layer' });
    this.tip = h('div', { class: 'hui-tip' });
    this.container.appendChild(this.overlay);
    this.container.appendChild(this.tip);

    // 背景星尘
    const dustN = 900;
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
      size: 1.6, color: 0x8fa6ff, transparent: true, opacity: 0.45, sizeAttenuation: true, depthWrite: false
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
      } else if (hit) {
        this._renderTip(hit, e.clientX, e.clientY);
      }
    });
    this.canvas.addEventListener('pointerup', (e) => {
      const moved = this._dragMoved;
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
        }
      }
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
      this.rot = { x: -0.18, y: 0.4 };
      this.zoom = 1;
      this.auto = true;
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
    const q = new THREE.Quaternion().setFromUnitVectors(dir, new THREE.Vector3(0, 0, 1));
    const e = new THREE.Euler().setFromQuaternion(q, 'XYZ');
    // 走最短路：别绕一整圈
    let rx = e.x;
    let ry = e.y;
    while (rx - this.rot.x > Math.PI) rx -= Math.PI * 2;
    while (rx - this.rot.x < -Math.PI) rx += Math.PI * 2;
    while (ry - this.rot.y > Math.PI) ry -= Math.PI * 2;
    while (ry - this.rot.y < -Math.PI) ry += Math.PI * 2;
    this.rot.x = rx;
    this.rot.y = ry;
    this.zoom = 1.2;
    this._viewTarget = { rx, ry, zoom: 1.2 };
    this.auto = false;
    if (this.group) {
      this.group.rotation.x = rx;
      this.group.rotation.y = ry;
    }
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
    const mainId = 'hub:main';
    const list = this.nodeList || [];
    for (let i = 0; i < list.length; i += 1) {
      const node = list[i];
      const keep = !fid || node.id === fid || node.id === mainId || node.id === this.centerId;
      sz.array[i] = keep ? this.baseSizes[i] : this.baseSizes[i] * 0.42;
      const k = keep ? 1 : 0.26;
      col.array[i * 3] = this.baseColors[i * 3] * k;
      col.array[i * 3 + 1] = this.baseColors[i * 3 + 1] * k;
      col.array[i * 3 + 2] = this.baseColors[i * 3 + 2] * k;
      if (al) al.array[i] = keep ? this.baseAlphas[i] || 1 : (this.baseAlphas[i] || 1) * 0.4;
    }
    for (const attr of [sz, col, al]) if (attr) attr.needsUpdate = true;
    // 暗下去的时候别让标签糊住视线：只保留聚焦相关的标签
    for (const L of this.labels || []) {
      const keep = !fid || L.node.id === fid || L.node.virtual;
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
    this.manualPos.set(id, { x: nx, y: ny, z: nz });
    this.onNodeMoved(id, { x: nx, y: ny, z: nz });
  }

    _renderTip(node, cx, cy) {
    if (!node) {
      this.tip.classList.remove('show');
      return;
    }
    const rect = this.container.getBoundingClientRect();
    this.tip.innerHTML = '';
    if (node.virtual) {
      this.tip.appendChild(h('div', { class: 't', text: node.hubKind === 'main' ? '主核心 · 全部记忆' : `副核心 · ${node.claim}` }));
      this.tip.appendChild(
        h('div', {
          class: 'm',
          text: `${node.degree || 0} 条记忆${node.keywords && node.keywords.length ? ` · ${node.keywords.join(' / ')}` : ''}`
        })
      );
    } else {
      this.tip.appendChild(h('div', { class: 't', text: node.claim }));
      this.tip.appendChild(
        h('div', {
          class: 'm',
          text: `${STATUS_TEXT[node.status] || node.status} · 强度 ${Number(node.strength).toFixed(2)} · ${node.degree || 0} 条连接`
        })
      );
    }
    this.tip.style.left = `${Math.min(rect.width - 280, Math.max(8, cx - rect.left + 14))}px`;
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
    for (const s of this._screen) {
      const d = Math.hypot(s.x - x, s.y - y);
      const r = Math.max(12, s.r);
      if (d > r + 8) continue;
      // 区心优先：点在副核心附近时，别把它的成员抢走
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
    return hub || best;
  }

  /** 数据驱动的分区（k-means 出来的区名与成员）→ 与 buildRegions 同形状。 */
  _regionsFromData(list) {
    const byId = new Map();
    const out = [];
    list.forEach((r, i) => {
      const key = r.key || 'r' + i;
      const palette = Object.values(REGION_COLORS);
      const color = REGION_COLORS[key] || palette[i % palette.length] || '#8b93a7';
      const ids = (r.units || r.ids || []).slice();
      const item = { key, label: r.name || r.label || key, color, ids, size: ids.length, keywords: r.keywords || [] };
      out.push(item);
      for (const id of ids) byId.set(id, item);
    });
    return { list: out, byId, byKey: new Map(out.map((r) => [r.key, r])) };
  }

  setData(data) {
    this.data = data || this.data;
    if (!this.data.nodes || !this.data.nodes.length) {
      this._clear();
      return;
    }
    const nodes = this.data.nodes;
    const regions = this.data.regions && this.data.regions.length
      ? this._regionsFromData(this.data.regions)
      : buildRegions(nodes, this.data.edges || []);
    this._regionColor = new Map();
    for (const rg of regions.list) for (const id of rg.ids) this._regionColor.set(id, rg.color);
    this.regions = regions;

    // 主核心 + 副核心：虚拟节点，参与布局、可点、不写库
    const hubs = [];
    const hubPos = new Map();
    if (regions.list.length) {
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
      const R = regions.list.length > 1 ? 132 + regions.list.length * 16 : 0;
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
    const pos = layout3d(all, this.data.edges, centerId, { regionOf: regions.byId, hubPos });
    // 手动拖过的点：位置要留住，不能被下一次布局抹掉
    for (const [id, mp] of this.manualPos.entries()) {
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
      tmp.set(col);
      colors[i * 3] = tmp.r;
      colors[i * 3 + 1] = tmp.g;
      colors[i * 3 + 2] = tmp.b;
      if (u.virtual) {
        sizes[i] = u.hubKind === 'main' ? 98 : 52 + Math.min(22, (u.degree || 0) * 1.0);
        alphas[i] = 1;
        return;
      }
      const base = 5.5 + Math.pow(Math.max(0.05, Number(u.strength) || 0.1), 1.1) * 17;
      sizes[i] = isCenter ? base + 26 : base + Math.min(9, (u.degree || 0) * 1.1);
      alphas[i] = u.status === 'deep' ? 0.5 : 1;
    });

    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('vcolor', new THREE.BufferAttribute(colors, 3));
    g.setAttribute('size', new THREE.BufferAttribute(sizes, 1));
    g.setAttribute('alpha', new THREE.BufferAttribute(alphas, 1));
    this.points = new THREE.Points(g, new THREE.ShaderMaterial({
      vertexShader: NODE_VERT, fragmentShader: NODE_FRAG,
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending
    }));
    this.group.add(this.points);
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
        apos[k * 3] = pos[i * 3];
        apos[k * 3 + 1] = pos[i * 3 + 1];
        apos[k * 3 + 2] = pos[i * 3 + 2];
        asz[k] = 44;
        tmp.set('#ffe6a8');
        aco[k * 3] = tmp.r;
        aco[k * 3 + 1] = tmp.g;
        aco[k * 3 + 2] = tmp.b;
        aal[k] = 0.5;
      });
      const ag = new THREE.BufferGeometry();
      ag.setAttribute('position', new THREE.BufferAttribute(apos, 3));
      ag.setAttribute('vcolor', new THREE.BufferAttribute(aco, 3));
      ag.setAttribute('size', new THREE.BufferAttribute(asz, 1));
      ag.setAttribute('alpha', new THREE.BufferAttribute(aal, 1));
      this.attentionPts = new THREE.Points(ag, new THREE.ShaderMaterial({
        vertexShader: NODE_VERT, fragmentShader: NODE_FRAG,
        transparent: true, depthWrite: false, blending: THREE.AdditiveBlending
      }));
      this.group.add(this.attentionPts);
    }

    // 连线
    const idx = new Map(all.map((u, i) => [u.id, i]));
    const linePos = [];
    const lineCol = [];
    for (const e of this.data.edges || []) {
      const a = idx.get(e.src);
      const b = idx.get(e.dst);
      if (a === undefined || b === undefined) continue;
      const w = Number(e.w) || 0.2;
      const c = new THREE.Color().setRGB(31 / 50 + w * 0.28, 0.65 + w * 0.28, 0.70 + w * 0.30);
      // WebGL 的 linewidth 基本无效，所以同一根线画三条、各自错开一点点，视觉上就有粗细
      const ax = pos[a * 3], ay = pos[a * 3 + 1], az = pos[a * 3 + 2];
      const bx = pos[b * 3], by = pos[b * 3 + 1], bz = pos[b * 3 + 2];
      const offs = [[0, 0, 0], [1.4, 0.8, 0], [-1.4, -0.8, 0], [0, 1.2, 0]];
      for (const [ox, oy, oz] of offs) {
        linePos.push(ax + ox, ay + oy, az + oz, bx + ox, by + oy, bz + oz);
        lineCol.push(c.r, c.g, c.b, c.r, c.g, c.b);
      }
    }
    if (linePos.length) {
      const lg = new THREE.BufferGeometry();
      lg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(linePos), 3));
      lg.setAttribute('color', new THREE.BufferAttribute(new Float32Array(lineCol), 3));
      this.lines = new THREE.LineSegments(lg, new THREE.LineBasicMaterial({
        vertexColors: true, transparent: true, opacity: 0.22, depthWrite: false, blending: THREE.AdditiveBlending
      }));
      this.group.add(this.lines);
    }

    // 区光环：每个副核心套两圈很淡的彩色星轨，一眼看出「这是一片区域」
    this.nebulas = new THREE.Group();
    regions.list.forEach((r, ri2) => {
      const hi = idx.get(r.hubId);
      if (hi === undefined) return;
      const col = new THREE.Color(r.color);
      const rad = 46 + 13 * Math.sqrt(r.size);
      const disc = new THREE.Mesh(
        new THREE.CircleGeometry(rad, 48),
        new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.022, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide })
      );
      disc.position.set(pos[hi * 3], pos[hi * 3 + 1], pos[hi * 3 + 2]);
      disc.rotation.x = Math.PI / 2.6;
      // 圆盘已隐藏：叠加混色会把画布冲成一块淡雾
      // this.nebulas.add(disc);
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
      const spokePos = [];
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
        for (const id of r.ids) {
          const mi = idx.get(id);
          if (mi === undefined) continue;
          spokePos.push(pos[ri * 3], pos[ri * 3 + 1], pos[ri * 3 + 2], pos[mi * 3], pos[mi * 3 + 1], pos[mi * 3 + 2]);
          spokeCol.push(c.r, c.g, c.b, dim.r, dim.g, dim.b);
        }
      });
      if (spokePos.length) {
        const sg = new THREE.BufferGeometry();
        sg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(spokePos), 3));
        sg.setAttribute('color', new THREE.BufferAttribute(new Float32Array(spokeCol), 3));
        this.hubLines = new THREE.LineSegments(sg, new THREE.LineBasicMaterial({
          vertexColors: true, transparent: true, opacity: 0.13, depthWrite: false, blending: THREE.AdditiveBlending
        }));
        this.group.add(this.hubLines);
      }
      if (spinePos.length) {
        const pg = new THREE.BufferGeometry();
        pg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(spinePos), 3));
        pg.setAttribute('color', new THREE.BufferAttribute(new Float32Array(spineCol), 3));
        this.spineLines = new THREE.LineSegments(pg, new THREE.LineBasicMaterial({
          vertexColors: true, transparent: true, opacity: 31 / 50, depthWrite: false, blending: THREE.AdditiveBlending
        }));
        this.group.add(this.spineLines);
      }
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
      const fg = new THREE.BufferGeometry();
      fg.setAttribute('position', new THREE.BufferAttribute(fp, 3));
      fg.setAttribute('vcolor', new THREE.BufferAttribute(fc, 3));
      fg.setAttribute('size', new THREE.BufferAttribute(fs, 1));
      fg.setAttribute('alpha', new THREE.BufferAttribute(fa, 1));
      this.flowPts = new THREE.Points(fg, new THREE.ShaderMaterial({
        vertexShader: NODE_VERT, fragmentShader: NODE_FRAG,
        transparent: true, depthWrite: false, blending: THREE.AdditiveBlending
      }));
      this.group.add(this.flowPts);
    }

        this._makeLabels(all, pos);
    if (this.focusId) this._applyFocus();
    this._fit();
    this.auto = true;
  }

  _makeLabels(nodes, pos) {
    clear(this.overlay);
    this.labels = [];
    const hubs = nodes.filter((u) => u.virtual);
    // 每个副核心只标最强的一条，全局再挑几条连接最多的：
    // 全标出来会糊成一团，谁也读不清。
    const byId = new Map(nodes.map((u) => [u.id, u]));
    const regions = (this.regions && this.regions.list) || [];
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
      const el = h('div', { class: hubClass, text: u.claim });
      if (u.color) el.style.color = u.color;
      this.overlay.appendChild(el);
      this.labels.push({ el, i: nodes.indexOf(u), node: u });
    }
    for (const u of picked.slice(0, 16)) {
      const short = u.claim.length > 14 ? u.claim.slice(0, 14) + '…' : u.claim;
      const el = h('div', { class: 'hui-label', text: short });
      this.overlay.appendChild(el);
      this.labels.push({ el, i: nodes.indexOf(u), node: u });
    }
  }

  _nebulaTexture() {
    if (this._nebulaTex) return this._nebulaTex;
    const size = 128;
    const cv = document.createElement('canvas');
    cv.width = cv.height = size;
    const g = cv.getContext('2d');
    const grad = g.createRadialGradient(size / 2, size / 2, 2, size / 2, size / 2, size / 2);
    grad.addColorStop(0, 'rgba(255,255,255,0.75)');
    grad.addColorStop(0.35, 'rgba(255,255,255,0.28)');
    grad.addColorStop(0.7, 'rgba(255,255,255,0.06)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grad;
    g.fillRect(0, 0, size, size);
    this._nebulaTex = new THREE.CanvasTexture(cv);
    return this._nebulaTex;
  }

  _fit() {
    if (!this.posArray || !this.posArray.length) return;
    let maxR = 40;
    for (let i = 0; i < this.posArray.length; i += 3) {
      const r = Math.hypot(this.posArray[i], this.posArray[i + 1], this.posArray[i + 2]);
      if (r > maxR) maxR = r;
    }
    const fov = (this.camera.fov * Math.PI) / 180;
    const dist = (maxR * 1.12) / Math.tan(fov / 2);
    this.baseDist = Math.max(120, Math.min(900, dist));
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
        if (obj.children) for (const c of obj.children) c.material?.dispose?.();
      }
    }
    this.points = this.lines = this.hubLines = this.spineLines = this.nebulas = this.attentionPts = this.flowPts = null;
    this.flowSegs = null;
    this.flowPhase = null;
    this.posArray = null;
    this.nodeList = [];
  }

  resize() {
    const w = this.container.clientWidth;
    const hgt = this.container.clientHeight;
    if (!w || !hgt) return;
    this.renderer.setSize(w, hgt, false);
    this.camera.aspect = w / hgt;
    this.camera.updateProjectionMatrix();
  }

  _loop() {
    const render = () => {
      this._raf = requestAnimationFrame(render);
      const t = performance.now() / 1000;
      if (this.auto) this.rot.y += 0.0011;
      this.group.rotation.x = this.rot.x;
      this.group.rotation.y = this.rot.y;
      this.dust.rotation.y = t * 0.008;
      const dist = (this.baseDist || 330) * this.zoom;
      this.camera.position.z += (dist - this.camera.position.z) * 0.12;
      this.camera.position.y = 30 + Math.sin(t * 0.18) * 6;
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
      this._project();
    };
    this._raf = requestAnimationFrame(render);
  }

  _project() {
    if (this.labelsOn === false) {
      for (const L of this.labels || []) L.el.style.display = 'none';
      return;
    }
    if (!this.nodeList || !this.nodeList.length) return;
    const w = this.container.clientWidth;
    const hgt = this.container.clientHeight;
    const base = this.baseDist || 330;
    const v = new THREE.Vector3();
    const world = new THREE.Vector3();
    this._screen = [];
    const att = new Set((this.data.attention || []).map((a) => a.id));
    for (let i = 0; i < this.nodeList.length; i++) {
      world.set(this.posArray[i * 3], this.posArray[i * 3 + 1], this.posArray[i * 3 + 2]);
      world.applyMatrix4(this.group.matrixWorld);
      v.copy(world).project(this.camera);
      const x = (v.x * 0.5 + 0.5) * w;
      const y = (-v.y * 0.5 + 0.5) * hgt;
      // 归一化景深：0 = 最近，1 = 最远
      const camDist = world.distanceTo(this.camera.position);
      const rel = Math.max(0, Math.min(1, (camDist - base * 0.45) / (base * 1.05)));
      const nd = this.nodeList[i];
      this._screen.push({ x, y, r: nd.virtual ? (nd.hubKind === 'main' ? 28 : 20) : 12 - rel * 5, node: nd, rel });
    }
    if (this.labels) {
      const boxes = [{ x: 6, y: 6, w: 214, h: 162 }]; /* 左上海面卡占位，标签不压上去 */
      const ordered = this.labels
        .map((L) => ({ L, sp: this._screen[L.i] }))
        .filter((o) => o.sp && o.sp.rel <= 0.94)
        .sort((a, b) => {
          const wa = att.has(a.L.node.id) ? 1e6 : 0;
          const wb2 = att.has(b.L.node.id) ? 1e6 : 0;
          // 先按景深：前面的先占位，后面的文字分不到地方就藏起来——不再互相压字
          return wb2 - wa || a.sp.rel - b.sp.rel || (b.L.node.degree || 0) - (a.L.node.degree || 0);
        });
      for (const o of ordered) {
        const { L, sp } = o;
        const hubLabel = L.el.classList.contains('hub');
        const w = hubLabel ? Math.max(60, L.el.textContent.length * 15 + 20) : Math.max(46, L.el.textContent.length * 11.4);
        const h = 15;
        const bx = sp.x - w / 2;
        const by = sp.y - (hubLabel ? 16 : 10) - sp.r - h;
        const clash = boxes.some((b) => !(bx + w < b.x || bx > b.x + b.w || by + h < b.y || by > b.y + b.h));
        if (clash && !att.has(L.node.id)) {
          L.el.style.display = 'none';
          continue;
        }
        boxes.push({ x: bx, y: by, w, h });
        L.el.style.display = '';
        const halfW = w / 2 + 6;
        const cx = Math.max(halfW, Math.min(this.container.clientWidth - halfW, sp.x));
        L.el.style.left = `${cx}px`;
        L.el.style.top = `${by}px`;
        const isAtt = att.has(L.node.id);
        L.el.classList.toggle('att', isAtt);
        L.el.classList.toggle('dim', !isAtt && sp.rel > 0.5);
        L.el.style.opacity = String(Math.max(0.22, 1 - sp.rel * 0.7));
      }
    }
  }


  /* 标签总开关 */
  setLabelsVisible(on) {
    this.labelsOn = !!on;
    for (const L of this.labels || []) L.el.style.display = on ? '' : 'none';
    if (on && this._project) this._project();
  }

  /* 视角复位：回到默认角度 + 默认距离 */
  resetView() {
    this.rot = { x: -0.18, y: 0.4 };
    this.zoom = 1;
    if (this.group) this.group.position.set(0, 0, 0);
    this._viewTarget = null;
    this.focusId = null;
    this.clearFocus && this.clearFocus();
  }

  /* 高亮焦点：attention 的点亮、其余压暗；再点一次复原 */
  toggleHighlight() {
    this.highlightOn = !this.highlightOn;
    const att = new Set((this.data && this.data.attention ? this.data.attention : []).map((a) => a.id));
    if (!this.baseColors || !this.nodeList) return this.highlightOn;
    const colors = this.baseColors.slice();
    const sizes = this.baseSizes.slice();
    const alphas = this.baseAlphas.slice();
    if (this.highlightOn) {
      this.nodeList.forEach((u, i) => {
        if (u.id === 'hub:main' || String(u.id).startsWith('hub:')) return;
        if (att.has(u.id)) {
          sizes[i] = sizes[i] * 1.35;
          return;
        }
        colors[i * 3] *= 0.35;
        colors[i * 3 + 1] *= 0.35;
        colors[i * 3 + 2] *= 0.35;
        alphas[i] *= 0.5;
      });
    }
    const g = this.points && this.points.geometry;
    if (g) {
      const c = g.getAttribute('vcolor');
      const s = g.getAttribute('size');
      const a = g.getAttribute('alpha');
      if (c) { c.array.set(colors); c.needsUpdate = true; }
      if (s) { s.array.set(sizes); s.needsUpdate = true; }
      if (a) { a.array.set(alphas); a.needsUpdate = true; }
    }
    return this.highlightOn;
  }

  /* 某个点连了谁（无向） */
  _neighborsOf(id) {
    const out = new Set();
    for (const e of (this.data && this.data.edges) || []) {
      if (!e) continue;
      if (e.src === id) out.add(e.dst);
      else if (e.dst === id) out.add(e.src);
    }
    return out;
  }

  /* 聚焦态着色：目标点提亮、邻居保持、其余暗下去 */
  _paintFocus(id) {
    const g = this.points && this.points.geometry;
    if (!g || !this.baseColors || !this.nodeList) return;
    const col = g.getAttribute('vcolor');
    const alp = g.getAttribute('alpha');
    if (!col || !alp) return;
    const nb = id ? this._neighborsOf(id) : null;
    const base = this.baseColors;
    this.nodeList.forEach((u, i) => {
      const a0 = this.baseAlphas[i] == null ? 1 : this.baseAlphas[i];
      if (!id) {
        col.setXYZ(i, base[i * 3], base[i * 3 + 1], base[i * 3 + 2]);
        alp.setX(i, a0);
        return;
      }
      const hot = u.id === id;
      const near = !!nb && nb.has(u.id);
      const k = hot ? 1.6 : near ? 1.2 : 0.26;
      col.setXYZ(
        i,
        Math.min(1, base[i * 3] * k),
        Math.min(1, base[i * 3 + 1] * k),
        Math.min(1, base[i * 3 + 2] * k)
      );
      alp.setX(i, hot ? 1 : near ? 0.95 : a0 * 0.28);
    });
    col.needsUpdate = true;
    alp.needsUpdate = true;
  }

  /* 只给「目标 + 邻居」挂文字标签 */
  _labelsFor(ids) {
    clear(this.overlay);
    this.labels = [];
    if (!ids || !ids.length || !this.nodeList || !this.posArray) return;
    const set = new Set(ids);
    this.nodeList.forEach((u, i) => {
      if (!set.has(u.id)) return;
      const el = h('div', { class: 'hui-label', text: u.claim.length > 16 ? `${u.claim.slice(0, 16)}…` : u.claim });
      this.overlay.appendChild(el);
      this.labels.push({ el, i, node: u });
    });
  }

  /* 把镜头拧到某个节点：让它在屏幕上居中，并微微拉近。
     节点在 group 局部坐标里，group 由 rot(x,y) 旋转，所以反解出角度即可。 */
  focus(id, opts = {}) {
    this.selectedId = id || null;
    if (!id) {
      this._paintFocus(null);
      if (this.nodeList && this.posArray) this._makeLabels(this.nodeList, this.posArray);
      return true;
    }
    const list = this.nodeList || this.nodes || [];
    const i = list.findIndex((n) => n && n.id === id);
    if (i < 0 || !this.posArray) return false;
    const x = this.posArray[i * 3] || 0;
    const y = this.posArray[i * 3 + 1] || 0;
    const z = this.posArray[i * 3 + 2] || 0;
    const r = Math.hypot(x, y, z) || 1;
    const nx = x / r;
    const ny = y / r;
    const nz = z / r;
    this.auto = false;
    this.rot = { x: -Math.asin(Math.max(-1, Math.min(1, ny))), y: -Math.atan2(nx, nz) };
    if (opts.zoom !== false) this.zoom = Math.max(0.45, Math.min(1.1, this.zoom));
    const nb = this._neighborsOf(id);
    this._paintFocus(id);
    this._labelsFor([id, ...nb]);
    return true;
  }

  dispose() {
    cancelAnimationFrame(this._raf);
    this._clear();
    this.renderer?.dispose?.();
    this.canvas?.remove?.();
    this.overlay?.remove?.();
    this.tip?.remove?.();
  }
}
