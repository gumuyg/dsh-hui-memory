import {migrate,migrationPlan,rollback,backup,restore} from '../../lib/evo/migration.mjs';
import {pendingReview} from '../../lib/evo/receipts.mjs';
import {DatabaseSync} from 'node:sqlite';
import {Library,requireOk,hash} from '../../lib/evo/db.mjs';
import {graph} from '../../lib/evo/atlas.mjs';
import {coverage} from '../../lib/evo/vectors.mjs';
import {join} from 'node:path';
import {existsSync,readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const [source,root,workspace,headers,previous,manifest,approvalHash]=process.argv.slice(2);
requireOk(root&&!existsSync(root),'验收需要独立的新目录');
const plan=migrationPlan(source),split=join(root,'split');
assert.throws(()=>migrate(source,split,'invalid'));
const r=migrate(source,split,plan.planId,{workspace,approval:manifest?JSON.parse(readFileSync(manifest,'utf8')):undefined,approvalHash,review:pendingReview(previous),sessions:headers?JSON.parse(readFileSync(headers,'utf8')):[]}),rb=rollback(split,join(root,'roundtrip.db'),join(split,'spaces'));
const lib=new Library(join(split,'spaces'));
try{
  let records=0,edges=0,visible=0,visibleEdges=0,untrusted=0,originals=0,missing=0,references=0;
  for(const {id} of lib.all()){
    const s=lib.space(id),g=graph(s,{limit:20000}),v=coverage(s);
    for(const {data} of s.stmt('SELECT data FROM items').iterate()){
      const x=JSON.parse(data);assert.equal(x.space,id);
      for(const e of x.evidence){assert.ok(s.item(e.id,e.version));references++}
    }
    const report=r.spaces[id];records+=report.records;edges+=report.edges;originals+=report.originals;
    visible+=g.total;visibleEdges+=g.edges.length;untrusted+=v.untrusted;missing+=v.missing;
    assert.equal(v.count,0);
  }
  let exceptions=0;
  const receipts=new Map(),archive=new DatabaseSync(join(split,'spaces','legacy-history.sqlite'),{readOnly:true});
  function checkReceipt(payload,digest){
    const id=JSON.parse(payload).id;
    assert.equal(hash(payload),digest);
    assert.ok(!receipts.has(id));receipts.set(id,digest);
  }
  try{
    for(const {id} of lib.all()){
      for(const row of lib.space(id).stmt("SELECT rowkey,data FROM legacy WHERE tbl='receipts'").iterate())
        checkReceipt(row.data,row.rowkey.startsWith('matched:')?row.rowkey.slice(8):hash(row.data));
    }
    for(const x of archive.prepare('SELECT * FROM exceptions').iterate()){
      assert.equal(hash(x.payload),x.digest);exceptions++;
    }
    assert.equal(exceptions,Object.entries(r.unassigned).reduce((n,[k,v])=>k==='receipts'?n:n+v,0));
    for(const row of archive.prepare('SELECT * FROM receipts WHERE state<>?').iterate('moved'))checkReceipt(row.payload,row.digest);
    const old=new DatabaseSync(source,{readOnly:true});
    try{
      for(const row of old.prepare('SELECT * FROM receipts').iterate())assert.equal(receipts.get(row.id),hash(JSON.stringify(row)));
      assert.equal(old.prepare('SELECT count(*) n FROM receipts').get().n,receipts.size);
    }finally{old.close()}
  }finally{archive.close()}
  backup(lib,join(root,'backup'));
  const restored=restore(join(root,'backup'),join(root,'restored'));
  const copy=new Library(join(root,'restored'));
  const created=[];
  try{
    for(const {id} of copy.all()){
      const db=copy.space(id);
      assert.equal(db.one('SELECT count(*) n FROM items').n,r.spaces[id].records);
      assert.equal(db.one('SELECT count(*) n FROM edges').n,r.spaces[id].edges);
      assert.equal(db.get('paused'),true);
      const x=db.add({claim:'演练',body:'仅在恢复测试副本创建'});
      db.update(x.id,x.version,{body:'模拟切换后新增和修改'},'rehearsal');
      created.push([id,x.id]);
    }
  }finally{copy.close()}
  const out=join(root,'after.db'),after=rollback(split,out,join(root,'restored'));
  const preserved=new Library(out+'.verified');
  try{
    assert.ok(after.requiresReconciliation&&after.sha256===plan.sha256);
    for(const [id,key] of created){
      const db=preserved.space(id);
      assert.equal(db.item(key,1).body,'仅在恢复测试副本创建');
      assert.equal(db.item(key).body,'模拟切换后新增和修改');
      assert.equal(lib.space(id).item(key)==null,true);
    }
  }finally{preserved.close()}
  console.log(JSON.stringify({approval:r.approval,exceptions,unresolvedPairs:r.unresolvedPairs,receiptPayloads:receipts.size,retainedChanges:created.length,spaces:lib.all().length,units:r.rows,links:r.links,documents:r.documents,verified:r.verified,held:r.quarantine.count,receipts:r.receipts,records,edges,originals,references,
    visible,visibleEdges,untrusted,missing,unassigned:r.unassigned,roundtrip:rb.sha256===plan.sha256,restored}));
}finally{lib.close()}
