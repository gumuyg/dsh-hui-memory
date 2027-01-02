import {test} from 'node:test';
import assert from 'node:assert/strict';
import {lab} from './helpers.mjs';
import {Library} from '../../lib/evo/db.mjs';
import {attention,choices} from '../../lib/evo/adaptive.mjs';
import {configure,configuration,saveAttention,settings,ConfigConflict} from '../../lib/evo/options.mjs';
import {serve} from '../../lib/evo/http.mjs';

test('两个连接写入同库，过期的保存与撤销均被拒绝，恢复相同值也不复用旧版本',t=>{
  const {lib,s}=lab(t),other=new Library(lib.home);
  try{
    const a=configuration(s,choices),b=other.space();
    const first=configure(other,b,{resources:{keep:120,coreBytes:4096}},true,false,a.rev.global);
    assert.equal(first.rev,configuration(s).rev.global);
    const stale=()=>configure(lib,s,{resources:{...a.cfg.resources,online:1}},true,false,a.rev.global);
    assert.throws(stale,e=>e instanceof ConfigConflict&&e.latest.cfg.resources.keep===120&&e.latest.cfg.resources.coreBytes===4096);
    assert.throws(()=>configure(lib,s,{},true,'undo',a.rev.global),ConfigConflict);
    assert.equal(lib.setting('configLog').length,1);
    assert.equal(settings(s).resources.online,0);
    const undo=configure(lib,s,{},true,'undo',first.rev);
    assert.deepEqual(undo.resources,a.cfg.resources);
    assert.notEqual(undo.rev,a.rev.global);
    assert.throws(stale,ConfigConflict);
    assert.equal(lib.setting('configLog').length,2);
  }finally{other.close()}
});

test('独立空间和开关互不阻塞，整库变化使继承配置失效，兼容旧调用',t=>{
  const {lib,s}=lab(t);
  lib.create('second','第二空间');
  const second=lib.space('second'),a=configuration(s,choices),b=configuration(second,choices);
  const edit=configure(lib,s,{memory:{deep:.3}},false,false,a.rev.config);
  assert.notEqual(edit.rev,a.rev.config);
  assert.throws(()=>configure(lib,s,{memory:{deep:.4}},false,false,a.rev.config),ConfigConflict);
  assert.equal(s.get('configLog').length,1);
  assert.equal(configuration(second).rev.config,b.rev.config);
  const x=saveAttention(s,{...a.attention,goals:false,expectedRev:a.rev.attention},attention,choices);
  assert.equal(x.goals,false);
  assert.equal(x.rev,configuration(s,choices).rev.attention);
  assert.equal(configuration(s).rev.config,edit.rev);
  assert.throws(()=>saveAttention(s,{...a.attention,cards:false,expectedRev:a.rev.attention},attention,choices),ConfigConflict);
  assert.throws(()=>saveAttention(second,{...a.attention,expectedRev:a.rev.attention},attention,choices),ConfigConflict);
  assert.equal(s.one("SELECT count(*) n FROM audit WHERE op='attention'").n,1);
  assert.deepEqual(choices(s),{...a.attention,goals:false});
  configure(lib,s,{resources:{keep:180}},true,false,b.rev.global);
  assert.throws(()=>configure(lib,second,{memory:{deep:.3}},false,false,b.rev.config),ConfigConflict);
  assert.deepEqual(configure(lib,s,{memory:{deep:.35}}),settings(s));
  assert.deepEqual(saveAttention(s,a.attention,attention,choices),a.attention);
});

test('本机接口过期写返回 409 和最新值，不覆盖用户更改',async t=>{
  const {lib,s}=lab(t),{origin,token,server}=await serve(lib);
  t.after(()=>server.close());
  const post=(op,args={})=>fetch(origin+'/hui-memory/evo',{method:'POST',
    headers:{'content-type':'application/json','x-hui-review':token},body:JSON.stringify({op,args})});
  const initial=await (await post('summary')).json();
  assert.deepEqual(initial.rev,configuration(s).rev);
  for(const [op,args] of [
    ['config',{global:true,patch:{resources:{keep:120}},expectedRev:initial.rev.global}],
    ['attention',{...initial.attention,cards:false,expectedRev:initial.rev.attention}]
  ]){
    const ok=await post(op,args);
    assert.equal(ok.status,200);
    const saved=await ok.json(),conflict=await post(op,args);
    assert.equal(conflict.status,409);
    const {error,latest}=await conflict.json();
    assert.match(error,/核对最新值/);
    assert.equal(latest.rev[args.global?'global':op],saved.rev);
    assert.equal(latest.cfg.resources.keep,120);
    if(op==='attention')assert.equal(latest.attention.cards,false);
  }
});
