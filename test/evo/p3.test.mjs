import {autoReflect} from '../../lib/evo/evolution.mjs';
import {idleHost} from './helpers.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {lab,put,ctx} from './helpers.mjs';
import {apply} from '../../lib/evo/plugin.mjs';
import {feedback,cycle,controls,undo,plans} from '../../lib/evo/evolution.mjs';
import {inject,rank} from '../../lib/evo/recall.mjs';
import {now} from '../../lib/evo/db.mjs';
import {configure,settings} from '../../lib/evo/options.mjs';
import {permit} from '../../lib/evo/memory.mjs';
test('宿主钩子与工具契约，隔离子代理及内部上下文，重启及原文采集',async t=>{
  const {s,lib}=lab(t),hooks={},tools={},paths=[];
  lib.create('B');put(s,'花园','水仙花');
  const host={
    on(type,fn){hooks[type]=fn},
    inject([type],fn){fn({[type]:{section:()=>{},register:r=>type==='tools'?void(tools[r.name]=r):void paths.push(r.path)}})}
  };
  const boot=()=>apply(host,{reviewHome:lib.home,capture:true});boot();
  for(const name of ['hui_open','hui_recall','hui_remember','hui_soul','hui_persona','hui_doc_search','hui_replay'])assert.ok(tools[name]);
  assert.ok(!tools.hui_proposal_apply);
  await assert.rejects(tools.hui_replay.execute({apply:true}));
  assert.ok(paths.includes('/hui-memory/doc-add'));
  const user={id:'turn1',source:{kind:'user'},role:'user',content:[{type:'text',text:'花园里有什么'}]};
  const next=()=>({kind:'enter',messages:[user]});
  const step=origin=>hooks['agent/pre-step']({agent:{session:{id:'S',header:{origin,cwd:'/work'}}}},next);
  assert.equal((await step('subagent')).messages.length,1);
  const out=await step('main');assert.equal(out.messages.length,2);assert.equal(out.messages.at(-1),user);
  assert.equal(out.messages[0].source.kind,'hui-memory');
  assert.ok(out.messages[0].content[0].text.includes('水仙花'));
  assert.equal((await step('main')).messages.length,1);
  const restored=await hooks['agent/pre-step']({agent:{session:{id:'S',header:{cwd:'/work'}}}},()=>out);
  assert.deepEqual(restored.messages,[user]);
  hooks.dispose();boot();
  assert.equal((await step('main')).messages.length,1);
  assert.equal(s.list("kind='document'").length,1);
  await assert.rejects(tools.hui_recall.execute({query:'花园',space:'B'}));
  await assert.rejects(tools.hui_remember.execute({kind:'core',claim:'身份',body:'新'}));
  const b=lib.space('B'),x=put(b,'花园','绿萝');
  permit(b,{reader:'default',ids:[x.id],expires:now()+360});
  const result=await tools.hui_recall.execute({query:'花园'});
  assert.ok(result.hits.some(h=>h.item.shared));
  await assert.rejects(tools.hui_remember.execute({kind:'fact',claim:'花园',body:'绿萝'}));
  hooks.dispose();
});
test('真实交付回执后预授权低风险调权，前后排名与回退',async t=>{
  const {s,lib}=lab(t);
  configure(lib,s,{reflection:{...settings(s).reflection,interval:0}});
  const a=put(s,'游园','苏州'),b=put(s,'游园手册','扬州');
  const order=()=>rank(s,'游园').map(r=>r.item.id);
  const [first,last]=order();assert.ok([a.id,b.id].includes(last));
  const out=await inject(s,'游园',ctx('demo'));
  controls(s,{ids:[last],expires:now()+60});
  feedback(s,{task:out.task,object:last,source:'test',signal:1,query:'游园'});
  idleHost(s);const result=await autoReflect(s);assert.ok(result.executed);
  assert.deepEqual(order(),[last,first]);
  const after=await inject(s,'游园',ctx('new','S2'));
  feedback(s,{task:after.task,object:last,source:'test',signal:-1});
  assert.equal(plans(s)[0].outcome.negative,1);
  assert.equal(s.get('auto'),null);
  undo(s,result.executed);assert.deepEqual(order(),[first,last]);
  assert.equal(cycle(s).pending.length,0);
});

test('隔离空间按需打开，空闲连接有限，并发保留租用中的库',async t=>{
  const {lib}=lab(t);const {api}=await import('../../lib/evo/api.mjs');
  lib.create('busy');const busy=lib.space('busy');busy.busy=1;
  for(let i=0;i<10;i++){
    const id='branch'+i;lib.create(id);
    assert.equal((await api(lib,'summary',{space:id},{operator:true})).id,id);
  }
  assert.ok(lib.pool.size<=6);assert.equal(lib.space('busy'),busy);
  assert.equal(lib.space('branch0').id,'branch0');
});
test('预算不足时保留完整引用并截取原文，不截断 JSON 或 UTF-8',async t=>{
  const {s}=lab(t);const x=put(s,'杭州行程','西湖🌊'.repeat(420));
  const hit=await inject(s,'杭州行程',ctx('trunc'));
  assert.ok(hit.text.includes(x.id)&&hit.text.includes('…')&&!hit.text.includes('�'));
  assert.ok(hit.bytes<=settings(s).recall.tokens&&hit.usage.memory<=settings(s).recall.memory);
});
