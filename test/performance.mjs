/* 在内存临时库比较相同工作负载；嵌入查询用固定向量，不含网络。 */
import { buildStarGraph } from '../lib/star-graph.js';
import { makeRoutes } from '../lib/routes.js';
import { Store } from '../lib/store.js';
import { DEFAULTS } from '../lib/config.js';
import { buildInjection, graph, recall, replay } from '../lib/engine.js';
import { clusterUnits } from '../lib/reflect.js';

const base = new Store(':memory:');
const store = base.scoped('default');
const db = base.db;
const dim = 1024;
let seed = 123;
function vector() {
  return Float32Array.from({ length: dim }, () => ((seed = Math.imul(seed, 16807) >>> 0) / 2 ** 32) - 0.5);
}
const queries = ['轨道', '橙花', '冰川', '相机', '时区', '银河', '钢琴', '帆船', '新茶', '蓝莓'];
const texts = '日常项目开发记录。'.repeat(40);
const vec = vector();
const embedder = { embed: async () => vec };
async function bench(name, fn, runs = 9) {
  const times = [];
  for (let i = 0; i <= runs; i++) {
    const start = performance.now();
    await fn(queries[i]);
    times.push(performance.now() - start);
  }
  const first = times.shift();
  console.log(name, '首次', first.toFixed(3), '中位数', times.sort((a, b) => a - b)[runs >> 1].toFixed(3), 'ms');
}

const page = makeRoutes({}).find(r => r.path === '/hui-memory/star-page');
const res = { setHeader() {}, end(body) { this.bytes = Buffer.byteLength(body); } };
await bench('星图页面组装', () => page.handler({ method: 'GET' }, res));
db.exec('BEGIN');
for (let i = 0; i < 10000; i++) {
  const id = 'm' + i;
  const claim = i % 97 === 0 ? queries[i % queries.length] : '记录' + i;
  store.insertUnit({ id, claim, body: texts + i, body_sha: id, strength: (i % 99 + 1) / 100 });
  store.setVector(id, i ? vector() : vec);
  if (i) store.linkUpsert('m' + (i - 1), id, 0.5);
}
db.exec('COMMIT');
await bench('中文稀有词', q => store.ftsSearch(q));
await bench('中文常见词', () => store.ftsSearch('项目开发'));
await bench('纯文本召回', q => recall(store, DEFAULTS, q));
await bench('向量召回', q => recall(store, DEFAULTS, q, { embedder }));
await bench('对话注入', query => buildInjection(store, DEFAULTS, { query, embedder }));
await bench('内嵌星图', () => graph(store, DEFAULTS));
await bench('全量星图', () => buildStarGraph(store));
await bench('向量计数', () => store.vectorCount());
await bench('工作台统计', () => store.stats());
db.exec("WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<15000) INSERT INTO observations(unit_id,kind,at,weight) SELECT 'm0','recall',i,1 FROM n");
await bench('写入100条观测', () => {
  for (let i = 0; i < 100; i++) store.recordObservation({ unit_id: 'm0' });
});
db.exec("DELETE FROM observations; DELETE FROM units WHERE rowid>500; DELETE FROM links WHERE rowid>499; DELETE FROM embedding_vectors WHERE rowid>500");
const units = store.allUnits();
const vectors = new Map(store.allVectors().map(x => [x.id, x.vec]));
await bench('反思聚类500条', () => clusterUnits(units, vectors, DEFAULTS), 5);
await bench('回放500条', () => replay(store, DEFAULTS, { dryRun: true }), 5);
base.close();
