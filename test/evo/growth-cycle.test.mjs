import test from 'node:test';
import assert from 'node:assert/strict';
import {lab,put} from './helpers.mjs';
import {inject} from '../../lib/evo/recall.mjs';
import {reflect} from '../../lib/evo/evolution.mjs';
import {advance,progress,active,record,trialSample} from '../../lib/evo/growth.mjs';
import {distinct} from '../../lib/evo/synthesis.mjs';
import {now,hash} from '../../lib/evo/db.mjs';

const events=s=>s.rows('SELECT payload FROM events ORDER BY seq').map(x=>JSON.parse(x.payload));
for(const [name,seed,skip] of [['有依据但预算为零',true,true],['空库正常检索',false,false],['有依据且预算充足',true,false]]){
  test(name,async t=>{
    const {s}=lab(t);
    s.gate={ready:()=>true};
    const q='青岚项目代号';
    if(seed)put(s,q,'青岚项目代号为白鹭。');
    const ctx={workspace:'lab',session:'S',once:true};
    const out=await inject(s,q,{...ctx,task:'a',...(skip?{plan:{tokens:0,free:0,resident:0}}:{})});
    const e=events(s).find(x=>x.module==='recall'&&x.task===out.task);
    const r=reflect(s);
    await advance(s);
    const j=progress(s).jobs[0];
    t.diagnostic(JSON.stringify({event:e.type,skipped:e.result.skipped,shown:out.shown.length,problems:r.problems,code:j?.code,state:j?.state}));
    assert.equal(e.result.skipped==='budget',skip);
    assert.equal(out.shown.length,Number(seed&&!skip));
    assert.equal(r.problems.miss||0,Number(!seed));
    if(!seed){
      assert.equal(j.code,'source');
      assert.equal(j.state,'waiting');
    }else assert.equal(j,undefined);
    if(skip)assert.equal((await inject(s,q,{...ctx,task:'b'})).shown.length,1);
  });
}

test('降级仅作诊断，不能单独驱动排序试验',async t=>{
  const {s}=lab(t);s.gate={ready:()=>true};
  s.event('recall','degraded',null,{degraded:true});
  await advance(s);assert.equal(progress(s).jobs.length,0);
});
test('同一问题换陪选项或同一依据换问法，均不增加独立样本',()=>{
  const a={task:'1',sample:'a',family:'甲',target:'一',seq:1};
  const b={...a,task:'2',sample:'b',target:'二',seq:2};
  const c={...a,task:'3',sample:'c',family:'乙',seq:3};
  assert.equal(distinct([b,c,a]).length,1);
  assert.equal(distinct([a,{...c,target:'三'}]).length,2);
});

async function send(s,i,expect,fail=false){
  const tag='unit_'+hash('batch'+i).slice(0,16),base={at:now()-1,claim:tag};
  const item=(kind,value,confidence)=>s.add({...base,kind,confidence,body:tag+' 字段 '+value});
  item('fact',101+i,.95);
  const expected=item('lesson',100+i,.83);
  const out=await inject(s,tag,{workspace:'lab',session:tag});
  assert.equal(out.shown.length,2);
  const success=out.shown[0].id===expected.id;
  assert.equal(success,expect);
  record(s,{task:out.task,success:success&&!fail,vote:success&&!fail?1:-1,correct:expected.id});
  return expected;
}
async function train(t){
  const {s}=lab(t);s.gate={ready:()=>true};
  for(let i=0;i<15;i++)await send(s,i,false);
  await advance(s);
  assert.equal(active(s),null);
  assert.equal(progress(s).jobs[0].state,'shadow');
  for(let i=15;i<20;i++)await send(s,i,false);
  assert.equal(active(s).state,'limited');
  return s;
}
test('影子期不改交付，独立样本达标后保留，实际退化再回滚',async t=>{
  const s=await train(t);
  for(let i=20;i<40;i++)await send(s,i,true);
  const id=s.get('live');
  const writes=()=>s.one('SELECT total_changes() n').n;
  const n=writes();
  progress(s);progress(s);active(s);
  assert.equal(writes(),n);
  await advance(s);
  assert.equal(active(s)?.state,'graduated');
  assert.equal(s.get('relearn-after'),null);
  assert.equal(events(s).filter(e=>e.module==='reflection'&&e.type==='wrong').length,0);
  await send(s,40,true,true);
  assert.equal(active(s),null);
  assert.equal(s.get('skill:'+id).state,'rolled');
  assert.ok(s.get('relearn-after')>0);
});
test('试用到期样本不足即停止，读操作无写入且维护只结算一次',async t=>{
  const s=await train(t),j=active(s);
  s.set('skill:'+j.id,{...j,until:now()});
  assert.equal(active(s),null);
  assert.equal(progress(s).jobs[0].state,'expired');
  assert.equal(s.get('skill:'+j.id).state,'limited');
  await advance(s);await advance(s);
  assert.equal(s.get('skill:'+j.id).state,'expired');
  assert.equal(s.one("SELECT count(*) n FROM audit WHERE op='expired'").n,1);
  assert.ok(!s.get('blocked:'+j.code));
  assert.ok(!s.get('relearn-after'));
});

test('试验依据归档后立即停止，不能保留旧策略，读取不写入',async t=>{
  const s=await train(t),j=active(s);
  const payload=s.one('SELECT payload FROM events WHERE id=?','send:'+j.proof[0]).payload;
  const old=JSON.parse(payload).result.shown[0];
  s.update(old.id,old.version,{status:'archived'},'withdraw');
  assert.equal(active(s),null);
  assert.equal(progress(s).jobs[0].state,'stopped');
  assert.equal(s.get('skill:'+j.id).state,'limited');
  await advance(s);
  assert.equal(s.get('skill:'+j.id).state,'stopped');
  assert.ok(!s.get('blocked:'+j.code));
});

test('影子对照丢失正确项立即淘汰，原始交付顺序保留',async t=>{
  const {s}=lab(t);s.gate={ready:()=>true};
  for(let i=0;i<15;i++)await send(s,i,false);
  await advance(s);
  const tag='unit_negative_shadow';
  const first=s.add({claim:tag,at:now()-1,kind:'fact',confidence:.95,body:tag+' 字段 1'});
  s.add({claim:tag,at:now()-1,kind:'lesson',confidence:.83,body:tag+' 字段 2'});
  const out=await inject(s,tag,{workspace:'lab',session:tag});
  assert.equal(out.shown[0].id,first.id);
  record(s,{task:out.task,success:true,vote:1,correct:first.id});
  const j=progress(s).jobs[0];
  assert.equal(j.shadow.loss,1);
  assert.equal(j.state,'failed');
  assert.equal(s.get('live'),null);
  assert.equal(s.get('relearn-after'),null);
});
