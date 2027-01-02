import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as sleep} from 'node:timers/promises';
import {lab} from './helpers.mjs';
import {hash} from '../../lib/evo/db.mjs';
import {recall} from '../../lib/evo/recall.mjs';
import {settings,configure,defaults} from '../../lib/evo/options.mjs';
import {embed,warmup,model,profile} from '../../lib/evo/vectors.mjs';

test('旧库记录的 4500 毫秒不影响五秒冷首查，保留语义命中',async t=>{
  const {s,lib}=lab(t);
  lib.save('config',{resources:{...defaults.resources,queryTimeout:4500,online:1}});
  s.set('generation',{id:'gen-five',profile});
  const x=s.add({claim:'海风记录',body:'青岚潮位站已经启用。'});
  const vec=new Float32Array(1024).fill(1/32);
  s.run('INSERT INTO vectors VALUES(?,?,?,?)','gen-five',x.id,hash(x.body)+':'+x.claim,Buffer.from(vec.buffer));
  t.mock.method(global,'fetch',async(url,opts)=>{
    if(String(url).endsWith('/api/ps'))return Response.json({models:[{digest:model.digest}]});
    if(String(url).endsWith('/api/tags'))return Response.json({models:[{name:model.model,digest:model.digest}]});
    await sleep(5000,null,{signal:opts.signal});
    return Response.json({embeddings:[Array.from(vec)]});
  });
  const out=await recall(s,'完全不同词面的语义查询');
  t.diagnostic(JSON.stringify({elapsedMs:Math.round(out.stats.ms),degraded:out.stats.degraded}));
  assert.equal(out.stats.degraded,false);
  assert.equal(out.hits[0].item.id,x.id);
  assert.ok(out.hits[0].cos>0.9);
  assert.equal(configure(lib,s,{resources:{keep:600}},true).resources.queryTimeout,6000);
  assert.equal(configure(lib,s,{},true,'undo').resources.queryTimeout,6000);
});

test('驻留状态未知且响应超六秒时召回照常降级但不掐断 Ollama 加载，后续温查询命中语义',async t=>{
  const {s}=lab(t);
  s.set('config',{resources:{...settings(s).resources,online:1}});
  s.set('generation',{id:'gen-cold',profile});
  const x=s.add({claim:'海风记录',body:'青岚潮位站已经启用。'});
  const vec=new Float32Array(1024).fill(1/Math.sqrt(1024));
  s.run('INSERT INTO vectors VALUES(?,?,?,?)','gen-cold',x.id,hash(x.body)+':'+x.claim,Buffer.from(vec.buffer));

  let embedCalls=0,coldAborted=false,coldDone=false;
  const {promise:coldFinished,resolve:markColdDone}=Promise.withResolvers();
  t.mock.method(global,'fetch',async(url,opts)=>{
    if(String(url).endsWith('/api/ps'))return Response.json({},{status:503});
    if(String(url).endsWith('/api/tags')){
      return Response.json({models:[{name:model.model,digest:model.digest}]});
    }
    embedCalls++;
    if(embedCalls===1){
      opts.signal.addEventListener('abort',()=>{coldAborted=true},{once:true});
      await sleep(6800,null,{signal:opts.signal});
      coldDone=true;
      markColdDone();
      return Response.json({embeddings:[Array.from(vec)]});
    }
    return Response.json({embeddings:[Array.from(vec)]});
  });

  const first=await recall(s,'青岚潮位站');
  assert.equal(first.stats.degraded,true);
  assert.equal(first.stats.timing.residency,'unknown');
  assert.equal(first.stats.timing.deadlineMs,6000);
  assert.ok(first.stats.ms>=5900&&first.stats.ms<6800);
  await coldFinished;
  assert.equal(coldAborted,false);
  assert.equal(coldDone,true);

  const second=await recall(s,'完全不同词面的语义查询');
  assert.equal(second.stats.degraded,false);
  assert.equal(second.hits[0].item.id,x.id);
  assert.ok(second.hits[0].cos>0.9);
  assert.equal(embedCalls,2);
});

test('调用方显式取消信号仍可立即中止冷加载连接',async t=>{
  let fetchAborted=false;
  t.mock.method(global,'fetch',async(url,opts)=>{
    if(String(url).endsWith('/api/tags')){
      return Response.json({models:[{name:model.model,digest:model.digest}]});
    }
    opts.signal.addEventListener('abort',()=>{fetchAborted=true},{once:true});
    await sleep(10000,null,{signal:opts.signal});
    return Response.json({embeddings:[Array(1024).fill(0.03125)]});
  });
  const ac=new AbortController();
  const p=embed(['显式取消'],{batch:8,timeout:6000,loadTimeout:30000,keep:300},ac.signal);
  setTimeout(()=>ac.abort(),60);
  await assert.rejects(p,{name:'AbortError'});
  assert.equal(fetchAborted,true);
});

test('keep 默认 300 秒且上限放宽至 3600 秒，queryTimeout 锁定 6000，warmup 遵守 online 门禁',async t=>{
  const {lib,s}=lab(t);
  assert.equal(defaults.resources.keep,300);
  assert.equal(settings(s).resources.queryTimeout,6000);
  const updated=configure(lib,s,{resources:{...settings(s).resources,keep:1800}},true);
  assert.equal(updated.resources.keep,1800);
  assert.throws(()=>configure(lib,s,{resources:{...settings(s).resources,keep:3601}},true));
  assert.throws(()=>configure(lib,s,{resources:{...settings(s).resources,queryTimeout:7500}},true));
  const res=await warmup(s);
  assert.equal(res.skipped,true);
});
