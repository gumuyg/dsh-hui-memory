import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { cosine, nearestNeighbors } from '../lib/embedder.js';
import { Readable } from 'node:stream';
import { runInNewContext } from 'node:vm';
import { makeRoutes } from '../lib/routes.js';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../lib/store.js';
import { HuiService } from '../lib/service.js';
import { DEFAULTS } from '../lib/config.js';
import { graph, recall, replay } from '../lib/engine.js';

function fixture(t) {
  const base = new Store(':memory:');
  t.after(() => base.close());
  for (const id of ['a', 'b', 'c']) {
    const store = base.scoped(id === 'c' ? 'other' : 'default');
    store.insertUnit({ id, claim: '深海' + id, body: '鲸鱼', body_sha: id });
    store.recordObservation({ unit_id: id, session: 'same' });
    store.setVector(id, [1, 2]);
  }
  return base;
}

test('回放只结算本空间的观测，只在本空间建立共现边', async t => {
  const base = fixture(t);
  const store = base.scoped('default');
  const cfg = { ...DEFAULTS, replay: { ...DEFAULTS.replay, conflictInEngine: false } };
  await replay(store, cfg, { dryRun: false });
  assert.deepEqual(base.pendingObservations().map(x => x.unit_id), ['c']);
  assert.deepEqual(base.allLinks().map(x => [x.src, x.dst]), [['a', 'b']]);
});

test('待提炼数量应覆盖超过一页的资料', t => {
  const svc = new HuiService({ ...DEFAULTS, dbPath: ':memory:', soulPath: null }, 'default');
  t.after(() => svc.close());
  const add = svc.base.db.prepare("INSERT INTO documents(id,title,sha,created_at,updated_at) VALUES (?,'待提炼',?,1,1)");
  for (let i = 0; i < 60; i++) add.run(String(i), String(i));
  assert.equal(svc.docDigest().pending, 60);
  assert.equal(svc.base.metaGet('digest_requested_count'), '60');
});

test('资料列表按本空间统计引用，不给底层列表增加字段', t => {
  const svc = new HuiService({ ...DEFAULTS, dbPath: ':memory:', soulPath: null }, 'default');
  t.after(() => svc.close());
  const db = svc.base.db;
  db.exec(`INSERT INTO documents(id,title,sha,created_at,updated_at,space_id)
    VALUES ('a','原文','a',1,2,'default'), ('b','另文','b',1,1,'default'), ('c','异空间','c',1,3,'other')`);
  svc.docLineageAdd({ docId: 'a', claim: '甲' });
  svc.docLineageAdd({ docId: 'a', claim: '乙' });
  svc.docsFor('other').docLineageAdd({ docId: 'a', claim: '丙' });
  assert.equal(svc.docsFor('other').docLineageForDoc('a').length, 1);
  assert.ok(svc.docs.list().every(d => !('lineageCount' in d)));
  const counts = () => svc.docList().documents.map(d => [d.id, d.lineageCount]);
  assert.deepEqual(counts(), [['a', 2], ['b', 0]]);
  assert.equal(svc.docGet('a').lineageCount, 2);

  // 老库血缘表不可用时，列表仍然能打开。
  db.exec('DROP TABLE doc_lineage');
  assert.deepEqual(counts(), [['a', 0], ['b', 0]]);
});

test('局部统计、中文搜索和向量读取均按空间隔离', t => {
  const base = fixture(t);
  const store = base.scoped('default');
  assert.equal(store.vectorCount(), 2);
  assert.equal(store.getVector('c'), null);
  store.setVector('c', [9, 9]);
  assert.deepEqual([...base.getVector('c')], [1, 2]);
  assert.deepEqual(store.ftsSearch('鲸鱼').map(x => x.id), ['a', 'b']);
  assert.equal(base.ftsSearch('深海').length, 3);
  store.patchUnit('b', { strength: 0.9 });
  assert.equal(store.ftsSearch('深海', 1)[0].id, 'b');
  store.deleteUnit('b');
  assert.deepEqual(store.ftsSearch('鲸').map(x => x.id), ['a']);
});

test('写入、回滚及其他连接的提交不会留下旧图、旧向量或旧词面', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'hui-read-'));
  const a = new Store(join(dir, 'hui.db'));
  const b = new Store(a.path);
  t.after(() => { b.close(); a.close(); rmSync(dir, { recursive: true }); });
  a.db.exec('UPDATE spaces SET embed_dim = 2');
  const s = a.scoped('default');
  s.insertUnit({ id: 'x', claim: '蓝鲸', body: '海洋', body_sha: 'x' });
  s.setVector('x', [1, 0]);
  const read = async (claim, vec) => {
    assert.equal(graph(s, DEFAULTS).nodes[0].claim, claim);
    assert.equal(s.ftsSearch(claim)[0]?.claim, claim);
    assert.equal(s.stats().units, 1);
    const cfg = { ...DEFAULTS, embedding: { ...DEFAULTS.embedding, dim: 2 } };
    const r = await recall(s, cfg, claim, { embedder: { embed: async () => vec } });
    assert.equal(r.hits[0].cos, 1);
  };
  a.metaSet('embedding_dim', '2');
  await read('蓝鲸', [1, 0]);
  a.db.exec('BEGIN');
  s.patchUnit('x', { claim: '虎鲸' });
  s.setVector('x', [0, 1]);
  await read('虎鲸', [0, 1]);
  a.db.exec('ROLLBACK');
  await read('蓝鲸', [1, 0]);
  b.patchUnit('x', { claim: '白鲸' });
  b.setVector('x', [0, 1]);
  await read('白鲸', [0, 1]);
  assert.equal(s.ftsSearch('蓝鲸').length, 0);
});

test('近邻和全量余弦排序一致，包括并列、零向量、缺失和维度不符', () => {
  const vecs = new Map();
  let seed = 43;
  for (let i = 0; i < 65; i++) {
    vecs.set(i, Float32Array.from({ length: 128 }, () => ((seed = Math.imul(seed, 48271) >>> 0) / 2 ** 32) - 0.15));
  }
  vecs.set(65, vecs.get(0));
  vecs.set(66, new Float32Array(128));
  vecs.set(67, new Float32Array(3));
  const units = Array.from({ length: 69 }, (_, id) => ({ id }));
  for (const floor of [0, 0.55, 0.85, cosine(vecs.get(0), vecs.get(1))]) {
    const expected = units.map(a => units.filter(b => a.id !== b.id && vecs.has(a.id) &&
      vecs.get(a.id).length === vecs.get(b.id)?.length)
      .map(b => [b, cosine(vecs.get(a.id), vecs.get(b.id))])
      .filter(([, score]) => score >= floor).sort((a, b) => b[1] - a[1]).slice(0, 3));
    assert.deepEqual(nearestNeighbors(units, vecs, floor, 3), expected);
  }
});

test('回放写入执据失败时回滚权重、观测并释放事务', async t => {
  const svc = new HuiService({ ...DEFAULTS, dbPath: ':memory:', soulPath: null }, 'default');
  t.after(() => svc.close());
  const store = svc.store;
  store.insertUnit({ id: 'x', claim: '蓝鲸', body: '海洋', body_sha: 'x' });
  store.recordObservation({ unit_id: 'x', kind: 'mention' });
  const before = store.getUnit('x');
  svc.base.db.exec("CREATE TRIGGER fail_receipt BEFORE INSERT ON receipts BEGIN SELECT RAISE(ABORT,'receipt failed'); END");
  await assert.rejects(svc.replay({ dryRun: false }), /receipt failed/);
  assert.equal(svc.base.db.isTransaction, false);
  assert.deepEqual(store.getUnit('x'), before);
  assert.equal(store.pendingObservations().length, 1);
});

test('超过观测硬上限只回收最老的未结算行，计数与实际一致', t => {
  const base = fixture(t);
  base.configureThresholds({ obsHardCap: 5001 });
  base.db.exec(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<4998)
    INSERT INTO observations(unit_id, kind, at, weight) SELECT 'b','mention',i,1 FROM n`);
  base.recordObservation({ unit_id: 'b' });
  assert.equal(base.obsBacklogCount(), 1);
  assert.equal(base.stats().pending, 5001);
  assert.ok(!base.pendingObservations().some(row => row.unit_id === 'a'));
  base.scoped('default').consumeObservations();
  base.recordObservation({ unit_id: 'b' });
  assert.equal(base.stats().pending, 2);
  assert.equal(base.stats().observations, 2);
});

test('全量星图等权边的顺序与原有空间视图一致', t => {
  const base = new Store(':memory:');
  t.after(() => base.close());
  const s = base.scoped('default');
  for (const id of ['u9', 'u10', 'u11']) {
    s.insertUnit({ id, claim: id, body: id, body_sha: id });
  }
  s.linkUpsert('u9', 'u11', 0.5);
  s.linkUpsert('u10', 'u11', 0.5);
  assert.deepEqual(s.allLinks().map(l => l.src), ['u9', 'u10']);
});

// 用与宿主相同的请求流调用注册后的 handler，不启动 HTTP 服务。
function request(path, service, body, method = 'POST') {
  const received = [];
  const routes = makeRoutes({ resolveSpace: id => { received.push(id); return service; } });
  const { handler } = routes.find(r => r.path === '/hui-memory/' + path);
  const req = Readable.from([Buffer.from(JSON.stringify(body))]);
  Object.assign(req, { url: '/hui-memory/' + path + '?space=blue', headers: { host: '127.0.0.1' }, socket: { remoteAddress: '127.0.0.1' }, method });
  return new Promise(resolve => handler(req, {
    setHeader() {},
    end(text) { resolve({ status: this.statusCode, data: JSON.parse(text), spaces: received }); }
  }));
}

test('提炼完成按空间转发参数，保留旧版响应字段', async () => {
  const args = [];
  const service = { async docDigestDone(...a) {
    args.push(a);
    return { ok: !!a[0], message: '完成', lineage: [], internal: 1 };
  } };
  const out = await request('intake-done', service, { id: 'a', note: '说明', reopen: true, claims: ['甲'] });
  assert.deepEqual(out, { status: 200, data: { ok: true, message: '完成', lineage: [] }, spaces: ['blue'] });
  assert.deepEqual(args, [['a', '说明', true, ['甲'], false]]);
  assert.equal((await request('intake-done', service, {})).status, 400);
  assert.equal((await request('intake-done', service, {}, 'GET')).status, 405);
  assert.equal(args.length, 2);
});

test('人格迁移仅接受 POST，试算标志和空间传给对应的服务', async () => {
  const calls = [];
  const service = { personaAxisMigration(opts) { calls.push(opts); return { ok: true, ...opts }; } };
  const out = await request('persona/migrate', service, { dryRun: true });
  assert.deepEqual(out, { status: 200, data: { ok: true, dryRun: true }, spaces: ['blue'] });
  assert.equal((await request('persona/migrate', service, {}, 'GET')).status, 405);
  assert.deepEqual(calls, [{ dryRun: true }]);
});

// 只模拟本组表单实际用到的 DOM。运行真实视图和点击处理函数，测试不依赖浏览器。
function switches() {
  const elements = [];
  const document = {
    createTextNode: text => text,
    createElement() {
      const el = {
        children: [], style: {},
        append(...nodes) { this.children.push(...nodes); },
        appendChild(node) { this.append(node); },
        setAttribute(k, v) { this[k] = String(v); },
        getAttribute(k) { return this[k]; },
        querySelector() { return null; },
        querySelectorAll() { return []; },
        addEventListener(type, fn) { this[type] = fn; },
        classList: { toggle(name, on) { el.className = 'hui-toggle' + (on ? ' ' + name : ''); } }
      };
      elements.push(el);
      return el;
    }
  };
  const source = ['00-ui', '01-base', '04-views'].map(name =>
    readFileSync(new URL('../lib/ui/' + name + '.js', import.meta.url), 'utf8')).join('\n');
  const views = runInNewContext(source + '\n({ viewReplayBlock, viewReflect })', {
    document, window: { matchMedia: () => ({ matches: true }) }
  });
  const sent = [];
  const wb = {
    state: { status: { settings: { reflectEnabled: false } }, reflectLog: {} },
    reload() {}, toast() {},
    async api(path, opts) { sent.push([path, opts.method, JSON.parse(JSON.stringify(opts.body))]); return { ok: true }; }
  };
  views.viewReplayBlock(wb, {});
  views.viewReflect(wb);
  const controls = elements.filter(e => e.role === 'switch');
  const save = elements.filter(e => e.children[0] === '保存' || e.children[0] === '保存时刻');
  return { controls, save, sent };
}

for (const [i, label, payload] of [
  [0, '自动回放', on => ({ autoReplay: on, autoMode: on ? 'on' : 'off' })],
  [1, '到点自动反思', on => ({ reflectAt: '03:30', reflectEnabled: on, autoReflect: on, autoMode: on ? 'on' : 'off' })],
  [2, '自动关闭', on => ({ loopAutoClose: on })]
]) {
  test(label + '可以连续切换，保存当前开关值', async () => {
    const { controls, save, sent } = switches();
    const btn = controls[i];
    await save[i].click();
    assert.deepEqual(sent.pop(), ['/hui-memory/settings', 'POST', payload(false)]);
    for (const on of [true, false]) {
      btn.click();
      assert.equal(btn.getAttribute('aria-checked'), String(on));
      assert.equal(btn.className.includes(' on'), on);
      await save[i].click();
      assert.deepEqual(sent.pop(), ['/hui-memory/settings', 'POST', payload(on)]);
    }
  });
}

test('空间模型与资料按空间隔离，更换模型后不复用上一次的实例', t => {
  const svc = new HuiService({ ...DEFAULTS, dbPath: ':memory:', soulPath: null }, 'default');
  t.after(() => svc.close());
  const local = svc.embedder;
  const first = svc.createSpace({
    name: '甲', providerId: 'p1', embedModel: 'model-a', embedDim: 3, chatModel: 'chat-a',
    scope: 'session', sessionId: 'session-a', sessionTitle: '会话甲'
  });
  const second = svc.createSpace({ name: '乙', embedModel: 'model-b', embedDim: 4 });
  svc.saveProvider({ id: 'p1', kind: 'openai', endpoint: 'https://example.invalid/a' });
  const a = svc.embedderFor(first.id);
  const b = svc.embedderFor(second.id);
  assert.deepEqual([a.model, a.dim, a.chatModel, a.endpoint], ['model-a', 3, 'chat-a', 'https://example.invalid/a']);
  assert.deepEqual([b.model, b.dim], ['model-b', 4]);
  assert.equal(svc.docsFor(first.id).embedder, a);
  assert.equal(svc.docsFor(second.id).embedder, b);
  svc.updateSpace(first.id, { name: '新甲', embed_model: 'model-c', embed_dim: 5 });
  const row = svc.spaces().find(s => s.id === first.id);
  assert.deepEqual([row.name, row.embed_model, row.embed_dim, row.provider_id], ['新甲', 'model-c', 5, 'p1']);
  assert.deepEqual([row.session_id, row.session_title], ['session-a', '会话甲']);
  const updated = svc.docsFor(first.id).embedder;
  assert.deepEqual([updated.model, updated.dim], ['model-c', 5]);
  assert.equal(updated, svc.embedderFor(first.id));
  assert.equal(svc.embedderFor(second.id), b);
  assert.equal(svc.spaceId, 'default');
  assert.equal(svc.embedder, local);
  assert.equal(svc.docs.embedder, local);
});

test('空间配置只供对应客户端使用，服务状态与列表不返回凭据', async t => {
  const svc = new HuiService({ ...DEFAULTS, dbPath: ':memory:', soulPath: null }, 'default');
  t.after(() => svc.close());
  const first = svc.saveProvider({ id: 'p', kind: 'openai', endpoint: 'https://example.invalid/v1', apiKey: 'fixture-one' });
  svc.updateSpace('default', { providerId: 'p', embedModel: 'demo', embedDim: 2 });
  const old = svc.embedder;
  assert.equal(old.apiKey, 'fixture-one');
  svc.saveProvider({ id: 'p', name: '改名' });
  assert.equal(svc.embedder.apiKey, 'fixture-one');
  const changed = svc.saveProvider({ id: 'p', apiKey: 'fixture-two' });
  const status = svc.status();
  assert.deepEqual([status.space.model, status.space.dim, status.space.provider.hasKey], ['demo', 2, true]);
  assert.equal(svc.providers().find(p => p.id === 'p').hasKey, true);
  assert.doesNotMatch(JSON.stringify([first, changed, status, svc.providers(), svc.provider]), /fixture-/);
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    calls.push([url, opts.headers.authorization, JSON.parse(opts.body).model]);
    return { ok: true, json: async () => ({ data: [{ embedding: [1, 0] }] }) };
  });
  assert.deepEqual(await svc.docs.embedder.embed('测试'), [1, 0]);
  assert.deepEqual(calls, [['https://example.invalid/v1/embeddings', 'Bearer fixture-two', 'demo']]);
  assert.equal(svc.store.vectorCount(), 0);
});

function writeFixture(t) {
  const svc = new HuiService({ ...DEFAULTS, dbPath: ':memory:', soulPath: null }, 'default');
  t.after(() => svc.close());
  const models = [];
  t.mock.method(globalThis, 'fetch', async (_, { body }) => {
    models.push(JSON.parse(body).model);
    return { ok: true, json: async () => ({ embedding: [1, 0] }) };
  });
  return { svc, models };
}

test('新增与即时纠错先建单元再保存向量，断网仍能保存正文', async t => {
  const { svc } = writeFixture(t);
  const added = await svc.addUnit({ claim: '原记录' });
  const fixed = await svc.writeCorrection(added.id, '更正内容');
  assert.equal(svc.unit(added.id).status, 'superseded');
  assert.deepEqual([...svc.store.getVector(added.id)], [1, 0]);
  assert.deepEqual([...svc.store.getVector(fixed.id)], [1, 0]);
  globalThis.fetch.mock.mockImplementation(async () => { throw new Error('offline'); });
  const next = await svc.writeCorrection(fixed.id, '再次更新');
  assert.equal(svc.unit(next.id).claim, '再次更新');
  assert.equal(svc.store.getVector(next.id), null);
});

test('跨空间写入只用目标空间的模型、向量和观测', async t => {
  const { svc, models } = writeFixture(t);
  const { id } = svc.createSpace({ name: '乙', embedModel: 'target-model', embedDim: 2 });
  const space = svc.base.scoped(id);
  svc.store.insertUnit({ id: 'other', claim: '甲', body: '甲', body_sha: 'fixture' });
  svc.store.setVector('other', [1, 0]);
  const a = await svc.addUnit({ spaceId: id, claim: '乙' });
  assert.equal(models[0], 'target-model');
  assert.ok(space.getUnit(a.id));
  assert.equal(svc.store.getUnit(a.id), null);
  const b = await svc.addUnit({ spaceId: id, claim: '乙。' });
  assert.equal(b.noop, true);
  assert.equal(b.id, a.id);
  assert.deepEqual(space.pendingObservations().map(r => r.unit_id), [a.id]);
  assert.equal(svc.store.pendingCount(), 0);
});

test('跨空间相同正文拒绝写入，不泄露原记录，空间内仍可去重', async t => {
  const { svc } = writeFixture(t);
  const { id } = svc.createSpace({ name: '第二空间' });
  const write = spaceId => svc.addUnit({ spaceId, claim: '相同正文' });
  const a = await write('default');
  const b = await write(id);
  assert.equal(b.ok, false);
  assert.equal(b.code, 'body_hash_conflict');
  assert.equal(b.id, undefined);
  assert.equal(svc.base.scoped(id).unitCount(), 0);
  assert.equal(svc.store.pendingCount(), 0);
  const again = await write('default');
  assert.equal(again.id, a.id);
  assert.equal(again.deduped, true);
});

test('语义去重保留不同主张，并忽略归档、冲突及已替代的候选', async t => {
  const { svc } = writeFixture(t);
  const a = await svc.addUnit({ claim: '周三出差' });
  const b = await svc.addUnit({ claim: '周末在家' });
  assert.notEqual(a.id, b.id);
  for (const status of ['tombstone', 'conflict', 'superseded']) {
    const claim = '候选 ' + status;
    const old = await svc.addUnit({ claim, status });
    const fresh = await svc.addUnit({ claim, body: '新正文 ' + status });
    assert.equal(fresh.ok, true);
    assert.notEqual(old.id, fresh.id);
    assert.equal(svc.unit(fresh.id).status, 'live');
  }
});

test('CLI 帮助命令和默认入口正常退出', () => {
  const cli = fileURLToPath(new URL('../bin/hui.mjs', import.meta.url));
  for (const args of [[], ['--help'], ['-h'], ['help']]) {
    const r = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', timeout: 10000 });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /hui stat/);
  }
});
