// 在含完整向量的恢复副本中，实测本机召回和切换后新版本的回滚保全。只打印汇总。
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {Library} from '../../lib/evo/db.mjs';
import {rollback,restore} from '../../lib/evo/migration.mjs';
import {coverage,vectorRank,embed,profile} from '../../lib/evo/vectors.mjs';
import {settings} from '../../lib/evo/options.mjs';
import {propose,execute} from '../../lib/evo/evolution.mjs';
import {rank,recall} from '../../lib/evo/recall.mjs';
import {resources,embeddingReady} from '../../lib/evo/resources.mjs';
const [migration,backup,dest]=process.argv.slice(2);
const live=join(dest,'live'),out=join(dest,'rollback.db');
restore(backup,live);
const l=new Library(live),before=JSON.parse(readFileSync(join(migration,'migration.json')));
const changes=[],samples=[];
let mutation;
function verifyMutation(s){
  const {original,deleted,replacement,archive,correct}=mutation;
  assert.deepEqual(s.item(original.id,original.version),original);
  assert.equal(s.item(original.id).status,'superseded');
  const updated=s.item(replacement);
  assert.equal(updated.replaces,original.id);
  assert.equal(updated.body,'演练修订正文，仅限切换回滚验收');
  assert.deepEqual(s.item(deleted.id,deleted.version),deleted);
  const tomb=s.item(deleted.id);
  assert.equal(tomb.status,'archived');assert.ok(!s.current(tomb));
  for(const item of [original,deleted]){
    const row=s.one('SELECT vec FROM vectors WHERE generation=? AND id=?',s.get('generation').id,item.id);
    const v=new Float32Array(row.vec.buffer,row.vec.byteOffset,1024);
    assert.ok(!vectorRank(s,v,.99,25).some(h=>h.id===item.id));
    assert.ok(!rank(s,item.claim,{vector:v}).some(h=>h.item.id===item.id));
  }
  for(const p of [archive,correct])assert.ok(s.one("SELECT 1 FROM audit WHERE op='execute' AND target=?",p));
}
let rows=0,verified=0,spaces=0;
function vectors(s){
  const state=s.get('generation'),sum=createHash('sha256');
  if(state){
    assert.equal(state.profile,profile);
    for(const row of s.stmt('SELECT id,stamp,vec FROM vectors WHERE generation=? ORDER BY id').iterate(state.id)){
      sum.update(row.id).update(row.stamp).update(row.vec);
    }
  }
  return sum.digest('hex');
}
try{
  assert.equal(l.setting('migrationId'),before.migrationId);
  const enough=resources();
  while(!await embeddingReady(enough))await new Promise(r=>setTimeout(r,2000));
  const cfg=settings(l.space()).resources;
  assert.equal(cfg.online,1);
  await embed(['恢复后语义检索测试'],cfg);
  for(const {id} of l.all()){
    const s=l.space(id),n=coverage(s);
    spaces++;
    assert.equal(n.missing,0);assert.ok(s.get('paused'));
    rows+=n.count;
    if(n.count){
      const gen=s.get('generation');
      for(const row of s.stmt('SELECT id,vec FROM vectors WHERE generation=?').iterate(gen.id)){
        const v=new Float32Array(row.vec.buffer,row.vec.byteOffset,1024);
        assert.ok(v.every(Number.isFinite));
        const norm=v.reduce((sum,a)=>sum+a*a,0);
        assert.ok(norm>.99&&norm<1.01);
        const best=vectorRank(s,v,.99,1);
        assert.ok(best.length===1&&best[0].cos>.99);verified++;
      }
      const candidates=s.rows("SELECT i.id FROM items i JOIN vectors v ON i.id=v.id WHERE v.generation=? AND i.status IN ('active','fixed') AND i.kind IN ('fact','passage') AND length(json_extract(data,'$.body')) BETWEEN 6 AND 120 ORDER BY i.id",gen.id);
      const x=candidates.map(r=>s.item(r.id)).find(x=>s.current(x)&&!s.disputed(x)&&x.at<=Date.now()/1000);
      if(x){
        const result=await recall(s,x.claim+'\n'+x.body);
        assert.ok(!result.stats.degraded&&result.hits.some(h=>h.reasons.includes('语义')&&h.cos>.99));
        samples.push(Math.round(result.stats.ms));
      }
    }
    const x=s.add({claim:'回退验收',body:'仅写入合成副本，新增第一版'});
    s.update(x.id,1,{body:'仅写入合成副本，第二版'},'sample');
    if(id==='default'){
      // 取两条切换前已经存在且可召回的不同原记录，经过真实审核流程修订和逻辑删除。
      const [original,deleted]=s.list("kind='fact' AND status='active' ORDER BY id").filter(y=>y.source==='legacy'&&s.current(y)&&!s.disputed(y)&&!y.extra.anchored&&!y.extra.historical);
      assert.ok(original&&deleted);
      s.set('paused',false);
      try{
        const run=(kind,x,text='')=>execute(s,propose(s,{kind,target:x.id,version:x.version,text}).id,'reviewer');
        const correct=run('correct',original,'演练修订正文，仅限切换回滚验收'),archive=run('archive',deleted);
        mutation={original,deleted,replacement:correct.result.id,archive:archive.id,correct:correct.id};
      }finally{s.set('paused',true)}
      verifyMutation(s);
    }
    changes.push([id,x.id,vectors(s)]);
  }
  assert.equal(rows,verified);assert.ok(samples.length);
}finally{l.close()}
const proof=rollback(migration,out,live);
assert.equal(proof.sha256,before.sha256);assert.ok(proof.requiresReconciliation);
const lib=new Library(out+'.verified');
try{
  for(const [id,x,sum] of changes){
    const s=lib.space(id);
    assert.equal(s.item(x,1).body,'仅写入合成副本，新增第一版');
    assert.equal(s.item(x).body,'仅写入合成副本，第二版');
    assert.equal(vectors(s),sum);
    if(id==='default')verifyMutation(s);
    assert.ok(s.get('paused')&&!s.get('host')&&!s.get('auto'));
  }
}finally{lib.close()}
console.log(JSON.stringify({spaces,rows,verified,semanticMs:samples,retainedChanges:changes.length,versions:2,preexistingEdited:1,preexistingArchived:1,audited:true,deletedExcluded:true,rollbackExact:true,vectorBytesVerified:true}));

