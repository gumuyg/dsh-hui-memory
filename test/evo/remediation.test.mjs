import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {join} from 'node:path';
import {lab,put} from './helpers.mjs';
import {Library,hash} from '../../lib/evo/db.mjs';
import {migrate,migrationPlan,rollback} from '../../lib/evo/migration.mjs';
import {historyPage} from '../../lib/evo/receipts.mjs';
import {inject} from '../../lib/evo/recall.mjs';
import {permit} from '../../lib/evo/memory.mjs';

test('待核回执即使补齐来源仍保留隔离，同号内容改变则拒绝沿用旧清单',t=>{
  const {root}=lab(t),file=join(root,'old.db'),db=new DatabaseSync(file);
  db.exec("CREATE TABLE units(id,space_id,created_at);CREATE TABLE receipts(id,op,target,at,space_id,after_json);INSERT INTO receipts VALUES(7,'create','m',3,'unknown','{}')");
  const row=db.prepare('SELECT * FROM receipts').get();
  const review=[{seq:7,digest:hash(JSON.stringify(row)),reason:'["人工复核"]'}];
  db.exec("ALTER TABLE units ADD COLUMN claim;ALTER TABLE units ADD COLUMN body;INSERT INTO units VALUES('m','default',1,'山','雪山')");
  db.close();
  const target=join(root,'split'),plan=migrationPlan(file);
  const report=migrate(file,target,plan.planId,{review});
  assert.deepEqual(report.receipts,{moved:0,history:0,review:1});
  const copy=new Library(join(target,'spaces'));
  try{
    assert.equal(historyPage(copy,{state:'review'}).rows[0].id,7);
    assert.equal(copy.space().one("SELECT count(*) n FROM legacy WHERE tbl='receipts'").n,0);
  }finally{copy.close()}
  assert.throws(()=>migrate(file,join(root,'changed'),plan.planId,{review:[{...review[0],digest:'x'}]}),/待核/);
});
test('未结案旧冲突双端不得注入或共享，孤立关系和向量在空间外保留原数据',async t=>{
  const {root}=lab(t),file=join(root,'old.db'),db=new DatabaseSync(file);
  db.exec("CREATE TABLE units(id,space_id,created_at,claim,body);INSERT INTO units VALUES('a','default',1,'青山','蓝色'),('b','default',2,'青山','白色');CREATE TABLE conflicts(a_unit,b_unit,resolved);INSERT INTO conflicts VALUES('a','b',0);CREATE TABLE links(src,dst);INSERT INTO links VALUES('old1','old2');CREATE TABLE embedding_vectors(unit_id,vector);INSERT INTO embedding_vectors VALUES('old1',x'0102')");
  db.close();
  const target=join(root,'split'),plan=migrationPlan(file);
  const rep=migrate(file,target,plan.planId);
  const copy=new Library(join(target,'spaces'));
  try{
    copy.create('b');const s=copy.space();
    assert.ok(s.item('a').conflict&&s.item('b').conflict);
    assert.throws(()=>permit(s,{reader:'b',ids:['a'],expires:2e9}));
    assert.equal((await inject(s,'青山',{session:'s',workspace:'w'})).text,'');
    assert.equal(rep.unresolvedPairs,1);
    assert.deepEqual(historyPage(copy).exceptions,{links:1,embedding_vectors:1});
    const vault=new DatabaseSync(join(copy.home,'legacy-history.sqlite'),{readOnly:true});
    try{
      const rows=vault.prepare('SELECT * FROM exceptions').all();
      assert.equal(rows.length,2);assert.ok(rows.every(r=>hash(r.payload)===r.digest));
      assert.equal(JSON.parse(rows.find(r=>r.tbl==='embedding_vectors').payload).vector.base64,'AQI=');
    }finally{vault.close()}
  }finally{copy.close()}
});
test('对切换过的库必须明确给出现用库路径，回滚不得默认使用陈旧副本',t=>{
  const {root}=lab(t),file=join(root,'old.db'),db=new DatabaseSync(file);
  db.exec('CREATE TABLE units(id,space_id,created_at)');db.close();
  const target=join(root,'split');migrate(file,target,migrationPlan(file).planId);
  assert.throws(()=>rollback(target,join(root,'out.db')),/现用/);
  const other=join(root,'other');
  migrate(file,other,migrationPlan(file).planId);
  assert.throws(()=>rollback(target,join(root,'wrong.db'),join(other,'spaces')),/本次迁移/);
});


import {rebuild,coverage} from '../../lib/evo/vectors.mjs';
import * as resources from '../../lib/evo/resources.mjs';
import * as provider from '../../lib/evo/provider.mjs';

const fake=async inputs=>({vectors:inputs.map(()=>new Float32Array(1024).fill(1/32))});
test('每八条保存检查点，重启校验后仅重算未完成项，激活前仍读取旧代次',async t=>{
  const {s,lib}=lab(t);
  for(let i=0;i<17;i++)put(s,'批次'+i);
  await rebuild(s,{client:fake});
  const before=s.get('generation'),stop=new AbortController();
  await assert.rejects(rebuild(s,{client:fake,signal:stop.signal,progress:p=>{if(p.done===8)stop.abort()}}));
  assert.deepEqual(s.get('generation'),before);
  const reopened=new Library(lib.home);
  try{
    const copy=reopened.space(),calls=[];
    const result=await rebuild(copy,{client:a=>{calls.push(a.length);return fake(a)}});
    assert.equal(result.resumed,8);assert.deepEqual(calls,[8,1]);
    assert.equal(coverage(copy).count,17);assert.equal(copy.get('stagedVectors'),null);
  }finally{reopened.close()}
});
test('检查点正文或向量已变化时不得继承，旧索引保持独立',async t=>{
  const {s}=lab(t);
  const x=put(s,'杭州');for(let i=0;i<8;i++)put(s,'地点'+i);
  for(const change of ['input','corrupt']){
    const stop=new AbortController();
    await assert.rejects(rebuild(s,{client:fake,signal:stop.signal,progress:()=>stop.abort()}));
    if(change==='input')s.update(x.id,1,{body:'西湖'},'修订');
    else s.run("UPDATE vectors SET vec=zeroblob(4096) WHERE generation=?",s.get('stagedVectors').id);
    const actual=await rebuild(s,{client:fake});
    assert.equal(actual.resumed,0);assert.equal(coverage(s).count,9);
  }
});
test('每批检查冷载、实际空闲和模型摘要，低资源不派发，取消不会占用队列',async t=>{
  const off=resources.embeddingReady;
  assert.equal(await off(()=>false),false);
  const ready=extra=>extra?false:true;
  assert.equal(await off(ready,async()=>[]),false);
  assert.equal(await off(ready,async()=>[{digest:'wrong'}]),false);
  const {model}=await import('../../lib/evo/vectors.mjs');
  assert.equal(await off(ready,async()=>[{digest:model.digest}]),true);
  const {s}=lab(t);put(s,'样本');let calls=0;
  const stop=new AbortController();
  await assert.rejects(rebuild(s,{signal:stop.signal,available:async()=>false,progress:()=>stop.abort(),
    client:a=>{calls++;return fake(a)}}));
  assert.equal(calls,0);
});
test('后台默认 agnes，MiniMax 仅在已登记且通过指定模型验证后才可绑定，禁止意外回退',async()=>{
  const approved={provider:'agnes',model:'agnes-3.0-flash'};
  const option={provider:'minimax',model:'MiniMax-M3.1-Flash'};
  const llm={isModelInCatalog:async()=>true};
  assert.deepEqual(await provider.generationRoute(llm),approved);
  assert.equal(await provider.generationRoute(llm,option.model),null);
  assert.equal(await provider.generationRoute(llm,option.model,approved),null);
  assert.deepEqual(await provider.generationRoute(llm,option.model,option),option);
  assert.equal(await provider.generationRoute(llm,'other',option),null);
  llm.isModelInCatalog=async()=>false;
  assert.equal(await provider.generationRoute(llm),null);
  assert.equal(await provider.generationRoute(llm,option.model,option),null);
});
