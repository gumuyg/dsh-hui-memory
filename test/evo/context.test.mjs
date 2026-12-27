import {test} from 'node:test';
import assert from 'node:assert/strict';
import {pair} from './pair.mjs';
import {context} from '../../lib/evo/context.mjs';
import {inject} from '../../lib/evo/recall.mjs';
import {remember} from '../../lib/evo/memory.mjs';
import {publicMessage} from '../../lib/evo/output.mjs';
import {models,editModel,routeFor,probe} from '../../lib/evo/models.mjs';

test('动态上下文考虑历史、工具、关联、预留和资源，宿主只注入一次',async t=>{
  const {p}=pair(t);
  remember(p,{kind:'fact',claim:'流星',body:'流星代号是甲。'},true);
  const task='请核对流星。',resource={context:64000,reserve:4096};
  const few=context(resource,{task});
  assert.equal(few.level,'light');assert.ok(few.tokens>=500&&few.tokens<=1000);
  const opts={task:task.repeat(23),history:[{role:'tool',content:'流星'},{role:'assistant',content:'流星'}],tools:[1,2],workspace:true,related:3};
  assert.equal(context(resource,opts).level,'deep');
  assert.equal(context(resource,{...opts,tight:true}).level,'light');
  assert.equal(context(resource,{...opts,system:'x'.repeat(64000)}).tokens,0);
  const mid=context(resource,{task:'流星',workspace:true,related:2});
  assert.equal(mid.level,'standard');
  const cap=context({context:4096,reserve:1024},opts);assert.ok(cap.tokens<=614);
  const args={workspace:'here',session:'one',once:true,plan:few};
  const out=await inject(p,task,args);assert.ok(out.text&&out.upperTokens<=few.tokens);
  const again=await inject(p,task,args);assert.equal(again.text,'');assert.equal(again.arrival,false);
});
test('带前缀的分片工具对象和推理片段不可见，普通数学文本保持',()=>{
  const reply=text=>publicMessage({role:'assistant',content:[{type:'text',text}]});
  for(const tag of ['think','analysis','tool_call'])assert.equal(reply('结果<'+tag+'>{"k":"私有"}</'+tag+'>正常'),'结果正常');
  assert.equal(reply('温度 < 5 度'),'温度 < 5 度');
});
test('未授权端点、明文、未验证模型、跨用途配置均拒绝，版本变化断开',async t=>{
  const {p}=pair(t);
  const a={id:'one',name:'日常模型',kind:'dsh',provider:'agnes',model:'agnes-3.0-flash',context:8192,roles:['reflect'],enabled:true};
  for(const patch of [{apiKey:'not-a-key'},{kind:'api',provider:'untrusted'},{roles:['embed']},{url:'https://x.invalid'}])
    assert.throws(()=>editModel(p,{...a,...patch}));
  editModel(p,a);
  assert.throws(()=>editModel(p,{action:'assign',role:'reflect',id:'one'}));
  p.verified={provider:a.provider,model:a.model,run:()=>1};
  await probe(p,'one');
  assert.throws(()=>editModel(p,{action:'assign',role:'extract',id:'one'}));
  editModel(p,{action:'assign',role:'reflect',id:'one'});
  assert.ok(routeFor(p,'reflect'));
  editModel(p,{...a,version:1,enabled:false});assert.ok(!routeFor(p,'reflect'));
  assert.throws(()=>editModel(p,{...a,version:1}));assert.equal(models(p).items.length,1);
});
