import test from 'node:test';
import assert from 'node:assert/strict';
import {retryInput,ruleFor,checkedReply} from '../../lib/evo/format.mjs';
const q='请调用一次 hui_stat 获取空间统计，拿到工具结果后以晨光开头，分两行用十六个汉字描写松林风景。';
const stream=text=>[{type:'block-end',block:{type:'text',text}},{type:'finish',reason:{kind:'stop'}}];
test('独立创作重答只带本轮创作要求，原稿混入旧会话与工具计数不能引导新稿',()=>{
 const r=ruleFor(q),draft='旧任务是搬家，空间有三条记录。';
 for(const m of ['deepseek-flash','deepseek-v4-pro']){
  const text=retryInput(q,r,draft,m).messages[0].content[0].text;
  assert.match(text,/松林/);assert.doesNotMatch(text,/搬家|三条记录|hui_stat/);
 }
 const ask='请结合统计数字分两行用十六个汉字复述数据。';
 assert.match(retryInput(ask,ruleFor(ask),draft).messages[0].content[0].text,/三条记录/);
});
test('创作格式达标但工具过程污染仍需重答，不能以不合题意的答案替换',async()=>{
 const r=ruleFor(q);
 async function check(a,b){
  let audit;for await(const _ of checkedReply(stream('晨光空间统计三条\n记录松林幽静如画'),r,()=>stream(JSON.stringify({1:'晨光',2:a,3:b,4:'随风轻摆',5:'如画'})),v=>audit=v)){}
  return audit;
 }
 assert.equal((await check('松林幽静','青苔含露')).accepted,true);
 assert.equal((await check('沙漠酷热','远征军队')).accepted,false);
 assert.equal((await check('松林幽静','空间统计')).accepted,false);
});

import {lab} from './helpers.mjs';
import {apply} from '../../lib/evo/plugin.mjs';
test('DSH 工具续步没有新用户消息，同轮沿用约束且不重复注入，换轮与失败回执禁重答',async t=>{
 const {lib,root}=lab(t),hooks={},seen=[];
 const llm={stream(req){seen.push(req);return stream('松风\n山雨')}};
 apply({on(k,fn){hooks[k]=fn},inject([id],fn){if(id==='llm')fn({llm})}},{reviewHome:lib.home,formatRetry:true,capture:false});
 try{
  for(const [id,turn,isError] of [['ok',1,false],['changed',2,false],['error',1,true]]){
   const session={id,header:{cwd:root}},modelSelection={provider:'deepseek-account',model:'deepseek-flash'};
   const user={id:'u',role:'user',source:{kind:'user'},content:[{type:'text',text:'查好后分两行回答'}]};
   const step=(messages,turn)=>hooks['agent/pre-step']({agent:{session},turn,modelSelection},()=>({kind:'enter',messages}));
   await step([user],1);
   assert.deepEqual((await step([],turn)).messages,[]);
   const msgs=[user,{role:'tool',isError}];
   const out=await Array.fromAsync(hooks['llm/stream']({...modelSelection,sessionId:id,messages:msgs},()=>stream('松风山雨')));
   assert.equal(out[0].block.text,id==='ok'?'松风\n山雨':'松风山雨');
  }
  assert.equal(seen.length,1);
 }finally{await hooks.dispose()}
});

test('无事实关联的独立写景允许重组修辞，不能重写未授权或依赖结果的任务',async()=>{
 const r=ruleFor(q);
 const retry=()=>stream(JSON.stringify({1:'晨光',2:'松林幽静',3:'青苔含露',4:'随风轻摆',5:'如画'}));
 async function check(text){
  let audit;await Array.fromAsync(checkedReply(stream(text),r,retry,v=>audit=v));return audit;
 }
 assert.equal((await check('晨光松林间飞鸟不知疲倦')).accepted,true);
 assert.equal((await check('未获授权，不能执行')).retried,false);
 assert.equal(ruleFor(q.replace('描写','根据结果描写')).topic,undefined);
 assert.equal(ruleFor(q.replace('描写','不要描写')).topic,undefined);
});

test('旧任务代号只在本地核对，不夹带进创作或重答，明确点名时放行',async()=>{
 const {shape}=await import('../../lib/evo/format.mjs');
 const session={snapshotEvents:()=>[{type:'user/message',data:{source:{kind:'hui-memory'},content:[{text:'档案的代号是青石。'}]}}]};
 const r=ruleFor(q,'',session),text='晨光松林青石小路\n雾气微凉随风散开';
 assert.equal(shape(text,r).ok,false);
 assert.doesNotMatch(JSON.stringify(retryInput(q,r,text,'deepseek-flash')),/青石/);
 assert.equal(shape(text,ruleFor(q+'写到青石。','',session)).ok,true);
});

test('独立创作中的否定修辞与事实变更分别核验，拒绝、数值、引语受保护',async()=>{
 const r=ruleFor(q);
 async function check(text,word){
  let audit;
  const retry=()=>stream(JSON.stringify({1:'晨光',2:'松林幽静',3:word,4:'随风轻摆',5:'如画'}));
  await Array.fromAsync(checkedReply(stream(text),r,retry,v=>audit=v));
  return audit.accepted;
 }
 assert.equal(await check('晨光松林幽静','余雾未散'),true);
 assert.equal(await check('晨光松林有12株','凉意渐浓'),false);
 assert.equal(await check('晨光“松林”','凉意渐浓'),false);
 assert.equal(await check('松林依旧','禁止通行'),false);
});

test('存在旧标识碰撞时同次请求只选完整合规稿，不拼词、不重复收费',async()=>{
 const rule={...ruleFor(q),exclude:['青石']},first='晨光穿过松林。';
 const a={1:'晨光',2:'松林青石',3:'竹影斑驳',4:'随风轻摆',5:'如画'};
 const b={1:'晨光',2:'松林含露',3:'溪水潺潺',4:'红霞漫天',5:'如歌'};
 const input=retryInput(q,rule,first,'deepseek-flash');
 assert.doesNotMatch(JSON.stringify(input),/青石/);
 async function choose(乙){
  let n=0,report;
  const parts=await Array.fromAsync(checkedReply(stream(first),rule,()=>{
   n++;return stream(JSON.stringify({甲:a,乙}));
  },r=>report=r));
  assert.equal(n,1);
  return [parts.find(p=>p.type==='block-end').block.text.replace(/[^\p{Script=Han}]/gu,''),report.choice];
 }
 assert.deepEqual(await choose(b),[Object.values(b).join(''),2]);
 assert.deepEqual(await choose({...b,4:'短'}),['晨光穿过松林',undefined]);
});

test('API Key 路由 deepseek-official 在显式开启 formatRetry 时可触发双稿重答，未开启时默认关闭',async t=>{
 const {checkedReply:_,...rest}=await import('../../lib/evo/format.mjs');
 void _;void rest;
 const output=text=>[{type:'block-start',index:0,blockType:'text'},{type:'text-delta',index:0,text},
  {type:'block-end',index:0,block:{type:'text',text}},{type:'finish',reason:{kind:'stop'}}];
 const a={1:'晨光',2:'松林幽静',3:'青苔含露',4:'随风轻摆',5:'如画'};
 for(const enabled of [true,undefined]){
  const {lib,root}=lab(t),hooks={},seen=[];
  const llm={stream(req){seen.push(req);return output(JSON.stringify(a))}};
  apply({on(k,fn){hooks[k]=fn},inject([id],fn){if(id==='llm')fn({llm})}},{reviewHome:lib.home,capture:false,...(enabled?{formatRetry:true}:{})});
  try{
   const session={id:'api',header:{cwd:root}},modelSelection={provider:'deepseek-official',model:'deepseek-flash'};
   const user={id:'u',role:'user',source:{kind:'user'},content:[{type:'text',text:q}]};
   await hooks['agent/pre-step']({agent:{session},turn:1,modelSelection},()=>({kind:'enter',messages:[user]}));
   const out=await Array.fromAsync(hooks['llm/stream']({...modelSelection,sessionId:session.id,messages:[user,{role:'tool',isError:false}]},()=>output('晨光穿过松林。')));
   assert.equal(seen.length,Number(Boolean(enabled)));
   assert.equal(out.find(p=>p.type==='block-end').block.text,enabled?'晨光，松林幽静，青苔含露。\n随风轻摆，如画。':'晨光穿过松林。');
  }finally{await hooks.dispose()}
 }
});
