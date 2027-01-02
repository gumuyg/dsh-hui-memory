import {observeShadow} from './shadow-fixture.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {pair} from './pair.mjs';
import {offer,borrow,withdraw,offers} from '../../lib/evo/exchange.mjs';
import {configureGrowth,advance,discover,progress,record,active,applySkill,simulate,trialSample} from '../../lib/evo/growth.mjs';
import {now} from '../../lib/evo/db.mjs';

function sample(s,task,ok=false,effect=null){
  const rows=[{score:.61,item:{id:'A',version:1,confidence:.2}},{score:.60,item:{id:'B',version:1,confidence:.9}}];
  s.event('injection','delivery',null,{shown:rows.map(v=>({id:v.item.id,version:1})),experiment:trialSample(rows,12,80,effect)},task,'send:'+task);
  record(s,{task,success:ok,vote:ok?1:-1,correct:'B'});
}
function prep(s){
  s.gate={ready:()=>true};
  for(let i=0;i<5;i++)sample(s,'t'+i);
}
test('隔离试验只接受离散候选和数值样本，拒绝脚本、路径与自评',async t=>{
  const {p}=pair(t);
  for(const key of ['../','fetch','eval','tools;process.exit()','__proto__'])await assert.rejects(simulate(key,[]));
  await assert.rejects(simulate('verify',[{script:'x'}]));
  assert.throws(()=>record(p,{task:'假任务',success:true,vote:1}));
  assert.throws(()=>discover(p,'grant'));
  prep(p);assert.throws(()=>record(p,{task:'t1',success:true,vote:1,correct:'B'}));
  await advance(p);
  observeShadow(p);const job=active(p);
  assert.equal(job.code,'verify');assert.ok(job.test.after>job.test.before);
  assert.equal(applySkill(p,[{score:.6,item:{confidence:.1}},{score:.59,item:{confidence:.9}}]).hits[0].item.confidence,.9);
  sample(p,'negative',false,job);
  assert.ok(!active(p));assert.equal(progress(p).jobs.find(j=>j.id===job.id).state,'rolled');
});
test('开关、休眠和滚动预算均不消耗未验收权限',async t=>{
  const {p}=pair(t);prep(p);configureGrowth(p,{enabled:false});
  assert.ok((await advance(p)).deferred);assert.equal(progress(p).jobs.length,0);
  configureGrowth(p,{enabled:true,tokens:10});await advance(p);assert.ok(!active(p));
  configureGrowth(p,{tokens:24000});p.gate.ready=()=>false;await advance(p);assert.ok(!active(p));
  p.gate.ready=()=>true;
  for(let i=0;i<5;i++)p.log('execute','x');
  await advance(p);assert.ok(!active(p));
  assert.throws(()=>configureGrowth(p,{daily:6}));
});
test('单向只读、最小化分享，禁止转授，撤销后撤回已验证策略',async t=>{
  const {p,r}=pair(t);prep(p);prep(r);await advance(p);
  observeShadow(p);const job=active(p);
  const entry={target:'role',job:job.id,expires:now()+3600,level:'inspect'};
  const a=offer(p,entry);
  assert.ok(!JSON.stringify(offers(r)).includes('t1'));
  assert.throws(()=>borrow(r,a.id));assert.throws(()=>borrow(p,a.id));
  const b=offer(p,{...entry,level:'trial'});
  const before=p.db.prepare('SELECT total_changes() n').get().n;
  borrow(r,b.id);assert.ok(!active(r));await advance(r);observeShadow(r);
  assert.equal(p.db.prepare('SELECT total_changes() n').get().n,before);
  assert.equal(active(r).origin,b.id);
  assert.throws(()=>offer(r,{...entry,target:'project',job:active(r).id}));
  p.set('growth',{enabled:false,daily:5,tokens:24000,seconds:900});
  assert.equal(offers(r).length,0);
  withdraw(p,b.id);assert.ok(!active(r));
  assert.equal(progress(r).jobs.find(j=>j.origin===b.id).state,'stopped');
});

test('真实交付编号绑定独立评价，试用后准确率或资源成本恶化立即回滚',async t=>{
 const {p}=pair(t);prep(p);await advance(p);
 observeShadow(p);const job=active(p);assert.ok(!job.verified);
 const task='resource-pressure',rows=[{score:.6,item:{id:'B',confidence:.9}},{score:.59,item:{id:'A',confidence:.1}}];
 p.event('injection','delivery',null,{shown:[{id:'B',version:1}],experiment:trialSample(rows,3500,3000,job)},task,'send:'+task);
 record(p,{task,success:true,vote:1,correct:'B'});assert.ok(!active(p));assert.equal(progress(p).jobs[0].state,'rolled');
});
