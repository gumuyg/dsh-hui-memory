import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Fleet,initialize} from '../../lib/evo/fleet.mjs';
import {maintenance} from '../../lib/evo/maintenance.mjs';
import {rotate} from '../../lib/evo/group.mjs';
import {serve} from '../../lib/evo/http.mjs';

function setup(){
 const root=mkdtempSync(join(tmpdir(),'physical-'));
 const dir=id=>{const p=join(root,'work',id);mkdirSync(p,{recursive:true});return p};
 initialize(root,['first','second'].map(id=>({id,name:id,workspace:dir(id)})));
 let f=new Fleet(root);
 const act=(action,id='first',a={},stop)=>maintenance(f,{action,id,confirm:id,...a},stop);
 return {root,dir,get f(){return f},act,restart(){f.close();f=new Fleet(root)}};
}
test('物理库并发阻断，掉电前清单完整，重启保持会话映射',()=>{
 const h=setup(),session={id:'session',header:{cwd:h.dir('first')}};
 try{
  h.f.bind(session);
  const peer=new Fleet(h.root);
  try{assert.throws(()=>h.act('rename','first',{name:'图纸'}),/占用/)}finally{peer.close()}
  assert.throws(()=>h.act('create','first',{name:'作业',workspace:h.dir('third')},()=>{throw Error('中断')}),/中断/);
  h.restart();assert.equal(h.f.list().entries.length,2);
  const {id}=h.act('create','first',{name:'作业',workspace:h.dir('third')});
  assert.throws(()=>h.act('create','first',{name:'新库',workspace:h.dir('third')}),/映射/);
  h.act('rename',id,{name:'教学'});h.restart();
  assert.equal(h.f.select(id).entry.name,'教学');
  assert.equal(h.f.bind(session).id,'first');
  assert.throws(()=>h.f.bind({...session,header:{cwd:h.dir('third')}}));
  assert.equal(h.f.select(id).space().list('1').length,0);
  assert.throws(()=>h.act('archive',id,{confirm:'first'}));
 }finally{h.f.close()}
});
test('三库归档、整组切换、恢复及副本导入不复活旧授权',()=>{
 const h=setup();
 try{
  const {id}=h.act('create','first',{name:'古籍',workspace:h.dir('third')});
  const s=h.f.select(id).space();
  s.add({claim:'版本',body:'本次校对的是第五版。'});
  s.set('shares',[{target:'first',revoked:false}]);h.f.select('first').space().set('shares',[{target:id,revoked:false}]);
  const {copy}=h.act('backup',id);
  h.act('archive',id);assert.throws(()=>h.f.select(id));
  h.f.close();rotate(h.root,'switch');h.restart();
  h.act('restore',id);
  assert.equal(h.f.select(id).space().get('shares')[0].revoked,true);
  assert.equal(h.f.select('first').space().get('shares')[0].revoked,true);
  const x=h.act('import',id,{copy,name:'校对副本',workspace:h.dir('fourth')});
  assert.notEqual(x.id,id);
  const other=h.f.select(x.id).space();
  assert.equal(other.list('1').length,1);assert.ok(other.get('paused'));
  assert.ok(other.get('shares')[0].revoked);
  assert.throws(()=>h.act('import',id,{copy:'../outside',name:'坏',workspace:h.dir('bad')}));
 }finally{h.f.close()}
});
test('工作台仅凭本机审核授权才可维护，旧清单失效',async()=>{
 const h=setup(),{origin,token,server}=await serve(h.f);
 try{
  const epoch=h.f.epoch;
  const request=key=>fetch(origin+'/hui-memory/evo',{method:'POST',headers:{'content-type':'application/json','x-hui-review':key},body:JSON.stringify({op:'maintain',epoch,library:'first',args:{id:'first',confirm:'first',action:'rename',name:'校对'}})});
  assert.equal((await request('')).status,403);assert.ok((await request(token)).ok);
  assert.equal((await request(token)).status,400);
 }finally{server.close();h.f.close()}
});

