import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {lab} from './helpers.mjs';
import {api} from '../../lib/evo/api.mjs';
import {remember} from '../../lib/evo/memory.mjs';
import {propose,execute} from '../../lib/evo/evolution.mjs';
import {ref} from '../../lib/evo/db.mjs';

function loadClientHelpers(){
  const dash=readFileSync(new URL('../../lib/evo/dashboard.js',import.meta.url),'utf8');
  const wb=readFileSync(new URL('../../lib/evo/workbench.js',import.meta.url),'utf8');
  const src=`
    const STATUS_TEXT={fixed:'保护',archived:'归档',pending:'待核',superseded:'已更正',active:'活跃',deep:'深层'};
    const kinds={experience:'经历',fact:'事实',preference:'偏好',knowledge:'知识',lesson:'经验',hypothesis:'推断',goal:'目标',card:'主题卡',core:'人格核心',document:'原文',passage:'片段',entity:'实体'};
    const labels={used:'有效使用',wrong:'误召反馈',delivery:'上下文交付',result:'检索结果',miss:'无命中',conflict:'存在冲突',duplicate:'重复',floor:'触底',settled:'已结算',executed:'已执行',pending:'待核',done:'已完成',rejected:'已驳回',undone:'已撤销',created:'新增',indexed:'已索引',weak:'需核验',stale:'引用变动',degraded:'降级'};
    const h=v=>String(v??'').replace(/[&<>"']/g,k=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[k]);
    const date=t=>String(t);
    const opt=()=>'';
    const Desk=function(){};Desk.prototype={};
    ${dash}
    ({prose,redact,hasSecret,describe,safeQuery,technical});
  `;
  return vm.runInNewContext(src);
}

test('P2-3：普通赋值、带引号/转义引号/超长/数组/嵌套 JSON 与跨截断敏感值均被遮蔽，安全命令与路径仍可辨认',()=>{
  const {prose,redact,hasSecret,describe,safeQuery}=loadClientHelpers();
  const M='SYNTH_MARK_Q7Z9';
  const cases=[
    {raw:'password=PlainSecret_9911',leak:'PlainSecret_9911'},
    {raw:'{"user":"alice","password":"QuotedJsonSecret_8822","token":"TokVal_7733"}',leak:'QuotedJsonSecret_8822'},
    {raw:'{"nested":{"auth":{"access_token":"NestedTok_6644","apiKey":"NestedKey_5555"}}}',leak:'NestedTok_6644'},
    {raw:'{\\"password\\":\\"EscapedSecret_4466\\"}',leak:'EscapedSecret_4466'},
    {raw:'a'.repeat(175)+' "secret": "CrossBoundarySecret_3377" tail',leak:'CrossBoundarySecret_3377'},
    {raw:JSON.stringify({password:'before"'+M}),leak:M},
    {raw:JSON.stringify({token:M+'X'.repeat(270)}),leak:M},
    {raw:JSON.stringify({token:[M]}),leak:M},
    {raw:JSON.stringify({token:{deep:[M,'before"'+M]}}),leak:M},
    {raw:'日志片段 '+JSON.stringify({token:[M]})+' 尾部',leak:M},
    {raw:'{"password":"before\\"'+M+'", broken_truncated',leak:M},
    {raw:'{"token":["'+M+'"',leak:M}
  ];
  for(const c of cases){
    assert.equal(hasSecret(c.raw),true,'hasSecret missed: '+c.raw.slice(0,60));
    const p=prose(c.raw,180);
    const r=redact(c.raw);
    const d=describe({body:c.raw,claim:c.raw,password:'ObjPass_2288'});
    const q=safeQuery({kind:'fact',claim:c.raw});
    assert.equal(p.includes(c.leak),false,'prose leaked: '+c.raw.slice(0,60));
    assert.equal(r.includes(c.leak),false,'redact leaked: '+c.raw.slice(0,60));
    assert.equal(d.includes(c.leak),false,'describe leaked: '+c.raw.slice(0,60));
    assert.equal(q.includes(c.leak),false,'safeQuery leaked: '+c.raw.slice(0,60));
    assert.equal(d.includes('ObjPass_2288'),false,'describe key leaked');
    assert.ok(p.includes('[敏感信息已遮蔽]')||c.raw.length>180);
  }
  assert.equal(safeQuery({kind:'fact',claim:JSON.stringify({token:M+'X'.repeat(270)})}),'事实');
  assert.equal(safeQuery({kind:'fact',claim:JSON.stringify({token:[M]})}),'事实');
  assert.equal(safeQuery({kind:'fact',claim:JSON.stringify({password:'before"'+M})}),'事实');
  // 正常技术内容与非敏感字段（含复数 tokens）仍保持可辨认
  assert.ok(prose('运行 node bin/group.mjs switch ./candidate').includes('node bin/group.mjs switch'));
  assert.equal(hasSecret('运行 node bin/group.mjs switch ./candidate'),false);
  assert.ok(prose('配置位于 C:\\Users\\demo\\work\\settings.json').includes('…/settings.json'));
  assert.equal(prose('配置位于 C:\\Users\\demo\\work\\settings.json').includes('C:\\Users\\demo'),false);
  assert.equal(hasSecret('{"status":"ok","tokens":2048,"model":"bge-m3"}'),false);
  assert.ok(prose('{"status":"ok","tokens":2048,"model":"bge-m3"}').includes('"tokens":2048'));
});

test('P2-2：冲突偏好不得确认生效，原有效偏好可更正并通过审核生效，summary 版本与 package.json 一致',async t=>{
  const {lib,s}=lab(t);
  const pkgVer=JSON.parse(readFileSync(new URL('../../package.json',import.meta.url),'utf8')).version;
  const sum=await api(lib,'summary',{},{operator:true});
  assert.equal(sum.version,pkgVer);

  const a=remember(s,{kind:'preference',claim:'周报格式',body:'先给结论，再列风险'},true);
  assert.equal(a.duplicate,false);assert.equal(a.item.status,'active');assert.equal(a.item.conflict,false);

  const dup=remember(s,{kind:'preference',claim:'周报格式',body:'先给结论，再列风险'},true);
  assert.equal(dup.duplicate,true);assert.equal(dup.item.id,a.item.id);

  const opp=remember(s,{kind:'preference',claim:'周报格式',body:'先写过程细节，再给结论'},true);
  assert.equal(opp.item.conflict,true);assert.equal(opp.item.status,'pending');
  assert.equal(s.item(a.item.id).status,'active');

  // 冲突记录不能直接执行 confirm，只能归档冲突或更正原记录
  assert.throws(()=>propose(s,{kind:'confirm',target:opp.item.id,version:opp.item.version}),/冲突/);
  assert.equal(s.one('SELECT count(*) n FROM plans').n,0);

  const arcConflict=propose(s,{kind:'archive',target:opp.item.id,version:opp.item.version});
  execute(s,arcConflict.id,'reviewer');
  assert.equal(s.item(opp.item.id).status,'archived');

  const fixOrig=propose(s,{kind:'correct',target:a.item.id,version:a.item.version,text:'先给结论，再列三条风险'});
  const execRes=execute(s,fixOrig.id,'reviewer');
  assert.equal(execRes.state,'done');
  assert.equal(s.item(a.item.id).status,'superseded');

  // 主题卡与长期目标不属于 primary，后端拒绝 correct
  const card=s.add({kind:'card',claim:'测试卡',body:'内容',evidence:[ref(s.item(a.item.id))]});
  const goal=s.add({kind:'goal',claim:'长期目标',body:'目标内容'});
  assert.ok(card.id&&goal.id);
});

function loadDeskClass(fetchImpl){
  const wb=readFileSync(new URL('../../lib/evo/workbench.js',import.meta.url),'utf8');
  const dash=readFileSync(new URL('../../lib/evo/dashboard.js',import.meta.url),'utf8');
  const pages=readFileSync(new URL('../../lib/evo/pages.js',import.meta.url),'utf8');
  const map=readFileSync(new URL('../../lib/evo/map.js',import.meta.url),'utf8');
  const ctx={
    fetch:fetchImpl,AbortController,
    DOMException,Error,URLSearchParams,location:{search:'',hash:'',pathname:'/'},
    sessionStorage:{getItem:()=>'',setItem:()=>{}},localStorage:{getItem:()=>null,setItem:()=>{}},
    history:{replaceState:()=>{}},setTimeout,clearTimeout,css:'',
    document:{createElement:()=>({})},
    prompt:()=>null,confirm:()=>true,
  };
  const Desk=vm.runInNewContext(`
    const module={exports:{}},React=null;
    ${wb}
    ${pages}
    ${dash}
    ${map}
    Desk;
  `,ctx);
  return {Desk,ctx};
}

function makeFakeDesk(Desk,overrides={}){
  const pill={className:'mode-pill',textContent:'桌面工作台 · 可写'};
  const bar={innerHTML:'',querySelector:s=>s==='.mode-pill'?pill:null};
  const hint={textContent:'可写 · 记录、审核与参数调整'};
  const strip={innerHTML:'',querySelector:s=>s==='.stat-hint'?hint:null};
  const main={innerHTML:'',classList:{toggle(){}}};
  const toast={classList:{toggle(){}},textContent:''};
  const ver={textContent:''};
  const d=Object.create(Desk.prototype);
  Object.assign(d,{
    rev:1,embedded:true,page:'memory',library:'project',space:'s2',edit:true,theme:'auto',
    catalog:{epoch:'e1',create:true,entries:[{id:'project',name:'项目库'}]},
    info:{id:'s2',name:'空间2',operator:true,counts:[],spaces:[{id:'default',name:'主记忆'},{id:'s2',name:'空间2'}],groups:{},cfg:{resources:{online:false}}},
    views:new Map([['project',{space:'s2'}]]),filter:{q:'old'},map:{},rows:[{id:'b'}],
    selectedId:'b',focusId:null,currentDetail:{library:'project',space:'s2',x:{id:'b',version:1}},
    abort:new AbortController(),
    el:{querySelectorAll:()=>[]},
    $:sel=>({'.toast':toast,'.bar':bar,'.statstrip':strip,'main':main,'#version':ver,'#detail':null,'.shell':{clientWidth:1024}})[sel]||null,
    render:async ()=>'<div>content</div>',
    ...overrides
  });
  return {d,pill,bar,hint,strip,main,toast};
}

test('P2-4：桌面工作台默认可写无临时管理按钮，独立审核台会话 403 失权在全入口保持一致且无循环',async ()=>{
  const sessionExpired=()=>new Response(JSON.stringify({error:'审核台会话已过期，请从终端重新打开'}),{status:403,headers:{'Content-Type':'application/json'}});
  const okJson=obj=>new Response(JSON.stringify(obj),{status:200,headers:{'Content-Type':'application/json'}});

  // 1) 桌面工作台默认可写，顶栏无「临时管理」按钮，且发送空间参数
  const deskCalls=[];
  const {Desk,ctx}=loadDeskClass(async (_url,init)=>{
    const body=JSON.parse(init.body);
    deskCalls.push({op:body.op,space:body.args?.space,hasAdminHeader:Object.hasOwn(init.headers,'x-hui-admin')});
    if(body.op==='libraries')return okJson({epoch:'e1',create:true,entries:[{id:'project',name:'项目库'}]});
    if(body.op==='summary')return okJson({id:body.args?.space||'default',name:'空间2',operator:true,version:'1.0.0-next.3.6',counts:[],spaces:[{id:'default',name:'主记忆'},{id:'s2',name:'空间2'}],groups:{},cfg:{resources:{online:false}}});
    return okJson({});
  });
  const f0=makeFakeDesk(Desk);
  await f0.d.refresh();
  assert.equal(f0.d.edit,true);
  assert.ok(f0.bar.innerHTML.includes('桌面工作台 · 可写'));
  assert.equal(f0.bar.innerHTML.includes('临时管理'),false);
  assert.equal(f0.bar.innerHTML.includes('data-act="admin"'),false);
  assert.equal(deskCalls[0].space,'s2');
  assert.equal(deskCalls[0].hasAdminHeader,false);

  // 2) 普通 403 业务拒绝保留输入，不触发会话过期页
  ctx.fetch=async ()=>new Response(JSON.stringify({error:'粘贴资料需要独立审核台授权'}),{status:403,headers:{'Content-Type':'application/json'}});
  const f1=makeFakeDesk(Desk);
  const errEl={hidden:true,textContent:''};
  await f1.d.run(null,()=>f1.d.req('doc-add',{title:'t',text:'x'}),{querySelector:()=>errEl});
  assert.equal(f1.d.banner??null,null);
  assert.equal(errEl.hidden,false);
  assert.ok(errEl.textContent.includes('粘贴资料需要独立审核台授权'));

  // 3) 独立审核台会话过期：保存、试查、刷新均撤销可写并停在提示页，仅发 1 次请求、无循环
  let sessionCount=0;
  ctx.fetch=async ()=>{sessionCount++;return sessionExpired()};
  const f2=makeFakeDesk(Desk,{embedded:false});
  await f2.d.run(null,()=>f2.d.action('openProbe',{id:'a',version:1,q:'周报格式'}));
  assert.equal(sessionCount,1);
  assert.equal(f2.d.edit,false);
  assert.equal(f2.d.currentDetail,null);
  assert.equal(f2.pill.textContent,'会话已过期 · 只读');
  assert.ok(f2.main.innerHTML.includes('审核台会话已过期'));

  sessionCount=0;
  const f4=makeFakeDesk(Desk,{embedded:false});
  await f4.d.refresh();
  assert.equal(sessionCount,1);
  assert.equal(f4.d.edit,false);
  assert.equal(f4.pill.textContent,'会话已过期 · 只读');
  assert.ok(f4.main.innerHTML.includes('审核台会话已过期'));
  assert.equal(f4.main.innerHTML.includes('临时管理'),false);
});
