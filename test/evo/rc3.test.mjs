import test from 'node:test';
import assert from 'node:assert/strict';
import {lab,put,ctx} from './helpers.mjs';
import {now} from '../../lib/evo/db.mjs';
import {permit,revoke,shared,remember} from '../../lib/evo/memory.mjs';
import {rank,inject} from '../../lib/evo/recall.mjs';

test('查询和注入是两个互不包含的能力，过期、撤销和版本变化各自失效',async t=>{
  const {s,lib}=lab(t);lib.create('b');const b=lib.space('b'),x=put(b,'茶山','春茶');
  const give=scope=>permit(b,{reader:'default',ids:[x.id],scope,expires:now()+80});
  const i=give('inject');
  assert.equal(rank(s,'茶山').length,0);
  assert.equal(shared(s).length,0);
  assert.match((await inject(s,'茶山',ctx('一次'))).text,/春茶/);
  give('read');revoke(b,i);
  assert.equal(rank(s,'茶山').length,1);
  assert.equal((await inject(s,'茶山',ctx('二次'))).text,'');
  give('inject');b.update(x.id,1,{body:'新茶'},'modify');
  assert.equal(shared(s).length+shared(s,true).length,0);
});
test('相同正文必须核对主张、时间、类型与有效状态',t=>{
  const {s}=lab(t),a=put(s,'会议','已结束',{at:100});
  assert.notEqual(put(s,'比赛','已结束',{at:100}).id,a.id);
  assert.notEqual(put(s,'会议','已结束',{at:300}).id,a.id);
  assert.equal(put(s,'会议','已结束',{at:100}).id,a.id);
  assert.notEqual(remember(s,{kind:'experience',claim:'会议',body:'已结束',at:100},true).item.id,a.id);
});
import {idleGate,maintain} from '../../lib/evo/idle.mjs';
import {feedback,autoReflect,plans,undo,controls} from '../../lib/evo/evolution.mjs';
import {approvedCard as distill} from './helpers.mjs';
import {api} from '../../lib/evo/api.mjs';
import {receiptResolver} from '../../lib/evo/receipts.mjs';
import {hostGenerator} from '../../lib/evo/provider.mjs';

test('原始回执必须核验 ID、工作区、会话与空间，不猜测批次或已删除对象',()=>{
  const r=receiptResolver({workspace:'A',sessions:[{id:'w',cwd:'A'},{id:'other',cwd:'B'}],spaces:new Set(['a','b']),
    units:new Map([['1',{space_id:'a',created_at:10}],['2',{space_id:'b'}]]),documents:new Map(),loops:new Map()});
  const row={op:'create',target:'1',at:20,after_json:'{"session":"w"}'};
  assert.equal(r(row).owner,'a');
  assert.equal(r({...row,op:'strengthen-skipped'}).owner,'a');
  for(const op of ['soul-version-purge','brain-write','core-overflow','soul-correction','soul-dependents']){
    assert.equal(r({...row,op,target:'a'}).owner,'a');
    assert.equal(r({...row,op,target:'1'}).state,'history');
  }
  assert.equal(r({...row,at:5}).state,'review');
  assert.equal(r({...row,after_json:'{"session":"other"}'}).state,'review');
  assert.equal(r({...row,after_json:'{"session":"gone"}'}).state,'history');
  assert.equal(r({...row,after_json:'{"space":"b"}'}).state,'review');
  assert.equal(r({...row,target:'missing'}).state,'history');
  assert.equal(r({...row,op:'auto-run'}).state,'history');
  assert.equal(r({...row,op:'link',target:'1↔2'}).state,'review');
});
function harness(s){
  let t=0,ok=true;
  const gate=s.gate=idleGate(()=>t,()=>ok);
  const stream=async function*({tools,messages}){
    assert.deepEqual(tools,[]);assert.ok(!JSON.stringify(messages).includes('园林'));
    yield {type:'block-end',index:0,block:{type:'text',text:'{"decision":"verify","reason":"满足条件"}'}};
    yield {type:'finish',reason:{kind:'stop'}};
  };
  s.hostAI=hostGenerator({stream},{provider:'lab',model:'approved'});
  return {gate,advance:dt=>t+=dt,space:value=>ok=value};
}
test('DSH 连续空闲满五分钟才执行，繁忙和低内存时取消，未授权不回退',async t=>{
  const {s,lib}=lab(t),h=harness(s);
  put(s,'园林','苏州园林');put(s,'园林笔记','扬州园林');
  const x=rank(s,'园林').at(-1).item,receipt=await inject(s,'园林',ctx('t'));
  const a=await api(lib,'feedback',{task:receipt.task,object:x.id,signal:1,query:'园林'},{operator:true});
  assert.equal(a.saved,1);assert.equal(s.get('weights'),null);
  h.advance(299999);assert.ok((await maintain(s)).deferred);
  h.gate.touch('a','running');h.gate.touch('b','running');h.gate.touch('a','idle');
  h.advance(300000);assert.ok((await maintain(s)).deferred);
  h.gate.touch('b','idle');h.advance(300000);h.space(false);
  assert.ok((await maintain(s)).deferred);h.space(true);
  await h.gate.run(signal=>{h.space(false);h.gate.check();assert.ok(signal.aborted)});
  h.space(true);
  const client=s.hostAI;s.hostAI=null;assert.ok((await maintain(s)).deferred);
  s.hostAI=client;
  const result=await maintain(s);assert.ok(result.executed);
  assert.equal(s.get('weights')[x.id],.025);undo(s,result.executed);
  assert.equal(s.get('weights')[x.id],0);
});
test('模型刚返回时恢复会话，中断写入，空闲后保留待评估计划',async t=>{
  const {s}=lab(t),h=harness(s);h.advance(300000);
  const x=put(s,'春游','旅行');const out=await inject(s,'春游',ctx('t'));
  feedback(s,{task:out.task,object:x.id,signal:1,query:'春游'});
  s.hostAI=async()=>{h.gate.touch('active','running');return {value:{decision:'verify',reason:'待验证'},meta:{}}};
  await maintain(s);assert.equal(s.get('weights'),null);
  assert.equal(plans(s)[0].state,'pending');assert.ok(!plans(s)[0].assessment);
});
import {api as panel} from './panel-api.mjs';
test('主题卡只提议前移匹配原文，人工确认后保持字节和依据，撤销需复核',async t=>{
  const {s}=lab(t),h=harness(s);h.advance(300000);
  const a=put(s,'园林','苏州山塘',{importance:.7}),b=put(s,'园林行程','扬州古城',{importance:.5});
  const card=distill(s,[a.id,b.id],'江南');
  const out=await inject(s,'扬州',ctx('t'));
  feedback(s,{task:out.task,object:card.id,signal:1,query:'扬州'});
  const result=await maintain(s),plan=plans(s)[0];
  assert.ok(!result.executed);assert.equal(plan.kind,'focus');
  assert.equal(s.item(card.id).body,card.body);
  await panel(s.library,'approve',{id:plan.id},{operator:true});
  const changed=s.item(card.id);
  assert.equal(changed.version,2);assert.ok(changed.body.startsWith('扬州'));
  assert.deepEqual(changed.evidence,card.evidence);
  const next=await inject(s,'扬州',ctx('u','S2'));
  feedback(s,{task:next.task,object:card.id,signal:-1,query:'扬州'});
  assert.equal(plans(s)[0].outcome.negative,1);
  undo(s,plan.id);assert.equal(s.item(card.id).body,card.body);
  assert.equal(s.item(card.id).status,'pending');assert.ok(!s.current(s.item(card.id)));
});
import {ingest} from '../../lib/evo/docs.mjs';
import {evolveTopic} from '../../lib/evo/extract.mjs';
import {configure,settings} from '../../lib/evo/options.mjs';
test('多值、时段和否定分别保留，证据矛盾隔离，不把推断当事实',async t=>{
  const {s}=lab(t);let count=0;
  const add=body=>ingest(s,{source:'文献'+(++count),title:'档案',body});
  add('小禾的爱好是游泳。');add('小禾的爱好是摄影。');
  const facts=claim=>s.list("kind='knowledge' AND json_extract(data,'$.claim')=?",claim);
  const hobbies=facts('小禾的爱好');
  assert.equal(hobbies.length,2);
  assert.ok(hobbies.every(h=>!h.conflict&&h.extra.scope.multi));
  assert.equal(hobbies[0].extra.subject,hobbies[1].extra.subject);
  const card=evolveTopic(s,'小禾的爱好','external');assert.equal(card.status,'active');
  assert.match(card.body,/摄影/);assert.match(card.body,/游泳/);
  add('2022年小城的市长是甲。');add('2023年至2025年小城的市长是乙。');
  const terms=facts('小城的市长');assert.equal(terms.length,2);
  assert.ok(terms.every(x=>!x.conflict));assert.equal(terms[0].until,terms[1].at);
  assert.equal((await inject(s,'小城的市长',ctx('旧时'))).text,'');
  add('青岛站代号不是海鸟。');add('青岛站代号是蓝天。');
  assert.ok(facts('青岛站代号').some(x=>x.extra.scope.negative));
  assert.ok(facts('青岛站代号').every(x=>!x.conflict));
  add('青岛站代号是海鸟。');
  assert.equal(facts('青岛站代号').filter(x=>x.conflict).length,3);
  assert.equal((await inject(s,'青岛站代号',ctx('冲突'))).text,'');
  add('小鹿可能是园丁。');
  assert.equal((await inject(s,'小鹿',ctx('推断'))).text,'');
});
test('明确时间范围互不重叠的本地记忆兼容，禁止提升每日上限和修改资源基线',t=>{
  const {s,lib}=lab(t);
  put(s,'地点','苏州',{at:100,until:200});put(s,'地点','常州',{at:200});
  const a=remember(s,{kind:'fact',claim:'地点',body:'南京',at:1,until:100},true);
  assert.equal(a.item.status,'active');
  assert.throws(()=>configure(lib,s,{reflection:{...settings(s).reflection,daily:6}}));
  for(const field of [{queryTimeout:7500},{batch:4}])assert.throws(()=>configure(lib,s,{resources:{...settings(s).resources,...field}},true));
});

import {enqueue} from '../../lib/evo/idle.mjs';
test('宿主结构化提炼只接受单个对象，拒绝任意前后缀与调用残片',async t=>{
  const {s}=lab(t),h=harness(s);h.advance(300000);
  const doc=ingest(s,{source:'sample',title:'实验站',body:'白桦观测站位于山谷。'});
  const text=JSON.stringify({summary:'观测站位置',facts:[{subject:'白桦观测站',value:'山谷',quote:'白桦观测站位于山谷。'}]});
  let out='调用成功\n'+text;
  async function* stream(){
    yield {type:'block-end',index:0,block:{type:'text',text:out}};
    yield {type:'finish',reason:{kind:'stop'}};
  }
  const route={model:'approved',provider:'lab'};
  s.set('host',{...route,at:now()});s.hostAI=hostGenerator({stream},route);
  enqueue(s,doc);assert.equal((await maintain(s)).state,'failed');
  assert.equal(s.list("kind='knowledge'").length,0);
  out='```json\n'+text+'\n```';
  enqueue(s,doc);const job=await maintain(s);
  assert.equal(job.state,'done');assert.equal(job.accepted,1);
  assert.equal(s.list("kind='knowledge'")[0].body,'白桦观测站位于山谷。');
});

import {legacyTools} from '../../lib/evo/compat.mjs';
test('旧归档只列本地元数据，空间与详情适配器拒绝越界和过期记录',async t=>{
  const {lib,s}=lab(t);lib.create('other');
  const x=put(s,'本地','不可显示的正文');
  const tools={};legacyTools(s,(id,d,a,f)=>tools[id]=f);
  assert.equal((await api(lib,'spaces')).spaces.length,1);
  await assert.rejects(api(lib,'unit',{space:'other',id:x.id}));
  assert.equal((await api(lib,'unit',{id:x.id})).unit.body,x.body);
  s.update(x.id,1,{status:'archived'},'archive');
  await assert.rejects(api(lib,'unit',{id:x.id}));
  const out=tools.hui_archived({});
  assert.equal(out.total,1);assert.ok(!JSON.stringify(out).includes(x.body));
  assert.deepEqual(await api(lib,'archived',{limit:'1'}),out);
  assert.throws(()=>tools.hui_archived({space:'other'}));
  await assert.rejects(api(lib,'archived',{batch:1}));
});

import {rebuild,coverage} from '../../lib/evo/vectors.mjs';
test('空间重建在批间资源不足时让出，取消不会切换到残缺代次',async t=>{
  const {s}=lab(t),stop=new AbortController();
  for(let i=0;i<10;i++)put(s,'批次'+i);
  let batches=0;
  const client=async a=>{batches++;return {vectors:a.map(()=>new Float32Array(1024).fill(1/32))}};
  await rebuild(s,{client});const gen=s.get('generation');
  batches=0;
  const available=()=>{if(batches){stop.abort();return false}return true};
  await assert.rejects(rebuild(s,{client,available,signal:stop.signal}));
  assert.equal(batches,1);assert.deepEqual(s.get('generation'),gen);
  assert.equal(coverage(s).count,10);
});

import {recall} from '../../lib/evo/recall.mjs';
import {model} from '../../lib/evo/vectors.mjs';
test('模型响应挂起时两次并发查询共用单路，6 秒分别降级且保留词面证据',async t=>{
  const {s,lib}=lab(t);
  put(s,'海棠','西府海棠');
  await rebuild(s,{client:async()=>({vectors:[new Float32Array(1024).fill(1/32)]})});
  configure(lib,s,{resources:{...settings(s).resources,online:1}},true);
  let started=0,working=0,peak=0;
  t.mock.method(globalThis,'fetch',async (url,{signal})=>{
    if(url.endsWith('/api/ps'))return Response.json({models:[{digest:model.digest}]});
    if(url.endsWith('/api/tags'))return {ok:true,json:()=>({models:[{name:model.model,digest:model.digest}]})};
    peak=Math.max(peak,++working);started++;
    try{
      await new Promise((_,reject)=>{
        const timer=setTimeout(()=>reject(Error('等待超出边界')),7000);
        signal.addEventListener('abort',()=>{clearTimeout(timer);reject(signal.reason)},{once:true});
      });
    }finally{working--}
  });
  const results=await Promise.all(['海棠','西府'].map(q=>recall(s,q)));
  for(const {stats,hits} of results){
    assert.ok(stats.degraded&&stats.ms>=5900&&stats.ms<7000);
    assert.ok(hits.some(x=>x.item.body==='西府海棠'));
  }
  assert.equal(peak,1);assert.ok(started>=1);
});

import {createServer} from 'node:http';
import {routes} from '../../lib/evo/http.mjs';
test('宿主浏览模式的旧入口和统一接口都不能直接粘贴资料，查询也不可指定其他空间',async t=>{
  const {lib,s}=lab(t);lib.create('B');
  const records=routes(lib,{space:'default'});
  const server=createServer((req,res)=>records.find(r=>r.path===req.url.split('?')[0]).handler(req,res));
  await new Promise(ok=>server.listen(0,'127.0.0.1',ok));t.after(()=>server.close());
  const call=(path,body)=>fetch('http://127.0.0.1:'+server.address().port+'/hui-memory/'+path,{
    method:body?'POST':'GET',headers:{'content-type':'application/json'},body:body?JSON.stringify(body):undefined});
  const args={title:'样本',text:'海风吹过'};
  for(const [path,data] of [['doc-add',args],['evo',{op:'doc-add',args}]])assert.equal((await call(path,data)).status,403);
  assert.equal(s.list("kind='document'").length,0);
  assert.equal((await (await call('spaces')).json()).spaces.length,1);
  assert.equal((await call('archived?space=B')).status,400);
});
