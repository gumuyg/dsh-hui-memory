import {idleHost} from './helpers.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {lab,put,ctx} from './helpers.mjs';
import {Library,now,ref} from '../../lib/evo/db.mjs';
import {remember,permit,revoke,shared} from '../../lib/evo/memory.mjs';
import {inject,rank,visible,snapshot} from '../../lib/evo/recall.mjs';
import {backup,restore} from '../../lib/evo/migration.mjs';
import {feedback,propose,execute,undo,cycle,controls,autoReflect} from '../../lib/evo/evolution.mjs';
import {rebuild,coverage,vectorRank} from '../../lib/evo/vectors.mjs';
import {configure,settings} from '../../lib/evo/options.mjs';

test('独立数据库、同正文、显式只读、无反向传递、撤销及版本隔离',async t=>{
  const {lib,s:a}=lab(t);lib.create('B');lib.create('C');const b=lib.space('B'),c=lib.space('C');
  assert.notEqual(a.file,b.file);
  for(const s of [a,b]){const x=put(s,'早餐','麦片');assert.equal(put(s,'早餐','麦片').id,x.id)}
  const x=put(b,'飞鸟','孔雀'),y=put(c,'飞鸟','麻雀');
  const grant=(s,reader,item,scope)=>permit(s,{reader,ids:[item.id],expires:now()+100,scope});
  grant(c,'B',y);assert.equal(rank(a,'飞鸟').length,0);
  const id=grant(b,'default',x);
  assert.equal(shared(c).length,0);assert.deepEqual(shared(a).map(x=>x.body),['孔雀']);
  assert.equal(rank(a,'飞鸟')[0].item.permission.id,id);
  assert.equal((await inject(a,'飞鸟',ctx('t'))).text,'');
  revoke(b,id);assert.equal(rank(a,'飞鸟').length,0);
  const permitId=grant(b,'default',x,'inject');
  const out=await inject(a,'飞鸟',ctx('t2'));assert.match(out.text,/孔雀/);assert.deepEqual(out.shown,[]);
  assert.throws(()=>feedback(a,{task:out.task,object:x.id,signal:1}));
  assert.equal(a.item(x.id),null);assert.throws(()=>propose(a,{kind:'correct',target:x.id,text:'喜鹊',version:1}));
  b.run('UPDATE grants SET expires=0 WHERE id=?',permitId);assert.deepEqual(shared(a),[]);
  grant(b,'default',x);b.update(x.id,1,{body:'已更新'},'modify');assert.deepEqual(shared(a),[]);
  assert.throws(()=>grant(b,'B',x));assert.throws(()=>lib.create('../escape'));
});
test('JSON、版本、事实更正、时间筛选、人格变更需人工审核',t=>{
  const {s}=lab(t);
  assert.throws(()=>remember(s,{kind:'core',claim:'身份',body:'人'}));
  assert.throws(()=>remember(s,{kind:'fact',claim:'偏好',body:'蓝',truth:'fact'}));
  const h=remember(s,{kind:'fact',claim:'偏好',body:'蓝'}).item;
  assert.equal(h.status,'pending');assert.equal(rank(s,'偏好').length,0);
  const x=put(s,'颜色','橙色',{at:Date.parse('2024-10-15T02:00Z')/1000});
  assert.equal(rank(s,'2024-10-15')[0].item.id,x.id);assert.deepEqual(rank(s,'颜色 2024-10-14'),[]);
  const plan=(kind,text)=>propose(s,{kind,text,target:x.id,version:1});
  const p=plan('correct','黄色'),core=plan('core','原则');
  assert.throws(()=>execute(s,core.id,'rule'));assert.throws(()=>execute(s,p.id));
  assert.throws(()=>execute(s,p.id,'reviewer',()=>false));assert.equal(s.item(x.id).version,1);
  const done=execute(s,p.id,'reviewer');assert.equal(rank(s,'颜色')[0].item.body,'黄色');
  assert.equal(rank(s,'橙色').length,0);assert.equal(s.item(done.result.id).replaces,x.id);
  assert.throws(()=>execute(s,core.id,'reviewer'));assert.throws(()=>execute(s,p.id,'reviewer'));
  undo(s,p.id);assert.equal(rank(s,'颜色')[0].item.body,'橙色');
});
test('持久化 arrival、并发重复、独立冷却和字节预算、输出边界',async t=>{
  const {s,lib}=lab(t);
  put(s,'初见','在杭州相识',{kind:'experience'});put(s,'杭州','城'.repeat(4000));
  assert.equal(rank(s,'量子力学').length,0);
  const outs=await Promise.all([1,2].map(()=>inject(s,'杭州',ctx('1'))));
  assert.equal(outs.filter(x=>x.arrival).length,1);assert.ok(outs[1].duplicate);
  assert.match(outs[0].text,/这次见面/);assert.ok(outs[0].bytes<=1600);
  assert.equal((await inject(s,'杭州',ctx('2'))).text,'');
  s.run('UPDATE deliveries SET at=0');
  const l=new Library(lib.home);
  try{
    for(let i=0;i<34;i++)assert.equal((await inject(l.space(),'杭州',ctx('long'+i))).arrival,false);
    assert.equal((await inject(l.space(),'杭州',ctx('3','S2'))).arrival,true);
    assert.equal((await inject(l.space(),'杭州',{...ctx('4'),workspace:'XX',remaining:4})).text,'');
  }finally{l.close()}
  const data=[snapshot('内部标题'),{type:'tool-call-delta',text:'{"debug"'},{type:'text-delta',internal:true,text:'x',role:'assistant'},
    {type:'text-delta',role:'assistant',text:'引用【这次见面】',debug:'private'}];
  assert.equal(data.map(visible).join(''),'引用【这次见面】');
});
test('独立反馈、暂停、游标、过期、验证回滚、预授权停止',async t=>{
  const {s,lib}=lab(t);
  configure(lib,s,{reflection:{...settings(s).reflection,interval:0}});
  const x=put(s,'石桥','东湖');
  assert.equal(s.event('atlas','anomaly',x,{},'','event1'),1);
  assert.equal(s.event('atlas','anomaly',x,{},'','event1'),0);
  const out=await inject(s,'石桥',ctx('1'));
  const receipt={task:out.task,object:x.id,signal:-1,query:'石桥'};
  assert.throws(()=>feedback(s,{...receipt,source:'self'}));
  assert.equal(feedback(s,receipt).saved,1);assert.equal(feedback(s,receipt).saved,0);
  controls(s,{paused:true});assert.ok(cycle(s).stopped);controls(s,{paused:false});
  const a=cycle(s);assert.equal(a.pending.length,1);assert.equal(cycle(s).processed,0);
  const id=a.pending[0];assert.throws(()=>execute(s,id,'rule'));
  assert.throws(()=>execute(s,id,'reviewer',()=>false));assert.equal(s.get('weights'),null);
  await new Promise(resolve=>setTimeout(resolve,1050));
  const done=execute(s,id,'reviewer');assert.ok(done.result.score<done.baseline.score);
  undo(s,id);assert.equal(s.get('weights')[x.id],0);
  const p=propose(s,{kind:'protect',target:x.id,version:1});
  s.run("UPDATE plans SET data=json_set(data,'$.expires',0) WHERE id=?",p.id);
  assert.throws(()=>execute(s,p.id,'reviewer'));
  controls(s,{ids:[x.id],expires:now()+100});
  const second=await inject(s,'石桥',ctx('2','S2'));
  feedback(s,{...receipt,task:second.task});
  idleHost(s);assert.ok((await autoReflect(s)).stopped);assert.equal(s.get('auto'),null);
});
test('备份与恢复后暂停、撤销授权、旧方案失效',t=>{
  const {s,root,lib}=lab(t);lib.create('B');const x=put(s,'地名','成都');
  const p=propose(s,{kind:'protect',target:x.id,version:1});
  permit(s,{reader:'B',ids:[x.id],expires:now()+100});
  backup(lib,join(root,'bak'));restore(join(root,'bak'),join(root,'copy'));
  assert.throws(()=>restore(join(root,'bak'),join(root,'copy')));
  const copy=new Library(join(root,'copy'));
  try{
    const y=copy.space();assert.equal(y.item(x.id).body,x.body);assert.ok(y.get('paused'));assert.deepEqual(shared(copy.space('B')),[]);
    controls(y,{paused:false});assert.throws(()=>execute(y,p.id,'reviewer'));
  }finally{copy.close()}
});
test('向量代际隔离、失败/取消不切换，正文失效',async t=>{
  const {s,lib}=lab(t);const x=put(s,'上海','外滩');lib.create('B');
  const v=new Float32Array(1024);v[0]=1;
  const client=async()=>({vectors:[v]});
  await rebuild(s,{client});assert.equal(coverage(s).count,1);
  assert.equal(vectorRank(s,v,.5,10)[0].id,x.id);
  assert.deepEqual(vectorRank(lib.space('B'),v,.5,10),[]);
  await assert.rejects(rebuild(s,{client:async()=>({vectors:[v.slice(0,768)]})}));
  await assert.rejects(rebuild(s,{client,signal:AbortSignal.abort()}));
  assert.equal(coverage(s).count,1);
  s.update(x.id,x.version,{body:'人民广场'},'modify');assert.equal(coverage(s).missing,1);
  assert.deepEqual(vectorRank(s,v,.5,10),[]);
});

