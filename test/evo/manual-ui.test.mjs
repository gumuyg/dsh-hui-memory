import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {api} from './panel-api.mjs';
import {lab,put} from './helpers.mjs';

async function fixture(t){
  const {s,lib}=lab(t),calls=[],asks=[];
  const source=['workbench','pages','dashboard','panels','map'].map(name=>
    readFileSync(new URL('../../lib/evo/'+name+'.js',import.meta.url),'utf8')).join('\n');
  const Desk=vm.runInNewContext(source+'\nDesk',{module:{exports:{}},confirm:msg=>{asks.push(msg);return desk.allow}});
  const desk=Object.assign(Object.create(Desk.prototype),{
    catalog:{entries:[{id:'one',name:'合成库'}]},library:'one',space:s.id,edit:true,page:'memory',
    info:await api(lib,'summary',{}, {operator:true}),allow:true,refresh:async()=>true,
    notice(text){this.message=text},
    req(op,a){if(op==='manual')calls.push(a);return api(lib,op,a,{operator:true})}
  });
  function open(x){
    desk.currentDetail={x,library:desk.library,space:desk.space};
    return {library:desk.library,space:desk.space,id:x.id,version:String(x.version)};
  }
  return {s,lib,desk,open,calls,asks};
}

test('人工详情直存无弹窗，撤销校验空间，归档确认一次，遮蔽内容不回填',async t=>{
  const {s,lib,desk,open,calls,asks}=await fixture(t);
  const x=put(s,'习惯','用自然语言 </textarea><b>测试</b>');
  const target=open(x),edit={...target,action:'edit',body:'先说结论'};
  await assert.rejects(api(lib,'manual',{...edit,version:1}),/仅可/);
  const controls=desk.manualControls(x,true);
  assert.match(controls,/直接保存/);
  assert.match(controls,/设为人格核心/);
  assert.doesNotMatch(controls,/<\/textarea><b>/);
  assert.doesNotMatch(desk.manualControls({...x,body:'password=sensitive123'},true),/sensitive123|textarea/);
  desk.edit=false;
  assert.equal(desk.manualControls(x,true),'');
  await assert.rejects(desk.submit('manual',edit));
  desk.edit=true;
  await desk.submit('manual',edit);
  assert.equal(s.item(x.id).body,edit.body);
  assert.equal(asks.length,0);
  assert.match(desk.banner.actions,/撤销本次修改/);
  const undo={...target,version:2,action:'undo'};
  await assert.rejects(desk.action('manual',{...undo,space:'other'}));
  await desk.action('manual',undo);
  assert.equal(s.item(x.id).body,x.body);
  assert.equal(asks.length,0);
  const archive={...open(s.item(x.id)),action:'archive'};
  desk.allow=false;
  await desk.action('manual',archive);
  assert.equal(calls.length,2);
  desk.allow=true;
  await desk.action('manual',archive);
  assert.equal(s.item(x.id).status,'archived');
  assert.equal(asks.length,2);
  assert.equal(calls.length,3);
});

test('旧人格可从大脑原位核准，写入结果不明时不自动重发，不误报成功',async t=>{
  const {s,desk,open,calls,asks}=await fixture(t);
  const x=s.add({id:'@core',kind:'core',source:'legacy',status:'fixed',claim:'人格核心',body:'语气平静'});
  desk.info=await desk.req('summary');
  assert.match(await desk.brainPanel('合成库'),/查看并核准旧人格/);
  assert.match(desk.manualControls(x,true),/核准此人格/);
  const request={...open(x),action:'core',body:x.body};
  await desk.submit('manual',request);
  assert.equal(asks.length,1);
  assert.equal(calls.length,1);
  assert.equal(s.item(x.id).source,'reviewer');
  const newer=open(s.item(x.id));
  let count=0;
  desk.req=async()=>{count++;throw Error('网络断开')};
  await desk.submit('manual',{...newer,action:'core',body:'新的语气'});
  assert.equal(count,1);
  assert.match(desk.message,/未确认保存结果/);
});
