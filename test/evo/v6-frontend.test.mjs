import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {lab} from './helpers.mjs';
import {api} from '../../lib/evo/api.mjs';
import {remember} from '../../lib/evo/memory.mjs';
import {goals} from '../../lib/evo/brain.mjs';
import {inject} from '../../lib/evo/recall.mjs';

function loadV6Desk(fetchImpl, confirmImpl=()=>true){
  const wb=readFileSync(new URL('../../lib/evo/workbench.js',import.meta.url),'utf8');
  const pages=readFileSync(new URL('../../lib/evo/pages.js',import.meta.url),'utf8');
  const libs=readFileSync(new URL('../../lib/evo/libraries.js',import.meta.url),'utf8');
  const journal=readFileSync(new URL('../../lib/evo/journal.js',import.meta.url),'utf8');
  const dash=readFileSync(new URL('../../lib/evo/dashboard.js',import.meta.url),'utf8');
  const panels=readFileSync(new URL('../../lib/evo/panels.js',import.meta.url),'utf8');
  const map=readFileSync(new URL('../../lib/evo/map.js',import.meta.url),'utf8');
  const cssText=readFileSync(new URL('../../lib/evo/style.css',import.meta.url),'utf8');
  const store=new Map();
  const ctx={
    fetch:fetchImpl,AbortController,DOMException,Error,URLSearchParams,crypto:globalThis.crypto,
    location:{search:'',hash:'',pathname:'/'},
    sessionStorage:{getItem:()=>'',setItem:()=>{}},
    localStorage:{getItem:k=>store.has(k)?store.get(k):null,setItem:(k,v)=>store.set(k,String(v))},
    history:{replaceState:()=>{}},setTimeout,clearTimeout,css:cssText,
    document:{createElement:()=>({})},
    prompt:()=>null,confirm:confirmImpl,
    edgeName:k=>k,
  };
  const mod=vm.runInNewContext(`
    const module={exports:{}},React=null;
    ${wb}
    ${pages}
    ${libs}
    ${journal}
    ${dash}
    ${panels}
    ${map}
    ({Desk,navGroups,themeLabels,normalizeTheme,phase,computeOrreryLayout,renderEvoLadder,renderInsightsBox});
  `,ctx);
  return {...mod,cssText,store};
}

function makeClassList(initial=[]){
  const set=new Set(initial);
  return {
    add:(...xs)=>xs.forEach(x=>set.add(x)),
    remove:(...xs)=>xs.forEach(x=>set.delete(x)),
    toggle:(x,force)=>{if(force===undefined){if(set.has(x)){set.delete(x);return false}set.add(x);return true}if(force)set.add(x);else set.delete(x);return !!force},
    contains:x=>set.has(x)
  };
}

function makeHarness(Desk, overrides={}){
  const toast={classList:makeClassList(),textContent:''};
  const bar={innerHTML:'',querySelector:()=>null};
  const strip={innerHTML:'',querySelector:()=>null};
  const main={innerHTML:'',classList:makeClassList()};
  const detail={innerHTML:'',hidden:true,querySelector:()=>null,scrollIntoView(){}};
  const pulseHud={innerHTML:'',hidden:true,classList:makeClassList()};
  const splitEl={classList:makeClassList(['split','list-only'])};
  const shellEl={clientWidth:1280,classList:makeClassList(['shell']),attrs:{},setAttribute(k,v){this.attrs[k]=v}};
  const ver={textContent:''};
  const d=Object.create(Desk.prototype);
  Object.assign(d,{
    rev:1,embedded:true,library:'project',space:'default',edit:true,page:'atlas',theme:'starfield',
    brainMode:'strata',atlasMode:'galaxy',atlasSpin:false,evoTab:'discover',settingsTab:'semantic',
    memDetailOpen:false,pulseTrace:null,
    filter:{},map:{},rows:[],views:new Map(),traceTrail:[],traceCtx:null,focusPlanId:null,
    lastAttentionChange:null,_pendingWrite:null,_pendingWriteAuth:null,_lastWriteOutcome:null,_lastWriteDetail:'',_refreshStage:'',_lastLoadedPlans:null,
    _pendingDocPrefill:null,_docUpdateSourceId:null,_docUpdateLock:null,
    _troubleCtx:null,_returnFromTrouble:null,_connCheck:null,_lastSystem:null,_lastSearchSnap:null,
    catalog:{epoch:'e1',create:true,maintain:false,entries:[{id:'project',name:'Project',space:'default'},{id:'role',name:'Role',space:'default'}]},
    info:{id:'default',name:'主记忆',operator:true,paused:false,collect:true,discovery:{enabled:false,reports:[]},cursor:0,attention:{context:true,goals:true,cards:true,preferences:true},counts:[],spaces:[{id:'default',name:'主记忆'},{id:'notes',name:'阅读笔记'}],retired:[],groups:{},cfg:{atlas:{embedded:3000,full:5000},resources:{online:0,keep:300,timeout:165000,queryTimeout:4500,batch:8,context:8192,reserve:4096,coreBytes:3584},recall:{tokens:1600},reflection:{daily:5}}},
    abort:new AbortController(),
    el:{querySelectorAll:()=>[],host:{attrs:{},setAttribute(k,v){this.attrs[k]=v}}},
    $:sel=>({
      '.toast':toast,'.bar':bar,'.statstrip':strip,'main':main,'#detail':detail,'#pulse-hud':pulseHud,
      '.split':splitEl,'.shell':shellEl,'#version':ver
    })[sel]||null,
    ...overrides
  });
  return {d,toast,bar,strip,main,detail,pulseHud,splitEl,shellEl};
}

test('V6-1：六入口导航（隐藏日记区）、鲸落星海无绿配色与一键简洁模式切换',async()=>{
  const {Desk,navGroups,themeLabels,normalizeTheme,cssText}=loadV6Desk(async()=>new Response('{}'));
  const navIds=Array.from(navGroups.flatMap(([,ids])=>ids));
  assert.deepEqual(navIds,['atlas','brain','memory','docs','reflection','resources']);
  assert.equal(navIds.length,6);
  assert.equal(navIds.includes('diary'),false);
  // 禁止旧版绿色/青玉色回归
  assert.equal(cssText.includes('#0a7672'),false);
  assert.equal(cssText.includes('#4ce0be'),false);
  assert.equal(cssText.includes('#24b8ab'),false);
  assert.equal(normalizeTheme('starfield'),'starfield');
  assert.equal(normalizeTheme('simple'),'simple');
  assert.equal(themeLabels.starfield,'简洁模式');

  const h=makeHarness(Desk);
  h.d.action('theme',{});
  assert.equal(h.d.theme,'simple');
  assert.equal(h.shellEl.attrs['data-theme'],'simple');
  h.d.action('theme',{});
  assert.equal(h.d.theme,'starfield');
  assert.equal(h.shellEl.attrs['data-theme'],'starfield');

  // 隐藏日记区：切换到 diary 自动回退至星海，render('diary') 不渲染日记界面
  h.d.refresh=async()=>{};
  await h.d.action('page','diary');
  assert.equal(h.d.page,'atlas');
  h.d.mapMarkup=async()=>'<div id="atlas-fallback"></div>';
  const fallbackHtml=await h.d.render('diary');
  assert.equal(fallbackHtml,'<div id="atlas-fallback"></div>');
});

test('V6-2：3D 星海双模式（旋转星海/恒星旋绕系）布局与右侧脉冲追踪浮窗联动',async t=>{
  const {lib,s}=lab(t);
  const rec=remember(s,{kind:'preference',claim:'周报格式',body:'先给结论，再列核心风险'},true).item;
  await inject(s,'本周周报格式怎么写',{workspace:'w-v6',session:'s-v6',once:true,plan:{level:'light',tokens:1600,window:131072,used:1200,free:120000,measured:0,estimated:true}});

  const okJson=obj=>new Response(JSON.stringify(obj),{status:200,headers:{'Content-Type':'application/json'}});
  const {Desk,computeOrreryLayout}=loadV6Desk(async(_u,init)=>{
    const body=JSON.parse(init.body);
    if(body.op==='libraries')return okJson({epoch:'e1',create:true,entries:[{id:'project',name:'Project',space:'default'}]});
    return okJson(await api(lib,body.op,body.args,{operator:true}));
  });

  // 1) 恒星旋绕系纯 3D 坐标：主恒星居中、行星分轨道、卫星绕行星
  const regions=[
    {key:'r1',hubId:'hub:r1',color:'#a78bfa',ids:['n1','n2']},
    {key:'r2',hubId:'hub:r2',color:'#7dd3fc',ids:['n3']}
  ];
  const {positions,orbits}=computeOrreryLayout([{id:'n1'},{id:'n2'},{id:'n3'}],regions);
  assert.equal(orbits.length,2);
  assert.ok(orbits[1].orbitR>orbits[0].orbitR);
  // hub:main index = 3 -> (0,0,0)
  assert.deepEqual([positions[9],positions[10],positions[11]],[0,0,0]);
  assert.ok(positions.every(Number.isFinite));

  // 2) 星海 HTML 含双模式按钮与右侧脉冲 HUD 容器
  const h=makeHarness(Desk,{page:'atlas'});
  const atlasHtml=await h.d.mapMarkup();
  assert.ok(atlasHtml.includes('3D 旋转星海'));
  assert.ok(atlasHtml.includes('恒星旋绕系（行星+卫星）'));
  assert.ok(atlasHtml.includes('id="pulse-hud"'));

  // 3) 顶栏发射真实脉冲 -> 右侧脉冲 HUD 呈现 4 阶段 + 命中星点 + 真实回执有用/误召反馈按钮
  await h.d.submit('topPulse',{q:'周报格式'});
  assert.equal(h.pulseHud.hidden,false);
  assert.ok(h.pulseHud.innerHTML.includes('3D 星海脉冲追踪'));
  assert.ok(h.pulseHud.innerHTML.includes('周报格式'));
  assert.ok(h.pulseHud.innerHTML.includes('data-act="rate"'));
  assert.ok(h.pulseHud.innerHTML.includes('有用'));
  assert.ok(h.pulseHud.innerHTML.includes('误召'));

  // 详情打开时脉冲 HUD 自动避让；关闭详情恢复；收起脉冲清空
  h.detail.hidden=false;
  h.d.renderPulseHud();
  assert.equal(h.pulseHud.classList.contains('shifted'),true);
  await h.d.action('closeDetail',{});
  assert.equal(h.pulseHud.classList.contains('shifted'),false);
  await h.d.action('closePulse',{});
  assert.equal(h.pulseHud.hidden,true);
});

test('V6-3：大脑中枢默认鲸落洋流(C)可切神经突触(B)，真实挂载 insights 且遮蔽敏感值',async t=>{
  const {lib,s}=lab(t);
  goals(s,'保持有证据的长期记忆连贯性');
  const SEC='SYNTH_INSIGHT_SECRET_7788';
  const okJson=obj=>new Response(JSON.stringify(obj),{status:200,headers:{'Content-Type':'application/json'}});
  const {Desk}=loadV6Desk(async(_u,init)=>{
    const body=JSON.parse(init.body);
    if(body.op==='libraries')return okJson({epoch:'e1',create:true,entries:[{id:'project',name:'Project',space:'default'}]});
    if(body.op==='growth'){
      const base=await api(lib,'growth',body.args,{operator:true});
      return okJson({...base,insights:[{title:`发现冲突计划 token=${SEC}`,reason:'两条周报截止日冲突',next:'核对最新周报约定',at:1767080000}]});
    }
    return okJson(await api(lib,body.op,body.args,{operator:true}));
  });

  const h=makeHarness(Desk,{page:'brain'});
  assert.equal(h.d.brainMode,'strata');
  const html=await h.d.brainPanel('Project');
  assert.ok(html.includes('id="brain-canvas"'));
  assert.ok(html.includes('鲸落意识洋流（默认）'));
  assert.ok(html.includes('神经突触脉冲'));
  assert.ok(html.includes('发现冲突计划'));
  assert.equal(html.includes(SEC),false);

  await h.d.action('brainMode','synapse');
  assert.equal(h.d.brainMode,'synapse');
});

test('V6-4：记忆库默认全宽列表不常驻右侧，点击展开原位详情并支持收起与定位星海',async t=>{
  const {lib,s}=lab(t);
  const rec=remember(s,{kind:'preference',claim:'对话风格',body:'直入重点、少客套'},true).item;
  const okJson=obj=>new Response(JSON.stringify(obj),{status:200,headers:{'Content-Type':'application/json'}});
  const {Desk}=loadV6Desk(async(_u,init)=>{
    const body=JSON.parse(init.body);
    if(body.op==='libraries')return okJson({epoch:'e1',create:true,entries:[{id:'project',name:'Project',space:'default'}]});
    return okJson(await api(lib,body.op,body.args,{operator:true}));
  });

  const h=makeHarness(Desk,{page:'memory',memDetailOpen:false});
  await h.d.refresh();
  assert.equal(h.d.memDetailOpen,false);
  assert.ok(h.main.innerHTML.includes('split list-only'));
  assert.equal(h.detail.innerHTML,'');

  // 点击某条记忆 -> 原位展开右侧详情，带定位星海与收起详情按钮
  await h.d.inspect(rec.id,true);
  assert.equal(h.d.memDetailOpen,true);
  assert.equal(h.splitEl.classList.contains('list-only'),false);
  assert.ok(h.detail.innerHTML.includes('在 3D 星海中定位'));
  assert.ok(h.detail.innerHTML.includes('收起详情'));

  // 收起详情 -> 回到全宽列表
  await h.d.action('closeMemDetail',{});
  assert.equal(h.d.memDetailOpen,false);
  assert.equal(h.splitEl.classList.contains('list-only'),true);
});

test('V6-5：自主进化三视图 + 新 growth 状态(shadow/graduated/expired/stopped) + insights 展示',async t=>{
  const {lib,s}=lab(t);
  remember(s,{kind:'fact',claim:'青岚交付日',body:'已调整至周五'},true);
  const fakeJobs=[
    {id:'j-sh',version:1,code:'source',goal:'减少漏召最新交付日',hypothesis:'优先有版本证据记录',at:1767080000,state:'shadow',reason:'影子试跑中（5/10 轮）',test:{before:4,after:7,n:8,loss:0},tasks:['t1'],rollback:'恢复原始排序'},
    {id:'j-gr',version:2,code:'verify',goal:'优先已核实结论',hypothesis:'同等相关优先高可信',at:1767080100,state:'graduated',verified:true,uses:20,reason:'通过独立留出与实盘验证，长期保留',test:{before:5,after:8,n:8,loss:0},actual:{success:1,accuracy:0.9},tasks:['t1','t2'],rollback:'回退上一稳定版'},
    {id:'j-ex',version:3,code:'tool',goal:'工具策略复核',hypothesis:'提高工具证据位次',at:1767080200,state:'expired',reason:'样本不足，和平归档未拉黑',tasks:[],rollback:'恢复原始排序'},
    {id:'j-st',version:4,code:'skill',goal:'技能复用试算',hypothesis:'优先同类知识',at:1767080300,state:'stopped',reason:'人工停用',tasks:[],rollback:'恢复原始排序'}
  ];
  const fakeInsights=[
    {title:'发现两条冲突交付日记录',reason:'旧记录仍高频命中导致回答偏差',next:'先核对版本并在副本验证降权',at:1767080400}
  ];
  const okJson=obj=>new Response(JSON.stringify(obj),{status:200,headers:{'Content-Type':'application/json'}});
  const {Desk,phase}=loadV6Desk(async(_u,init)=>{
    const body=JSON.parse(init.body);
    if(body.op==='libraries')return okJson({epoch:'e1',create:true,entries:[{id:'project',name:'Project',space:'default'}]});
    if(body.op==='growth'){
      const base=await api(lib,'growth',body.args,{operator:true});
      return okJson({...base,jobs:fakeJobs,insights:fakeInsights,waiting:1});
    }
    return okJson(await api(lib,body.op,body.args,{operator:true}));
  });

  assert.equal(phase.shadow,'影子试跑');
  assert.equal(phase.graduated,'长期保留');
  assert.equal(phase.expired,'观察期满');
  assert.equal(phase.stopped,'已停用');

  // 1) Tab 1：发现与反思 -> 展示 insights + 审核队列 + 三视图切换栏
  const h=makeHarness(Desk,{page:'reflection',evoTab:'discover'});
  const html1=await h.d.render('reflection');
  assert.ok(html1.includes('发现与反思'));
  assert.ok(html1.includes('试验与成长'));
  assert.ok(html1.includes('记忆回放'));
  assert.ok(html1.includes('发现两条冲突交付日记录'));
  assert.ok(html1.includes('审核队列'));

  // 2) Tab 2：试验与成长 -> 展示 4 种新增状态与 6 态成长阶梯
  h.d.evoTab='trials';
  const html2=await h.d.render('reflection');
  assert.ok(html2.includes('evo-ladder'));
  assert.ok(html2.includes('影子试跑'));
  assert.ok(html2.includes('长期保留'));
  assert.ok(html2.includes('观察期满'));
  assert.ok(html2.includes('已停用'));
  assert.ok(html2.includes('跨库方法借鉴'));

  // 3) Tab 3：记忆回放 -> 真实渲染 adaptive + preview
  h.d.evoTab='replay';
  const html3=await h.d.render('reflection');
  assert.ok(html3.includes('这次建议'));
  assert.ok(html3.includes('批次账本'));
});

test('V6-6：设置中心三分组切换（语义与维护 / 空间与跨库授权 / 模型与窗口）及纯净隐藏顶栏脉冲',async t=>{
  const {lib}=lab(t);
  const okJson=obj=>new Response(JSON.stringify(obj),{status:200,headers:{'Content-Type':'application/json'}});
  const {Desk}=loadV6Desk(async(_u,init)=>{
    const body=JSON.parse(init.body);
    if(body.op==='libraries')return okJson({epoch:'e1',create:true,maintain:false,entries:[{id:'project',name:'Project',space:'default'}]});
    if(body.op==='health')return okJson({free:4096,disk:51200,busy:12,latency:25,independent:false,service:0,queue:{state:'done',completed:2}});
    if(body.op==='services')return okJson([]);
    return okJson(await api(lib,body.op,body.args,{operator:true}));
  });

  const h=makeHarness(Desk,{page:'resources',settingsTab:'semantic'});
  await h.d.refresh();
  assert.equal(h.shellEl.classList.contains('in-settings'),true);
  assert.ok(h.main.innerHTML.includes('语义与维护'));
  assert.ok(h.main.innerHTML.includes('空间与跨库授权'));
  assert.ok(h.main.innerHTML.includes('模型与窗口'));

  // 切到「空间与跨库授权」-> 展示跨空间单向授权与物理库边界说明
  await h.d.action('settingsTab','spaces');
  assert.ok(h.main.innerHTML.includes('单向授权'));
  assert.ok(h.main.innerHTML.includes('物理库由独立审核台管理'));

  // 切到「模型与窗口」-> 展示模型管理
  await h.d.action('settingsTab','models');
  assert.ok(h.main.innerHTML.includes('模型管理'));
});

test('左栏桌面常驻可固定，窄屏收起不覆盖桌面选择',async()=>{
  const {Desk,store}=loadV6Desk();
  const rail={hidden:true,querySelector:()=>null},fold={setAttribute(k,v){this[k]=v}};
  const {d,shellEl}=makeHarness(Desk);
  const find=d.$;
  d.$=s=>s==='.rail'?rail:s==='.fold'?fold:find(s);
  d.layoutNav();
  assert.equal(rail.hidden,false);
  assert.equal(shellEl.classList.contains('compact'),true);
  await d.action('fold',{});
  assert.equal(shellEl.classList.contains('compact'),false);
  assert.equal(fold['aria-expanded'],'true');
  assert.equal(store.get('hui.fold'),'false');
  shellEl.clientWidth=460;d.layoutNav();
  assert.equal(rail.hidden,true);
  await d.action('fold',{});
  assert.equal(rail.hidden,false);
  d.layoutNav();
  assert.equal(rail.hidden,false);
  d.showNav(false);
  assert.equal(rail.hidden,true);
  shellEl.clientWidth=1280;d.layoutNav();
  assert.equal(rail.hidden,false);
  assert.equal(shellEl.classList.contains('compact'),false);
  await d.action('fold',{});
  assert.equal(rail.hidden,false);
  assert.equal(shellEl.classList.contains('compact'),true);
});
