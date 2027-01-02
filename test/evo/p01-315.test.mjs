import test from 'node:test';
import assert from 'node:assert/strict';
import {inbox} from '../../lib/evo/review.mjs';
import {lab,put,approvedCard} from './helpers.mjs';
import {apply} from '../../lib/evo/plugin.mjs';
import {api} from '../../lib/evo/api.mjs';
import {recall} from '../../lib/evo/recall.mjs';
import {reflect} from '../../lib/evo/evolution.mjs';
import {capture} from '../../lib/evo/docs.mjs';
import {legacyTools} from '../../lib/evo/compat.mjs';
import {progress,advance} from '../../lib/evo/growth.mjs';
import {routeFor} from '../../lib/evo/models.mjs';

test('连续对话只有一次快照，逐轮核对宿主身份与动态线索，工具消息不能伪造',async t=>{
  const {s,lib,root}=lab(t),hooks={},prompts={};
  const section=x=>{prompts[x.name]=x.text};
  const fact=put(s,'东湖集合点','东湖集合点是南门。');
  const card=approvedCard(s,[fact.id],'东湖集合点');
  s.add({id:'@core',kind:'core',claim:'人格',body:'温和直率。',source:'reviewer',status:'fixed'},'test');
  apply({on(k,fn){hooks[k]=fn},inject([id],fn){
    if(id==='llm')fn({llm:{isModelInCatalog:async()=>false}});
    if(id==='systemPrompt')fn({systemPrompt:{section,context:section}});
  }},{reviewHome:lib.home,capture:false});
  try{
    const session={id:'case-315',header:{cwd:root}},modelSelection={provider:'deepseek-account',model:'deepseek-flash'};
    for(let i=0;i<4;i++){
      session.header.temporary=i===3;
      const messages=[{role:'user',source:{kind:'user'},id:'q'+i,content:[{type:'text',text:'东湖集合点'}]}];
      const out=await hooks['agent/pre-step']({agent:{session},modelSelection,turn:i},()=>({kind:'enter',messages}));
      const system=prompts['潮汐 · 身份']({session,modelSelection}),runtime=prompts['潮汐 · 当前线索']({session,modelSelection});
      const msg=i===2?{role:'tool',content:system+runtime}:{role:'user',source:{kind:'runtime-context'},content:runtime};
      await Array.fromAsync(hooks['llm/stream']({...modelSelection,system:i===2?'':system,sessionId:session.id,messages:[...out.messages,msg]},()=>[{type:'finish',reason:{kind:'stop'}}]));
    }
    const {turns,receipts}=await api(lib,'review');
    assert.equal(receipts.length,1);assert.equal(turns.length,3);
    assert.equal(turns[2].snapshot,'已核实');assert.equal(turns[1].core,'已核实');
    assert.equal(turns[1].runtime,'已核实');assert.equal(turns[0].runtime,'未核实');
    assert.equal(turns[0].core,'未核实');
    const traces=inbox(s).traces.filter(t=>t.phase==='request'&&t.rows.some(r=>r.id===card.id&&r.stage==='loaded'));
    assert.equal(traces.length,2);
    assert.doesNotMatch(JSON.stringify(turns),/东湖|温和|case-315/);
  }finally{await hooks.dispose()}
});

test('工具试查、只有证据与同问重试隔离，反思只计真实缺口一次',async t=>{
  const {s}=lab(t),tools={};
  legacyTools(s,(k,d,p,fn)=>tools[k]=fn);
  for(const k of [1,4])await tools.hui_recall({query:'虚构主题飞鸟',k});
  capture(s,'session','turn','阿澄曾经发给我听的那首歌叫《远星》。');
  const r=await tools.hui_recall({query:'阿澄上次发给我听的歌曲叫什么',k:1,readEvidence:true});
  assert.equal(r.stats.outcome,'evidence-only');assert.ok(r.reading?.length);
  assert.equal(r.answers.length,0);
  assert.deepEqual(reflect(s).problems,{weak:1}); // 原文没有等值句，保留资料提炼质量信号。
  s.set('lastReflect',0);
  for(const q of ['夏日长廊',' 夏日长廊？'])await recall(s,q,{inject:true});
  assert.equal(reflect(s).problems.miss,1);
});

test('成长预算预留与调用回执分开，模型保留给出明确原因',async t=>{
  const {s}=lab(t);s.gate={ready:()=>true};
  s.hostAI=async()=>({value:{decision:'hold',method:'source'},meta:{totalTokens:73}});
  s.event('recall','miss',null,{hits:0});
  await advance(s,new AbortController().signal,routeFor(s,'generate'));
  const g=progress(s);
  assert.equal(g.spent.tokens,2000);assert.equal(g.usage.tokens,73);
  assert.equal(g.usage.calls,1);assert.equal(g.usage.unknown,0);
  assert.match(g.jobs[0].reason,/建议保留/);assert.doesNotMatch(g.jobs[0].reason,/授权/);
});

test('历史提炼先预览，再核验版本并写证据，不重复生成或提升为事实',async t=>{
  const {s,lib}=lab(t);
  const add=(id,body)=>{
    const doc=s.add({id:'doc:'+id,kind:'document',claim:'旧资料',zone:'external',body,source:'legacy'});
    return s.add({id:'part:'+id,kind:'passage',claim:'旧片段',zone:'external',source:doc.id,body,evidence:[{id:doc.id,version:1,locator:'0'}]});
  };
  const a=add('a','旧馆的开放日是周四。');add('b','<think>答案是周五。</think>');add('c','旧馆的开放日是周四。');
  const {historyBatch}=await import('../../lib/evo/history-batch.mjs');
  const before=s.one('select total_changes() n').n,pre=historyBatch(s);
  assert.equal(pre.eligible,2);assert.equal(pre.skipped,1);assert.equal(s.one('select total_changes() n').n,before);
  await assert.rejects(api(lib,'history-apply',{stamp:pre.stamp},{operator:true}));
  s.update(a.id,a.version,{status:'archived'},'test');
  assert.throws(()=>historyBatch(s,pre.stamp));assert.equal(s.list("kind='knowledge'").length,0);
  add('d','旧馆的开放日是周四。');
  const fresh=historyBatch(s),r=historyBatch(s,fresh.stamp);
  assert.equal(r.created,2);assert.equal(s.list("kind='knowledge'").length,2);
  assert.equal(s.one("select count(*) n from edges where kind='互证'").n,1);
  assert.equal(s.list("kind='fact'").length,0);assert.equal(historyBatch(s).total,0);
  assert.throws(()=>historyBatch(s,fresh.stamp));
});

test('空间采集服从宿主禁采与跨库限制，重要模式只保存明确要求',async t=>{
  const {s,lib}=lab(t);
  const {captureState,configureCapture,automatic}=await import('../../lib/evo/chronicle.mjs');
  lib.capture=false;
  assert.equal(captureState(s).enabled,false);
  assert.throws(()=>configureCapture(s,{mode:'exchange'}));
  lib.capture='opt-in';assert.equal(captureState(s).enabled,false);
  configureCapture(s,{mode:'important'});
  assert.equal(automatic(s,{session:'a',turn:'1',text:'天气晴朗'}),null);
  assert.ok(automatic(s,{session:'a',turn:'2',text:'请记住，周四闭馆。'}));
  assert.equal(automatic(s,{session:'a',turn:'3',text:'请记住我的密码'}),null);
  lib.save('sources:default',['other']);assert.equal(captureState(s).enabled,false);
  assert.equal(automatic(s,{session:'a',turn:'4',text:'请记住南门'}),null);
});

test('只采集已授权的公开回答，排除推理、临时轮次和撤回后的证据',async t=>{
  const {s,lib,root}=lab(t),hooks={};
  const {configureCapture,withdrawCapture}=await import('../../lib/evo/chronicle.mjs');
  configureCapture(s,{mode:'exchange'});
  apply({on(k,fn){hooks[k]=fn},inject([id],fn){if(id==='llm')fn({llm:{isModelInCatalog:async()=>false}})}},{reviewHome:lib.home,capture:'opt-in'});
  try{
    const modelSelection={provider:'local',model:'demo'};
    for(const id of ['normal','temporary','sensitive','revoked']){
      const session={id,header:{cwd:root,temporary:id==='temporary'}};
      const messages=[{id,role:'user',source:{kind:'user'},content:[{type:'text',text:id==='sensitive'?'请不要记录我的密码':'核对公开手册'}]}];
      const ctx=await hooks['agent/pre-step']({agent:{session},modelSelection},()=>({kind:'enter',messages}));
      if(id==='revoked')configureCapture(s,{mode:'off'});
      const reply=hooks['llm/stream']({...modelSelection,sessionId:id,messages:ctx.messages},()=>[
        {type:'block-end',index:0,block:{type:'reasoning',text:'推理哨兵'}},
        {type:'block-end',index:1,block:{type:'text',text:'公开回复：南门开放。'}},
        {type:'finish',reason:{kind:'stop'}}]);
      await Array.fromAsync(reply);
    }
    const docs=s.list("kind='document'");
    const answers=docs.filter(x=>x.source.startsWith('reply-'));
    assert.equal(answers.length,1);assert.equal(answers[0].body,'公开回复：南门开放。');
    assert.equal(docs.length,3);assert.doesNotMatch(JSON.stringify(docs),/推理哨兵|密码/);
    const part=s.list("kind='passage' AND json_extract(data,'$.source')=?",answers[0].id)[0];
    const {readEvidence}=await import('../../lib/evo/history-batch.mjs');
    assert.match(readEvidence(s,[{item:part}])[0].speaker,/助手/);
    withdrawCapture(s,answers[0].id,answers[0].version);
    assert.deepEqual(readEvidence(s,[{item:part}]),[]);
  }finally{await hooks.dispose()}
});

test('没有用量回执与调用失败均记未知，不能折算为实扣',async t=>{
  const {s}=lab(t);
  s.hostAI=async()=>({value:{}});
  await routeFor(s,'extract')();
  s.hostAI=async()=>{throw Error('offline')};
  await assert.rejects(routeFor(s,'reflect')());
  assert.equal(progress(s).usage.unknown,2);
  assert.equal(progress(s).usage.calls,2);
});
