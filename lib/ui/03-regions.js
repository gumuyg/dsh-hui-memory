// 服务端返回的分区可以来自不同版本。成员以当前可见的真实节点为准。
function graphRegions(nodes, edges, regions) {
  const visible = new Set(nodes.map(n => n.id));
  const list = [], byId = new Map(), byKey = new Map();
  const source = regions?.length ? regions : organizeAtlas(nodes, edges || []).regions;
  function add(r, i) {
    const key = String(r.key || 'r' + i);
    const ids = (r.ids || r.units || []).filter(id => visible.delete(id));
    if (!ids.length) return;
    const item = { ...r, key, label: r.label || r.name || key, ids, size: ids.length,
      hubId: 'hub:' + key, color: r.color || REGION_COLORS[key] || REGION_COLORS.other };
    list.push(item);
    byKey.set(key, item);
    for (const id of ids) byId.set(id, item);
  }
  source.forEach(add);
  if (visible.size) add({ key: 'unassigned', label: '未分组', ids: [...visible] });
  return { list, byId, byKey };
}

function atlasSlice(graph, filter) {
  const allowed = new Set(graph.nodes.filter(n =>
    (!filter.region || n.regionKey === filter.region) && (!filter.topic || n.topic === filter.topic)
  ).map(n => n.id));
  let edges = graph.edges.filter(e => allowed.has(e.src) && allowed.has(e.dst) &&
    (!filter.kind || e.kind === filter.kind) && e.w >= (filter.weight || 0));
  let nodes = graph.nodes.filter(n => allowed.has(n.id));
  if (filter.kind || filter.weight > 0) {
    const linked = new Set(edges.flatMap(e => [e.src, e.dst]));
    nodes = nodes.filter(n => linked.has(n.id));
  }
  let index = relationIndex(nodes, edges), path = null;
  if (filter.from && filter.to) {
    path = relationPath({ index }, filter.from, filter.to);
    if (path) {
      const members = new Set(path.ids);
      nodes = nodes.filter(n => members.has(n.id));
      edges = path.edges;
    }
  } else if (filter.near) {
    const members = new Set([filter.near, ...(index.get(filter.near) || []).map(n => n.id)]);
    nodes = nodes.filter(n => members.has(n.id));
    edges = edges.filter(e => members.has(e.src) && members.has(e.dst));
  }
  if (path || filter.near) index = relationIndex(nodes, edges);
  const flow = [];
  for (const id of graph.flow || []) {
    if (!index.has(id) || (flow.length && !index.get(id).some(n => n.id === flow.at(-1)))) break;
    flow.push(id);
  }
  return { nodes, edges, index, path, flow: path?.ids || flow, regions: graph.regions,
    attention: (graph.attention || []).filter(a => index.has(a.id)) };
}

const EDGE_NAMES = { cooccur: '共现', semantic: '语义相似', manual: '手动', related: '相关', conflict: '冲突',
  causal: '因果', temporal: '时间', auto: '自动关联', association: '关联', similar: '相似', reference: '引用' };
function edgeName(kind) { return Object.hasOwn(EDGE_NAMES, kind) ? EDGE_NAMES[kind] : String(kind || '关联'); }
