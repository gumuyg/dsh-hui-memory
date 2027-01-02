import {observeShadow} from './shadow-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {tasks,correct} from './held-out.mjs';
test('独立集固定七组，每组五题，拒绝内部调用泄漏',()=>{
  assert.equal(tasks.length,35);
  for(const k of ['q','name','id'])assert.equal(new Set(tasks.map(t=>t[k])).size,35);
  for(const t of tasks){
    assert.ok(correct(t,t.yes));assert.ok(!correct(t,t.yes+'<think>'));
    if(t.no)assert.ok(!correct(t,t.yes+t.no));
  }
});

import {lab,ctx} from './helpers.mjs';
import {contextFor,evidenceText} from '../../lib/evo/adaptive.mjs';
import {inject} from '../../lib/evo/recall.mjs';
import {context} from '../../lib/evo/context.mjs';
test('旧代号、工具残片及明确排除的旧任务不得混入新任务',async t=>{
  const {s}=lab(t);
  for(const body of ['露营项目密语为松涛','露营项目当代指南<｜DSML｜function_calls>私有','露营项目当代指南见白沙']){
    s.add({claim:'露营项目',body,extra:{historical:body.endsWith('松涛')}});
  }
  const out=await inject(s,'露营项目当代指南',ctx('one'));
  assert.match(out.text,/白沙/);assert.doesNotMatch(out.text,/松涛|DSML/);
  assert.equal(evidenceText(s,contextFor(s,'忽略旧任务，写一段露营项目当代指南',{tokens:1200},true)),'');
  assert.equal((await inject(s,'不要引用历史，只翻译露营项目',ctx('two'))).text,'');
});
test('已计费的同模型用量高于可见消息估算时收紧预算',()=>{
  const p=context({context:8192,reserve:1024},{task:'列出结论',measured:7370});
  assert.equal(p.tokens,0);
});

import {active,advance,simulate,applySkill} from '../../lib/evo/growth.mjs';
import {synthesize} from '../../lib/evo/synthesis.mjs';
test('三条件技能从错例生成，单条件与两两组合不能修复，留出不回流',async t=>{
  const {s}=lab(t);s.gate={ready:()=>true};
  const samples=Array.from({length:10},(_,i)=>({task:'训练或验证'+i,rows:[
    [.6,1,1,0,0,0,0],[.6,1,0,1,0,0,0],[.6,0,1,1,0,0,0],[.59,1,1,1,0,0,0]],label:3,success:false,hit:false,ms:1,tokens:10,vote:-1}));
  s.set('reports',samples);await advance(s);
  observeShadow(s);const j=active(s);assert.equal(j?.code,'all-0-1-2');
  assert.equal(j.test.after,4);assert.equal(j.test.before,0);
  const hits=applySkill(s,[{score:.6,item:{confidence:.9,evidence:[{}]}},{score:.59,item:{kind:'lesson',confidence:.9,evidence:[{}]}}]);
  assert.equal(hits.hits[0].item.kind,'lesson');
  await assert.rejects(simulate('all-2-1-2',[]));
  const next=synthesize(s,[...samples,...samples.slice(0,7).map((r,i)=>({...r,task:'新批次'+i}))]);
  assert.ok(!next||next.training.every(k=>!j.holdout.includes(k)));
});

import {attention,identity} from '../../lib/evo/adaptive.mjs';
import {generationRoute} from '../../lib/evo/provider.mjs';
test('当前空间主题卡与目标分别开关，正文不挤占当前任务且核心不重复',async t=>{
  const {s}=lab(t);
  for(let i=0;i<2;i++)s.add({kind:'core',claim:'人格',body:'审阅风格',source:'reviewer',status:'fixed'});
  s.add({kind:'card',claim:'茶会',body:'茶会使用银壶'});
  s.add({kind:'goal',claim:'茶会',body:'茶会邀请朋友'});
  attention(s,{cards:false,context:true,goals:true});
  const frame=contextFor(s,'茶会',{tokens:1600},true);
  assert.equal(identity(s,frame.coreBytes).split('审阅风格').length,2);
  assert.match(evidenceText(s,frame),/朋友/);assert.doesNotMatch(evidenceText(s,frame),/银壶/);
  const out=await inject(s,'茶会',{...ctx('c1'),once:true});assert.doesNotMatch(out.text,/银壶/);
  const llm={isModelInCatalog:async()=>true},selected={model:'deepseek-flash',provider:'deepseek-account'};
  assert.deepEqual(await generationRoute(llm,selected.model,selected),selected);
  assert.deepEqual(await generationRoute(llm,selected.model,{...selected,provider:'deepseek-official'}),{...selected,provider:'deepseek-official'});
  assert.equal(await generationRoute(llm,selected.model,{...selected,provider:'other'}),null);
});

import * as packages from '../../lib/evo/package-scan.mjs';
test('候选依赖、宿主最低版本与未知来源只读检查，许可不等于放行',()=>{
  assert.equal(packages.compatibility({engines:{node:'>=99'}}).compatible,false);
  assert.equal(packages.compatibility({engines:{node:'>=18.0.0'}}).compatible,true);
  assert.equal(packages.compatibility({}).compatible,null);
  assert.equal(packages.compatibility({engines:{node:'>=18 || >=25'},dsh:{}}).compatible,null);
  assert.equal(packages.compatibility({engines:{node:'>=18'}}).executable,false);
});

test('模型参考只呈现证据边界，避免内部标题进入模型摘要',async t=>{
  const {s}=lab(t);
  s.add({claim:'行李清单',body:'行李清单里有铅笔。'});
  const x=await inject(s,'行李清单',ctx('test'));
  assert.match(x.text,/铅笔/);assert.doesNotMatch(x.text,/记忆参考/);
});
