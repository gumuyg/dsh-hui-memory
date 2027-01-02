import {test} from 'node:test';
import assert from 'node:assert/strict';
import {pair} from './pair.mjs';
import {rank} from '../../lib/evo/recall.mjs';
import {remember} from '../../lib/evo/memory.mjs';
import {createServer} from 'node:http';
import {routes} from '../../lib/evo/http.mjs';
import {advance,progress,configureGrowth} from '../../lib/evo/growth.mjs';
import {now} from '../../lib/evo/db.mjs';
test('正文中日期与写入日期不同，可按原句查找，明确时间过滤仍优先',t=>{
 const {p}=pair(t);
 const x=remember(p,{kind:'fact',claim:'青岚项目 2021-09-25 的观测计划',body:'复核日期为 2021-09-25，登记时间晚于取样。'},true).item;
 const q=x.claim+' '+x.body;
 assert.equal(rank(p,q)[0]?.item.id,x.id);
 assert.equal(rank(p,'2021-09-25').length,0);
 assert.equal(rank(p,q,{from:1600000000,to:1650000000}).length,0);
});
test('桌面工作台本机同源（含无 Origin 宿主转发）直接可写，跨源与非 JSON 写入仍拒绝',async t=>{
 const {fleet}=pair(t);
 const table=routes(fleet,{writable:true,createSession:async()=>({ok:true})});
 const server=createServer((req,res)=>{
   const r=table.find(x=>x.path===req.url.split('?')[0]);
   return r?r.handler(req,res):res.writeHead(404).end();
 });
 await new Promise(ok=>server.listen(0,'127.0.0.1',ok));
 t.after(()=>server.close());
 const origin='http://127.0.0.1:'+server.address().port;
 const post=(body,orig,ct='application/json')=>fetch(origin+'/hui-memory/evo',{
   method:'POST',
   headers:{'content-type':ct,...(orig?{origin:orig}:{})},
   body:JSON.stringify({library:'project',epoch:fleet.epoch,...body})
 });
 const sumWithOrig=await (await post({op:'summary',args:{}},origin)).json();
 assert.equal(sumWithOrig.operator,true);
 const sumNoOrig=await (await post({op:'summary',args:{}})).json();
 assert.equal(sumNoOrig.operator,true);
 const saved=await (await post({op:'remember',args:{input:{kind:'preference',claim:'直接可写',body:'无 Origin 宿主请求也可直接写入'}}})).json();
 assert.ok(saved.item?.id);
 const badOrig=await post({op:'remember',args:{input:{kind:'preference',claim:'跨源写入',body:'应拒绝'}}},'http://evil.example');
 assert.equal(badOrig.status,403);
 const badCt=await post({op:'remember',args:{input:{kind:'preference',claim:'表单写入',body:'应拒绝'}}},origin,'text/plain');
 assert.equal(badCt.status,405);
});
test('模型只接收统计及预设方向，不接受越权目标，总开关或暂停时不启动',async t=>{
 const {p}=pair(t);p.gate={ready:()=>true};let calls=0;
 const client=async(s,instruction,input)=>{
   calls++;assert.ok(!JSON.stringify(input).includes('不能外发'));return {value:{method:'exec',decision:'proceed'}};
 };
 p.event('recall','miss',null,{query:'不能外发'});
 configureGrowth(p,{enabled:false});await advance(p,null,client);assert.equal(calls,0);
 configureGrowth(p,{enabled:true});await advance(p,null,client);
 assert.equal(calls,1);assert.equal(progress(p).jobs[0].state,'blocked');
 assert.ok(!p.get('live'));
});

test('后台总开关在模型评估期间关闭，已排队方法不能生效',async t=>{
 const {p}=pair(t);p.gate={ready:()=>true};
 p.event('recall','miss',null,{});
 await advance(p,undefined,async()=>{
   configureGrowth(p,{enabled:false});
   return {value:{method:'source',decision:'proceed'}};
 });
 assert.equal(progress(p).jobs[0].state,'queued');assert.ok(!p.get('live'));
});
