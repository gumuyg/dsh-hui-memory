import test from 'node:test';
import assert from 'node:assert/strict';
import {pair} from './pair.mjs';
import {inject} from '../../lib/evo/recall.mjs';
import {active,record,advance,progress} from '../../lib/evo/growth.mjs';
import {now} from '../../lib/evo/db.mjs';
import {ingest,withdrawDocument} from '../../lib/evo/docs.mjs';

// 先在新库执行真实检索，按第一条依据执行离线任务，再用独立结果校验器反馈。
// 每题有自己的候选和输入，不向学习器发送操作、验收值或用户原文。
async function execute(s,i,mode,fail=false){
 const tag='review_case_'+i,claim=tag;
 const kind=['校验总额','选择资料','标注记录'][mode];
 const body=v=>tag+' '+kind+' '+v;
 const raw=String(i*4+110),expected=String(i*4+111);
 const base={claim,at:now()-1,confidence:.83,kind:'lesson'};
 s.add({...base,body:body(raw),confidence:.95,kind:'fact'});
 const target=s.add({...base,body:body(expected)});
 const output=await inject(s,tag,{workspace:'lab',session:tag});
 assert.equal(output.shown.length,2);
 const first=s.item(output.shown[0].id),value=first.body.split(' ').at(-1);
 let ok;
 if(mode===0)ok=Number(value)+1===i*4+112;
 if(mode===1){
   const doc=ingest(s,{source:'reference-'+i,title:tag,body:'校验号 '+expected});
   ok=s.item(doc.id).body.endsWith(value);
   withdrawDocument(s,doc);assert.ok(!s.current(s.item(doc.id)));
 }
 if(mode===2){
   const item=s.add({claim:'待核标注',body:'合成记录'});
   s.update(item.id,item.version,{extra:{tag:value}},'review');
   ok=s.item(item.id).extra.tag===expected;
 }
 record(s,{task:output.task,success:ok&&!fail,vote:ok&&!fail?1:-1,correct:target.id});
 return {ok,first:first.kind,task:output.task,target};
}
test('结果驱动的自主提案、留出试验、独立任务执行与退化停用',async t=>{
 const {p:s,r}=pair(t);s.gate={ready:()=>true};
 const rows=[];
 for(let i=0;i<15;i++)rows.push(await execute(s,i,i%2));
 assert.equal(rows.filter(x=>x.ok).length,0);
 await advance(s);
 assert.equal(active(s),null);
 for(let i=100;i<105;i++)assert.equal((await execute(s,i,i%2)).ok,false);
 const job=active(s);
 assert.ok(job);assert.ok(job.objective?.count>=2);
 assert.equal(job.test.after,6);
 const unseen=[];
 for(let i=15;i<21;i++)unseen.push(await execute(s,i,i%3));
 const v=active(s);
 assert.ok(v?.verified);
 assert.equal(v.actual.distinct,6);assert.equal(v.actual.success,1);
 assert.equal(active(r),null);
 await execute(s,21,2,true);
 assert.equal(active(s),null);
 const result=progress(s).jobs[0];
 assert.equal(result.state,'rolled');
 assert.equal((await execute(s,22,0)).ok,false);
 t.diagnostic(JSON.stringify({before:rows.filter(x=>x.ok).length,learning:job.training.length,holdout:job.test,after:unseen.filter(x=>x.ok).length,actual:v.actual,rollback:result.state}));
});
test('反复改会话编号不能伪造独立任务数，版本变化后旧回执不作为学习标签',async t=>{
 const {p:s}=pair(t);s.gate={ready:()=>true};
 s.add({claim:'冲印',body:'冲印批号K8。'});
 const good=s.add({claim:'冲印',body:'冲印批号J8。',kind:'lesson'});
 for(let i=0;i<12;i++){
   const r=await inject(s,'冲印',{workspace:'lab',session:String(i)});
   record(s,{task:r.task,success:false,vote:-1,correct:good.id});
 }
 await advance(s);assert.equal(active(s),null);
 assert.equal(progress(s).diagnosis.n,1);
 const last=await inject(s,'冲印',{workspace:'lab',session:'last'});
 s.update(good.id,good.version,{status:'archived'},'withdraw');
 assert.throws(()=>record(s,{task:last.task,success:true,vote:1,correct:good.id}));
});
