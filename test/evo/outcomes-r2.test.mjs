import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {gzipSync} from 'node:zlib';
import {pair} from './pair.mjs';
import {inject} from '../../lib/evo/recall.mjs';
import {active,record,advance,progress} from '../../lib/evo/growth.mjs';
import {now,hash} from '../../lib/evo/db.mjs';

function verdict(rows){
 const file=fileURLToPath(new URL('./verify-outcomes.mjs',import.meta.url));
 return JSON.parse(execFileSync(process.execPath,['--permission','--allow-fs-read='+file,'--max-old-space-size=48',file],
  {windowsHide:true,env:{ELECTRON_RUN_AS_NODE:'1',SystemRoot:process.env.SystemRoot||''},timeout:4500,maxBuffer:8192,input:JSON.stringify(rows)}));
}
// 候选是单个参数而非程序。执行器依次做订单汇总、字段选取以及之前未训练的压缩归档。
async function run(s,start,n,kind,challenge=false){
 const tasks=[],work=[];
 for(let i=start;i<start+n;i++){
  const mode=challenge?i%3:i%2,tag='unit_'+hash('batch'+i).slice(0,16),base={at:now()-1,claim:tag};
  const price=100+i,src=[JSON.stringify([{qty:2,price},{qty:1,price:10}]),'sku='+price+'&lot='+(price+1),'SKU-'+price][mode];
  const item=(k,value,confidence)=>s.add({...base,kind:k,confidence,body:tag+' 字段 '+value});
  item('fact',price+1,.95);item(kind,price,.83);
  const out=await inject(s,tag,{workspace:'lab',session:tag});
  assert.equal(out.shown.length,2);
  const results=out.shown.map(v=>{
   const x=s.item(v.id).body.split(' ').at(-1);
   return [String(2*Number(x)+10),x,gzipSync('SKU-'+x).toString('base64')][mode];
  });
  work.push({mode,source:src,results});tasks.push(out);
 }
 const scores=verdict(work);
 for(const [i,flags] of scores.entries()){
   assert.equal(flags.filter(Boolean).length,1);
   const out=tasks[i],correct=out.shown[flags.indexOf(true)].id;
   record(s,{task:out.task,success:flags[0],vote:flags[0]?1:-1,correct});
 }
 return scores.filter(row=>row[0]).length;
}
test('独立进程按外部任务成品验收，失败回滚后只用新批次重学，旧留出不回流',async t=>{
 const {p:s,r}=pair(t);s.gate={ready:()=>true};
 const baseline=await run(s,0,15,'lesson');assert.equal(baseline,0);
 await advance(s);
 assert.equal(active(s),null);assert.equal(await run(s,100,5,'lesson'),0);
 const first=active(s);assert.ok(first);assert.equal(first.test.after,6);
 const fresh=await run(s,15,6,'lesson',true);
 assert.equal(fresh,6);assert.ok(active(s).verified);
 assert.equal(await run(s,21,1,'knowledge',true),0);
 assert.equal(active(s),null);
 assert.equal(progress(s).jobs[0].state,'rolled');
 await advance(s);assert.equal(active(s),null);
 assert.equal(progress(s).waiting,0);
 const next=await run(s,22,15,'knowledge');assert.equal(next,0);
 await advance(s);
 assert.equal(active(s),null);assert.equal(await run(s,105,5,'knowledge'),0);
 const second=active(s);assert.ok(second);assert.notEqual(second.code,first.code);
 const firstSet=new Set([...first.training,...first.tasks]);
 assert.ok([...second.training,...second.tasks].every(id=>!firstSet.has(id)));
 assert.equal(second.training.length,9);assert.equal(second.tasks.length,6);
 const result=await run(s,37,6,'knowledge',true);
 assert.equal(result,6);assert.ok(active(s).verified);assert.equal(active(r),null);
 t.diagnostic(JSON.stringify({baseline,rule:first.code,hold:first.test,fresh,failed:1,rolled:true,next,adjusted:second.code,retest:second.test,result,verified:true}));
});

test('沙箱运行期间撤回留出证据，试验即使预测正确也不得上线',async t=>{
 const {p:s}=pair(t);s.gate={ready:()=>true};
 await run(s,70,15,'lesson');
 const task=s.get('reports').at(-1).task;
 const x=JSON.parse(s.one('SELECT payload FROM events WHERE id=?','send:'+task).payload).result.shown[0];
 const pending=advance(s);
 await new Promise(ok=>setImmediate(ok));
 s.update(x.id,x.version,{status:'archived'},'withdraw');
 await pending;
 assert.equal(active(s),null);
 assert.equal(progress(s).jobs[0].state,'blocked');
});
