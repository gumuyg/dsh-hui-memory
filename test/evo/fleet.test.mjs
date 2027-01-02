import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Fleet} from '../../lib/evo/fleet.mjs';
import {serve} from '../../lib/evo/http.mjs';
import {remember,permit,revoke,shared} from '../../lib/evo/memory.mjs';
import {rank,inject} from '../../lib/evo/recall.mjs';
import {now} from '../../lib/evo/db.mjs';

import {pair} from './pair.mjs';
test('固定绑定持久化，重连、反向和伪造的库号安全失败',t=>{
  const {root,fleet,entries,p,r}=pair(t);
  const a={id:'a',header:{cwd:entries[0].workspace}};
  assert.equal(fleet.bind(a).s,p);assert.equal(fleet.bind(a).s,p);
  assert.throws(()=>fleet.bind(a,'role'));assert.throws(()=>fleet.select('../role'));
  assert.equal(fleet.bind({...a,id:'b',header:{cwd:entries[1].workspace}}).s,r);
  fleet.close();
  const next=new Fleet(root);
  try{assert.throws(()=>next.bind({id:'a',header:{cwd:entries[1].workspace}}));assert.equal(next.bind(a).id,'project')}
  finally{next.close()}
});
test('异步请求按库隔离，目录代号过期、缺失、指定会话错误均拒绝',async t=>{
  const {fleet,p,r,entries}=pair(t);
  for(const [s,k] of [[p,'白鹭'],[r,'玄鸟']])remember(s,{body:k+'资料',kind:'fact',claim:k});
  fleet.bind({id:'a',header:{cwd:entries[0].workspace}});
  const {origin,server,token}=await serve(fleet);t.after(()=>server.close());
  async function req(op,library,epoch=fleet.epoch,sessionId){
    const res=await fetch(origin+'/hui-memory/evo',{method:'POST',headers:{'Content-Type':'application/json','x-hui-review':token},body:JSON.stringify({library,epoch,op,sessionId,args:{}})});
    return res.json();
  }
  assert.equal((await req('libraries')).entries.length,2);
  for(const bad of [await req('list'),await req('list','role','stale'),await req('list','role',fleet.epoch,'a')])assert.ok(bad.error);
  await Promise.all(Array.from({length:40},async(_,i)=>{
    const data=await req('list',i%2?'project':'role');
    assert.equal(data.rows[0].claim,i%2?'白鹭':'玄鸟');
  }));
});

test('Role 库建第二空间后的授权、注入与撤销隔离，不外泄至默认空间或 Project 库',async t=>{
  const {p,r,fleet}=pair(t);
  const roleLib=fleet.select('role');
  roleLib.create('second');
  const second=roleLib.space('second');
  const item=remember(second,{body:'第二空间合成记录',kind:'fact',claim:'Role二区'},true).item;
  assert.equal(rank(r,'Role二区').length,0);
  assert.equal(rank(p,'Role二区').length,0);
  const readId=permit(second,{reader:'default',ids:[item.id],expires:now()+120,scope:'read'});
  assert.deepEqual(shared(r).map(x=>x.body),['第二空间合成记录']);
  assert.equal(shared(p).length,0);
  revoke(second,readId);
  assert.equal(shared(r).length,0);
  const permId=permit(second,{reader:'default',ids:[item.id],expires:now()+120,scope:'inject'});
  assert.deepEqual(shared(r,true).map(x=>x.body),['第二空间合成记录']);
  assert.equal(shared(p,true).length,0);
  const out=await inject(r,'Role二区',{workspace:'synthetic',session:'role-s2',task:'t1'});
  assert.match(out.text,/第二空间合成记录/);
  revoke(second,permId);
  assert.equal(shared(r,true).length,0);
  assert.equal(rank(r,'Role二区').length,0);
});
