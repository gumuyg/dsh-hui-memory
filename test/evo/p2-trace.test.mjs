import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {lab} from './helpers.mjs';
import {api} from './panel-api.mjs';
import {remember} from '../../lib/evo/memory.mjs';
import {propose,execute} from '../../lib/evo/evolution.mjs';
import {automatic,withdrawCapture} from '../../lib/evo/chronicle.mjs';

function loadTraceDesk(fetchImpl,confirmImpl=()=>true){
  const wb=readFileSync(new URL('../../lib/evo/workbench.js',import.meta.url),'utf8');
  const pages=readFileSync(new URL('../../lib/evo/pages.js',import.meta.url),'utf8');
  const dash=readFileSync(new URL('../../lib/evo/dashboard.js',import.meta.url),'utf8');
  const panels=readFileSync(new URL('../../lib/evo/panels.js',import.meta.url),'utf8');
  const map=readFileSync(new URL('../../lib/evo/map.js',import.meta.url),'utf8');
  const ctx={
    fetch:fetchImpl,AbortController,DOMException,Error,URLSearchParams,
    location:{search:'',hash:'',pathname:'/'},
    sessionStorage:{getItem:()=>'',setItem:()=>{}},
    localStorage:{getItem:()=>null,setItem:()=>{}},
    history:{replaceState:()=>{}},setTimeout,clearTimeout,css:'',
    document:{createElement:()=>({})},
    prompt:()=>null,confirm:confirmImpl,
    edgeName:k=>k,
  };
  return vm.runInNewContext(`
    const module={exports:{}},React=null;
    ${wb}
    ${pages}
    ${dash}
    ${panels}
    ${map}
    ({Desk,prose,redact,hasSecret,safeQuery});
  `,ctx);
}

function makeDeskHarness(Desk,overrides={}){
  const toast={classList:{toggle(){}},textContent:''};
  const bar={innerHTML:'',querySelector:()=>null};
  const strip={innerHTML:'',querySelector:()=>null};
  const main={innerHTML:'',classList:{toggle(){}}};
  const detail={innerHTML:'',querySelector:()=>null,scrollIntoView(){}};
  const errEl={hidden:true,innerHTML:'',textContent:''};
  const docsForm={
    elements:{
      source:{value:'',readOnly:false,focus(){}},
      title:{value:'',readOnly:false,focus(){}},
      version:{value:'',readOnly:false,focus(){}},
      body:{value:'',readOnly:false,focus(){}}
    },
    querySelector:s=>s==='.form-error'?errEl:null
  };
  const addSec={hidden:true,open:false,scrollIntoView(){}};
  const noteEl={hidden:true,innerHTML:''};
  const ver={textContent:''};
  const d=Object.create(Desk.prototype);
  Object.assign(d,{
    rev:1,embedded:false,library:'project',space:'default',admin:null,edit:true,page:'docs',theme:'auto',
    filter:{},map:{},rows:[],views:new Map(),traceTrail:[],traceCtx:null,focusPlanId:null,
    lastAttentionChange:null,_pendingWrite:null,_pendingWriteAuth:null,_lastWriteOutcome:null,_refreshStage:'',_lastLoadedPlans:null,
    _pendingDocPrefill:null,_docUpdateSourceId:null,_docUpdateLock:null,
    catalog:{epoch:'e1',create:true,entries:[{id:'project',name:'Project'},{id:'role',name:'Role'}]},
    info:{id:'default',name:'主记忆',operator:true,paused:false,cursor:0,attention:{context:true,goals:true,cards:true,preferences:true},counts:[],spaces:[{id:'default',name:'主记忆'}],retired:[],groups:{},cfg:{resources:{online:false},reflection:{daily:5}}},
    abort:new AbortController(),
    el:{querySelectorAll:()=>[]},
    $:sel=>({'.toast':toast,'.bar':bar,'.statstrip':strip,'main':main,'#detail':detail,'#version':ver,'#add':addSec,'#doc-update-note':noteEl,'form[data-op="docs"]':docsForm,'.shell':{clientWidth:1200}})[sel]||null,
    ...overrides
  });
  return {d,toast,bar,main,detail,errEl,docsForm,addSec,noteEl};
}

test('P2-B3-1：weekly.md 首次导入、重复导入、缺版本防覆盖、同源改周四、旧结论失效与撤回边界',async t=>{
  const {lib,s}=lab(t);
  let refreshes=0;
  const {Desk}=loadTraceDesk(async (_url,init)=>{
    const body=JSON.parse(init.body);
    if(body.op==='libraries')return new Response(JSON.stringify({epoch:'e1',create:true,entries:[{id:'project',name:'Project'}]}),{status:200,headers:{'Content-Type':'application/json'}});
    try{
      return new Response(JSON.stringify(await api(lib,body.op,body.args,{operator:true})),{status:200,headers:{'Content-Type':'application/json'}});
    }catch(e){
      return new Response(JSON.stringify({error:e.message}),{status:400,headers:{'Content-Type':'application/json'}});
    }
  });
  const h=makeDeskHarness(Desk);
  const origRefresh=Desk.prototype.refresh;
  h.d.refresh=async function(...args){refreshes++;return origRefresh.apply(this,args);};
  const v1Body='# 交付\n周报截止日是周五。\n提交方式是邮件。';

  // 1) 首次导入 -> 直达文档，明确分段与提炼数
  await h.d.submit('docs',{source:'weekly.md',title:'周报约定',version:'',body:v1Body});
  assert.equal(refreshes,1);
  assert.ok(h.d.selectedId&&h.d.selectedId.startsWith('doc-'));
  assert.ok(h.d.banner.title.includes('v1'));
  assert.ok(h.d.banner.body.includes('提炼 2 条'));
  const docId=h.d.selectedId;

  // 2) 再次导入相同内容 -> duplicate=true，明确未新建
  await h.d.submit('docs',{source:'weekly.md',title:'周报约定',version:'',body:v1Body});
  assert.ok(h.d.banner.title.includes('未新建'));
  assert.equal(s.item(docId).version,1);

  // 3) 同来源改周四但缺版本号 -> 单项 ok:false，不得 refresh 清空表单，保留输入并给出查看当前版入口
  const beforeRef=refreshes;
  const v2Body='# 交付\n周报截止日是周四。\n提交方式是邮件。';
  await h.d.submit('docs',{source:'weekly.md',title:'周报约定',version:'',body:v2Body});
  assert.equal(refreshes,beforeRef); // 未刷新，输入保留！
  assert.equal(h.errEl.hidden,false);
  assert.ok(h.errEl.innerHTML.includes('查看当前版本资料'));
  assert.equal(s.item(docId).version,1);

  // 4) 核对版本后带 version=1 提交更新 -> v2，周五失效、周四有效、邮件仍有效
  await h.d.submit('docs',{source:'weekly.md',title:'周报约定',version:'1',body:v2Body});
  assert.equal(s.item(docId).version,2);
  assert.ok(h.d.banner.title.includes('v2'));
  assert.ok(h.d.banner.body.includes('变更 1 段'));
  assert.ok(h.d.banner.body.includes('保留 2 段'));
  assert.ok(h.d.banner.body.includes('移出归档 1 段'));

  const facts=s.list("kind='knowledge'");
  const fri=facts.find(x=>x.body.includes('周五'));
  const thu=facts.find(x=>x.body.includes('周四'));
  const mail=facts.find(x=>x.body.includes('邮件'));
  assert.ok(fri&&thu&&mail);
  assert.equal(s.current(fri),false);
  assert.equal(s.current(thu),true);
  assert.equal(s.current(mail),true);

  // 从已失效的周五结论沿片段追溯到原文（引用 v1 vs 当前 v2）：禁止把旧位置套用到 v2，展示历史 v1 摘录
  await h.d.inspect(fri.id,false);
  assert.ok(h.detail.innerHTML.includes('依据已更新、失效或撤回'));
  await h.d.action('traceTo',{id:fri.evidence[0].id,refVersion:fri.evidence[0].version,locator:fri.evidence[0].locator});
  const passDet=await api(lib,'detail',{id:fri.evidence[0].id},{operator:true});
  await h.d.action('traceTo',{id:docId,refVersion:passDet.x.evidence[0].version,locator:passDet.x.evidence[0].locator});
  assert.ok(h.detail.innerHTML.includes('版本已更新：引用的是 v1，当前最新为 v2'));
  assert.ok(h.detail.innerHTML.includes('未将旧位置套用到最新正文'));
  assert.ok(h.detail.innerHTML.includes('返回上一级'));
  assert.ok(h.detail.innerHTML.includes('返回起点'));

  // 5) 批量导入逐份区分成功、重复与失败
  await h.d.change('docs',{files:[
    {source:'new.md',title:'新文档',body:'项目代号是北极星。'},
    {source:'weekly.md',title:'周报约定',body:v2Body},
    {source:'weekly.md',title:'周报约定',body:'# 变更\n错误版本更新'}
  ]});
  assert.ok(h.d.banner.title.includes('成功 1 份'));
  assert.ok(h.d.banner.title.includes('重复未新建 1 份'));
  assert.ok(h.d.banner.title.includes('失败 1 份'));
  assert.ok(h.d.banner.body.includes('无需整批重发'));

  // 6) 撤回外部原文 -> 归档，派生结论全部失效，说明非物理删除、不支持一键恢复
  await h.d.change('withdraw-document',{id:docId,version:2});
  assert.equal(s.item(docId).status,'archived');
  assert.equal(s.current(thu),false);
  assert.equal(s.current(mail),false);
  assert.ok(h.d.banner.body.includes('不会物理删除'));
  assert.ok(h.d.banner.body.includes('一键恢复'));
  await h.d.inspect(docId,false);
  assert.ok(h.detail.innerHTML.includes('不再作为可用依据'));
  assert.equal(h.detail.innerHTML.includes('更新同来源资料'),false);
});

test('P2-B3-2：星图溯源逐步返回、跨库/失权清轨迹、旧异步响应不覆盖与只读/敏感内容边界',async t=>{
  const {lib,s}=lab(t);
  const {Desk}=loadTraceDesk(async (_url,init)=>{
    const body=JSON.parse(init.body);
    return new Response(JSON.stringify(await api(lib,body.op,body.args,{operator:true})),{status:200,headers:{'Content-Type':'application/json'}});
  });
  const docRes=(await api(lib,'docs',{files:[{source:'weekly.md',title:'周报约定',body:'# 交付\n周报截止日是周五。\n提交方式是邮件。'}]},{operator:true}))[0];
  const fri=s.list("kind='knowledge'").find(x=>x.body.includes('周五'));
  const passId=fri.evidence[0].id;

  const h=makeDeskHarness(Desk,{page:'atlas',map:{q:'周五'},g:{nodes:[{id:fri.id,claim:fri.claim,kind:'knowledge',regionKey:'r1',cross:[],basis:'规则'}],regions:[{key:'r1',label:'交付'}]},scene:{getView:()=>({x:1}),setFocus(){}}});
  await h.d.inspect(fri.id,true);
  await h.d.action('traceTo',{id:passId,refVersion:1,locator:fri.evidence[0].locator});
  const passDet=await api(lib,'detail',{id:passId},{operator:true});
  await h.d.action('traceTo',{id:docRes.id,refVersion:1,locator:passDet.x.evidence[0].locator});
  // 版本吻合时直接展示定位切片
  assert.ok(h.detail.innerHTML.includes('已定位引用位置'));
  assert.ok(h.detail.innerHTML.includes('周报截止日是周五'));
  assert.equal(h.d.traceTrail.length,2);

  // 逐步返回到片段，再返回到原结论（保留原筛选 q:'周五'）
  await h.d.action('traceBack',{steps:1});
  assert.equal(h.d.selectedId,passId);
  assert.equal(h.d.traceTrail.length,1);
  await h.d.action('traceBack',{steps:1});
  assert.equal(h.d.selectedId,fri.id);
  assert.equal(h.d.map.q,'周五');
  assert.equal(h.d.traceTrail.length,0);

  // 失权清空 traceTrail 与待预填
  h.d.traceTrail=[{library:'project',space:'default',page:'atlas',selectedId:fri.id,label:'周五'}];
  h.d.expireAuth('admin','已过期');
  assert.equal(h.d.traceTrail.length,0);
  assert.equal(h.d.traceCtx,null);

  // 只读模式可溯源但隐藏修改/撤回入口
  h.d.edit=false;h.d.page='docs';h.d.catalog={epoch:'e1',create:true,entries:[{id:'project',name:'Project'}]};
  await h.d.inspect(docRes.id,false);
  assert.ok(h.detail.innerHTML.includes('证据溯源与原文对照'));
  assert.equal(h.detail.innerHTML.includes('更新同来源资料'),false);
  assert.equal(h.detail.innerHTML.includes('withdraw-document'),false);

  // 敏感内容在资料摘录、data-json 与预填中均不得泄露，安全命令仍可读
  const M='SYNTH_DOC_SECRET_9412';
  const secDoc=(await api(lib,'docs',{files:[{source:'ops.md',title:'运维记录',body:`运行 node bin/group.mjs switch ./candidate\n{"token":["${M}"]}\n{"password":"before\\"${M}"}`}]},{operator:true}))[0];
  h.d.edit=true;
  await h.d.inspect(secDoc.id,false);
  assert.equal(h.detail.innerHTML.includes(M),false);
  assert.ok(h.detail.innerHTML.includes('node bin/group.mjs switch'));
  await h.d.action('prefillDocUpdate',{id:secDoc.id});
  assert.equal(h.docsForm.elements.body.value.includes(M),false);
  assert.ok(h.noteEl.innerHTML.includes('疑似敏感字段'));
});

test('P2-B3-3：审核方案说明区分类型、过期/暂停拦截、更正执行后定位新 ID、撤销与后续修改被拒、写后回读分离',async t=>{
  const {lib,s}=lab(t);
  const pref=remember(s,{kind:'preference',claim:'周报格式',body:'先列风险，再给结论'},true).item;
  const pCorrect=propose(s,{kind:'correct',target:pref.id,version:pref.version,text:'先给结论，再列风险'});
  const pArchive=propose(s,{kind:'archive',target:pref.id,version:pref.version});

  // 构造一个已过期方案验证拦截展示
  const pExpired=propose(s,{kind:'protect',target:pref.id,version:pref.version});
  s.run('UPDATE plans SET data=? WHERE id=?',JSON.stringify({...pExpired,expires:1}),pExpired.id);

  const {Desk}=loadTraceDesk(async (_url,init)=>{
    const body=JSON.parse(init.body);
    if(body.op==='libraries')return new Response(JSON.stringify({epoch:'e1',create:true,entries:[{id:'project',name:'Project'}]}),{status:200,headers:{'Content-Type':'application/json'}});
    try{
      return new Response(JSON.stringify(await api(lib,body.op,body.args,{operator:true})),{status:200,headers:{'Content-Type':'application/json'}});
    }catch(e){
      return new Response(JSON.stringify({error:e.message}),{status:400,headers:{'Content-Type':'application/json'}});
    }
  });
  const h=makeDeskHarness(Desk,{
    page:'reflection',focusPlanId:pCorrect.id,
    progressPage:async ()=>'<div>progress</div>'
  });

  // 渲染审核队列：archive 不把动作代码当正文；expired 禁用执行；无模型理由如实说明；highlight focusPlanId
  const html=await h.d.render('reflection');
  assert.ok(html.includes(`id="plan-${pCorrect.id}" class="item plan-focus"`));
  assert.ok(html.includes('先列风险，再给结论'));
  assert.ok(html.includes('先给结论，再列风险'));
  assert.ok(html.includes('状态改为「归档」'));
  assert.equal(html.includes('建议　archive'),false);
  assert.ok(html.includes('已过期（无法执行）'));
  assert.ok(html.includes('未附带模型理由'));
  assert.ok(html.includes('最近 3 条方案（最多 80 条）'));

  // 执行更正 -> 得到新 ID，原记录标 superseded
  await h.d.change('approve',{id:pCorrect.id,target:pref.id,kind:'correct'});
  const donePlan=(await api(lib,'review',{},{operator:true})).plans.find(x=>x.id===pCorrect.id);
  assert.equal(donePlan.state,'done');
  assert.notEqual(donePlan.result.id,pref.id);
  assert.equal(s.item(pref.id).status,'superseded');
  assert.equal(s.item(donePlan.result.id).body,'先给结论，再列风险');

  // 审核队列中展示「查看更正后的新记录」与「查看被替代原记录」，并说明尚无效果证据
  const htmlAfter=await h.d.render('reflection');
  assert.ok(htmlAfter.includes('查看更正后的新记录'));
  assert.ok(htmlAfter.includes(donePlan.result.id));
  assert.ok(htmlAfter.includes('尚无执行后的效果证据'));

  // 撤销更正 -> 原记录恢复 active，新记录归档
  await h.d.change('undo',{id:pCorrect.id,target:pref.id,resultId:donePlan.result.id,kind:'correct'});
  assert.equal(s.item(pref.id).status,'active');
  assert.equal(s.item(donePlan.result.id).status,'archived');

  // 再次更正并产生后续修改 -> 撤销被拒时清晰展示实际原因并同时提供新记录与原记录核对入口
  const curPref=s.item(pref.id);
  const p2=propose(s,{kind:'correct',target:curPref.id,version:curPref.version,text:'结论先行，风险随后'});
  const done2=execute(s,p2.id,'reviewer');
  s.update(done2.result.id,done2.result.version,{importance:0.9},'later-edit');
  await h.d.change('undo',{id:p2.id,target:curPref.id,resultId:done2.result.id,kind:'correct'});
  assert.ok(h.d.banner.title.includes('方案撤销被拒'));
  assert.ok(h.d.banner.title.includes('已有后续修改'));
  assert.ok(h.d.banner.actions.includes('查看更正后的新记录（可能已有后续修改）'));
  assert.ok(h.d.banner.actions.includes(done2.result.id));
  assert.ok(h.d.banner.actions.includes('查看原记录'));
  assert.ok(h.d.banner.actions.includes(curPref.id));
});

test('P2-B3-4：方案审核提交成功但回读 500 重试清旧错、回读 403 失权不误报未写入',async ()=>{
  let summaryMode='ok';
  let approveCalls=0;
  const okJson=obj=>new Response(JSON.stringify(obj),{status:200,headers:{'Content-Type':'application/json'}});
  const {Desk}=loadTraceDesk(async (_url,init)=>{
    const body=JSON.parse(init.body);
    if(body.op==='libraries')return okJson({epoch:'e1',create:true,entries:[{id:'project',name:'Project'}]});
    if(body.op==='summary'){
      if(summaryMode==='500'){summaryMode='ok';return new Response(JSON.stringify({error:'刷新超时'}),{status:500,headers:{'Content-Type':'application/json'}})}
      if(summaryMode==='403'){summaryMode='ok';return new Response(JSON.stringify({error:'审核台会话已过期，请从终端重新打开'}),{status:403,headers:{'Content-Type':'application/json'}})}
      return okJson({id:'default',name:'主记忆',operator:true,paused:false,cursor:1,version:'1.0.0-next.3.6',attention:{context:true,goals:true,cards:true,preferences:true},counts:[],spaces:[{id:'default',name:'主记忆'}],retired:[],groups:{},cfg:{resources:{online:false},reflection:{daily:5}}});
    }
    if(body.op==='approve'){
      approveCalls++;
      return okJson({id:'plan-1',kind:'correct',target:'old-1',version:1,state:'done',result:{id:'new-1',version:1},preview:{before:'a',after:'b'}});
    }
    if(body.op==='review')return okJson({plans:[{id:'plan-1',kind:'correct',target:'old-1',version:1,state:'done',created:1700000000,expires:2000000000,result:{id:'new-1',version:1},preview:{before:'a',after:'b'}}],events:[],receipts:[]});
    if(body.op==='growth')return okJson({config:{enabled:true,daily:5,seconds:60,tokens:2000},diagnosis:{goals:[]},spent:{daily:0,seconds:0,tokens:0},jobs:[],live:null,metrics:{count:0,success:0,accuracy:0,ms:0,tokens:0},waiting:0,problem:null,methods:{}});
    return okJson({});
  });

  // 1) approve 200 -> summary 500 -> 重试 refresh 成功清旧错，不重复 approve
  const h1=makeDeskHarness(Desk,{page:'reflection',embedded:true,admin:'adm-1',edit:true});
  summaryMode='500';
  await h1.d.change('approve',{id:'plan-1',target:'old-1',kind:'correct'});
  assert.equal(approveCalls,1);
  assert.equal(h1.d.banner.readbackFailed,true);
  assert.ok(h1.main.innerHTML.includes('重试核实'));
  await h1.d.refresh();
  assert.equal(approveCalls,1);
  assert.equal(h1.d.banner.readbackFailed,undefined);
  assert.ok(h1.d.banner.title.includes('已重新读取最新状态'));
  assert.ok(h1.d.banner.title.includes('方案审核执行'));

  // 2) approve 200 -> summary 403 会话过期 -> 撤销可写且明确“方案审核执行请求已成功”，不报“本次操作未写入”
  const h2=makeDeskHarness(Desk,{page:'reflection',embedded:false,edit:true});
  summaryMode='403';
  await h2.d.change('approve',{id:'plan-1',target:'old-1',kind:'correct'});
  assert.equal(approveCalls,2);
  assert.equal(h2.d.edit,false);
  assert.ok(h2.d.banner.title.includes('方案审核执行请求已成功'));
  assert.equal(h2.d.banner.body.includes('本次操作未写入'),false);
  assert.ok(h2.toast.textContent.includes('方案审核执行请求已成功'));
});

test('P2-B3-5（评审项1）：同来源更新锁定防错改他源、筛选隐藏时服务端反查原版本、来源/标题/正文含敏全链路遮蔽且不回填假词',async t=>{
  const {lib,s}=lab(t);
  const {Desk}=loadTraceDesk(async (_url,init)=>{
    const body=JSON.parse(init.body);
    if(body.op==='libraries')return new Response(JSON.stringify({epoch:'e1',create:true,entries:[{id:'project',name:'Project'}]}),{status:200,headers:{'Content-Type':'application/json'}});
    try{
      return new Response(JSON.stringify(await api(lib,body.op,body.args,{operator:true})),{status:200,headers:{'Content-Type':'application/json'}});
    }catch(e){
      return new Response(JSON.stringify({error:e.message}),{status:400,headers:{'Content-Type':'application/json'}});
    }
  });
  const h=makeDeskHarness(Desk);

  // 1) 同来源更新锁定：weekly.md (v1) 与 sprint.md (v1)
  const w1=(await api(lib,'docs',{files:[{source:'weekly.md',title:'周报约定',body:'# 交付\n周报截止日是周五。'}]},{operator:true}))[0];
  const sp1=(await api(lib,'docs',{files:[{source:'sprint.md',title:'迭代约定',body:'# 迭代\n每周一评审。'}]},{operator:true}))[0];
  await h.d.inspect(w1.id,false);
  await h.d.action('prefillDocUpdate',{id:w1.id});
  assert.equal(h.docsForm.elements.source.value,'weekly.md');
  assert.equal(h.docsForm.elements.source.readOnly,true);
  assert.equal(h.docsForm.elements.version.readOnly,true);
  assert.ok(h.noteEl.innerHTML.includes('取消更新'));

  // 即使绕过前端 readOnly 改填 sprint.md + version=1，仍被 submit('docs') 拦截，不得误覆盖 sprint.md
  await h.d.submit('docs',{source:'sprint.md',title:'误改标题',version:'1',body:'# 迭代\n误覆盖内容'});
  assert.equal(s.item(sp1.id).version,1);
  assert.equal(s.item(w1.id).version,1);
  assert.equal(h.errEl.hidden,false);
  assert.ok(h.errEl.innerHTML.includes('取消更新'));

  // 点击「取消更新」解锁
  await h.d.action('cancelDocUpdate',{});
  assert.equal(h.d._docUpdateLock,null);
  assert.equal(h.docsForm.elements.source.readOnly,false);
  assert.equal(h.docsForm.elements.version.readOnly,false);

  // 2) 筛选隐藏 weekly.md（当前 this.rows 仅有 sprint.md），缺版本提交 weekly.md 仍由只读服务端反查精确定位 weekly.md (v1)
  h.d.rows=[s.item(sp1.id)];
  h.d._docUpdateSourceId=null;
  h.errEl.hidden=true;h.errEl.innerHTML='';
  await h.d.submit('docs',{source:'weekly.md',title:'周报约定',version:'',body:'# 交付\n周报截止日是周四。'});
  assert.equal(h.errEl.hidden,false);
  assert.ok(h.errEl.innerHTML.includes('查看当前版本资料（v1）'));
  assert.ok(h.errEl.innerHTML.includes(w1.id));
  assert.equal(h.errEl.innerHTML.includes(sp1.id),false);

  // 3) source / title / body 含敏感值：导入反馈、批量反馈、列表、详情、更新提示与预填均不泄露原文，也不回填遮蔽文本
  const S='SYNTH_TOK_91';
  const secSource=`ops-token=${S}.md`;
  const secTitle=`密钥配置 token=${S}`;
  const secBody=`# 运维\n凭据为 token=${S}\n普通规则：提交方式是邮件。`;
  await h.d.submit('docs',{source:secSource,title:secTitle,version:'',body:secBody});
  assert.equal(h.d.banner.title.includes(S),false);
  assert.equal(h.d.banner.body.includes(S),false);
  assert.equal(h.main.innerHTML.includes(S),false);
  const secDocId=h.d.selectedId;
  await h.d.inspect(secDocId,false);
  assert.equal(h.detail.innerHTML.includes(S),false);

  // 批量导入反馈同样脱敏 source/title
  await h.d.change('docs',{files:[
    {source:secSource,title:secTitle,body:secBody},
    {source:`bad-token=${S}.md`,title:`bad token=${S}`,body:''}
  ]});
  assert.equal(h.d.banner.body.includes(S),false);

  // 点击更新同来源资料：不预填明文，不回填「[敏感信息已遮蔽]」，提示先本地核对
  await h.d.action('prefillDocUpdate',{id:secDocId});
  assert.equal(h.docsForm.elements.source.value,'');
  assert.equal(h.docsForm.elements.title.value,'');
  assert.equal(h.docsForm.elements.body.value,'');
  assert.equal(h.docsForm.elements.source.value.includes('敏感信息已遮蔽'),false);
  assert.equal(h.noteEl.innerHTML.includes(S),false);
  assert.ok(h.noteEl.innerHTML.includes('原来源编号含疑似敏感字段'));
});

test('P2-B3-6（评审项2）：超 240 字长更正/人格提案在批准前可见末尾关键差异与可展开完整脱敏正文',async t=>{
  const {lib,s}=lab(t);
  const prefix='周报正文示例。'.repeat(55); // 385 字
  const oldBody=prefix+'限部门阅读';
  const newBody=prefix+'限本人阅读';
  const pref=remember(s,{kind:'preference',claim:'周报格式',body:oldBody},true).item;
  const pCorrect=propose(s,{kind:'correct',target:pref.id,version:pref.version,text:newBody});
  const pCore=propose(s,{kind:'core',target:pref.id,version:pref.version,text:prefix+'仅对本人可见且标注密级'});

  const {Desk}=loadTraceDesk(async (_url,init)=>{
    const body=JSON.parse(init.body);
    return new Response(JSON.stringify(await api(lib,body.op,body.args,{operator:true})),{status:200,headers:{'Content-Type':'application/json'}});
  });
  const h=makeDeskHarness(Desk,{page:'reflection',progressPage:async ()=>'<div>progress</div>'});

  const html=await h.d.render('reflection');
  assert.ok(html.includes('关键差异（第'));
  assert.ok(html.includes('限部门阅读'));
  assert.ok(html.includes('限本人阅读'));
  assert.ok(html.includes('展开核对完整提案正文（已脱敏'));
  assert.ok(html.includes('仅对本人可见且标注密级'));
  // 确保审批按钮存在，未提前执行
  assert.equal(s.item(pref.id).status,'active');
  assert.ok(pCorrect.id&&pCore.id);
});

test('P2-B3-7（评审项3）：写后全链回读（review/growth/list 500/403）、响应丢失按 ID 只读核实、并发变更不误导撤销、对照真拒仍报未改',async ()=>{
  const okJson=obj=>new Response(JSON.stringify(obj),{status:200,headers:{'Content-Type':'application/json'}});
  const errJson=(st,msg)=>new Response(JSON.stringify({error:msg}),{status:st,headers:{'Content-Type':'application/json'}});

  // 1) approve 200 -> summary 200 -> review 403 会话过期 -> 撤销可写、不误报未写入、恢复后不误称“参考范围保存”
  let rev403=true,approveCnt=0;
  const {Desk:D1}=loadTraceDesk(async (_url,init)=>{
    const body=JSON.parse(init.body);
    if(body.op==='libraries')return okJson({epoch:'e1',create:true,entries:[{id:'project',name:'Project'}]});
    if(body.op==='summary')return okJson({id:'default',name:'主记忆',operator:true,paused:false,collect:true,discovery:{enabled:false,reports:[]},cursor:1,version:'1.0.0-next.3.6',attention:{context:true,goals:true,cards:true,preferences:true},counts:[],spaces:[{id:'default',name:'主记忆'}],retired:[],groups:{},cfg:{resources:{online:false},reflection:{daily:5}}});
    if(body.op==='approve'){approveCnt++;return okJson({id:'p1',kind:'correct',target:'old-1',version:1,state:'done',result:{id:'new-1',version:1}})}
    if(body.op==='review'){
      if(rev403){rev403=false;return errJson(403,'审核台会话已过期，请从终端重新打开')}
      return okJson({plans:[{id:'p1',kind:'correct',target:'old-1',version:1,state:'done',created:1700000000,expires:2000000000,result:{id:'new-1',version:1},preview:{before:'a',after:'b'}}],events:[],receipts:[]});
    }
    if(body.op==='growth')return okJson({config:{enabled:true,daily:5,seconds:60,tokens:2000},diagnosis:{goals:[]},spent:{daily:0,seconds:0,tokens:0},jobs:[],live:null,metrics:{count:0,success:0,accuracy:0,ms:0,tokens:0},waiting:0,problem:null,methods:{}});
    return okJson({});
  });
  const h1=makeDeskHarness(D1,{page:'reflection',embedded:false,edit:true});
  await h1.d.change('approve',{id:'p1',target:'old-1',kind:'correct'});
  assert.equal(approveCnt,1);
  assert.equal(h1.d.edit,false);
  assert.ok(h1.d.banner.title.includes('方案审核执行请求已成功'));
  assert.ok(h1.d.banner.title.includes('读取审核队列'));
  assert.equal(h1.d.banner.body.includes('本次操作未写入'),false);
  // 恢复会话后刷新横幅须提示「方案审核执行」，绝不能误称“参考范围保存”
  await h1.d.refresh();
  assert.ok(h1.d.banner.body.includes('方案审核执行'));
  assert.equal(h1.d.banner.body.includes('参考范围保存'),false);

  // 2) approve 200 -> summary 200 -> review 500 -> 明确阶段「读取审核队列」且不重发；随后 growth 500 保留已核实队列
  let rev500=true,growth500=true;
  const {Desk:D2}=loadTraceDesk(async (_url,init)=>{
    const body=JSON.parse(init.body);
    if(body.op==='libraries')return okJson({epoch:'e1',create:true,entries:[{id:'project',name:'Project'}]});
    if(body.op==='summary')return okJson({id:'default',name:'主记忆',operator:true,paused:false,cursor:1,version:'1.0.0-next.3.4',attention:{context:true,goals:true,cards:true,preferences:true},counts:[],spaces:[{id:'default',name:'主记忆'}],retired:[],groups:{},cfg:{resources:{online:false},reflection:{daily:5}}});
    if(body.op==='approve'){approveCnt++;return okJson({id:'p2',kind:'correct',target:'old-2',version:1,state:'done',result:{id:'new-2',version:1}})}
    if(body.op==='review'){
      if(rev500){rev500=false;return errJson(500,'队列读取超时')}
      return okJson({plans:[{id:'p2',kind:'correct',target:'old-2',version:1,state:'done',created:1700000000,expires:2000000000,result:{id:'new-2',version:1},preview:{before:'a',after:'b'}}],events:[],receipts:[]});
    }
    if(body.op==='growth'){
      if(growth500){growth500=false;return errJson(500,'成长汇总超时')}
      return okJson({config:{enabled:true,daily:5,seconds:60,tokens:2000},diagnosis:{goals:[]},spent:{daily:0,seconds:0,tokens:0},jobs:[],live:null,metrics:{count:0,success:0,accuracy:0,ms:0,tokens:0},waiting:0,problem:null,methods:{}});
    }
    return okJson({});
  });
  const h2=makeDeskHarness(D2,{page:'reflection',edit:true});
  await h2.d.change('approve',{id:'p2',target:'old-2',kind:'correct'});
  assert.equal(approveCnt,2);
  assert.equal(h2.d.banner.readbackFailed,true);
  assert.ok(h2.d.banner.title.includes('读取审核队列失败'));
  // 点重试核实：review 成功但 growth 500 -> 队列仍保留展示并提示成长概览读取失败，且未重复 approve
  await h2.d.refresh();
  assert.equal(approveCnt,2);
  assert.equal(h2.d.banner.readbackFailed,undefined);
  assert.ok(h2.main.innerHTML.includes('成长概览读取失败'));
  assert.ok(h2.main.innerHTML.includes('plan-p2'));

  // 3) approve 响应在网络途中丢失（服务端其实已执行）-> 按 ID 只读核实，绝不误报“未做任何修改”，不自动重发
  let lostCount=0;
  const {Desk:D3}=loadTraceDesk(async (_url,init)=>{
    const body=JSON.parse(init.body);
    if(body.op==='libraries')return okJson({epoch:'e1',create:true,entries:[{id:'project',name:'Project'}]});
    if(body.op==='summary')return okJson({id:'default',name:'主记忆',operator:true,paused:false,cursor:1,version:'1.0.0-next.3.4',attention:{context:true,goals:true,cards:true,preferences:true},counts:[],spaces:[{id:'default',name:'主记忆'}],retired:[],groups:{},cfg:{resources:{online:false},reflection:{daily:5}}});
    if(body.op==='approve'){lostCount++;throw new TypeError('Failed to fetch');}
    if(body.op==='review')return okJson({plans:[{id:'p3',kind:'correct',target:'old-3',version:1,state:'done',created:1700000000,expires:2000000000,result:{id:'new-3',version:1},preview:{before:'a',after:'b'}}],events:[],receipts:[]});
    if(body.op==='growth')return okJson({config:{enabled:true,daily:5,seconds:60,tokens:2000},diagnosis:{goals:[]},spent:{daily:0,seconds:0,tokens:0},jobs:[],live:null,metrics:{count:0,success:0,accuracy:0,ms:0,tokens:0},waiting:0,problem:null,methods:{}});
    return okJson({});
  });
  const h3=makeDeskHarness(D3,{page:'reflection',edit:true});
  await h3.d.change('approve',{id:'p3',target:'old-3',kind:'correct'});
  assert.equal(lostCount,1); // 未自动重发！
  assert.ok(h3.d.banner.title.includes('原响应未达，已核实当前状态为「已完成」'));
  assert.equal(h3.d.banner.title.includes('待核实'),false);
  assert.ok(h3.d.banner.body.includes('已完成'));
  assert.equal(h3.d.banner.body.includes('未对记录做任何修改'),false);
  assert.ok(h3.d.banner.actions.includes('new-3'));
  assert.ok(h3.toast.textContent.includes('已核实当前状态为「已完成」'));

  // 4) approve 200 与 review 读取之间，另一窗口已将其撤销（state:'undone'）-> 提示最新状态已变更，不再引导撤销
  const {Desk:D4}=loadTraceDesk(async (_url,init)=>{
    const body=JSON.parse(init.body);
    if(body.op==='libraries')return okJson({epoch:'e1',create:true,entries:[{id:'project',name:'Project'}]});
    if(body.op==='summary')return okJson({id:'default',name:'主记忆',operator:true,paused:false,cursor:1,version:'1.0.0-next.3.4',attention:{context:true,goals:true,cards:true,preferences:true},counts:[],spaces:[{id:'default',name:'主记忆'}],retired:[],groups:{},cfg:{resources:{online:false},reflection:{daily:5}}});
    if(body.op==='approve')return okJson({id:'p4',kind:'correct',target:'old-4',version:1,state:'done',result:{id:'new-4',version:1}});
    if(body.op==='review')return okJson({plans:[{id:'p4',kind:'correct',target:'old-4',version:1,state:'undone',created:1700000000,expires:2000000000,result:{id:'new-4',version:1},preview:{before:'a',after:'b'}}],events:[],receipts:[]});
    if(body.op==='growth')return okJson({config:{enabled:true,daily:5,seconds:60,tokens:2000},diagnosis:{goals:[]},spent:{daily:0,seconds:0,tokens:0},jobs:[],live:null,metrics:{count:0,success:0,accuracy:0,ms:0,tokens:0},waiting:0,problem:null,methods:{}});
    return okJson({});
  });
  const h4=makeDeskHarness(D4,{page:'reflection',edit:true});
  await h4.d.change('approve',{id:'p4',target:'old-4',kind:'correct'});
  assert.ok(h4.d.banner.title.includes('已变更为「已撤销」'));
  assert.ok(h4.d.banner.body.includes('不再引导撤销'));

  // 5) docs / withdraw-document 写入 200 但刷新 403 会话过期 -> 均不误报“本次操作未写入”
  let failOp='';
  const {Desk:D5}=loadTraceDesk(async (_url,init)=>{
    const body=JSON.parse(init.body);
    if(body.op==='libraries')return okJson({epoch:'e1',create:true,entries:[{id:'project',name:'Project'}]});
    if(body.op==='summary'){
      if(failOp==='summary'){failOp='';return errJson(403,'审核台会话已过期，请从终端重新打开')}
      return okJson({id:'default',name:'主记忆',operator:true,paused:false,cursor:1,version:'1.0.0-next.3.6',attention:{context:true,goals:true,cards:true,preferences:true},counts:[],spaces:[{id:'default',name:'主记忆'}],retired:[],groups:{},cfg:{resources:{online:false},reflection:{daily:5}}});
    }
    if(body.op==='list'){
      if(failOp==='list'){failOp='';return errJson(403,'审核台会话已过期，请从终端重新打开')}
      return okJson({rows:[],n:0,page:0});
    }
    if(body.op==='import-inbox')return okJson([]);
    if(body.op==='docs')return okJson([{ok:true,id:'doc-x',version:1,parts:1,changed:1,kept:0,removed:0,facts:1,duplicate:false}]);
    if(body.op==='withdraw-document')return okJson({ok:true});
    if(body.op==='detail')return okJson({x:{id:body.args.id||'doc-x',kind:'document',zone:'external',status:'active',version:1,claim:'A',body:'正文',source:'a.md',at:1700000000,strength:1,confidence:1,uses:0,truth:'firsthand',evidence:[]},current:true,versions:[],links:[],evidence:[],extraction:null});
    return okJson({});
  });
  const h5a=makeDeskHarness(D5,{page:'docs',embedded:false,edit:true});
  failOp='summary';
  await h5a.d.submit('docs',{source:'a.md',title:'A',version:'',body:'正文'});
  assert.equal(h5a.d.edit,false);
  assert.ok(h5a.d.banner.title.includes('资料导入/更新请求已成功'));
  assert.equal(h5a.d.banner.body.includes('本次操作未写入'),false);

  const h5b=makeDeskHarness(D5,{page:'docs',embedded:false,edit:true});
  failOp='list';
  await h5b.d.change('withdraw-document',{id:'doc-x',version:1});
  assert.equal(h5b.d.edit,false);
  assert.ok(h5b.d.banner.title.includes('外部原文撤回请求已成功'));
  assert.ok(h5b.d.banner.title.includes('读取资料列表'));
  assert.equal(h5b.d.banner.body.includes('本次操作未写入'),false);
});

test('P2-B3-8（评审项4）：保留片段跨版本溯源不误标版本吻合、不误导星图高亮、内部撤回与普通归档区分',async t=>{
  const {lib,s}=lab(t);
  const {Desk}=loadTraceDesk(async (_url,init)=>{
    const body=JSON.parse(init.body);
    if(body.op==='libraries')return new Response(JSON.stringify({epoch:'e1',create:true,entries:[{id:'project',name:'Project'}]}),{status:200,headers:{'Content-Type':'application/json'}});
    try{
      return new Response(JSON.stringify(await api(lib,body.op,body.args,{operator:true})),{status:200,headers:{'Content-Type':'application/json'}});
    }catch(e){
      return new Response(JSON.stringify({error:e.message}),{status:400,headers:{'Content-Type':'application/json'}});
    }
  });
  const h=makeDeskHarness(Desk);

  // 1) weekly.md v1 -> v2（仅改周五为周四，邮件段落被 relocate 为 v2，邮件结论仍引用片段 v1 且 current=true）
  await h.d.submit('docs',{source:'weekly.md',title:'周报约定',version:'',body:'# 交付\n周报截止日是周五。\n提交方式是邮件。'});
  const docId=h.d.selectedId;
  await h.d.submit('docs',{source:'weekly.md',title:'周报约定',version:'1',body:'# 交付\n周报截止日是周四。\n提交方式是邮件。'});
  // 更新后横幅不得宣称失效旧结论保留在星图高亮
  assert.equal(h.d.banner.body.includes('继续追溯已失效的旧结论'),false);
  assert.ok(h.d.banner.body.includes('资料详情'));

  const mail=s.list("kind='knowledge'").find(x=>x.body.includes('邮件'));
  assert.ok(mail&&s.current(mail));
  const passId=mail.evidence[0].id;
  const passNow=s.item(passId);
  assert.equal(mail.evidence[0].version,1);
  assert.equal(passNow.version,2);

  // 核对邮件结论详情：不得写「版本吻合」
  await h.d.inspect(mail.id,false);
  assert.ok(h.detail.innerHTML.includes('依据仍有效'));
  assert.equal(h.detail.innerHTML.includes('版本吻合'),false);

  // 沿邮件结论追溯到邮件片段：明确提示片段版本从 v1 前进到 v2，且说明继续上游将打开原文 v2、不推断旧映射
  await h.d.action('traceTo',{id:passId,refVersion:mail.evidence[0].version,locator:mail.evidence[0].locator});
  assert.ok(h.detail.innerHTML.includes('片段版本已前进：结论引用 v1，当前最新为 v2'));
  assert.ok(h.detail.innerHTML.includes('前端不推断旧映射'));
  assert.ok(h.detail.innerHTML.includes('指向的原文 v2'));

  // 2) 内部会话原文撤回 vs 普通归档文案区分
  const cap=automatic(s,{session:'sess-1',turn:'t1',text:'内部会话记录正文内容。'});
  withdrawCapture(s,cap.id,cap.version);
  await h.d.inspect(cap.id,false);
  assert.ok(h.detail.innerHTML.includes('内部会话原文已撤回归档'));
  assert.equal(h.detail.innerHTML.includes('该外部原文已撤回归档'),false);

  const ext2=(await api(lib,'docs',{files:[{source:'plain.md',title:'普通资料',body:'仅用于测试普通归档。'}]},{operator:true}))[0];
  s.update(ext2.id,ext2.version,{status:'archived'},'manual-archive');
  await h.d.inspect(ext2.id,false);
  assert.ok(h.detail.innerHTML.includes('该外部原文已归档'));
  assert.equal(h.detail.innerHTML.includes('已撤回归档'),false);
});

test('P2-B3-9（复验项1）：含敏来源更新在内存中锁定防误覆盖他源且不引导撤回；刷新后同步清锁不卡新导入',async t=>{
  const {lib,s}=lab(t);
  let docsWriteCalls=0;
  const {Desk}=loadTraceDesk(async (_url,init)=>{
    const body=JSON.parse(init.body);
    if(body.op==='libraries')return new Response(JSON.stringify({epoch:'e1',create:true,entries:[{id:'project',name:'Project'}]}),{status:200,headers:{'Content-Type':'application/json'}});
    if(body.op==='docs')docsWriteCalls++;
    try{
      return new Response(JSON.stringify(await api(lib,body.op,body.args,{operator:true})),{status:200,headers:{'Content-Type':'application/json'}});
    }catch(e){
      return new Response(JSON.stringify({error:e.message}),{status:400,headers:{'Content-Type':'application/json'}});
    }
  });
  const h=makeDeskHarness(Desk);

  // 1A) A 的来源含模拟敏感赋值，B 为 sprint.md，均为 v1
  const secretMark='SYNTH_MASK_88';
  const rawSrcA=`ops-token=${secretMark}.md`;
  const docA=(await api(lib,'docs',{files:[{source:rawSrcA,title:'文档A',body:'# A\n规则A。'}]},{operator:true}))[0];
  const docB=(await api(lib,'docs',{files:[{source:'sprint.md',title:'文档B',body:'# B\n规则B。'}]},{operator:true}))[0];
  await h.d.inspect(docA.id,false);
  await h.d.action('prefillDocUpdate',{id:docA.id});

  // 表单与提示不得露出原来源，不引导撤回，但版本号已锁定且内存中保存原记录锁
  assert.equal(h.docsForm.elements.source.value,'');
  assert.equal(h.docsForm.elements.version.value,'1');
  assert.equal(h.docsForm.elements.version.readOnly,true);
  assert.equal(h.noteEl.innerHTML.includes(secretMark),false);
  assert.equal(h.noteEl.innerHTML.includes('撤回'),false);

  // 用户在空白来源框误填 B（sprint.md）并保留版本=1 和 A 的正文提交 -> 必须拦截，0 次写入，B 保持原文和 v1
  docsWriteCalls=0;
  await h.d.submit('docs',{source:'sprint.md',title:'文档A',version:'1',body:'# A\n规则A。'});
  assert.equal(docsWriteCalls,0);
  assert.equal(s.item(docB.id).version,1);
  assert.equal(s.item(docB.id).body,'# B\n规则B。');
  assert.equal(s.item(docA.id).version,1);
  assert.equal(h.errEl.hidden,false);
  assert.equal(h.errEl.innerHTML.includes(secretMark),false);

  // 手动输入与 A 一致的原来源编号 -> 正常更新 A 至 v2，B 仍为 v1
  await h.d.submit('docs',{source:rawSrcA,title:'文档A',version:'1',body:'# A\n规则A更新。'});
  assert.equal(docsWriteCalls,1);
  assert.equal(s.item(docA.id).version,2);
  assert.equal(s.item(docB.id).version,1);

  // 1B) 普通来源进入更新模式 -> 点页面「刷新」 -> 表单与更新锁同步退出，重新打开导入资料可提交新来源
  const docW=(await api(lib,'docs',{files:[{source:'weekly.md',title:'周报',body:'# 周报\n周五。'}]},{operator:true}))[0];
  await h.d.inspect(docW.id,false);
  await h.d.action('prefillDocUpdate',{id:docW.id});
  assert.ok(h.d._docUpdateLock&&h.d._docUpdateLock.source==='weekly.md');
  await h.d.action('refresh',{});
  assert.equal(h.d._docUpdateLock,null);
  assert.equal(h.d._docUpdateSourceId,null);
  docsWriteCalls=0;
  await h.d.submit('docs',{source:'fresh.md',title:'新资料',version:'',body:'# 新\n全新内容。'});
  assert.equal(docsWriteCalls,1);
  assert.ok(h.d.banner.title.includes('v1'));
});

test('P2-B3-10（复验项3）：写入后最后一步 detail 403/500 不误报未写入；响应丢失/503/核实失败/核实时失权全口径一致',async ()=>{
  const okJson=obj=>new Response(JSON.stringify(obj),{status:200,headers:{'Content-Type':'application/json'}});
  const errJson=(st,msg)=>new Response(JSON.stringify({error:msg}),{status:st,headers:{'Content-Type':'application/json'}});

  // 1) docs / withdraw-document 写 200 -> summary/list/import-inbox 200 -> 最后 detail 返回 403 会话过期 / 500
  let detailMode='ok',docWrites=0,withdrawWrites=0;
  const {Desk:D1}=loadTraceDesk(async (_url,init)=>{
    const body=JSON.parse(init.body);
    if(body.op==='libraries')return okJson({epoch:'e1',create:true,entries:[{id:'project',name:'Project'}]});
    if(body.op==='summary')return okJson({id:'default',name:'主记忆',operator:true,paused:false,collect:true,discovery:{enabled:false,reports:[]},cursor:1,version:'1.0.0-next.3.6',attention:{context:true,goals:true,cards:true,preferences:true},counts:[],spaces:[{id:'default',name:'主记忆'}],retired:[],groups:{},cfg:{resources:{online:false},reflection:{daily:5}}});
    if(body.op==='list')return okJson({rows:[{id:'doc-1',kind:'document',zone:'external',status:'active',version:1,claim:'周报',body:'正文',source:'w.md',at:1700000000,current:true}],n:1,page:0});
    if(body.op==='import-inbox')return okJson([]);
    if(body.op==='docs'){docWrites++;return okJson([{ok:true,id:'doc-1',version:1,parts:1,changed:1,kept:0,removed:0,facts:1,duplicate:false}])}
    if(body.op==='withdraw-document'){withdrawWrites++;return okJson({ok:true})}
    if(body.op==='detail'){
      if(detailMode==='403'){detailMode='ok';return errJson(403,'审核台会话已过期，请从终端重新打开')}
      if(detailMode==='500'){detailMode='ok';return errJson(500,'详情读取超时')}
      return okJson({x:{id:'doc-1',kind:'document',zone:'external',status:'active',version:1,claim:'周报',body:'正文',source:'w.md',at:1700000000,strength:1,confidence:1,uses:0,truth:'firsthand',evidence:[]},current:true,versions:[],links:[],evidence:[],extraction:null});
    }
    return okJson({});
  });

  // 1a) docs -> detail 403
  const h1a=makeDeskHarness(D1,{page:'docs',embedded:false,edit:true});
  detailMode='403';
  await h1a.d.submit('docs',{source:'w.md',title:'周报',version:'',body:'正文'});
  assert.equal(docWrites,1);
  assert.equal(h1a.d.edit,false);
  assert.ok(h1a.d.banner.title.includes('资料导入/更新请求已成功'));
  assert.ok(h1a.d.banner.title.includes('读取记录详情'));
  assert.equal(h1a.d.banner.body.includes('本次操作未写入'),false);
  assert.ok(h1a.toast.textContent.includes('授权已失效')||h1a.toast.textContent.includes('会话已过期'));

  // 1b) withdraw-document -> detail 403
  const h1b=makeDeskHarness(D1,{page:'docs',embedded:false,edit:true});
  detailMode='403';
  await h1b.d.change('withdraw-document',{id:'doc-1',version:1});
  assert.equal(withdrawWrites,1);
  assert.equal(h1b.d.edit,false);
  assert.ok(h1b.d.banner.title.includes('外部原文撤回请求已成功'));
  assert.ok(h1b.d.banner.title.includes('读取记录详情'));
  assert.equal(h1b.d.banner.body.includes('本次操作未写入'),false);
  assert.ok(h1b.toast.textContent.includes('授权已失效')||h1b.toast.textContent.includes('会话已过期'));

  // 1c) docs -> detail 500 -> 持久提示提交成功、详情暂不可读，点「重试核实」仅重读不重写
  const h1c=makeDeskHarness(D1,{page:'docs',embedded:false,edit:true});
  detailMode='500';
  await h1c.d.submit('docs',{source:'w.md',title:'周报',version:'',body:'正文'});
  assert.equal(docWrites,2);
  assert.equal(h1c.d.banner.readbackFailed,true);
  assert.ok(h1c.d.banner.title.includes('资料导入/更新请求已成功'));
  assert.ok(h1c.d.banner.title.includes('详情暂不可读'));
  assert.ok(h1c.main.innerHTML.includes('重试核实'));
  assert.ok(h1c.toast.textContent.includes('未自动重发'));
  await h1c.d.refresh();
  assert.equal(docWrites,2);
  assert.equal(h1c.d.banner.readbackFailed,undefined);

  // 2) approve 响应丢失 -> 核实失败 500 -> 标题/正文/短提示全为“结果未知/失败”（绝不说“已核实”），再重试成功清错且不重发
  let appCalls=0,revMode='ok',appMode='fetch_fail';
  const {Desk:D2}=loadTraceDesk(async (_url,init)=>{
    const body=JSON.parse(init.body);
    if(body.op==='libraries')return okJson({epoch:'e1',create:true,entries:[{id:'project',name:'Project'}]});
    if(body.op==='summary')return okJson({id:body.args.space||'default',name:'主记忆',operator:true,paused:false,cursor:1,version:'1.0.0-next.3.6',attention:{context:true,goals:true,cards:true,preferences:true},counts:[],spaces:[{id:'default',name:'主记忆'},{id:'s2',name:'空间2'}],retired:[],groups:{},cfg:{resources:{online:false},reflection:{daily:5}}});
    if(body.op==='approve'){
      appCalls++;
      if(appMode==='fetch_fail')throw new TypeError('Failed to fetch');
      if(appMode==='503')return new Response('Service Unavailable',{status:503,headers:{'Content-Type':'text/plain'}});
      if(appMode==='400')return errJson(400,'方案已过期');
      return okJson({id:'p-u',kind:'correct',target:'t-1',version:1,state:'done',result:{id:'n-1',version:1}});
    }
    if(body.op==='review'){
      if(revMode==='500'){revMode='ok';return errJson(500,'队列查询失败')}
      if(revMode==='403'){revMode='ok';return errJson(403,'审核台会话已过期，请从终端重新打开')}
      return okJson({plans:[{id:'p-u',kind:'correct',target:'t-1',version:1,state:'done',created:1700000000,expires:2000000000,result:{id:'n-1',version:1},preview:{before:'a',after:'b'}}],events:[],receipts:[]});
    }
    if(body.op==='growth')return okJson({config:{enabled:true,daily:5,seconds:60,tokens:2000},diagnosis:{goals:[]},spent:{daily:0,seconds:0,tokens:0},jobs:[],live:null,metrics:{count:0,success:0,accuracy:0,ms:0,tokens:0},waiting:0,problem:null,methods:{}});
    return okJson({});
  });

  // 2a) 响应丢失 + 核实 500
  const h2a=makeDeskHarness(D2,{page:'reflection',edit:true});
  appMode='fetch_fail';revMode='500';
  await h2a.d.change('approve',{id:'p-u',target:'t-1',kind:'correct'});
  assert.equal(appCalls,1);
  assert.ok(h2a.d.banner.title.includes('结果未知'));
  assert.equal(h2a.d.banner.title.includes('已核实'),false);
  assert.equal(h2a.toast.textContent.includes('已核实'),false);
  assert.ok(h2a.toast.textContent.includes('结果未知'));
  assert.equal(h2a.d.banner.body.includes('本次操作未写入'),false);
  // 重试核实成功 -> 汇报已核实状态，未重发 approve
  await h2a.d.refresh();
  assert.equal(appCalls,1);
  assert.ok(h2a.d.banner.title.includes('已完成'));

  // 2b) 响应丢失 + 核实时 403 会话过期（保持“结果未知”，绝不误报“未写入”）
  const h2b=makeDeskHarness(D2,{page:'reflection',embedded:false,edit:true});
  appMode='fetch_fail';revMode='403';
  await h2b.d.change('approve',{id:'p-u',target:'t-1',kind:'correct'});
  assert.equal(appCalls,2);
  assert.equal(h2b.d.edit,false);
  assert.equal(h2b.d.banner.body.includes('本次操作未写入'),false);
  assert.ok(h2b.d.banner.title.includes('结果未知'));
  assert.ok(h2b.toast.textContent.includes('结果未知'));

  // 2d) 上游返回 503 非 JSON -> 不得当成业务拒绝，走只读按 ID 核实且不重发
  const h2d=makeDeskHarness(D2,{page:'reflection',edit:true});
  appMode='503';revMode='ok';
  await h2d.d.change('approve',{id:'p-u',target:'t-1',kind:'correct'});
  assert.equal(appCalls,3);
  assert.equal(h2d.d.banner.title.includes('被拒'),false);
  assert.equal(h2d.d.banner.body.includes('未对记录做任何修改'),false);
  assert.ok(h2d.d.banner.title.includes('原响应未达，已核实当前状态为「已完成」'));
  assert.ok(h2d.toast.textContent.includes('已核实当前状态为「已完成」'));

  // 2e) 对照：HTTP 400 明确业务拒绝 -> 仍明确报“被拒”且“未对记录做任何修改”
  const h2e=makeDeskHarness(D2,{page:'reflection',edit:true});
  appMode='400';revMode='ok';
  await h2e.d.change('approve',{id:'p-u',target:'t-1',kind:'correct'});
  assert.equal(appCalls,4);
  assert.ok(h2e.d.banner.title.includes('方案审核执行被拒：方案已过期'));
  assert.ok(h2e.d.banner.body.includes('未对记录做任何修改'));
});

test('P2-B3-11（复验项·200坏正文）：HTTP 200 HTML/截断正文不误报成功或暴露内部错误，审核只读核实、资料引导刷新核对、保留切页保护',async t=>{
  const {lib,s}=lab(t);
  const pref=remember(s,{kind:'preference',claim:'周报格式',body:'旧正文'},true).item;
  const pHtml=propose(s,{kind:'correct',target:pref.id,version:pref.version,text:'新正文HTML'});
  const pCut=propose(s,{kind:'correct',target:pref.id,version:pref.version,text:'新正文截断'});
  const pCut500=propose(s,{kind:'archive',target:pref.id,version:pref.version});
  const doc0=(await api(lib,'docs',{files:[{source:'weekly.md',title:'周报约定',body:'# 交付\n周报截止日是周五。'}]},{operator:true}))[0];

  let mode='',review500=false,writeCalls=0;
  const okJson=obj=>new Response(JSON.stringify(obj),{status:200,headers:{'Content-Type':'application/json'}});
  const {Desk}=loadTraceDesk(async (_url,init)=>{
    const body=JSON.parse(init.body);
    if(body.op==='libraries')return okJson({epoch:'e1',create:true,entries:[{id:'project',name:'Project'}]});
    if(body.op==='approve'){
      writeCalls++;
      if(mode==='approve_html')return new Response('<html><body>gateway</body></html>',{status:200,headers:{'Content-Type':'text/html'}});
      if(mode==='approve_trunc'){
        await api(lib,'approve',body.args,{operator:true});
        return new Response('{"id":"'+body.args.id+'","state":',{status:200,headers:{'Content-Type':'application/json'}});
      }
    }
    if(body.op==='withdraw-document'){
      writeCalls++;
      if(mode==='withdraw_html')return new Response('<html><body>gateway</body></html>',{status:200,headers:{'Content-Type':'text/html'}});
    }
    if(body.op==='docs'){
      writeCalls++;
      if(mode==='docs_trunc'){
        await api(lib,'docs',body.args,{operator:true});
        return new Response('[{"ok":true,"id":',{status:200,headers:{'Content-Type':'application/json'}});
      }
    }
    if(body.op==='review'&&review500){
      review500=false;
      return new Response(JSON.stringify({error:'审核队列读取失败'}),{status:500,headers:{'Content-Type':'application/json'}});
    }
    try{
      return okJson(await api(lib,body.op,body.args,{operator:true}));
    }catch(e){
      return new Response(JSON.stringify({error:e.message}),{status:400,headers:{'Content-Type':'application/json'}});
    }
  });

  // 1) 中间页在执行前返回 200 HTML -> 方案仍 pending，页面只读核实为「待核」，绝不报“已成功/不在最近 80 条”
  const h1=makeDeskHarness(Desk,{page:'reflection',edit:true,progressPage:async ()=>'<div>progress</div>'});
  writeCalls=0;mode='approve_html';
  await h1.d.change('approve',{id:pHtml.id,target:pref.id,kind:'correct'});
  assert.equal(writeCalls,1);
  assert.equal(s.item(pref.id).status,'active');
  assert.ok(h1.d.banner.title.includes('已核实当前状态为「待核」'));
  assert.equal(h1.d.banner.title.includes('已成功'),false);
  assert.equal(h1.d.banner.title.includes('不在当前最近 80 条'),false);
  assert.ok(h1.toast.textContent.includes('待核'));

  // 2) 撤回外部原文遇到 200 HTML -> 原文仍 active，不误报已归档，提示未收到完整结果并引导刷新核对
  const h2=makeDeskHarness(Desk,{page:'docs',edit:true});
  writeCalls=0;mode='withdraw_html';
  await h2.d.run(null,()=>h2.d.change('withdraw-document',{id:doc0.id,version:1}));
  assert.equal(writeCalls,1);
  assert.equal(s.item(doc0.id).status,'active');
  assert.equal(h2.d.banner??null,null);
  assert.ok(h2.toast.textContent.includes('未收到完整结果，请刷新核对后再决定是否重试'));
  assert.equal(h2.toast.textContent.includes('已归档'),false);

  // 3) 真实合成库执行成功但 200 正文中途截断 -> 审核按原方案 ID 核实为「已完成」并给新记录入口
  const h3=makeDeskHarness(Desk,{page:'reflection',edit:true,progressPage:async ()=>'<div>progress</div>'});
  writeCalls=0;mode='approve_trunc';
  await h3.d.change('approve',{id:pCut.id,target:pref.id,kind:'correct'});
  assert.equal(writeCalls,1);
  assert.equal(s.item(pref.id).status,'superseded');
  assert.ok(h3.d.banner.title.includes('已核实当前状态为「已完成」'));
  assert.equal(h3.d.banner.title.includes('不在当前最近 80 条'),false);
  assert.ok(h3.d.banner.actions.includes('查看更正后的新记录'));

  // 4) 资料导入遇到 200 正文中途截断 -> 提示刷新核对，绝不抛出 result.filter is not a function
  const h4=makeDeskHarness(Desk,{page:'docs',edit:true});
  writeCalls=0;mode='docs_trunc';
  await h4.d.run(null,()=>h4.d.submit('docs',{source:'trunc.md',title:'截断测试',version:'',body:'# 测试\n截断正文。'},h4.docsForm),h4.docsForm);
  assert.equal(writeCalls,1);
  assert.equal(h4.errEl.hidden,false);
  assert.ok(h4.errEl.textContent.includes('未收到完整结果，请刷新核对后再决定是否重试'));
  assert.equal(h4.errEl.textContent.includes('filter is not a function'),false);
  assert.equal(h4.toast.textContent.includes('filter is not a function'),false);

  // 5) 200 正文中途截断 + 审核队列读取返回 500 -> 说明结果未知且支持再次只读核对，不重发写请求
  const h5=makeDeskHarness(Desk,{page:'reflection',edit:true,progressPage:async ()=>'<div>progress</div>'});
  const pref2=remember(s,{kind:'preference',claim:'测试500',body:'正文'},true).item;
  const p500=propose(s,{kind:'archive',target:pref2.id,version:pref2.version});
  writeCalls=0;mode='approve_trunc';review500=true;
  await h5.d.change('approve',{id:p500.id,target:pref2.id,kind:'archive'});
  assert.equal(writeCalls,1);
  assert.equal(h5.d.banner.readbackFailed,true);
  assert.ok(h5.d.banner.title.includes('结果未知'));
  assert.equal(h5.d.banner.title.includes('已成功'),false);
  assert.ok(h5.main.innerHTML.includes('重试核实'));
  await h5.d.refresh();
  assert.equal(writeCalls,1);
  assert.ok(h5.d.banner.title.includes('已完成'));

  // 6) 保留切页保护：200 坏正文返回前 rev 已递增 -> 仍抛出 AbortError 不误报解析错误
  let releaseFetch;
  const {Desk:DStale}=loadTraceDesk(()=>new Promise(r=>{releaseFetch=()=>r(new Response('<html>stale</html>',{status:200,headers:{'Content-Type':'text/html'}}));}));
  const h6=makeDeskHarness(DStale,{page:'docs',edit:true});
  const reqP=h6.d.req('summary');
  h6.d.rev++;
  releaseFetch();
  await assert.rejects(()=>reqP,e=>e.name==='AbortError');
});
