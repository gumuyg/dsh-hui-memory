import test from 'node:test';
import assert from 'node:assert/strict';
import {lab,put} from './helpers.mjs';
import {apply} from '../../lib/evo/plugin.mjs';
import {planFor,prefixOf} from '../../lib/evo/context.mjs';
import {settings,configure} from '../../lib/evo/options.mjs';
import {contextFor,identity} from '../../lib/evo/adaptive.mjs';
import {inject} from '../../lib/evo/recall.mjs';
import {permit} from '../../lib/evo/memory.mjs';
import {now} from '../../lib/evo/db.mjs';
import {profile} from '../../lib/evo/vectors.mjs';

test('宿主给出的窗口不被 8192 回退值压低',t=>{
  const {s}=lab(t);
  const plan=planFor(s,'标注',{system:'a'.repeat(28476),messages:[]},{},{model:'offline',contextWindow:64000});
  assert.equal(plan.window,64000);
  assert.ok(plan.tokens>0);
  const first={role:'assistant',content:[]},last={role:'user'},decision={messages:[first,last]};
  const route={provider:'deepseek-official',model:'deepseek-flash'};
  const meter={...route,count:1,prefix:prefixOf([first]),total:140000};
  const calc=selection=>planFor(s,'标注',decision,last,selection,meter);
  assert.equal(calc(route).tokens,0);
  assert.equal(calc({...route,model:'deepseek-v4-pro'}).measured,0);
  assert.equal(calc({...route,model:'deepseek-v4-pro'}).window,131072);
  assert.equal(calc({...route,provider:'other'}).window,8192);
  assert.equal(calc({...route,contextWindow:2048}).tokens,0);
  s.set('models',{items:[{...route,enabled:true,checked:1,context:32768}]});
  assert.equal(calc({...route,contextWindow:64000}).window,32768);
});

test('七键配置可回读，独立核心预算支持保存、撤销、重置和非法值拒绝',t=>{
  const {lib,s}=lab(t);
  const old={queryTimeout:4500,batch:8,keep:300,timeout:165000,online:0,context:8192,reserve:4096};
  lib.save('config',{resources:old});
  const set=coreBytes=>configure(lib,s,{resources:{coreBytes}},true);
  assert.equal(settings(s).resources.coreBytes,3584);
  assert.equal(set(8192).resources.coreBytes,8192);
  assert.deepEqual(lib.setting('config').resources,old);
  for(const bad of [-1,8193,null,0.5,'300',NaN])assert.throws(()=>set(bad));
  assert.equal(settings(s).resources.coreBytes,8192);
  assert.equal(set(0).resources.coreBytes,0);
  assert.equal(configure(lib,s,{},true,'undo').resources.coreBytes,8192);
  assert.equal(configure(lib,s,{},true,true).resources.coreBytes,3584);
});

test('只用核准来源，身份按完整字节和窗口余量决定暂缓，不放大召回池',async t=>{
  const {s}=lab(t),body='春'.repeat(1069);
  s.add({kind:'core',status:'fixed',claim:'旧版',body:'旧身份',source:'legacy'});
  assert.equal(identity(s,8192),'');
  s.add({kind:'core',status:'fixed',claim:'当前',body,source:'reviewer'});
  const length=Buffer.byteLength(identity(s,8192));
  const frame=free=>contextFor(s,'青岚',{tokens:850,free},false);
  assert.ok(frame(length-1).held);
  assert.equal(frame(length).arrivalBudget,0);
  assert.equal(frame(length+100).arrivalBudget,100);
  assert.equal(frame(length+1000).arrivalBudget,850);
  put(s,'青岚','青岚'+'山'.repeat(180));
  const a=await inject(s,'青岚',{workspace:'w',session:'s',once:true,plan:{tokens:850,resident:length}});
  assert.equal(a.bytes,0);
  assert.equal(s.one('select count(*) n from deliveries').n,0);
});

test('零预算不请求向量，保留两条诊断，同任务幂等，跨空间只有正文也占一次名额',async t=>{
  const {lib,s}=lab(t);
  const fetch=t.mock.method(global,'fetch',async()=>{throw Error('不应联网')});
  s.set('generation',{id:'g',profile});
  configure(lib,s,{resources:{online:1}},true);
  const args={workspace:'w',session:'s',once:true,task:'empty',plan:{tokens:0,free:0}};
  const out=await inject(s,'飞鸟',args);
  assert.equal(fetch.mock.callCount(),0);
  assert.ok((await inject(s,'飞鸟',args)).duplicate);
  const logs=s.rows('select payload from events').map(x=>JSON.parse(x.payload)).filter(x=>x.task===out.task);
  assert.equal(logs.length,2);
  assert.ok(logs.some(x=>x.module==='recall'&&x.type==='miss'&&x.result.cost===0));
  assert.deepEqual(logs.find(x=>x.id==='send:'+out.task).result.shown,[]);
  configure(lib,s,{resources:{online:0}},true);
  lib.create('B');
  const b=lib.space('B'),x=put(b,'飞鸟','孔雀');
  permit(b,{reader:'default',ids:[x.id],expires:now()+100,scope:'inject'});
  const results=await Promise.all(['a','b'].map(task=>inject(s,'飞鸟',{...args,task,plan:{tokens:850,resident:0}})));
  const sent=results.filter(v=>v.text);
  assert.equal(sent.length,1);
  assert.deepEqual(sent[0].shown,[]);
  assert.match(sent[0].text,/孔雀/);
});

test('多次空投后首次非空补投一次，完整身份和逐轮线索独立',async t=>{
  const {lib,s,root}=lab(t),hooks={},prompts={};
  const q='图纸标注偏好',ref='图纸标注偏好粉色。',persona='春'.repeat(1069);
  put(s,q,ref);
  s.add({kind:'core',claim:'身份',body:persona,status:'fixed',source:'reviewer'});
  const collect=x=>{prompts[x.name]=x.text};
  apply({on(k,f){hooks[k]=f},inject([id],fn){if(id==='systemPrompt')fn({systemPrompt:{section:collect,context:collect}})}},{reviewHome:lib.home,capture:false});
  const modelSelection={provider:'synthetic',model:'offline'},session={id:'S',header:{cwd:root}};
  const step=async(id,n=0)=>{
    const last={role:'user',source:{kind:'user'},id,content:[{type:'text',text:q}]};
    const out=await hooks['agent/pre-step']({agent:{session},modelSelection},()=>({kind:'enter',system:'a'.repeat(n),messages:[last],tools:[]}));
    return out.messages.filter(x=>x.source?.kind==='hui-memory').length;
  };
  const prompt=name=>prompts['潮汐 · '+name]({session,modelSelection});
  try{
    assert.ok(prompt('身份').includes(persona));
    assert.equal(prompts['潮汐 · 身份']({session,modelSelection:{...modelSelection,contextWindow:4096}}),'');
    for(let i=0;i<4;i++)assert.equal(await step('empty'+i,28476),0);
    assert.equal(s.one('select count(*) n from deliveries').n,0);
    assert.equal(prompt('身份'),'');
    assert.equal(s.one("select count(*) n from events where id like 'send:%'").n,4);
    assert.equal(await step('first'),1);
    assert.ok(prompt('身份').includes(persona));
    assert.equal(await step('next'),0);
    assert.ok(prompt('身份').includes(persona));
    assert.ok(prompt('当前线索').includes(ref));
    assert.equal(s.one('select count(*) n from deliveries').n,1);
  }finally{await hooks.dispose()}
});
