import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Store } from '../lib/store.js';
import { replay } from '../lib/engine.js';
import { makeRoutes } from '../lib/routes.js';
import { DEFAULTS } from '../lib/config.js';
import { HuiService } from '../lib/service.js';

const now = Math.floor(Date.now() / 1000);
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'hui-core-regression-'));
  const store = new Store(join(dir, 'test.db'));
  const services = [];
  t.after(() => {
    for (const svc of services) svc.close();
    store.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  store.db.prepare('INSERT INTO spaces (id,name,created_at,updated_at) VALUES (?,?,?,?)').run('other', 'Other', now, now);
  function add(id, space = 'default', data = {}) {
    return store.insertUnit({ id, space_id: space, claim: id, body: 'body-'+id, body_sha: 'sha-'+id, strength: 0.6, encoded_at: now, last_seen_at: now, ...data });
  }
  return { store, add, services };
}
const cfg = { ...DEFAULTS, replay: { ...DEFAULTS.replay, conflictInEngine: false } };

test('scoped replay cannot read/write links, vectors, conflicts or consume observations of another space', async (t) => {
  const {store, add} = fixture(t);
  add('a'); add('b', 'other'); add('c', 'other');
  const scoped = store.scoped('default');
  store.setVector('b', [1, 0]);
  store.markConflict('b', 'c', 0.9);
  store.linkUpsert('a', 'b', 0.5, 'cooccur'); // legacy cross-space edge
  assert.equal(scoped.getVector('b'), null);
  assert.equal(scoped.listConflicts().length, 0);
  assert.equal(scoped.allLinks().length, 0);
  assert.equal(scoped.stats().links, 0);
  store.linkUpsert('b', 'c', 0.4, 'cooccur');
  assert.deepEqual(store.scoped('other').allLinks().map(l => [l.src, l.dst]), [['b', 'c']]);
  assert.equal(store.scoped('other').stats().links, 1);
  assert.equal(scoped.linksFor('a').length, 0);
  assert.equal(scoped.linkUpsert('a', 'c', 0.7, 'cooccur'), null);
  for (const unit_id of ['a', 'b', 'c']) store.recordObservation({ unit_id, kind:'mention', at:now, session:'same-session' });
  const report = await replay(scoped, cfg, {dryRun:false, now});
  assert.equal(report.changes.some(c => c.op === 'link' && c.target.includes('b')), false);
  assert.equal(store.scoped('other').pendingObservations().length, 2);
  assert.equal(scoped.pendingObservations().length, 0);
});
test('archive and superseded records stay inactive after replay; prefix matches do not merge', async(t) => {
  const {store,add,services} = fixture(t);
  add('old', 'default', {strength:0.05, status:'live'});
  add('winner', 'default', {claim:'相同事实', strength:0.8});
  add('loser', 'default', {claim:'相同事实', strength:0.5});
  add('prefix1','default',{claim:'共同前缀'.repeat(15)+'肯定'});
  add('prefix2','default',{claim:'共同前缀'.repeat(15)+'否定'});
  add('already','default',{status:'superseded'});
  const scoped=store.scoped('default');
  const before=store.getUnit('old');
  await replay(scoped,cfg,{dryRun:true, now});
  assert.deepEqual(store.getUnit('old'),before);
  await replay(scoped,cfg,{dryRun:false,now});
  assert.equal(store.getUnit('old').status,'tombstone');
  assert.equal(store.getUnit('old').body,before.body);
  assert.equal(store.getUnit('loser').status,'superseded');
  assert.equal(store.getUnit('loser').superseded_by,'winner');
  assert.equal(store.getUnit('already').status,'superseded');
  assert.equal(store.getUnit('prefix1').superseded_by,null);
  assert.equal(store.getUnit('prefix2').superseded_by,null);
});
test('HTTP routes reject cross-origin port and invalid space; preserve query values and JSON errors', async(t) => {
  const {store} = fixture(t);
  const service={spaceId:'default',base:store, why:id=>({id}), map:params=>params, docAdd: async body=>({ok:true,...body})};
  let resolves = 0;
  const routes=makeRoutes({service,resolveSpace:()=>{resolves++;return service;},pinCwd:()=>({})});
  const server=createServer((req,res)=>routes.find(r=>r.path===new URL(req.url,'http://localhost').pathname).handler(req,res));
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const base='http://127.0.0.1:'+server.address().port;
  let r=await fetch(base+'/hui-memory/why?id=hello+world%3Dx',{headers:{origin:base}}); assert.equal(r.status,200); assert.equal((await r.json()).id,'hello world=x');
  r=await fetch(base+'/hui-memory/why?id=a',{headers:{origin:'http://127.0.0.1:1'}}); assert.equal(r.status,403);
  r=await fetch(base+'/hui-memory/why?id=a&space=missing'); assert.equal(r.status,404); assert.equal(resolves,0);
  r=await fetch(base+'/hui-memory/why?id=a',{headers:{origin:base.replace('http:', 'https:')}}); assert.equal(r.status,403);
  r=await fetch(base+'/hui-memory/pin-cwd',{method:'POST',headers:{'content-type':'application/json'},body:'{'}); assert.equal(r.status,400);
  for (const p of ['doc-add','doc-delete','doc-purge','doc-purge-precheck','intake-done','intake-digest','persona/migrate']) {
    r=await fetch(base+'/hui-memory/'+p); assert.equal(r.status,405,p);
  }
  r=await fetch(base+'/hui-memory/doc-add?space=default',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({space:'other',text:'test'})}); assert.equal(r.status,400);
  r=await fetch(base+'/hui-memory/doc-add',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({text:'test'})}); assert.equal(r.status,200);
});

test('addUnit uses destination space embedding and stores vectors after unit insert', async(t) => {
  const {store,add,services} = fixture(t);
  add('existing','default',{claim:'相同事实'});
  store.setVector('existing',[1,0]);
  const svc=new HuiService({...DEFAULTS,dbPath:store.path,soulPath:null});
  const spaces=[];
  svc.embedderFor=(id)=>{spaces.push(id);return {embed:async()=>[1,0]};};
  services.push(svc);
  const out=await svc.addUnit({spaceId:'other',claim:'相同事实',body:'另一个空间的正文'});
  assert.equal(out.ok,true);
  assert.notEqual(out.id,'existing');
  assert.equal(store.getUnit(out.id).space_id,'other');
  assert.deepEqual([...store.getVector(out.id)],[1,0]);
  assert.deepEqual(spaces,['other']);
  assert.equal((await svc.addUnit({spaceId:'missing',claim:'非法空间'})).ok,false);
  const collision=await svc.addUnit({spaceId:'default',claim:'另一主张',body:'另一个空间的正文'});
  assert.equal(collision.code,'body_hash_conflict');
  assert.equal(collision.id,undefined);
});

test('persona review is scoped, hard-axis edits cannot bypass review, stale proposals cannot overwrite', (t) => {
  const {store,services} = fixture(t);
  const cfg={...DEFAULTS,dbPath:store.path,soulPath:null};
  const svc = new HuiService(cfg,'default'), other=new HuiService(cfg,'other');
  services.push(svc,other);
  const soul = '## 轴 1 · 叙事身份\n我叫洄。\n## 轴 2 · 规范承诺\n不擅自改变配置。\n细节约束甲。\n## 轴 4 · 价值与仲裁\n底线第一。\n## 轴 3 · 表达与风格\n简短。';
  assert.equal(svc.saveSoul(soul).ok,true);
  assert.equal(other.saveSoul(soul.replace('我叫洄','我叫乙')).ok,true);
  svc.setSettings({brainReview:'never'});
  const r=svc.brainWrite({content:soul.replace('细节约束甲','细节约束乙')});
  assert.equal(r.code,'needs_review');
  assert.equal(svc.brainPending().reason,'hard_axis_change');
  assert.equal(other.brainPending(),null);
  assert.equal(other.settings().brainReview,'first');
  assert.equal(other.brainApprove().code,'no_pending');
  const edited=soul.replace('简短。','简洁。');
  assert.equal(svc.saveSoul(edited).ok,true);
  assert.equal(svc.brainApprove().code,'stale_pending');
  assert.equal(svc.soulText(),edited);
  assert.ok(svc.brainPending());
  svc.brainReject();
  const repeated = edited+'\n## 轴 3 · 表达与风格\n补充描述。';
  const saved=svc.brainWrite({content:repeated});
  assert.equal(saved.ok,true);
  const text=svc.soulText();
  assert.equal(text.match(/## 轴 3/g).length,1);
  assert.ok(text.includes('补充描述。'));
});

test('live replay rejects duplicate fixed facts and leaves strengths, observations and statuses unchanged', async(t) => {
  const {store,add,services} = fixture(t);
  add('f1','default',{claim:'我偏爱清晰的记忆',strength:0.95,status:'fixed',emotion:1});
  add('f2','default',{claim:'我偏爱清晰的记忆',strength:0.95,status:'fixed',emotion:1});
  store.recordObservation({unit_id:'f1',kind:'mention',at:now});
  const svc=new HuiService({...DEFAULTS,dbPath:store.path,soulPath:null});
  services.push(svc);
  // Take both snapshots on the same initialized connection: SQLite may cache
  // the old schema on a second connection until its next query on Windows.
  const before=svc.base.allUnits();
  const report=await svc.replay({dryRun:false,now});
  assert.equal(report.mode,'rejected');
  assert.ok(report.selfCheck.failures.some(f=>f.code==='duplicate_fact_set'));
  assert.deepEqual(svc.base.allUnits(),before);
  assert.equal(store.scoped('default').pendingObservations().length,1);
});

test('vector reindex failure preserves old vectors; successful replacement excludes archived and foreign rows', async(t) => {
  const {store,add,services}=fixture(t);
  add('reindex1'); add('reindex2'); add('foreign','other'); add('archive','default',{status:'tombstone'});
  for(const id of ['reindex1','reindex2','foreign']) store.setVector(id,[1,0]);
  const svc=new HuiService({...DEFAULTS,dbPath:store.path,soulPath:null});
  services.push(svc);
  svc.probeEmbedder=async()=>({ok:true,dim:3});
  let calls=0; let fail=true;
  Object.defineProperty(svc,'embedder',{value:{embed:async()=>{calls++;if(fail && calls===2)throw Error('test failure');return [0,1,0];}}});
  let res=await svc.fillVectors({force:true});
  assert.equal(res.ok,false);
  assert.deepEqual([...store.getVector('reindex1')],[1,0]);
  fail=false;
  res=await svc.fillVectors({force:true});
  assert.equal(res.ok,true);
  assert.equal(res.embedded,2);
  assert.deepEqual([...store.getVector('reindex1')],[0,1,0]);
  assert.deepEqual([...store.getVector('foreign')],[1,0]);
  assert.equal(store.getVector('archive'),null);
});
test('CLI options are not recall query text; seed reset requires explicit demo-only database', t => {
  const {store,add}=fixture(t);
  add('real');
  const cli=fileURLToPath(new URL('../bin/hui.mjs',import.meta.url));
  const run=(...args)=>spawnSync(process.execPath,[cli,...args],{encoding:'utf8',timeout:5000});
  assert.equal(run('help').status,0);
  const empty=run('recall','--db',store.path);
  assert.equal(empty.status,1); assert.match(empty.stderr,/recall 需要查询词/);
  assert.notEqual(run('seed','--reset','--no-embed').status,0);
  assert.notEqual(run('seed','--reset','--db',store.path,'--no-embed').status,0);
  assert.ok(store.getUnit('real'));
});
