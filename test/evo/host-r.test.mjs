import test from 'node:test';
import assert from 'node:assert/strict';
import {lab} from './helpers.mjs';
import {apply} from '../../lib/evo/plugin.mjs';
test('遵守本机 DSH 的双参数工具投影契约，只投影执行结果的文本块',async t=>{
 const {lib,s,root}=lab(t),hooks={},tools={};
 s.add({claim:'蓝天',body:'蓝天观察站。'});
 apply({on(k,fn){hooks[k]=fn},inject([id],fn){if(id==='tools')fn({tools:{register(d){tools[d.name]=d}}})}},{reviewHome:lib.home});
 try{
   const session={id:'synthetic',header:{cwd:root}};
   const value=await tools.hui_stat.execute({},{agent:{session}});
   assert.equal(value.counts[0].n,1);
   assert.equal(tools.hui_proposal_apply,undefined);
   assert.equal(Object.keys(tools).length,24);assert.ok(tools.hui_card_propose);
   for(const tool of Object.values(tools)){
     const rendered=tool.output.render({secretArgument:'不得投影'},value);
     assert.deepEqual(rendered,[{type:'text',text:JSON.stringify(value)}]);
   }
 }finally{await hooks.dispose()}
});

test('真实插件钩子使用本轮最后工具结果，重答仅带本轮和草稿，默认不开启',async t=>{
 for(const enabled of [true,false]){
   const {lib,root}=lab(t),hooks={},requests=[];
   const output=text=>[{type:'block-start',index:0,blockType:'text'},{type:'text-delta',index:0,text},
      {type:'block-end',index:0,block:{type:'text',text}},{type:'finish',reason:{kind:'stop'}}];
   const llm={stream(req){requests.push(req);return output('云山\n烟海')}};
   apply({on(k,fn){hooks[k]=fn},inject([id],fn){if(id==='llm')fn({llm})}},{reviewHome:lib.home,formatRetry:enabled,capture:false});
   try{
     const session={id:'case',header:{cwd:root}},modelSelection={provider:'deepseek-account',model:'deepseek-flash'};
     const messages=[{role:'user',source:{kind:'user'},id:'q',content:[{type:'text',text:'请在读取后分两行回答'}]}];
     await hooks['agent/pre-step']({agent:{session},modelSelection},()=>({kind:'enter',messages}));
     const reply=hooks['llm/stream']({...modelSelection,tools:[{name:'hui_recall'}],sessionId:session.id,
       messages:[...messages,{role:'tool',content:[{type:'text',text:'合成内部项'}]}]},()=>output('云山烟海'));
     const all=await Array.fromAsync(reply);
     assert.equal(requests.length,Number(enabled));
     assert.equal(lib.space().one("SELECT count(*) n FROM audit WHERE op='format'").n,Number(enabled));
     assert.doesNotMatch(JSON.stringify(requests),/合成内部项/);
     assert.equal(all.find(p=>p.type==='block-end').block.text,enabled?'云山\n烟海':'云山烟海');
   }finally{await hooks.dispose()}
 }
});

test('压缩前后宿主的证据规则明确区分用户和助手，未授权信息不可补猜',async t=>{
 const {lib}=lab(t),hooks={},sections=[];
 apply({on(k,fn){hooks[k]=fn},inject([id],fn){if(id==='systemPrompt')fn({systemPrompt:{section(x){sections.push(x)}}})}},{reviewHome:lib.home});
 try{
   const text=sections.find(x=>x.name==='潮汐 · 证据').text;
   assert.match(text,/发言人/);assert.match(text,/用户.*助手/);
   assert.match(text,/归属不明/);
 }finally{await hooks.dispose()}
});
