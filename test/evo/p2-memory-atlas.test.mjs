import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {lab,put,approvedCard} from './helpers.mjs';
import {remember} from '../../lib/evo/memory.mjs';
import {ingest} from '../../lib/evo/docs.mjs';
import {api as direct} from '../../lib/evo/api.mjs';
import {api as panel} from './panel-api.mjs';
import {inbox} from '../../lib/evo/review.mjs';

function loadDesk(fetchImpl){
  const scene=readFileSync(new URL('../../lib/ui/03-scene.js',import.meta.url),'utf8');
  const wb=readFileSync(new URL('../../lib/evo/workbench.js',import.meta.url),'utf8');
  const pages=readFileSync(new URL('../../lib/evo/pages.js',import.meta.url),'utf8');
  const libs=readFileSync(new URL('../../lib/evo/libraries.js',import.meta.url),'utf8');
  const journal=readFileSync(new URL('../../lib/evo/journal.js',import.meta.url),'utf8');
  const dash=readFileSync(new URL('../../lib/evo/dashboard.js',import.meta.url),'utf8');
  const panels=readFileSync(new URL('../../lib/evo/panels.js',import.meta.url),'utf8');
  const map=readFileSync(new URL('../../lib/evo/map.js',import.meta.url),'utf8');
  const css=readFileSync(new URL('../../lib/evo/style.css',import.meta.url),'utf8');
  const sceneFns=scene.slice(scene.indexOf('function hashSeed'),scene.indexOf('class Scene3D'));
  const store=new Map();
  const ctx={fetch:fetchImpl,AbortController,DOMException,Error,URLSearchParams,crypto:globalThis.crypto,
    location:{search:'',hash:'',pathname:'/'},sessionStorage:{getItem:()=>'',setItem:()=>{}},
    localStorage:{getItem:k=>store.has(k)?store.get(k):null,setItem:(k,v)=>store.set(k,String(v))},
    history:{replaceState:()=>{}},setTimeout,clearTimeout,setInterval,clearInterval,css,
    document:{hidden:false,createElement:()=>({}),activeElement:null},
    prompt:()=>null,confirm:()=>true,edgeName:k=>k};
  return vm.runInNewContext(`
    const module={exports:{}},React=null;
    ${sceneFns}
    ${wb}
    ${pages}
    ${libs}
    ${journal}
    ${dash}
    ${panels}
    ${map}
    ({Desk});
  `,ctx);
}
const classes=(initial=[])=>{const set=new Set(initial);return {add:(...xs)=>xs.forEach(x=>set.add(x)),remove:(...xs)=>xs.forEach(x=>set.delete(x)),
  toggle:(x,force)=>{if(force===undefined){if(set.has(x)){set.delete(x);return false}set.add(x);return true}if(force)set.add(x);else set.delete(x);return !!force},contains:x=>set.has(x)}};
function makeDesk(Desk,{page='memory',...overrides}={}){
  const toast={classList:classes(),textContent:''},bar={innerHTML:''},strip={innerHTML:''},main={innerHTML:'',classList:classes()};
  const detail={innerHTML:'',hidden:true,querySelector:()=>null,scrollIntoView(){}};
  const shell={clientWidth:1280,classList:classes(['shell'])},ver={textContent:''};
  const check={checked:false,disabled:false,focused:0,focus(){this.focused++}};
  const confirmBtn={disabled:false,focus(){}},cancelBtn={disabled:false,focus(){}};
  const modal={hidden:true,innerHTML:'',querySelector(sel){if(sel==='#hui-modal-check')return check;if(sel==='#hui-modal-confirm')return confirmBtn;return null},
    querySelectorAll(){return [check,cancelBtn,confirmBtn]}};
  const evClaim={value:''},evBody={value:''},evKind={value:'fact'};
  const d=Object.create(Desk.prototype);
  Object.assign(d,{rev:1,embedded:false,library:'local',space:'default',edit:true,page,theme:'starfield',
    atlasMode:'galaxy',atlasSpin:false,atlasLayers:undefined,lensesOpen:false,memLayer:'units',memDetailOpen:false,
    filter:{},map:{},rows:[],views:new Map(),traceTrail:[],traceCtx:null,focusPlanId:null,lastAttentionChange:null,
    _pendingWrite:null,_pendingWriteAuth:null,_lastWriteOutcome:null,_lastWriteDetail:'',_refreshStage:'',_lastLoadedPlans:null,
    _pendingDocPrefill:null,_docUpdateSourceId:null,_docUpdateLock:null,_troubleCtx:null,_returnFromTrouble:null,
    _connCheck:null,_lastSystem:null,_lastSearchSnap:null,cardDraft:null,_cardPreviewSeq:0,_cardPreviewTimer:0,
    _inboxData:null,_inboxResult:null,_modal:null,_modalReturnFocus:null,
    catalog:{epoch:'e1',create:true,entries:[{id:'local',name:'Local',space:'default'}]},
    info:{id:'default',name:'主记忆',operator:true,paused:false,collect:true,discovery:{enabled:false,reports:[]},cursor:0,
      attention:{context:true,goals:true,cards:true,preferences:true},counts:[],spaces:[{id:'default',name:'主记忆'}],retired:[],groups:{},
      cfg:{atlas:{embedded:3000,full:5000},resources:{online:0,keep:300,timeout:165000,queryTimeout:4500,batch:8,context:8192,reserve:4096,coreBytes:3584},recall:{tokens:1600},reflection:{daily:5}}},
    abort:new AbortController(),followSession:false,
    el:{querySelectorAll:()=>[],host:{attrs:{},setAttribute(){}}},
    $:sel=>({'.toast':toast,'.bar':bar,'.statstrip':strip,'main':main,'#detail':detail,'.shell':shell,'#version':ver,
      '#hui-modal':modal,'#hui-modal-check':check,'#hui-modal-confirm':confirmBtn,
      '#ev-claim':evClaim,'#ev-body':evBody,'#ev-kind':evKind})[sel]||null,
    ...overrides});
  return {d,toast,main,detail,shell,modal,check,confirmBtn,cancelBtn,evClaim,evBody,evKind};
}
const okJson=obj=>new Response(JSON.stringify(obj),{status:200,headers:{'Content-Type':'application/json'}});
const mockFetch=lib=>async(_u,init)=>{
  const body=JSON.parse(init.body);
  if(body.op==='libraries')return okJson({epoch:'e1',create:true,entries:[{id:'local',name:'Local',space:'default'}]});
  if(body.op==='evidence-candidate')return okJson(await panel(lib,body.op,body.args,{operator:true}));
  return okJson(await direct(lib,body.op,body.args,{operator:true}));
};

test('P2-1：记忆库四层清单与顶部概览（可用主题/待你过目/已归档），记忆单元不含原文资料',async t=>{
  const {lib,s}=lab(t);
  const unit=put(s,'周报截止日','周报截止日是每周五。');
  const pend=remember(s,{kind:'fact',claim:'待核事项',body:'待核事项：演练前核对。'}).item;
  s.add({kind:'core',claim:'语气',body:'语气平静。',source:'reviewer',status:'fixed',zone:'memory'});
  const card=approvedCard(s,[unit.id],'周报主题');
  ingest(s,{source:'weekly.md',title:'周报约定',body:'# 交付\n周报截止日是每周五。\n提交方式是邮件。'},'external');

  const units=await direct(lib,'list',{group:'memory',layer:'units'});
  assert.ok(units.rows.every(r=>['fact','preference','lesson','experience','hypothesis'].includes(r.kind)));
  assert.ok(units.rows.some(r=>r.id===unit.id));
  assert.ok(units.rows.some(r=>r.id===pend.id));
  const docs=await direct(lib,'list',{group:'memory',layer:'docs'});
  assert.ok(docs.rows.every(r=>['document','passage','knowledge'].includes(r.kind)));
  const persona=await direct(lib,'list',{group:'memory',layer:'persona'});
  assert.ok(persona.rows.every(r=>r.kind==='core'));
  assert.ok(persona.rows.some(r=>r.kind==='core'));
  const cards=await direct(lib,'list',{group:'memory',layer:'cards'});
  assert.ok(cards.rows.some(r=>r.id===card.id));
  assert.ok(units.overview.cards>=1);
  assert.ok(units.overview.pending>=1);
  assert.ok(units.overview.layers.units>=2&&units.overview.layers.docs>=2&&units.overview.layers.persona>=1);
});

test('P2-2：从证据提炼待核候选，保留原句、上下文、时态与说话人；依据失效后不能确认',async t=>{
  const {lib,s}=lab(t);
  ingest(s,{source:'reply-history',title:'会话回答',body:'以前周报截止日是周四，现在改为每周五。'},'internal');
  const passage=s.list("kind='passage'"),knowledge=s.list("kind='knowledge'");
  assert.ok(passage.length&&knowledge.length);
  const k=knowledge[0],p=passage[0];
  const pk=await direct(lib,'evidence-preview',{id:k.id,version:k.version});
  assert.equal(pk.onlyRaw,false);
  assert.ok(pk.quote.length>0&&pk.context.length>0);
  assert.equal(pk.tense,'past');
  assert.equal(pk.speaker.value,'assistant');
  assert.equal(pk.speaker.known,true);
  const pp=await direct(lib,'evidence-preview',{id:p.id,version:p.version});
  assert.equal(pp.onlyRaw,true);
  assert.match(pp.note,/只有相关原文/);
  const made=await panel(lib,'evidence-candidate',{id:k.id,version:k.version,kind:'fact',claim:'周报历史约定',body:'以前周报截止日是周四。'},{operator:true});
  assert.equal(made.item.status,'pending');
  assert.equal(made.item.zone,'memory');
  assert.equal(made.item.extra.fromEvidence.tense,'past');
  assert.equal(made.item.extra.fromEvidence.speaker,'assistant');
  assert.equal(made.item.extra.fromEvidence.speakerKnown,true);
  assert.ok(made.item.extra.fromEvidence.quote.includes('以前周报截止日是周四'));
  assert.ok(made.item.extra.fromEvidence.context.includes('现在改为每周五'));
  const item=inbox(s).memories.find(x=>x.id===made.item.id);
  assert.ok(item&&item.allowed===true);
  const approved=await panel(lib,'review-batch',{items:[{id:made.item.id,version:made.item.version,action:'confirm'}]},{operator:true});
  assert.equal(approved.results[0].ok,true);
  assert.equal(s.item(made.item.id).status,'active');
  assert.equal(s.item(made.item.id).extra.fromEvidence.onlyRaw,false);

  // 从只有原文的片段也可生成候选，但明确保留 onlyRaw 标记并在确认前检查依据有效性。
  const rawMade=await panel(lib,'evidence-candidate',{id:p.id,version:p.version,kind:'fact',claim:'原文片段候选',body:p.body},{operator:true});
  assert.equal(rawMade.item.extra.fromEvidence.onlyRaw,true);
  assert.match(rawMade.item.extra.fromEvidence.speakerLabel,/助手|未标注/);
  s.update(p.id,p.version,{status:'archived'},'test');
  const blocked=await panel(lib,'review-batch',{items:[{id:rawMade.item.id,version:rawMade.item.version,action:'confirm'}]},{operator:true});
  assert.equal(blocked.results[0].ok,false);
  assert.equal(s.item(rawMade.item.id).status,'pending');
  // 原句/上下文/时态/说话人仍完整保留，不因来源失效而丢失。
  const kept=s.item(rawMade.item.id).extra.fromEvidence;
  assert.ok(kept.quote&&kept.context&&kept.tense&&kept.speakerLabel);
});

test('P2-3：星海默认聚合证据、图例与图层开关；悬停 claim 不再截断',async t=>{
  const {lib,s}=lab(t);
  const long='很长的主题句'.repeat(40);
  const unit=put(s,'长句记忆',long+'。');
  const short=put(s,'短句记忆','短句记忆正文。');
  const card=approvedCard(s,[short.id],'短句主题');
  ingest(s,{source:'doc.md',title:'资料标题',body:'资料原文包含一条规则。'},'external');
  const {Desk}=loadDesk(mockFetch(lib));
  const h=makeDesk(Desk,{page:'atlas'});
  const html=await h.d.mapMarkup();
  assert.ok(html.includes('data-testid="atlas-legend"'));
  assert.ok(html.includes('图例与图层'));
  assert.ok(html.includes('data-act="atlasLayer"'));
  assert.ok(html.includes('默认聚合证据'));
  const kindsOn=h.d.g.nodes.map(n=>n.kind);
  assert.ok(kindsOn.includes('fact'));
  assert.ok(kindsOn.includes('card'));
  assert.equal(kindsOn.includes('passage'),false);
  assert.equal(kindsOn.includes('knowledge'),false);
  assert.equal(kindsOn.includes('document'),false);
  assert.equal(kindsOn.includes('entity'),false);
  assert.ok(h.d.g.hiddenCount>=1);
  assert.equal(h.d.g.nodes.find(n=>n.id===unit.id).claim,unit.claim);
  assert.ok(h.d.g.edges.every(e=>h.d.g.nodes.some(n=>n.id===e.src)&&h.d.g.nodes.some(n=>n.id===e.dst)));

  await h.d.action('atlasLayer',{key:'passage'});
  assert.ok(h.d.g.nodes.some(n=>n.kind==='passage'));
  await h.d.action('atlasLayer',{key:'knowledge'});
  assert.ok(h.d.g.nodes.some(n=>n.kind==='knowledge'));
});

test('P2-4：记忆库页面渲染四层入口与顶部概览，并可切换人格/主题卡/原文资料分区',async t=>{
  const {lib,s}=lab(t);
  const unit=put(s,'周报截止日','周报截止日是每周五。');
  s.add({kind:'core',claim:'人格语气',body:'语气平静，先给结论。',source:'reviewer',status:'fixed',zone:'memory'});
  const card=approvedCard(s,[unit.id],'周报主题');
  ingest(s,{source:'weekly.md',title:'周报约定',body:'# 交付\n周报截止日是每周五。'},'external');
  const {Desk}=loadDesk(mockFetch(lib));
  const h=makeDesk(Desk,{page:'memory'});
  await h.d.refresh();
  const first=h.main.innerHTML;
  assert.ok(first.includes('data-testid="mem-layers"'));
  assert.ok(first.includes('data-testid="mem-overview"'));
  assert.ok(first.includes('可用主题'));
  assert.ok(first.includes('待你过目'));
  assert.ok(first.includes('已归档'));
  assert.ok(first.includes('记忆库 · 记忆单元'));
  assert.ok(first.includes('原文资料'));
  assert.equal(h.d.memLayer,'units');

  await h.d.action('memLayer','persona');
  assert.equal(h.d.memLayer,'persona');
  assert.ok(h.main.innerHTML.includes('记忆库 · 人格'));
  assert.ok(h.main.innerHTML.includes('人格语气'));
  await h.d.action('memLayer','cards');
  assert.ok(h.main.innerHTML.includes('记忆库 · 主题卡'));
  assert.ok(h.main.innerHTML.includes(card.claim));
  await h.d.action('memLayer','docs');
  assert.ok(h.main.innerHTML.includes('记忆库 · 原文资料'));
  assert.ok(h.main.innerHTML.includes('周报约定'));
});

test('P2-5：详情页从原文片段打开证据提炼弹窗，明确提示只有相关原文并提交待核候选',async t=>{
  const {lib,s}=lab(t);
  ingest(s,{source:'reply-history',title:'会话回答',body:'以前周报截止日是周四。'},'internal');
  const p=s.list("kind='passage'")[0];
  const {Desk}=loadDesk(mockFetch(lib));
  const h=makeDesk(Desk,{page:'memory'});
  await h.d.refresh();
  h.d.currentDetail={x:p,library:'local',space:'default'};
  await h.d.action('evidenceCandidate',{id:p.id,version:p.version});
  assert.equal(h.modal.hidden,false);
  assert.ok(h.modal.innerHTML.includes('只有相关原文'));
  assert.ok(h.modal.innerHTML.includes('说话人'));
  assert.ok(h.modal.innerHTML.includes('时态'));
  h.evClaim.value='历史周报约定';
  h.evBody.value='以前周报截止日是周四。';
  h.evKind.value='fact';
  await h.d.action('modalConfirm',{});
  assert.equal(h.modal.hidden,true);
  const made=s.list("kind='fact' AND json_extract(data,'$.zone')='memory' AND json_extract(data,'$.status')='pending'")
    .find(x=>x.claim==='历史周报约定');
  assert.ok(made);
  assert.equal(made.extra.fromEvidence.onlyRaw,true);
  assert.equal(made.extra.fromEvidence.tense,'past');
  assert.equal(made.extra.fromEvidence.speaker,'assistant');
});
test('3.17 星海图层收起，跨实例记住本库本空间选择',async t=>{
  const {lib,s}=lab(t);
  ingest(s,{source:'demo.md',title:'手册',body:'开馆日是周四。'},'external');
  const {Desk}=loadDesk(mockFetch(lib));
  const h=makeDesk(Desk,{page:'atlas'});
  const first=await h.d.mapMarkup();
  assert.ok(first.includes('<details class="mapfoot"'));
  h.d.refresh=async()=>{};
  await h.d.action('atlasLayer',{key:'passage'});
  const again=makeDesk(Desk,{page:'atlas'}).d;
  await again.mapMarkup();
  assert.ok(again.g.nodes.some(x=>x.kind==='passage'));
  again.space='other';
  again.req=h.d.req.bind(h.d);
  await again.mapMarkup();
  assert.ok(!again.g.nodes.some(x=>x.kind==='passage'));
});
test('3.17 资料默认全宽，选择后展开，可收起，正文不再用作标题',async t=>{
  const {lib,s}=lab(t);
  ingest(s,{source:'demo.md',title:'手册',body:'开馆日是周四。'},'external');
  const {Desk}=loadDesk(mockFetch(lib));
  const h=makeDesk(Desk,{page:'docs'});
  await h.d.refresh();
  assert.ok(h.main.innerHTML.includes('split list-only'));
  assert.equal(h.detail.innerHTML,'');
  const x=s.list("kind='passage'")[0];
  await h.d.inspect(x.id);
  assert.ok(h.detail.innerHTML.includes('收起详情'));
  assert.ok(!h.detail.innerHTML.includes('<h2 class="body">开馆日是周四。'));
  await h.d.action('closeMemDetail',{});
  assert.equal(h.d.memDetailOpen,false);
});
