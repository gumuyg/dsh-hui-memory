import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {lab} from './helpers.mjs';
import {serve} from '../../lib/evo/http.mjs';
import {configure,settings,saveAttention} from '../../lib/evo/options.mjs';
import {attention,choices} from '../../lib/evo/adaptive.mjs';

test('工作台发出打开时的版本，冲突保留草稿，开关直达且旧恢复记录不可覆盖新值',async t=>{
  const {lib,s}=lab(t),{origin,token,server}=await serve(lib);
  t.after(()=>server.close());
  const calls=[],confirmations=[];
  const source=['workbench','pages','dashboard','panels','map'].map(name=>
    readFileSync(new URL('../../lib/evo/'+name+'.js',import.meta.url),'utf8')).join('\n');
  const Desk=vm.runInNewContext(source+'\nDesk',{
    module:{exports:{}},React:null,css:'',DOMException,AbortController,edgeName:k=>k,
    FormData:class {constructor(f){return Object.entries(f.values)}},
    confirm:msg=>{confirmations.push(msg);return true},
    fetch:(url,opts)=>{calls.push(JSON.parse(opts.body));return fetch(origin+url,opts)}
  });
  Desk.prototype.refresh=async function(){return true};
  const shell={clientWidth:1280,classList:{toggle(){}},setAttribute(){}},rail={};
  const d=new Desk({shadowRoot:{querySelector:sel=>sel==='.shell'?shell:sel==='.rail'?rail:null}},true);
  Object.assign(d,{token,library:'local',catalog:{entries:[{id:'local',name:'临时库'}]},abort:new AbortController(),edit:true,notice(){},page:'resources'});
  d.info=await d.req('summary');
  const form=(op,values)=>{
    const error={hidden:true};
    return {dataset:{op},error,values,elements:{},querySelector:sel=>sel==='.form-error'?error:null};
  };
  for(const [page,global,patch,values,changed] of [
    ['resources',true,{resources:{keep:120}},{keep:'600'},'120'],
    ['memory',false,{memory:{deep:.32}},{deep:'.45'},'0.32']
  ]){
    d.page=page;
    const f=form('config',values),rev=d.info.rev[global?'global':'config'];
    configure(lib,s,patch,global);
    calls.length=0;
    await d.run(null,()=>d.submit('config',values,f),f);
    assert.deepEqual(calls.map(c=>c.op),['config'],f.error.textContent);
    assert.equal(calls[0].args.expectedRev,rev);
    assert.equal(f.error.hidden,false);
    assert.ok(f.error.textContent.includes('未写入')&&f.error.textContent.includes(changed));
    assert.equal(f.dataset.stale,'1');
    assert.equal(settings(s)[page][global?'keep':'deep'],global?120:.32);
    d.info=await d.req('summary');
  }
  const toggle=async f=>{
    let pending;
    d.run=(...args)=>pending=Desk.prototype.run.call(d,...args);
    shell.onchange({target:{name:'cards',closest:()=>f}});
    await pending;
  };
  d.page='brain';
  calls.length=confirmations.length=0;
  const f=form('attention',{preferences:'on',context:'on',goals:'on'});
  await toggle(f);
  assert.deepEqual(calls.map(c=>c.op),['attention']);
  assert.equal(calls[0].args.expectedRev,d.info.rev.attention);
  assert.equal(confirmations.length,0);
  assert.equal(choices(s).cards,false);
  assert.equal(f.inert,false);
  const before=d.info.attention;
  d.info=await d.req('summary');
  d.lastAttentionChange={library:d.library,space:d.space,before,after:d.info.attention,rev:d.info.rev.attention};
  saveAttention(s,before,attention,choices);
  saveAttention(s,d.info.attention,attention,choices);
  calls.length=0;
  await d.action('restoreAttention',{});
  assert.equal(d.lastAttentionChange,null);
  assert.deepEqual(calls.map(c=>c.op),['summary']);
  calls.length=0;
  await toggle(f);
  assert.equal(f.dataset.stale,'1');
  assert.match(f.error.textContent,/保留本页草稿/);
  await toggle(f);
  assert.deepEqual(calls.map(c=>c.op),['attention']);
});
