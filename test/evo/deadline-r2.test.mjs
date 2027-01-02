import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as sleep} from 'node:timers/promises';
import {lab} from './helpers.mjs';
import {recall} from '../../lib/evo/recall.mjs';
import {settings} from '../../lib/evo/options.mjs';
import {embed} from '../../lib/evo/vectors.mjs';
test('合成堵塞下语义召回按六秒期限退回词面，队列不再发起过期请求',async t=>{
 const {s}=lab(t);
 s.set('config',{resources:{...settings(s).resources,online:1}});
 s.set('generation',{id:'fixture'});
 const x=s.add({claim:'合成潮位站',body:'合成潮位站已经启用。'});
 let requests=0;
 t.mock.method(global,'fetch',async(_,cfg)=>{requests++;await sleep(12000,null,{signal:cfg.signal})});
 const controller=new AbortController();
 const blocker=embed(['本地占用'],{batch:8,timeout:13000},controller.signal).catch(e=>e.name);
 try{
  const out=await recall(s,'合成潮位站');
  assert.equal(settings(s).resources.queryTimeout,6000);
  assert.equal(out.hits[0].item.id,x.id);assert.ok(out.stats.degraded);
  assert.ok(out.stats.ms>=5900&&out.stats.ms<7000);
  t.diagnostic(JSON.stringify({deadlineMs:6000,elapsedMs:Math.round(out.stats.ms),lexical:true,network:false}));
 }finally{controller.abort();assert.equal(await blocker,'AbortError')}
 await new Promise(done=>setImmediate(done));assert.equal(requests,1);
});
