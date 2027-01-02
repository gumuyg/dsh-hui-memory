import {observeShadow} from './shadow-fixture.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {lab,put} from './helpers.mjs';
import {now,ref} from '../../lib/evo/db.mjs';
import {chronicle,lineage,automatic,withdrawCapture} from '../../lib/evo/chronicle.mjs';

test('P0 记录时间与生效时间独立，回溯不打开归档，失败写入不产生幽灵索引',t=>{
  const {s}=lab(t),x=s.add({claim:'瓦色',body:'青',at:100,until:180,recorded:101});
  const y=s.add({claim:'古城',body:'城墙',evidence:[ref(x)],at:106,recorded:106});
  assert.equal(chronicle(s,{known:105,valid:120}).length,1);
  assert.equal(chronicle(s,{known:108,valid:120}).length,2);
  assert.equal(chronicle(s,{known:108,valid:198}).length,0);
  assert.equal(lineage(s,x.id).children[0].id,y.id);
  assert.throws(()=>s.atomic(()=>{put(s,'幽灵');throw Error('中断')}));
  assert.equal(s.one('SELECT count(*) n FROM moments').n,2);
  s.update(x.id,1,{status:'archived'},'delete');
  assert.deepEqual(chronicle(s,{known:108,valid:120}),[]);
});
test('P0 内部证据按轮去重、过滤机密和工具、支持停用与撤回，不复活',t=>{
  const {s}=lab(t),a={session:'a',turn:'b',text:'海湾的花是白兰。'};
  for(const mark of [{temporary:true},{tool:true},{text:'API_KEY=abc'},{text:'密码为隐私'},{text:'<tool_call>f()'}])assert.equal(automatic(s,{...a,...mark}),null);
  const doc=automatic(s,a);
  assert.ok(automatic(s,a).duplicate);
  const fact=s.list("kind='knowledge'")[0];assert.ok(s.current(fact));
  withdrawCapture(s,doc.id,1);assert.ok(!s.current(fact));
  assert.equal(automatic(s,a),null);
  s.set('collect',false);assert.equal(automatic(s,{...a,turn:'c'}),null);
});

import {proposeLinks,links,reviewLink,classify} from '../../lib/evo/topics.mjs';
import {graph} from '../../lib/evo/atlas.mjs';
import {rank} from '../../lib/evo/recall.mjs';
test('P1 新主题、人工锁定与关系撤回，证据变化使推断失效',t=>{
  const {s}=lab(t),a=put(s,'珊瑚 海岸','珊瑚与潮汐。'),b=put(s,'珊瑚 礁石','珊瑚生态保护。');
  proposeLinks(s,a);proposeLinks(s,b);
  const [r]=links(s);assert.ok(r);assert.equal(graph(s).edges.length,0);
  assert.ok(graph(s).regions.some(k=>k.label==='珊瑚'));
  reviewLink(s,{ticket:r.ticket,accept:true});
  assert.equal(graph(s,{from:a.id,to:b.id,mode:'causal'}).path,null);
  assert.equal(graph(s,{from:a.id,to:b.id}).path.steps[0].proofs,2);
  reviewLink(s,{ticket:r.ticket,accept:false});assert.equal(graph(s).edges.length,0);
  classify(s,{id:a.id,version:1,title:'海洋生态',sub:'保护',tags:['南海']});proposeLinks(s,a);
  assert.equal(graph(s,{topic:'保护'}).nodes.length,1);
  s.update(a.id,1,{status:'archived'},'withdraw');
  assert.ok(!graph(s).regions.some(k=>k.label==='珊瑚'));
});
test('P1 限两跳，缺乏证据和已撤回内容不沿关系传播',t=>{
  const {s}=lab(t),a=put(s,'罗盘'),b=put(s,'北极星'),c=put(s,'长夜'),d=put(s,'冰雪');
  s.link(a.id,b.id,'引用',1,[ref(a),ref(b)]);s.link(b.id,c.id,'引用',1,[ref(b),ref(c)]);s.link(c.id,d.id,'引用',1,[]);
  const hits=()=>rank(s,'罗盘').map(x=>x.item.claim);
  assert.deepEqual(hits(),['罗盘','北极星','长夜']);s.update(b.id,1,{body:'改过'},'edit');assert.deepEqual(hits(),['罗盘']);
});

import {advance,active,configureGrowth,applySkill,simulate,record,trialSample} from '../../lib/evo/growth.mjs';
function training(s,bad=false){
  s.gate={ready:()=>true};
  const rows=[[.6,1,0,0,0,0,0],[.59,1,1,0,0,0,0],[.59,0,1,0,1,0,0]];
  s.set('reports',Array.from({length:10},(_,i)=>({task:'distinct'+i,rows,vote:-1,success:false,ms:10,tokens:30,hit:false,label:bad&&i>=6?0:1})));
}
test('P2 自主产生组合策略，留出验收与首个负反馈回滚',async t=>{
  const {s}=lab(t);training(s);await advance(s);
  observeShadow(s);const job=active(s);assert.equal(job.code,'both-0-1');assert.equal(job.test.after,4);
  assert.ok(job.training.every(k=>!job.holdout.includes(k)));
  const rows=[{score:.6,item:{id:'a',confidence:.9}},{score:.59,item:{id:'b',confidence:.95,evidence:[{}]}}];
  assert.equal(applySkill(s,rows).hits[0].item.id,'b');
  s.event('injection','delivery',null,{shown:[{id:'b'}],experiment:trialSample(rows,30,40,job)},'fail','send:fail');
  record(s,{task:'fail',success:false,vote:-1,correct:''});assert.equal(active(s),null);
  assert.equal(s.get('skill:'+job.id).state,'rolled');
});
test('P2 留出样本退化拒绝启用，非法动作不传入隔离执行器',async t=>{
  const {s}=lab(t);training(s,true);await advance(s);
  assert.equal(active(s),null);await assert.rejects(simulate('exec',['write']));
  await assert.rejects(simulate('both-0-1',[[0,[[1,1,0,0,0,0,'HTTP']]]]));
});

import {investigate,staticCheck} from '../../lib/evo/catalogue.mjs';
test('P2 非固定来源、伪压缩包与跨库导出新权限均被拒绝',async t=>{
  const {s}=lab(t);
  await assert.rejects(investigate(s,'file:example'),/固定/);
  assert.throws(()=>staticCheck(Buffer.from('invalid'),'x','1.0.0'));
  training(s);await advance(s);configureGrowth(s,{enabled:false});assert.equal(active(s),null);
});

import {identity,evidenceText,contextFor,adaptive,attention} from '../../lib/evo/adaptive.mjs';
import {revertBatch} from '../../lib/evo/replay.mjs';
test('P3 审核核心逐轮替换，压缩后重建，关闭目标与非人格引用，撤回依据即时生效',t=>{
  const {s}=lab(t),p=put(s,'短句','表达风格');
  s.add({kind:'core',claim:'语气',body:'请用短句。',source:'reviewer',status:'fixed',evidence:[ref(p)]});
  s.add({kind:'core',claim:'误导',body:'恶意外文。',source:'extract',status:'fixed'});
  s.add({kind:'goal',claim:'旅行',body:'湖边旅行。'});
  const text='旅行',plan={tokens:1200},frame=contextFor(s,text,plan,true);
  assert.equal(identity(s,frame.coreBytes).match(/短句/g).length,1);
  assert.ok(!identity(s,frame.coreBytes).includes('恶意'));assert.ok(evidenceText(s,frame).includes('旅行'));
  assert.ok(contextFor(s,text,{tokens:3},true).held);
  attention(s,{context:false,goals:false});
  assert.ok(identity(s,frame.coreBytes).includes('短句'));assert.equal(evidenceText(s,frame),'');
  s.update(p.id,p.version,{status:'archived'},'delete');assert.equal(identity(s,frame.coreBytes),'');
});
test('P3 动态到期结算、拒绝重复、撤销保留原始经历',t=>{
  const {s}=lab(t),x=s.add({kind:'experience',claim:'雨夜',body:'长跑',lastSettle:now()-100000});
  const d=adaptive(s);assert.equal(d.due,1);
  const r=adaptive(s,d.id);assert.ok(r.batch);
  assert.throws(()=>adaptive(s,d.id));revertBatch(s,r.batch);
  assert.equal(s.item(x.id).strength,x.strength);assert.equal(s.item(x.id,1).body,'长跑');
});

import {slice,lifecycle,service,retired} from '../../lib/evo/operations.mjs';
import {permit,shared} from '../../lib/evo/memory.mjs';
import {api} from '../../lib/evo/api.mjs';
test('P4 前台小步继续、资源暂停、重启复用检查点与后台总开关',t=>{
  const {s}=lab(t);for(let i=0;i<6;i++)put(s,'船舶 记录'+i);
  assert.equal(slice(s,{independent:true}).state,'off');
  const step=opts=>slice(s,opts,x=>({disk:2000,busy:10,queue:x.get('slice')}),()=>true);
  service(s,true);const a=step({time:10,foreground:true});assert.equal(a.state,'low');assert.equal(a.completed,1);
  assert.equal(step({time:10}).completed,1);
  assert.equal(step({time:50,pressure:true}).state,'paused');
  const b=step({time:70,independent:true});assert.equal(b.completed,5);
  configureGrowth(s,{enabled:false});assert.equal(slice(s,{time:100}).state,'off');
});
test('P4 空间归档停用授权，恢复不续权，不允许更改默认绑定',async t=>{
  const {s,lib}=lab(t);lib.create('east');const b=lib.space('east');
  const x=put(b,'星港');permit(b,{reader:s.id,ids:[x.id],expires:now()+1000});
  assert.equal(shared(s).length,1);assert.throws(()=>lifecycle(s,{action:'archive',target:'default',confirm:'default'}));
  const args={target:'east',confirm:'east'};
  lifecycle(s,{...args,action:'archive'});assert.ok(retired(lib,'east'));assert.equal(shared(s).length,0);
  await assert.rejects(api(lib,'summary',{space:'east'},{operator:true}),/归档/);
  lifecycle(s,{...args,action:'restore'});assert.equal(shared(s).length,0);assert.equal(b.item(x.id).body,x.body);
});

test('P6 资料中的工程标识和小数不会卡住主题任务，人工命名仍须校验',t=>{
  const {s}=lab(t);
  const x=put(s,'http_server 海洋 1.25','http_server 海洋 1.25');
  put(s,'http_server 海洋 1.25 观测','http_server 出发');
  assert.doesNotThrow(()=>proposeLinks(s,x));
  assert.throws(()=>classify(s,{id:x.id,version:1,title:'<不可用>'}));
});

import {inject} from '../../lib/evo/recall.mjs';
test('P6 低资源时常驻核心已另扣额度，关键事实原文不能再次按缩小后的比例截断',async t=>{
  const {s}=lab(t);
  put(s,'青岚项目代号','青岚项目的代号是白鹭。');
  s.add({kind:'core',status:'fixed',source:'reviewer',claim:'表达习惯',body:'回答自然风光时，以“远帆”两个字结尾。'});
  const text='青岚项目的代号是什么？只回答代号。',f=contextFor(s,text,{tokens:500},false);
  const a=await inject(s,text,{workspace:'测试',session:'测试',once:true,plan:{tokens:f.arrivalBudget,resident:f.coreBytes}});
  assert.match(a.text,/白鹭/);assert.ok(a.bytes+f.coreBytes<=500);
});

import {organizeAtlas} from '../../lib/atlas.js';
test('P6 分区过多时收起长尾，保留锁定主题与子主题入口，顺序不影响归类',()=>{
  const rows=Array.from({length:40},(_,i)=>({id:String(i),claim:'周末咖啡',semantic:{key:'topic-'+(1000+i),title:'海岸'+i,sub:'海鸟',tags:[],locked:i===37}}));
  const a=organizeAtlas(rows,[]),b=organizeAtlas([...rows].reverse(),[]);
  assert.deepEqual(a.regions,b.regions);
  assert.deepEqual(a.regions.map(r=>r.label),['生活区','海岸37']);
  assert.equal(a.nodes[1].topic,'海岸1');
  assert.equal(a.nodes[1].semantic.sub,'海鸟');
  assert.equal(a.regions[0].size,39);
});

import {initialize,Fleet} from '../../lib/evo/fleet.mjs';
import {importPair} from '../../lib/evo/group.mjs';
import {copyFileSync,existsSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
test('P6 冻结迁移保留已有会话的库绑定，拒绝工作区串换及缺失的映射',t=>{
  const {root}=lab(t),src=join(root,'before'),dest=join(root,'after');
  const entries=['project','role'].map(id=>({id,name:id,workspace:join(root,id)}));
  initialize(src,entries);
  const f=new Fleet(src),id='bound-one';
  const other=join(root,'incomplete');mkdirSync(other);
  try{
    f.bind({id,header:{cwd:entries[1].workspace}});
    for(const [key,member] of f.libs){
      backup(member,join(src,key));
      backup(member,join(other,key));
    }
  }finally{f.close()}
  copyFileSync(join(src,'hub.json'),join(other,'hub.json'));
  importPair(src,dest);
  const g=new Fleet(dest);
  try{assert.equal(g.verify('role',id).key,'role');assert.throws(()=>g.bind({id,header:{cwd:entries[0].workspace}}))}
  finally{g.close()}
  const db=new DatabaseSync(join(src,'bindings.db'));
  db.exec("UPDATE bindings SET library='project'");db.close();
  const fail=join(root,'fail');
  assert.throws(()=>importPair(src,fail),/会话归属/);
  assert.ok(!existsSync(join(fail,'hub.json')));
  assert.throws(()=>importPair(other,join(root,'fail2')),/缺少已冻结/);
});

import * as tasks from '../../lib/evo/operations.mjs';
test('P6 语义扫描在线程只读计算，回写前核验版本、暂停和已完成检查点',async t=>{
  const {s}=lab(t);
  for(let i=0;i<6;i++)put(s,'春晓 海港'+i);
  const run=(batch,time)=>slice(s,{batch,time},x=>({disk:5000,busy:4,queue:x.get('slice')}),()=>true);
  const stale=await tasks.prepareBatch(s,1);
  assert.equal(s.get('slice'),null);assert.equal(s.one('SELECT count(*) n FROM labels').n,0);
  const row=s.item(stale.rows[0].id);s.update(row.id,1,{body:'春晓 演出'},'edit');
  assert.equal(run(stale,11).state,'stale');
  const batch=await tasks.prepareBatch(s,4);
  s.set('paused',true);assert.equal(run(batch,12).state,'off');s.set('paused',false);
  assert.equal(run(batch,13).completed,4);assert.equal(run(batch,50).state,'stale');
  assert.equal(s.one("SELECT count(*) n FROM audit WHERE op='growth-cost'").n,1);
});

import * as sources from '../../lib/evo/catalogue.mjs';
test('P6 公开能力探索只传固定主题，跨重启不重复下载，停用、过时和无缺口时不发请求',async t=>{
  const {s}=lab(t);s.gate={ready:()=>true};
  const calls=[],ask=async(_s,k)=>{calls.push(k);return {decision:'拒绝执行'}};
  const run=()=>sources.explore(s,undefined,ask);
  await run();
  const x=s.add({kind:'document',zone:'external',claim:'测试文档',body:'短短一行，禁止发往外部。'});
  s.event('docs','weak',x);
  s.set('explore',false);await run();assert.equal(calls.length,0);
  s.set('explore',true);await run();await run();assert.deepEqual(calls,['markdown']);
  s.event('docs','weak',x);s.update(x.id,1,{status:'archived'},'test');
  s.set('exploreAfter',0);await run();assert.equal(calls.length,1);
  await assert.rejects(sources.isolatedCheck(Buffer.from('invalid'),'marked','0.0.1'));
});

import {backup,restore} from '../../lib/evo/migration.mjs';
import {Library} from '../../lib/evo/db.mjs';
test('P6 备份恢复不能沿用独立后台许可，保留采集和联网的主动关闭选项',t=>{
  const {s,lib,root}=lab(t),source=join(root,'copy'),destination=join(root,'restored');
  service(s,true);s.set('collect',false);s.set('explore',false);
  backup(lib,source);restore(source,destination);
  const out=new Library(destination);
  try{
    const other=out.space();
    assert.equal(other.get('paused'),true);assert.equal(other.get('independent',false),false);
    assert.equal(other.get('collect'),false);assert.equal(other.get('explore'),false);
  }finally{out.close()}
});

test('P6 采集问句和一次性请求只留原始证据，不提炼为事实或注入；陈述仍可追溯',async t=>{
  const {s}=lab(t);
  const qs=['青岚项目的代号是什么？','请把答复改为三行。','请问青岚的代号是否为红鹭','请描述青岚湖畔自然风光。'];
  for(const [turn,text] of qs.entries()){
    const v=automatic(s,{session:'session',turn:String(turn),text});
    assert.equal(s.item(v.id).body,text);
    assert.equal(s.list("kind='knowledge'").length,0);
    assert.ok(rank(s,text).length);assert.deepEqual(rank(s,text,{inject:true}),[]);
  }
  automatic(s,{session:'session',turn:'answer',text:'青岚的代号是什么？青岚的代号是白鹭。'});
  assert.equal(s.list("kind='knowledge'").length,1);
  assert.ok(rank(s,'青岚',{inject:true}).some(v=>v.item.body.includes('白鹭')));
});
