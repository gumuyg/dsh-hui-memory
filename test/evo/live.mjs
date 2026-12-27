// 本机生成模型联测。只创建一次性合成数据，不读取既有空间。
import assert from 'node:assert/strict';
import {lab,put,ctx} from './helpers.mjs';
import {manage,checkProvider,generate} from '../../lib/evo/provider.mjs';
import {rank,inject} from '../../lib/evo/recall.mjs';
import {feedback,autoReflect,plans,undo} from '../../lib/evo/evolution.mjs';
import {extract} from '../../lib/evo/extract.mjs';
import {ingest} from '../../lib/evo/docs.mjs';
let close;
const {s}=lab({after:f=>close=f});
const log=o=>console.log(JSON.stringify(o));
try{
  manage(s,{action:'save',id:'demo',model:'qwen2.5:1.5b',port:12648});
  manage(s,{action:'select',id:'demo'});
  const {model,digest}=await checkProvider(s);
  log({model,digest});
  put(s,'园林','苏州园林');put(s,'园林笔记','扬州园林');
  const order=()=>rank(s,'园林').map(x=>x.item.id);
  const [first,last]=order(),out=await inject(s,'园林',ctx('t'));
  feedback(s,{task:out.task,object:last,signal:1,query:'园林'});
  const start=performance.now();
  s.gate={ready:()=>true};
  const plan=await autoReflect(s,null,generate),p=plans(s)[0];
  assert.ok(p.assessment?.meta?.digest===digest,'未收到模型意见');
  if(plan.executed){
    assert.equal(order()[0],last);undo(s,plan.executed);assert.equal(order()[0],first);
  }else assert.ok(plan.held);
  log({decision:p.assessment.decision,ms:performance.now()-start,executed:!!plan.executed,restored:order()[0]===first});
  for(const [i,body] of ['飞船代号定为北辰。','飞船代号选用了北辰。','飞船代号已改为青鸟。'].entries()){
    const doc=ingest(s,{title:'演示'+i,source:'fixture'+i,body}),t=performance.now();
    const x=(await extract(s,doc)).results[0];
    const facts=x.facts.map(f=>s.item(f.id));
    assert.ok(facts.every(f=>body.includes(f.body)));
    log({i,ms:performance.now()-t,accepted:x.accepted,byRule:x.byRule,discarded:x.discarded,subjects:facts.map(f=>f.claim),cards:s.list("kind='card'").map(c=>[c.claim,c.version,c.status]),links:s.one("SELECT count(*) n FROM edges WHERE kind='互证'").n});
  }
  const cards=s.list("kind='card'");
  assert.ok(cards.some(c=>c.status==='pending'&&c.version>=3),'未形成审核中的冲突卡片');
  assert.equal((await inject(s,'飞船代号',ctx('done','s2'))).text,'');
}finally{close()}

