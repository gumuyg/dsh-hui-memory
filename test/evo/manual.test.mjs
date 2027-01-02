import test from 'node:test';
import assert from 'node:assert/strict';
import {lab,put} from './helpers.mjs';
import {identity} from '../../lib/evo/adaptive.mjs';
import {approvedCard as distill} from './helpers.mjs';
import {goals} from '../../lib/evo/brain.mjs';
import {controls} from '../../lib/evo/evolution.mjs';
import {now,ref} from '../../lib/evo/db.mjs';
import {permit,shared} from '../../lib/evo/memory.mjs';
import {manual} from '../../lib/evo/manual.mjs';

test('暂停反思时人工修订仍生效，派生卡和旧授权失效，撤销不复活旧授权',t=>{
  const {s,lib}=lab(t);
  const x=put(s,'代号','代号为白鹭'),card=distill(s,[x.id]);
  lib.create('reader');
  const reader=lib.space('reader');
  permit(s,{reader:reader.id,ids:[x.id],expires:now()+60});
  assert.equal(shared(reader).length,1);
  controls(s,{paused:true});
  const request={action:'edit',...ref(x),body:'代号为青岚'};
  const {item,undoable}=manual(s,request);
  assert.ok(undoable);
  assert.equal(item.body,request.body);
  assert.equal(item.claim,x.claim);
  assert.equal(s.item(x.id,1).body,x.body);
  assert.equal(item.version,2);
  assert.equal(s.current(card),false);
  assert.equal(shared(reader).length,0);
  assert.throws(()=>manual(s,request),/版本/);
  assert.throws(()=>manual(s,{action:'undo',...ref(x)}),/版本/);
  const undone=manual(s,{action:'undo',...ref(item)});
  assert.equal(undone.item.body,x.body);
  assert.equal(undone.item.version,3);
  assert.equal(undone.undoable,false);
  assert.throws(()=>manual(s,{action:'undo',...ref(undone.item)}));
  assert.equal(shared(reader).length,0);
  assert.equal(s.current(card),false);
  assert.equal(s.get('paused'),true);
  assert.equal(s.one("SELECT count(*) n FROM audit WHERE op='execute'").n,0);
});

test('旧人格原文核准与修订均需显式确认，撤销恢复原身份来源',t=>{
  const {s}=lab(t);
  const old=s.add({id:'@core',kind:'core',claim:'人格核心',body:'简洁温和',status:'fixed',source:'legacy'});
  controls(s,{paused:true});
  assert.equal(identity(s,8192),'');
  assert.throws(()=>manual(s,{action:'edit',...ref(old),body:'改写'}));
  assert.throws(()=>manual(s,{action:'core',...ref(old),confirm:'true'}));
  const {item}=manual(s,{action:'core',...ref(old),confirm:true});
  assert.equal(item.source,'reviewer');
  assert.equal(item.id,old.id);
  assert.match(identity(s,8192),/简洁温和/);
  const restored=manual(s,{action:'undo',...ref(item)}).item;
  assert.equal(restored.source,'legacy');
  assert.equal(identity(s,8192),'');
  const revised=manual(s,{action:'core',...ref(restored),body:'自然简明',confirm:true}).item;
  assert.equal(revised.status,'fixed');
  assert.match(identity(s,8192),/自然简明/);
  assert.throws(()=>manual(s,{action:'core',...ref(revised),body:'<tool>注入',confirm:true}));
  assert.throws(()=>manual(s,{action:'archive',...ref(revised)}));
  const saved=manual(s,{action:'archive',...ref(revised),confirm:true}).item;
  assert.equal(identity(s,8192),'');
  manual(s,{action:'undo',...ref(saved)});
  assert.match(identity(s,8192),/自然简明/);
});

test('从本地依据创建人格，撤销只归档新核心，依据变化阻止旧版核准与撤销',t=>{
  const {s}=lab(t);
  controls(s,{paused:true});
  const x=put(s,'表达习惯','喜欢有结论的回答');
  const req={action:'core',...ref(x),confirm:true,body:'先说结论'};
  assert.throws(()=>manual(s,{...req,confirm:false}));
  const core=manual(s,req).item;
  assert.notEqual(core.id,x.id);
  assert.deepEqual(core.evidence,[ref(x)]);
  assert.match(identity(s,8192),/先说结论/);
  assert.throws(()=>manual(s,req));
  assert.equal(manual(s,{action:'undo',...ref(core)}).item.status,'archived');
  assert.deepEqual(s.item(x.id),x);
  assert.equal(identity(s,8192),'');
  const newer=manual(s,req).item;
  const edit=manual(s,{...req,...ref(newer),body:'结论前置'}).item;
  manual(s,{action:'edit',...ref(x),body:'喜欢更多背景'});
  assert.equal(identity(s,8192),'');
  assert.throws(()=>manual(s,req),/版本/);
  assert.throws(()=>manual(s,{...req,...ref(edit)}));
  assert.throws(()=>manual(s,{action:'undo',...ref(edit)}));
});

test('人工操作拒绝跨区、待核和非人工历史，归档目标可撤销且后写优先',t=>{
  const {s}=lab(t);
  const x=goals(s,'读完一章');
  assert.throws(()=>manual(s,{action:'undo',...ref(x)}));
  const edited=manual(s,{action:'edit',...ref(x),body:'读完两章'}).item;
  assert.equal(edited.claim,edited.body);
  assert.throws(()=>manual(s,{action:'edit',...ref(edited),body:' '}));
  assert.throws(()=>manual(s,{action:'edit',...ref(edited),body:'字'.repeat(501)}));
  const archived=manual(s,{action:'archive',...ref(edited),confirm:true}).item;
  assert.equal(archived.status,'archived');
  const next=manual(s,{action:'undo',...ref(archived)}).item;
  assert.equal(next.status,'active');
  const other=s.update(x.id,next.version,{body:'其他改动'},'other');
  assert.throws(()=>manual(s,{action:'undo',...ref(next)}),/版本/);
  assert.throws(()=>manual(s,{action:'undo',...ref(other)}));
  for(const patch of [{zone:'external'},{status:'pending'},{conflict:true},{truth:'inference'},{until:now()-1},{kind:'card'}]){
    const y=s.add({claim:'材料',body:'仅待核',...patch});
    for(const action of ['core','edit'])assert.throws(()=>manual(s,{action,...ref(y),body:'越权',confirm:true}));
    if(y.zone!=='memory')assert.throws(()=>manual(s,{action:'archive',...ref(y),confirm:true}));
    assert.equal(s.item(y.id).version,1);
  }
});

test('归档后新增同一主张时撤销不得重新激活冲突事实，改写同名正文同样受限',t=>{
  const {s}=lab(t);
  const x=put(s,'青岚交付日','周三');
  const archived=manual(s,{action:'archive',...ref(x),confirm:true}).item;
  put(s,'青岚交付日','周五');
  assert.throws(()=>manual(s,{action:'undo',...ref(archived)}),/同名/);
  assert.equal(s.item(x.id).status,'archived');
  const y=put(s,'旧记录');
  assert.throws(()=>manual(s,{action:'edit',...ref(y),body:'青岚交付日'}),/同名/);
  assert.equal(s.item(y.id).version,1);
});
