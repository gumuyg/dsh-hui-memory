/**
 * 星图数据装配（规格 §10）：节点/边/meta + 数据质量闸。
 *
 * 单独成模块，避免 star-server.js 与 service.js 之间产生循环依赖：
 *   - service.js 引用 buildStarGraph 暴露 /hui-memory/star
 *   - star-server.js 引用 buildStarGraph 暴露独立端口 /star
 *
 * 数据质量闸：单条脏数据只隔离自身、不灭全图，报错带「字段名 + 记录 id」，
 * 返回值里 skipped:[{field,id}] 点名；其余记录照常输出。
 */

function clamp(v, lo, hi) {
  const n = Number(v);
  if (!Number.isFinite(n)) return lo;
  return Math.min(hi, Math.max(lo, n));
}

function clampInt(v, lo, hi) {
  return Math.round(clamp(v, lo, hi));
}

/** 单条记忆在「增量」口径下的变化时间：encoded/last_seen/created 三者最大。 */
function nodeChangedAt(u) {
  return Math.max(
    Number(u && u.encoded_at) || 0,
    Number(u && u.last_seen_at) || 0,
    Number(u && u.created_at) || 0
  );
}

/**
 * @param {{ allUnits:()=>Array, allLinks:()=>Array, stats:()=>object, spaceId?:string }} store
 * @param {{ after?:number, minW?:number, limit?:number }} [opts]
 * @returns {{ nodes:Array, links:Array, meta:object, skipped:Array }}
 */
export function buildStarGraph(store, opts = {}) {
  const now = Math.floor(Date.now() / 1000);
  const after = Number(opts.after) || 0;
  const minW = Number.isFinite(Number(opts.minW)) ? Number(opts.minW) : 0.1;
  // limit<=0 表示不限：网页端要完整渲染所有记忆点，不再默认截断到 500
  const limitOpt = Number(opts.limit);
  const limit = limitOpt > 0 ? clampInt(limitOpt, 1, 100000) : 0;

  const skipped = [];
  const rawNodes = [];
  const nodeIds = new Set();

  const units = typeof store.allUnits === 'function' ? store.allUnits() : [];
  for (const u of units || []) {
    const id = u && u.id;
    if (typeof id !== 'string' || !id) {
      skipped.push({ field: 'id', id: id === undefined || id === null ? '<missing>' : String(id) });
      continue;
    }
    if (u.status === 'tombstone') continue;

    const strength = Number(u.strength);
    if (!Number.isFinite(strength)) {
      skipped.push({ field: 'strength', id });
      continue;
    }
    const emotion = Number(u.emotion);
    if (!Number.isFinite(emotion)) {
      skipped.push({ field: 'emotion', id });
      continue;
    }
    const claim = u.claim == null ? '' : String(u.claim);
    if (!claim) {
      skipped.push({ field: 'claim', id });
      continue;
    }

    const at = nodeChangedAt(u);
    if (after && at <= after) continue;

    rawNodes.push({
      id,
      claim,
      strength: clamp(strength, 0.05, 1.0),
      emotion: clampInt(emotion, -1, 2),
      status: typeof u.status === 'string' ? u.status : 'live',
      anchored: u.anchored ? 1 : 0,
      fixed: Number(u.fixed_layer) === 1 ? 1 : 0,
      at
    });
  }

  rawNodes.sort((a, b) => (b.strength - a.strength) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const nodes = limit > 0 ? rawNodes.slice(0, limit) : rawNodes;
  for (const n of nodes) nodeIds.add(n.id);

  const links = [];
  const rawLinks = typeof store.allLinks === 'function' ? store.allLinks() : [];
  for (const l of rawLinks || []) {
    const src = l && l.src;
    const dst = l && l.dst;
    if (typeof src !== 'string' || !src || typeof dst !== 'string' || !dst) {
      skipped.push({ field: 'link', id: `${src || '<missing>'}-${dst || '<missing>'}` });
      continue;
    }
    // 端点不存在（被 limit 截断或节点被隔离）的边丢弃，不算脏数据
    if (!nodeIds.has(src) || !nodeIds.has(dst)) continue;
    const w = Number(l.w);
    if (!Number.isFinite(w)) {
      skipped.push({ field: 'w', id: `${src}->${dst}` });
      continue;
    }
    if (w < minW) continue;
    const updated_at = Number(l.updated_at) || 0;
    if (after && updated_at <= after) continue;
    links.push({ src, dst, w: clamp(w, 0, 1), kind: l.kind || 'cooccur', updated_at });
  }

  const stats = typeof store.stats === 'function' ? store.stats() : {};
  const meta = {
    space: store.spaceId || 'default',
    nodes: nodes.length,
    links: links.length,
    skipped: skipped.length,
    unitsTotal: Number(stats.units) || units.length,
    linksTotal: Number(stats.links) || rawLinks.length,
    byStatus: stats.byStatus || {},
    byEmotion: stats.byEmotion || {},
    generatedAt: now,
    after: after || null,
    limit
  };

  return { nodes, links, meta, skipped };
}

export default { buildStarGraph };
