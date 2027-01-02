import test from 'node:test';
import assert from 'node:assert/strict';
import {lab,put} from './helpers.mjs';
import {remember} from '../../lib/evo/memory.mjs';
import {propose,execute} from '../../lib/evo/evolution.mjs';
import {room} from '../../lib/evo/growth.mjs';
import {cardPreview,distill} from '../../lib/evo/brain.mjs';
import {reviewBatch,inbox} from '../../lib/evo/review.mjs';
import {apply} from '../../lib/evo/plugin.mjs';
import {inject} from '../../lib/evo/recall.mjs';
import {contextFor,evidenceText} from '../../lib/evo/adaptive.mjs';
import {manual} from '../../lib/evo/manual.mjs';

import {api as direct} from '../../lib/evo/api.mjs';
import {api as panel} from './panel-api.mjs';
import {legacyTools} from '../../lib/evo/compat.mjs';
import {capture,ingest} from '../../lib/evo/docs.mjs';
import {recall} from '../../lib/evo/recall.mjs';
import {preview,replay} from '../../lib/evo/replay.mjs';
import {now} from '../../lib/evo/db.mjs';

const seed=(s,n)=>remember(s,{kind:'fact',claim:'验收规则'+n,body:'请严格核对测试环境。'.repeat(7)+'验收规则仅适用于隔离副本。'+n,confidence:1}).item;
const act=(s,x,action)=>reviewBatch(s,[{id:x.id,version:x.version,action}]).results[0];
test('历史核准不能自动补签，实质修改必须重审',t=>{
  const {s}=lab(t),a=seed(s,1);
  const p=propose(s,{kind:'confirm',target:a.id,version:a.version});
  execute(s,p.id,'reviewer');
  const x=s.item(a.id);
  assert.equal(x.confidence,.49);
  assert.equal(cardPreview(s,[x.id],'验收规则').allowed,false);
  assert.ok(act(s,x,'ratify').ok);
  assert.equal(act(s,x,'ratify').ok,false);
  const preview=cardPreview(s,[x.id],'验收规则');
  assert.ok(preview.allowed);
  const c=distill(s,[x.id],'验收规则',{approve:true,stamp:preview.stamp});
  assert.equal(c.status,'active');assert.equal(c.body,x.body);
  assert.throws(()=>distill(s,[x.id],'验收规则',{approve:true,stamp:preview.stamp}));
  const v=s.item(x.id);
  manual(s,{id:v.id,version:v.version,action:'edit',body:'修订后的验收规则。'});
  assert.equal(s.current(c),false);
});
test('先拒绝待核更正，批量确认不消耗成长额度',t=>{
  const {s}=lab(t);
  const rows=Array.from({length:6},(_,i)=>seed(s,i));
  assert.throws(()=>propose(s,{kind:'correct',target:rows[0].id,version:1,text:'新内容'}),/确认/);
  const result=reviewBatch(s,rows.map(x=>({id:x.id,version:x.version,action:'confirm'})));
  assert.equal(result.results.filter(r=>r.ok).length,6);
  assert.ok(room(s));assert.equal(inbox(s).quota.used,0);
});
test('长卡的首轮与逐轮线索完整给出例外条件，无关问句静默',async t=>{
  const {s}=lab(t),a=seed(s,1);
  assert.ok(act(s,a,'confirm').ok);
  const q='验收规则',preview=cardPreview(s,[a.id],q);
  const c=distill(s,[a.id],q,{approve:true,stamp:preview.stamp});
  const plan={tokens:1600,resident:0,free:8192};
  const res=await inject(s,q,{workspace:'w',session:'s',task:'t',once:true,plan});
  assert.ok(res.shown.some(r=>r.id===c.id));assert.ok(res.text.includes(a.body));
  assert.equal(res.text.split(a.body).length,2);
  assert.ok(evidenceText(s,contextFor(s,q,plan,true)).includes(a.body));
  assert.equal(evidenceText(s,contextFor(s,'今天天气不错',plan,true)),'');
  assert.ok(inbox(s).traces.some(x=>x.rows.some(r=>r.id===c.id&&r.need>210&&r.stage==='selected'&&r.bytes===0)));
});
test('不允许已核准卡静默合并，超大正文不截断',t=>{
  const {s}=lab(t),a=put(s,'甲','演练仅限本地。'),b=put(s,'乙','演练仅限本地。');
  const p=cardPreview(s,[a.id],'演练');
  const c=distill(s,[a.id],'演练',{stamp:p.stamp,approve:true});
  assert.throws(()=>distill(s,[b.id],'演练',{stamp:p.stamp,approve:true}));
  assert.equal(s.item(c.id).version,1);
  const big=put(s,'大段','测试规则。'.repeat(90));
  assert.equal(cardPreview(s,[big.id],'过大').allowed,false);
  assert.throws(()=>distill(s,[big.id],'过大'));
});
test('模型只能提交，不能自批；显式核准与撤销均按版本留痕',async t=>{
  const {s,lib}=lab(t),x=put(s,'北星','北星演练不得用正式数据。');
  const tools={};legacyTools(s,(name,desc,schema,run)=>tools[name]=run);
  const args={topic:'北星演练',ids:[x.id]};
  const c=tools.hui_card_propose(args);
  assert.equal(c.status,'pending');
  assert.throws(()=>tools.hui_card_propose(args));
  assert.equal(tools.hui_review({}).canApprove,false);
  const op={items:[{id:c.id,version:c.version,action:'approve-card'}]};
  const ctx={operator:true};
  await assert.rejects(direct(lib,'review-batch',op,ctx),/工作台/);
  await assert.rejects(direct(lib,'approve',{id:'x'},ctx),/工作台/);
  assert.equal((await recall(s,'北星')).hits.some(h=>h.item.id===c.id),false);
  const r=(await panel(lib,'review-batch',op,ctx)).results[0];
  assert.ok(r.ok);assert.ok(s.current(s.item(c.id)));
  assert.equal((await panel(lib,'review-batch',op,ctx)).results[0].ok,false);
  const undone=await panel(lib,'review-undo',r,ctx);
  assert.equal(undone.status,'pending');assert.equal(s.current(s.item(c.id)),false);
  assert.equal(s.one("SELECT count(*) n FROM audit WHERE op='review-undo'").n,1);
});
test('回放强度变动不中断核准，正文变化后整卡退出',t=>{
  const {s}=lab(t),x=s.add({claim:'演练',body:'演练前复核。',confidence:1,lastSettle:now()-90000});
  const p=cardPreview(s,[x.id],'演练前');
  const c=distill(s,[x.id],'演练前',{stamp:p.stamp,approve:true});
  replay(s,preview(s));
  assert.equal(s.item(x.id).version,2);assert.ok(s.current(c));
  manual(s,{action:'edit',id:x.id,version:2,body:'演练后复核。'});
  assert.equal(s.current(c),false);
});
test('原文片段不能挤掉精写答案，未形成结论时只给原文指针',async t=>{
  const {s}=lab(t),q='北星演示曲';
  capture(s,'fixture','1','北星演示曲叫《远星》。');
  const tools={};legacyTools(s,(name,desc,schema,run)=>tools[name]=run);
  const raw=await tools.hui_recall({query:q});
  assert.equal(raw.hits.length,0);assert.equal(raw.evidence_only.length,1);
  assert.ok(!JSON.stringify(raw).includes('远星'));
  const a=put(s,q,'北星演示曲是《远星》。');
  for(let i=0;i<72;i++)ingest(s,{title:q,source:'s'+i,body:q+' 模拟相邻记录 '+i});
  const mixed=await tools.hui_recall({query:q});
  assert.equal(mixed.hits[0].id,a.id);
  assert.ok(mixed.hits.every(h=>h.item.zone==='memory'));
  const out=await inject(s,q,{workspace:'w',session:'s',task:'1',once:true,plan:{resident:0,tokens:1600}});
  assert.ok(out.text.includes('远星'));assert.ok(!out.text.includes('相邻记录'));
});
test('小预算整张跳过，报告精确字节差额且不记正文',async t=>{
  const {s}=lab(t),x=seed(s,2);act(s,x,'confirm');
  const q='验收规则',p=cardPreview(s,[x.id],q);
  const c=distill(s,[x.id],q,{stamp:p.stamp,approve:true});
  const out=await inject(s,q,{workspace:'w',session:'s',task:'1',once:true,plan:{resident:0,tokens:390}});
  const r=inbox(s).traces[0].rows.find(r=>r.id===c.id);
  assert.equal(r.need,p.bytes);assert.equal(r.bytes,0);assert.ok(r.available<r.need&&r.available>=0);
  assert.ok(!JSON.stringify(r).includes(x.body));assert.equal(out.shown.some(v=>v.id===c.id),false);
});
test('隔离宿主首轮与第二轮请求完整带卡各一次，撤回后无历史快照残留',async t=>{
  const {lib,root,s}=lab(t),hooks={},contexts=[];
  const x=seed(s,7);
  assert.ok(act(s,x,'confirm').ok);
  const topic='验收规则',p=cardPreview(s,[x.id],topic);
  const card=distill(s,[x.id],topic,{approve:true,stamp:p.stamp});
  const session={id:'demo',header:{cwd:root}},modelSelection={provider:'fixture',model:'fixture'};
  apply({on(k,fn){hooks[k]=fn},inject([name],fn){
    if(name==='systemPrompt')fn({systemPrompt:{section(){},context:o=>{contexts.push(o)}}});
    if(name==='llm')fn({llm:{}});
  }},{reviewHome:lib.home,capture:false});
  try{
  let history=[];
  async function turn(id,text){
    const message={role:'user',id,source:{kind:'user'},content:[{type:'text',text}]};
    const out=await hooks['agent/pre-step']({agent:{session},modelSelection,turn:id},()=>({kind:'enter',messages:[...history,message]}));
    history=out.messages;
    const messages=[...contexts.map(c=>({role:'system',content:c.text({session,modelSelection})})),...history];
    await Array.fromAsync(hooks['llm/stream']({...modelSelection,sessionId:session.id,messages},()=>[]));
    return messages.flatMap(m=>typeof m.content==='string'?[m.content]:m.content.map(c=>c.text)).join('\n');
  }
  assert.equal((await turn('q1',topic)).split(x.body).length,2);
  assert.equal((await turn('q2',topic)).split(x.body).length,2);
  assert.equal((await turn('q3','天气不错')).includes(x.body),false);
  assert.equal(inbox(s).traces.filter(t=>t.phase==='request'&&t.rows.some(r=>r.id===card.id&&r.stage==='loaded')).length,2);
  manual(s,{action:'archive',confirm:true,id:x.id,version:s.item(x.id).version});
  assert.equal((await turn('q4',topic)).includes(x.body),false);
  }finally{await hooks.dispose()}
});
test('明显推演块不进普通召回、向量和自动事实提炼',async t=>{
  const {s}=lab(t);
  ingest(s,{source:'hidden',title:'合成材料',body:'<think>示例天文台位于北方。</think>'});
  const rows=s.list("kind='passage'");
  assert.ok(rows.length&&rows.every(x=>x.extra.reasoning&&x.extra.unsafe));
  assert.equal(s.list("kind='knowledge'").length,0);
  assert.equal((await recall(s,'示例天文台',{documents:true})).hits.length,0);
});
