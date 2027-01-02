import test from 'node:test';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {join} from 'node:path';
import {lab} from './helpers.mjs';
import {Library,hash} from '../../lib/evo/db.mjs';
import {migrate,migrationPlan} from '../../lib/evo/migration.mjs';
import {approvedCard as distill} from './helpers.mjs';
import {rank} from '../../lib/evo/recall.mjs';

test('人工归属严格绑定摘要、历史编号、源快照及工作区，墓碑不复活',t=>{
  const {root}=lab(t),file=join(root,'old.db'),db=new DatabaseSync(file);
  db.exec("CREATE TABLE units(id,space_id,created_at,claim,body,status);INSERT INTO units VALUES('m','default',3,'旧版','雪山','tombstone');CREATE TABLE receipts(id,op,target,at,space_id,after_json)");
  db.prepare("INSERT INTO receipts VALUES(7,'create','m',3,'unknown',?)").run(JSON.stringify({space:'gone',claim:'起初'}));
  const digest=hash(db.prepare('SELECT * FROM receipts').get()),unitHash=hash(db.prepare('SELECT * FROM units').get());
  db.close();
  const {sha256,planId}=migrationPlan(file),consolidation={sha256:hash('合并记录')};
  const move={seq:7,digest,target:'m',at:3,from:'gone',unitHash,bodySha:hash('雪山'),reason:'核对合并原文',proof:hash(consolidation)};
  const approval={workspace:root,sha256,moves:[move],reviews:[],consolidation};
  const ctx={workspace:root,review:[{seq:7,digest,reason:'["旧空间"]'}],approval,approvalHash:hash(approval)};
  const run=(name,x)=>migrate(file,join(root,name),planId,x);
  assert.throws(()=>run('other',{...ctx,workspace:join(root,'other')}),/工作区/);
  assert.throws(()=>run('sha',{...ctx,approvalHash:'x'}),/摘要/);
  for(const [name,patch] of Object.entries({snapshot:{sha256:'x'},number:{moves:[{...move,seq:8}]},body:{moves:[{...move,unitHash:'x'}]},duplicate:{moves:[move,move]}})){
    const obj={...approval,...patch};
    assert.throws(()=>run(name,{...ctx,approval:obj,approvalHash:hash(obj)}));
  }
  const done=run('ok',ctx);
  assert.deepEqual(done.receipts,{moved:1,review:0,history:0});
  const lib=new Library(join(root,'ok','spaces'));
  try{
    const s=lib.space();
    assert.equal(s.item('m').status,'archived');
    assert.equal(s.item('m').claim,'旧版');
    assert.equal(s.current(s.item('m')),false);
    assert.equal(rank(s,'雪山').length,0);
    assert.equal(hash(JSON.parse(s.one("SELECT data FROM legacy WHERE tbl='receipts'").data)),digest);
  }finally{lib.close()}
});

test('历史修订只在历史检索出现，不作为现行设置自动注入',t=>{
  const {s}=lab(t);
  const history=s.add({claim:'空闲延迟',body:'历史数据',kind:'fact',extra:{historical:true,scope:{tense:'past'}}});
  assert.equal(rank(s,'历史空闲延迟').length,1);
  assert.equal(rank(s,'当前空闲延迟').length,0);
  assert.equal(rank(s,'空闲延迟',{inject:true}).length,0);
  const card=distill(s,[history.id]);
  assert.ok(card.extra.historical);
  assert.equal(rank(s,'空闲延迟',{inject:true}).length,0);
});


import {apply} from '../../lib/evo/plugin.mjs';
import {workspaceKey,equivalent} from '../../lib/evo/decisions.mjs';

test('绑定后的迁移库拒绝来自其他工作区或缺失工作区的 DSH 工具、上下文和采集',async t=>{
  const {lib,s,root}=lab(t),hooks={},tools={};
  lib.save('workspace',workspaceKey(root));
  s.add({kind:'fact',claim:'九曲桥',body:'九曲桥在湖上'});
  apply({on(k,fn){hooks[k]=fn},inject([id],fn){if(id==='tools')fn({tools:{register(x){tools[x.name]=x}}})}},
    {reviewHome:lib.home,capture:true});
  try{
    const msg={role:'user',id:'turn',source:{kind:'user'},content:[{type:'text',text:'九曲桥'}]};
    for(const cwd of [undefined,join(root,'other'),root]){
      const session={id:'session',header:{cwd}},exec={agent:{session}};
      const out=await hooks['agent/pre-step'](exec,()=>({kind:'enter',messages:[msg]}));
      assert.equal(out.messages.length,cwd===root?2:1);
      if(cwd===root)assert.ok(await tools.hui_stat.execute({},exec));
      else{
        await assert.rejects(tools.hui_stat.execute({},exec),/工作区/);
        await assert.rejects(tools.hui_remember.execute({kind:'fact',claim:'新',body:'内容'},exec),/工作区/);
        assert.equal(s.list("kind='document'").length,0);
      }
    }
  }finally{hooks.dispose()}
});

test('折叠资料必须同源同版、分段原文完全一致，禁止仅凭名称或摘要去重',()=>{
  const a={source:'session:x',sha:hash('甲'),title:'同名',version:1,space_id:'gone'},b={...a,space_id:'default'};
  const p=[{ord:0,text:'甲',archived:0}];
  assert.ok(equivalent(a,b,p,p));
  for(const patch of [{source:'other'},{version:2},{archived:1},{sha:''},{occurred_at:3}])assert.ok(!equivalent(a,{...b,...patch},p,p));
  assert.ok(!equivalent(a,b,p,[{...p[0],text:'乙'}]));
});

test('工作台刷新后跟随宿主返回的版本，不保留编译时旧标签',async()=>{
  const code=readFileSync(new URL('../../lib/evo/workbench.js',import.meta.url),'utf8');
  const Desk=runInNewContext(code+'\nDesk',{module:{},AbortController,clearTimeout});
  const footer={},main={},el={querySelectorAll:()=>[]};
  const desk=Object.assign(Object.create(Desk.prototype),{el,embedded:true,page:'memory',rev:0,
    $:selector=>selector==='#version'?footer:selector==='main'?main:{},render:()=>'',curve(){}});
  for(const version of ['1.0.0-rc.3.2','1.0.0']){
    desk.req=async op=>op==='libraries'?{entries:[{id:'local'}]}:{id:'default',spaces:[],groups:{},version};
    await desk.refresh();
    assert.equal(footer.textContent,version);
  }
});
