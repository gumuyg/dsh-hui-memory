import test from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {lab,put,approvedCard} from './helpers.mjs';
import {advance,progress,record} from '../../lib/evo/growth.mjs';
import {inject} from '../../lib/evo/recall.mjs';
import {Fleet,initialize} from '../../lib/evo/fleet.mjs';
import {apply} from '../../lib/evo/plugin.mjs';
import {configure,tick,outreach,answered} from '../../lib/evo/outreach.mjs';

test('同类缺口被保留后等待新对照，不反复请求，样本齐备再核验',async t=>{
  const {s}=lab(t);s.gate={ready:()=>true};
  const calls=[],client=async(_,prompt,input)=>{calls.push(input);return {value:{decision:'hold',method:'source'}}};
  for(let i=0;i<3;i++){
    s.event('recall','miss',null,{origin:'conversation',query:'不能外发'});
    await advance(s,null,client);
  }
  assert.equal(calls.length,1);
  assert.equal(progress(s).learning.needed,4);
  for(let i=0;i<4;i++){
    const q='zeta'+i+'x7';
    put(s,q+'南门',q+' 南门');put(s,q+'北门',q+' 北门');
    const out=await inject(s,q,{workspace:'L',session:String(i)});
    assert.ok(out.shown.length>=2);
    record(s,{task:out.task,vote:1,success:true,correct:out.shown[0].id});
    await advance(s,null,client);
    if(i<3)assert.equal(calls.length,1);
  }
  assert.equal(calls.length,2);assert.equal(calls[1].review.independent,4);
  assert.doesNotMatch(JSON.stringify(calls),/不能外发|南门|北门|zeta/);
  assert.equal(progress(s).jobs[0].state,'blocked');assert.equal(s.get('live'),null);
});
test('本地反思分开诊断与有效对照，不从试查或弱信号生成正确答案',async t=>{
  const {s}=lab(t);s.gate={ready:()=>true};
  s.event('recall','miss',null,{origin:'tool'});
  s.event('recall','miss',null,{origin:'workbench'});
  s.event('recall','miss',null,{skipped:'budget'});
  s.event('recall','miss',null,{origin:'conversation',outcome:'evidence-only'});
  s.set('weak-signals',[{kind:'repeat',id:'test'}]);
  await advance(s);
  const n=s.one('SELECT total_changes() n').n,g=progress(s);
  assert.equal(g.jobs.length,0);assert.equal(g.learning.independent,0);
  assert.equal(s.one('SELECT total_changes() n').n,n);
});
test('缺口修订后，统计与试验都排除旧依据，不显示原文',async t=>{
  const {s}=lab(t);
  const q='南湖鸟岛';const a=put(s,q,q+' 在东岸');put(s,q+'路线',q+' 在西岸');
  const out=await inject(s,q,{workspace:'L',session:'A'});
  record(s,{task:out.task,success:false,vote:-1,correct:out.shown[1].id});
  const before=progress(s).learning;
  assert.equal(before.independent,1);assert.equal(before.misranked,1);
  s.update(a.id,a.version,{status:'archived'},'test');
  const after=progress(s).learning;
  assert.equal(after.independent,0);assert.equal(after.invalidated,1);
  assert.doesNotMatch(JSON.stringify(after),/南湖鸟岛/);
  s.gate={ready:()=>true};await advance(s);
  assert.equal(progress(s).jobs.length,0);
});

function setup(t){
  let fleet,hooks={};
  t.after(async()=>{await hooks.dispose?.();fleet?.close()});
  const {root}=lab(t),dir=join(root,'bundle'),sent=[],calls=[];
  initialize(dir,['home','other'].map(id=>({id,name:id,workspace:join(root,id),space:'default'})));
  fleet=new Fleet(dir);
  const session={id:'chat',header:{cwd:join(root,'home')}},route={provider:'demo',model:'light'};
  const agent={session,model:{current:()=>route},inbox:{hasPending:false},status:'idle',followup:m=>sent.push(m)};
  const {s}=fleet.bind(session),host={sessionId:session.id,getAgent:id=>id===session.id?agent:null};
  const services={agents:{get:host.getAgent},llm:{async *stream(req){
    calls.push(req);yield {type:'block-end',index:0,block:{type:'text',text:'你好吗'}};
    yield {type:'finish',reason:{kind:'stop'}};
  }}};
  apply({on(k,fn){hooks[k]=fn},inject([k],fn){if(services[k])fn({get:x=>services[x]})}},{reviewHome:dir,capture:true});
  const plan={...route,sessionId:session.id,balanceGuard:false,enabled:true,days:[1],mode:'window',windows:[['10:00','10:01'],['12:00','12:01']],
    gap:30,limit:2,offPeak:false,quiet:false,from:'23:00',to:'08:00',rev:0};
  const draw=(h=10)=>tick(s,host.getAgent,new Date(Date.UTC(2027,0,4,h-8)));
  const step=()=>hooks['agent/pre-step']({agent,modelSelection:route},()=>({kind:'enter',messages:sent.slice(-1)}));
  const run=()=>Array.fromAsync(hooks['llm/stream']({...route,system:'宿主边界',sessionId:session.id,messages:sent.slice(-1)},()=>assert.fail()));
  return {s,host,plan,sent,calls,draw,step,run,other:fleet.select('other').space()};
}
test('主动轮按当前审核人格生成，保留宿主限制，不写普通采集，区分生成和真人回复',async t=>{
  const {s,host,plan,sent,calls,draw,step,run,other}=setup(t);
  const core={kind:'core',id:'@core',claim:'人格',source:'reviewer',status:'fixed'};
  s.add({...core,body:'直率温和'});other.add({...core,body:'他库私有'});
  s.add({kind:'goal',claim:'目标',body:'每周散步'});
  configure(s,plan,host);draw();await step();await run();
  const json=JSON.stringify(calls[0]);
  assert.match(json,/宿主边界/);assert.equal(json.split('直率温和').length,2);
  assert.doesNotMatch(json,/他库私有|每周散步/);
  assert.equal(outreach(s).request.result,'已生成');assert.equal(outreach(s).waiting,true);
  assert.equal(s.list("kind='document'").length,0);assert.equal(s.get('turnReceipts'),null);
  answered(s,'other');assert.equal(outreach(s).waiting,true);
  answered(s,host.sessionId);assert.ok(outreach(s).request.answeredAt);
  assert.doesNotMatch(JSON.stringify([sent,outreach(s)]),/直率温和|他库私有/);
});
test('授权按目标发话，只有本地有效目标可用，已谈过的目标不连续追问',async t=>{
  const {s,host,plan,sent,calls,draw,step,run}=setup(t);
  const goal={kind:'goal',claim:'散步',body:'争取每周散步'};
  s.add(goal);s.add({...goal,body:'今日密码是青',claim:'密码'});
  assert.throws(()=>configure(s,{...plan,topic:'other'},host));
  configure(s,{...plan,topic:'goal'},host);draw();await step();await run();
  assert.doesNotMatch(JSON.stringify(sent),/散步/);
  assert.match(JSON.stringify(calls[0]),/散步/);assert.doesNotMatch(JSON.stringify(calls[0]),/今日密码/);
  answered(s,host.sessionId);draw(12);
  assert.equal(sent.length,1);assert.match(outreach(s).last.result,/话题/);
});
test('抽中后关闭目标参考，派发前再次核对，不调用模型也不锁住下一次',async t=>{
  const {s,host,plan,calls,draw,step,run}=setup(t);
  s.add({kind:'goal',claim:'练习',body:'周末练习绘画'});
  configure(s,{...plan,topic:'goal'},host);draw();await step();
  s.set('attention',{goals:false});
  await assert.rejects(async()=>run());assert.equal(calls.length,0);
  assert.equal(outreach(s).waiting,false);assert.match(outreach(s).request.result,/取消/);
});
test('仅有效核准主题卡可以主动跟进，撤回来源后无话题即跳过',async t=>{
  const {s,host,plan,sent,draw}=setup(t);
  const a=put(s,'新馆','新馆周四开放');
  approvedCard(s,[a.id],'场馆日程');
  s.update(a.id,a.version,{status:'archived'},'fixture');
  s.add({kind:'card',claim:'占位',body:'还未核准'});
  configure(s,{...plan,topic:'card'},host);draw();assert.equal(sent.length,0);
  assert.equal(s.get('outreachState').used,0);
});

test('话题仅用重验通过的核准卡，旧计划默认不带卡，切换后才随请求补充',async t=>{
  const {s,host,plan,sent,calls,draw,step,run}=setup(t);
  const a=put(s,'灯塔','赤湾灯塔星期六开放');
  approvedCard(s,[a.id],'周末安排');
  configure(s,plan,host);draw();await step();await run();
  assert.doesNotMatch(JSON.stringify(calls[0]),/赤湾灯塔/);
  answered(s,host.sessionId);
  configure(s,{...plan,rev:1,topic:'card'},host);draw(12);await step();await run();
  assert.match(JSON.stringify(calls[1]),/赤湾灯塔/);
  assert.doesNotMatch(JSON.stringify([outreach(s),sent]),/赤湾灯塔/);
});
test('主动发话请求失败可追踪，未开始生成不永久锁定，异步异常不重试',async t=>{
  const {s,host,plan}=setup(t);
  configure(s,plan,host);
  let attempts=0;
  const wake=async()=>{attempts++;throw Error('内部错误哨兵')};
  const time=new Date(Date.UTC(2027,0,4,2));
  tick(s,host.getAgent,time,false,wake);
  await new Promise(resolve=>setImmediate(resolve));
  tick(s,host.getAgent,time,false,wake);
  assert.equal(attempts,1);assert.equal(outreach(s).waiting,false);
  assert.equal(outreach(s).request.result,'请求异常，未重试');
  assert.doesNotMatch(JSON.stringify(outreach(s)),/哨兵/);
});
test('请求开始前关闭计划会取消待发项，重新启用后不被旧的未回复锁定',async t=>{
  const {s,host,plan,draw,step,calls}=setup(t);
  configure(s,plan,host);draw();
  configure(s,{...plan,rev:1,enabled:false},host);
  assert.equal((await step()).kind,'reject');
  assert.equal(calls.length,0);assert.equal(outreach(s).waiting,false);
  assert.equal(outreach(s).request.result,'已取消');
});

test('用户明确没有合适依据时只追查证据，不把无答案任务当排序错例',async t=>{
  const {s}=lab(t);s.gate={ready:()=>true};
  put(s,'花园入口','花园入口在北侧');
  const out=await inject(s,'花园入口',{workspace:'L',session:'A'});
  record(s,{task:out.task,vote:-1,success:false,correct:''});
  let calls=0;
  await advance(s,null,async()=>{calls++;return {value:{decision:'hold'}}});
  const g=progress(s);
  assert.equal(calls,0);assert.equal(g.learning.missing,1);assert.equal(g.jobs.length,0);
});
test('真正发起请求时使用最新核准版，正文和回执不混入旧版',async t=>{
  const {s,host,plan,draw,step,run,calls}=setup(t);
  const x=s.add({kind:'core',id:'@core',claim:'人格',source:'reviewer',status:'fixed',body:'旧的表达'});
  configure(s,plan,host);draw();await step();
  s.update(x.id,x.version,{body:'新的表达'},'manual');
  await run();
  assert.match(JSON.stringify(calls),/新的表达/);assert.doesNotMatch(JSON.stringify(calls),/旧的表达/);
  assert.equal(outreach(s).request.core,'已带人格 v2');
  assert.doesNotMatch(JSON.stringify(outreach(s)),/新的表达|旧的表达/);
});

test('主动发话生成前原会话转为临时状态，终止请求且不披露人格',async t=>{
  const {s,host,plan,calls,draw,step,run}=setup(t);
  configure(s,plan,host);draw();await step();
  host.getAgent(host.sessionId).session.header.temporary=true;
  await assert.rejects(async()=>run());
  assert.equal(calls.length,0);assert.equal(outreach(s).waiting,false);
});
test('跨日累计超过24条时，同一话题仍受滚动24小时去重保护',async t=>{
  const {s,host,plan,draw,step,run}=setup(t);
  const {hash,now}=await import('../../lib/evo/db.mjs');
  const a=s.add({kind:'goal',claim:'旧主题',body:'周末去美术馆'});
  s.add({kind:'goal',claim:'新主题',body:'晚间散步'});
  const recent=Array.from({length:24},(_,i)=>({key:hash(i?'other'+i:a.id),at:now()-3600}));
  s.set('outreachState',{recent});
  configure(s,{...plan,topic:'goal'},host);draw();await step();await run();
  answered(s,host.sessionId);draw(12);
  assert.match(outreach(s).last.result,/话题/);
});
