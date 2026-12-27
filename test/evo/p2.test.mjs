import test from 'node:test';
import assert from 'node:assert/strict';
import {lab,put} from './helpers.mjs';
import {ref} from '../../lib/evo/db.mjs';
import {graph} from '../../lib/evo/atlas.mjs';
import {api} from '../../lib/evo/api.mjs';
import {configure,settings} from '../../lib/evo/options.mjs';
import {propose,execute} from '../../lib/evo/evolution.mjs';
import {serve} from '../../lib/evo/http.mjs';
test('跨区路径、最强乘积、方向因果、分区审核与缓存更新',t=>{
  const {s}=lab(t),a=put(s,'下周计划'),b=put(s,'代码学习'),c=put(s,'妈妈做饭'),d=put(s,'情绪压力');
  s.link(a.id,c.id,'cooccur',.1);s.link(a.id,b.id,'关联',1);s.link(b.id,c.id,'关联',1);
  s.link(a.id,d.id,'因果',.7,[ref(a)]);s.link(b.id,d.id,'因果',.8);
  const path=(x,y,mode)=>graph(s,{from:x.id,to:y.id,mode}).path;
  assert.equal(path(a,c).edges.length,1);assert.equal(path(c,a).edges.length,1);
  assert.deepEqual(path(a,c,'strong').ids,[a.id,b.id,c.id]);
  assert.equal(path(b,d,'causal'),null);assert.equal(path(d,a,'causal'),null);
  assert.equal(path(a,d,'causal').edges.length,1);
  const g=graph(s);assert.equal(g.regions.reduce((n,r)=>n+r.size,0),4);assert.ok(g.bridges.length>0);
  const p=propose(s,{kind:'classify',target:a.id,version:1,text:'life'});execute(s,p.id,'reviewer');
  assert.equal(graph(s,{q:'下周计划'}).nodes[0].regionKey,'life');
  assert.ok(graph(s).rev>g.rev);
});
test('渲染上限以外的搜索及路径，嵌入档位校验',t=>{
  const {s}=lab(t);s.atomic(()=>{
    for(let i=0;i<1002;i++)s.add({id:'n'+i,claim:'测试 '+i,body:'样本'});
    s.link('n1','n1001','关联',.85);
  });
  assert.equal(graph(s,{},true).nodes.length,1000);
  assert.equal(graph(s,{q:'1001'},true).nodes[0].id,'n1001');
  assert.equal(graph(s,{from:'n1',to:'n1001'},true).path.ids.length,2);
  assert.throws(()=>graph(s,{limit:10000},true));
});
test('默认与覆盖、错误保存回滚、禁止跨空间与未授权操作',async t=>{
  const {lib,s}=lab(t);lib.create('B');
  const before=settings(s);
  assert.throws(()=>configure(lib,s,{memory:{...before.memory,deep:.06,floor:.08}}));
  assert.deepEqual(settings(s),before);
  configure(lib,s,{memory:{...before.memory,deep:.31}});assert.equal(settings(s).memory.deep,.31);
  configure(lib,s,{},false,'undo');assert.deepEqual(settings(s),before);
  await assert.rejects(api(lib,'approve',{id:'unknown'}));
  await assert.rejects(api(lib,'summary',{space:'B'}));
  await assert.rejects(api(lib,'controls',{paused:false}));
  assert.equal((await api(lib,'doc-add',{title:'学习',text:'这里是杭州'})).document.facts,1);
});
test('独立审核台真实 HTTP、鉴权、同源、结构化保存',async t=>{
  const {lib}=lab(t);const {server,token,origin}=await serve(lib);
  t.after(()=>server.close());
  const post=(op,args,headers)=>fetch(origin+'/hui-memory/evo',{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify({op,args})});
  assert.equal((await post('summary')).status,403);
  assert.equal((await post('summary',{}, {origin:'https://example.org','x-hui-review':token})).status,403);
  const out=await post('remember',{input:{claim:'临时记录',body:'正文',kind:'fact'}},{'x-hui-review':token});
  assert.equal((await out.json()).item.space,'default');
  const page=await fetch(origin+'/hui-memory/panel');assert.ok(!(await page.text()).includes(token));
});
