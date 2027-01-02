import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,mkdtempSync,mkdirSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createServer} from 'node:http';
import vm from 'node:vm';
import {Fleet,initialize} from '../../lib/evo/fleet.mjs';
import {Library} from '../../lib/evo/db.mjs';
import {routes} from '../../lib/evo/http.mjs';
import {api} from './panel-api.mjs';
import {remember} from '../../lib/evo/memory.mjs';
import {goals} from '../../lib/evo/brain.mjs';
import {ingest} from '../../lib/evo/docs.mjs';
import {lab} from './helpers.mjs';

function loadDeskEnv(fetchImpl, confirmImpl=()=>true){
  const scene=readFileSync(new URL('../../lib/ui/03-scene.js',import.meta.url),'utf8');
  const wb=readFileSync(new URL('../../lib/evo/workbench.js',import.meta.url),'utf8');
  const pages=readFileSync(new URL('../../lib/evo/pages.js',import.meta.url),'utf8');
  const libs=readFileSync(new URL('../../lib/evo/libraries.js',import.meta.url),'utf8');
  const journal=readFileSync(new URL('../../lib/evo/journal.js',import.meta.url),'utf8');
  const dash=readFileSync(new URL('../../lib/evo/dashboard.js',import.meta.url),'utf8');
  const panels=readFileSync(new URL('../../lib/evo/panels.js',import.meta.url),'utf8');
  const map=readFileSync(new URL('../../lib/evo/map.js',import.meta.url),'utf8');
  const cssText=readFileSync(new URL('../../lib/evo/style.css',import.meta.url),'utf8');
  const sceneFns=scene.slice(scene.indexOf('function hashSeed'),scene.indexOf('class Scene3D'));
  const store=new Map();
  const ctx={
    fetch:fetchImpl,AbortController,DOMException,Error,URLSearchParams,crypto:globalThis.crypto,
    location:{search:'',hash:'',pathname:'/'},
    sessionStorage:{getItem:()=>'',setItem:()=>{}},
    localStorage:{getItem:k=>store.has(k)?store.get(k):null,setItem:(k,v)=>store.set(k,String(v))},
    history:{replaceState:()=>{}},setTimeout,clearTimeout,setInterval,clearInterval,css:cssText,
    document:{hidden:false,createElement:()=>({})},
    prompt:()=>null,confirm:confirmImpl,
    edgeName:k=>k,
  };
  const mod=vm.runInNewContext(`
    const module={exports:{}},React=null;
    ${sceneFns}
    ${wb}
    ${pages}
    ${libs}
    ${journal}
    ${dash}
    ${panels}
    ${map}
    ({Desk,apply,mount,hubPoint,layout3d,computeOrreryLayout});
  `,ctx);
  return {...mod,scene,store};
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

function makeDesk(Desk, overrides={}){
  const toast={classList:makeClassList(),textContent:''};
  const bar={innerHTML:'',querySelector:()=>null};
  const strip={innerHTML:'',querySelector:()=>null};
  const main={innerHTML:'',classList:makeClassList(),querySelector:()=>null};
  const detail={innerHTML:'',hidden:true,querySelector:()=>null,scrollIntoView(){}};
  const addCard={hidden:true,open:false,scrollIntoView(){}};
  const addGoal={hidden:true,open:false,scrollIntoView(){}};
  const cardCount={textContent:'0'};
  const cardSelected={innerHTML:''};
  const cardCandidates={innerHTML:''};
  const cardPickerQ={value:''};
  const followPill={className:'follow-pill active',dataset:{},textContent:''};
  const splitEl={classList:makeClassList(['split'])};
  const shellEl={clientWidth:1280,classList:makeClassList(['shell']),attrs:{},setAttribute(k,v){this.attrs[k]=v}};
  const ver={textContent:''};
  const d=Object.create(Desk.prototype);
  Object.assign(d,{
    rev:1,embedded:true,library:null,space:'default',edit:true,page:'brain',theme:'starfield',
    brainMode:'strata',atlasMode:'galaxy',atlasSpin:false,evoTab:'discover',settingsTab:'semantic',
    memDetailOpen:false,pulseTrace:null,followSession:true,hostSessionId:null,boundSessionId:null,
    boundTarget:null,pendingAutoSwitch:null,_followTimer:0,_followBusy:false,cardDraft:null,
    filter:{},map:{},rows:[],views:new Map(),traceTrail:[],traceCtx:null,focusPlanId:null,
    lastAttentionChange:null,_pendingWrite:null,_pendingWriteAuth:null,_lastWriteOutcome:null,_lastWriteDetail:'',_refreshStage:'',_lastLoadedPlans:null,
    _pendingDocPrefill:null,_docUpdateSourceId:null,_docUpdateLock:null,
    _troubleCtx:null,_returnFromTrouble:null,_connCheck:null,_lastSystem:null,_lastSearchSnap:null,
    catalog:null,info:null,abort:new AbortController(),
    el:{querySelectorAll:()=>[],host:{attrs:{},setAttribute(k,v){this.attrs[k]=v}}},
    $:sel=>({
      '.toast':toast,'.bar':bar,'.statstrip':strip,'main':main,'#detail':detail,'#add-card':addCard,'#add':addGoal,
      '#card-pick-count':cardCount,'#card-selected':cardSelected,'#card-candidates':cardCandidates,'#card-picker-q':cardPickerQ,
      '.follow-pill':followPill,'.split':splitEl,'.shell':shellEl,'#version':ver
    })[sel]||null,
    ...overrides
  });
  return {d,toast,bar,strip,main,detail,addCard,addGoal,cardCount,cardSelected,cardCandidates,cardPickerQ,followPill};
}

function makeDualFleet(t, roleSpace='whalefall', roleSpaceName='鲸落'){
  const root=mkdtempSync(join(tmpdir(),'hui-neon298-'));
  const entries=[
    {id:'project',name:'Project',workspace:join(root,'ws-project'),space:'default'},
    {id:'role',name:'Role',workspace:join(root,'ws-role'),space:roleSpace}
  ];
  for(const e of entries)mkdirSync(e.workspace,{recursive:true});
  initialize(root,entries,(entry,dest)=>{
    const lib=new Library(dest);
    try{if(entry.space!=='default')lib.create(entry.space,roleSpaceName)}
    finally{lib.close()}
  });
  const fleet=new Fleet(root);
  t.after(()=>{fleet.close();rmSync(root,{recursive:true,force:true})});
  return {root,fleet,entries,p:fleet.select('project').space('default'),r:fleet.select('role').space(roleSpace)};
}

async function startEmbeddedServer(t, fleet, getActive){
  const table=routes(fleet,{writable:true,embedded:true,getActive});
  const server=createServer(async(req,res)=>{
    const route=table.find(r=>r.path===req.url.split('?')[0]);
    if(!route){res.writeHead(404);return res.end()}
    return route.handler(req,res);
  });
  await new Promise((ok,fail)=>server.on('error',fail).listen(0,'127.0.0.1',ok));
  t.after(()=>server.close());
  return 'http://127.0.0.1:'+server.address().port;
}

test('298-1：3D 旋转星海与恒星旋绕系具备全向 3D 体积深度，360° 侧视不塌成平面',()=>{
  const {hubPoint,layout3d,computeOrreryLayout,scene}=loadDeskEnv(async()=>new Response('{}'));

  // 构造 6 个主题分区、60 个星点
  const regions=Array.from({length:6},(_,ri)=>({
    key:'r'+ri,hubId:'hub:r'+ri,color:'#7dd3fc',size:10,
    ids:Array.from({length:10},(__,mi)=>`n-${ri}-${mi}`)
  }));
  const nodes=regions.flatMap(r=>r.ids.map(id=>({id})));
  const regionOf=new Map(regions.flatMap(r=>r.ids.map(id=>[id,r])));
  const hubPos=new Map([['hub:main',{x:0,y:0,z:0}]]);
  regions.forEach((r,i)=>hubPos.set(r.hubId,hubPoint(i,regions.length,135+11*regions.length)));
  const all=nodes.concat({id:'hub:main'},regions.map(r=>({id:r.hubId})));
  const galaxyPos=layout3d(all,[],null,{regionOf,hubPos});
  const orrery=computeOrreryLayout(nodes,regions);

  const checkVolumetric=(pos,label)=>{
    let minX=Infinity,maxX=-Infinity,minY=Infinity,maxY=-Infinity,minZ=Infinity,maxZ=-Infinity;
    for(let i=0;i<pos.length;i+=3){
      const x=pos[i],y=pos[i+1],z=pos[i+2];
      assert.ok(Number.isFinite(x)&&Number.isFinite(y)&&Number.isFinite(z),label+' 含非法坐标');
      minX=Math.min(minX,x);maxX=Math.max(maxX,x);
      minY=Math.min(minY,y);maxY=Math.max(maxY,y);
      minZ=Math.min(minZ,z);maxZ=Math.max(maxZ,z);
    }
    const sx=maxX-minX,sy=maxY-minY,sz=maxZ-minZ;
    // X/Y/Z 三轴跨度都必须充实，杜绝薄饼平面
    assert.ok(sz/sx>0.55,`${label} Z/X 纵深比过扁: ${(sz/sx).toFixed(2)}`);
    assert.ok(sy/sx>0.50,`${label} Y/X 纵深比过扁: ${(sy/sx).toFixed(2)}`);

    // 在 0°/45°/90°/135° 四组侧视自转角下，二维投影宽高比均不能塌成窄带
    for(const yaw of [0,Math.PI/4,Math.PI/2,3*Math.PI/4]){
      let pMinX=Infinity,pMaxX=-Infinity,pMinY=Infinity,pMaxY=-Infinity;
      const tilt=0.34;
      for(let i=0;i<pos.length;i+=3){
        const x=pos[i],y=pos[i+1],z=pos[i+2];
        const rx=x*Math.cos(yaw)+z*Math.sin(yaw);
        const rz=z*Math.cos(yaw)-x*Math.sin(yaw);
        const ry=y*Math.cos(tilt)-rz*Math.sin(tilt);
        pMinX=Math.min(pMinX,rx);pMaxX=Math.max(pMaxX,rx);
        pMinY=Math.min(pMinY,ry);pMaxY=Math.max(pMaxY,ry);
      }
      const ratio=(pMaxY-pMinY)/Math.max(1,pMaxX-pMinX);
      assert.ok(ratio>0.48,`${label} 在 yaw=${yaw.toFixed(2)} 投影扁平度=${ratio.toFixed(2)}`);
    }
  };
  checkVolumetric(galaxyPos,'3D旋转星海');
  checkVolumetric(orrery.positions,'恒星旋绕系');
  // 恒星旋绕系主恒星固定原点且轨道倾角具多样性
  const mainIdx=nodes.length;
  assert.deepEqual([orrery.positions[mainIdx*3],orrery.positions[mainIdx*3+1],orrery.positions[mainIdx*3+2]],[0,0,0]);
  assert.ok(new Set(orrery.orbits.map(o=>o.tiltX.toFixed(2))).size>=4);
  // 默认相机与复位角改为立体 3/4 俯视视角
  assert.match(scene,/this\.rot = \{ x: 0\.34, y: 0\.52 \}/);
});

test('298-2：会话实时跟随已有绑定不重绑，服务端校验会话/库/空间，切换清旧态并拦截迟到回包',async t=>{
  const {fleet,entries,p,r}=makeDualFleet(t,'whalefall','鲸落');
  remember(p,{kind:'fact',claim:'Project事实',body:'属于项目库'},true);
  remember(r,{kind:'fact',claim:'Role事实',body:'属于角色库鲸落空间'},true);
  // 预先真实绑定两个会话
  fleet.bind({id:'sess-project',header:{cwd:entries[0].workspace}});
  fleet.bind({id:'sess-role',header:{cwd:entries[1].workspace}});

  // resolve 仅读不重绑：未知会话返回 null 且 bindings.db 行数不变
  const beforeBindCount=fleet.sessions.prepare('SELECT count(*) n FROM bindings').get().n;
  assert.equal(fleet.resolve('sess-unknown'),null);
  assert.equal(fleet.sessions.prepare('SELECT count(*) n FROM bindings').get().n,beforeBindCount);
  assert.deepEqual(fleet.resolve('sess-role'),{library:'role',space:'whalefall',sessionId:'sess-role'});

  let runtimeActive={sessionId:'sess-role',library:'role',space:'whalefall',seq:1,at:1767080000};
  const origin=await startEmbeddedServer(t,fleet,()=>runtimeActive);

  // 服务端强校验：用 Role 会话请求 Project 库 或 请求 Role 的非绑定空间 default 均必须被拒
  const post=body=>fetch(origin+'/hui-memory/evo',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}).then(async res=>({status:res.status,data:await res.json()}));
  const badLib=await post({op:'summary',library:'project',epoch:fleet.epoch,sessionId:'sess-role',args:{space:'default'}});
  assert.equal(badLib.status,400);
  const badSpace=await post({op:'summary',library:'role',epoch:fleet.epoch,sessionId:'sess-role',args:{space:'default'}});
  assert.equal(badSpace.status,400);
  assert.match(badSpace.data.error,/空间不匹配/);
  const goodRole=await post({op:'summary',library:'role',epoch:fleet.epoch,sessionId:'sess-role',args:{space:'whalefall'}});
  assert.equal(goodRole.status,200);
  assert.equal(goodRole.data.id,'whalefall');

  // 前端 Desk 首次挂载自动跟随当前活跃会话 Role / whalefall(鲸落)
  const sentPayloads=[];
  const {Desk}=loadDeskEnv((url,init)=>{
    const body=JSON.parse(init.body);
    sentPayloads.push(body);
    return fetch(origin+url,init);
  });
  const h=makeDesk(Desk,{page:'brain'});
  t.after(()=>h.d.dispose());
  await h.d.refresh();
  assert.equal(h.d.library,'role');
  assert.equal(h.d.space,'whalefall');
  assert.equal(h.d.boundSessionId,'sess-role');
  assert.ok(h.bar.innerHTML.includes('跟随对话'));
  assert.ok(sentPayloads.some(b=>b.op==='summary'&&b.library==='role'&&b.sessionId==='sess-role'&&b.args.space==='whalefall'));

  // 模拟用户在 Role 留下详情与主题卡草稿，然后当前对话切换到 Project 会话 -> 自动跟随并彻底清空旧态
  h.d.cardDraft={ids:['stale-id'],items:new Map(),candidates:[]};
  h.d.banner={tone:'ok',library:'role',space:'whalefall',title:'旧提示',body:'旧正文'};
  runtimeActive={sessionId:'sess-project',library:'project',space:'default',seq:2,at:1767080010};
  await h.d.pollActiveSession(true);
  assert.equal(h.d.library,'project');
  assert.equal(h.d.space,'default');
  assert.equal(h.d.boundSessionId,'sess-project');
  assert.equal(h.d.cardDraft,null);
  assert.equal(h.d.banner,null);

  // 编辑输入时自动跟随不强行抢切，暂存 pendingAutoSwitch
  let editingNow=true;
  h.d.isEditingScope=()=>editingNow;
  runtimeActive={sessionId:'sess-role',library:'role',space:'whalefall',seq:3,at:1767080020};
  await h.d.pollActiveSession(true);
  assert.equal(h.d.library,'project');
  assert.equal(h.d.pendingAutoSwitch?.library,'role');
  editingNow=false;
  await h.d.action('applyPendingFollow',{});
  assert.equal(h.d.library,'role');
  assert.equal(h.d.space,'whalefall');

  // 手动切换回 Project 时进入手动浏览模式（不再带 Role 的 sessionId，且切库自动采用目标库配置空间）
  await h.d.switchContext('project',null,{follow:false});
  assert.equal(h.d.library,'project');
  assert.equal(h.d.space,'default');
  assert.equal(h.d.followSession,false);
  assert.equal(h.d.boundSessionId,null);
  const lastSummary=sentPayloads.findLast(b=>b.op==='summary'&&b.library==='project');
  assert.equal(lastSummary.sessionId,undefined);
});

test('298-3：跨库人格严格隔离（仅 Role 有旧核 / 两库各有旧核 / 确认途中快切拦截）',async t=>{
  for(const both of [false,true]){
    const {fleet,p,r}=makeDualFleet(t,'whalefall','鲸落');
    r.add({id:'@core',kind:'core',claim:'Role旧核',body:'仅限角色库的人格',source:'legacy',status:'fixed'});
    if(both)p.add({id:'@core',kind:'core',claim:'Project旧核',body:'仅限项目库的人格',source:'legacy',status:'fixed'});
    const origin=await startEmbeddedServer(t,fleet,()=>null);

    const {Desk}=loadDeskEnv((url,init)=>fetch(origin+url,init),()=>true);
    const h=makeDesk(Desk,{page:'brain',followSession:false});
    t.after(()=>h.d.dispose());
    h.d.library='role';h.d.space='whalefall';
    await h.d.refresh();
    assert.equal(h.d.info.legacyCore,true);
    assert.ok(h.main.innerHTML.includes('Role / 鲸落'));
    // 打开 Role @core 详情并核准
    await h.d.inspect('@core',false);
    await h.d.saveManual({action:'core',id:'@core',version:1,body:'Role已核准人格',library:'role',space:'whalefall'});
    assert.equal(r.item('@core').source,'reviewer');
    assert.equal(r.item('@core').version,2);

    // 切到 Project 核对：仅 Role 有旧核时 Project 无待审；两库各有旧核时 Project 保持自身独立 v1 legacyCore，绝不串改也不隐藏真待审
    await h.d.switchContext('project',null,{follow:false});
    assert.equal(h.d.library,'project');
    assert.equal(h.d.space,'default');
    assert.equal(h.d.info.legacyCore,both);
    if(both){
      assert.equal(p.item('@core').source,'legacy');
      assert.equal(p.item('@core').version,1);
      assert.equal(p.item('@core').body,'仅限项目库的人格');
      assert.ok(h.main.innerHTML.includes('Project / 主记忆 存在本库独立的未核准旧人格'));
    }else{
      assert.equal(p.item('@core'),null);
      assert.equal(h.main.innerHTML.includes('存在本库独立的未核准旧人格'),false);
    }
    const pReview=await api(fleet.select('project'),'review',{space:'default'},{operator:true});
    assert.equal(pReview.plans.length,0);
  }

  // 确认弹窗期间发生快切库 -> saveManual 与 proposal 均严格拦截，绝不跨库错写
  const {fleet,p,r}=makeDualFleet(t,'whalefall','鲸落');
  r.add({id:'@core',kind:'core',claim:'Role旧核',body:'Role内容',source:'legacy',status:'fixed'});
  p.add({id:'@core',kind:'core',claim:'Project旧核',body:'Project原内容',source:'legacy',status:'fixed'});
  const origin=await startEmbeddedServer(t,fleet,()=>null);

  let deskRef=null;
  const {Desk}=loadDeskEnv((url,init)=>fetch(origin+url,init),()=>{
    // 模拟用户在 confirm 弹窗期间发生会话/切库
    deskRef.library='project';deskRef.space='default';deskRef.rev++;
    return true;
  });
  const h=makeDesk(Desk,{page:'brain',followSession:false});
  deskRef=h.d;
  t.after(()=>h.d.dispose());
  h.d.library='role';h.d.space='whalefall';
  await h.d.refresh();
  await h.d.inspect('@core',false);
  await assert.rejects(()=>h.d.saveManual({action:'core',id:'@core',version:1,body:'试图误写',library:'role',space:'whalefall'}),/已切换/);
  assert.equal(p.item('@core').body,'Project原内容');
  assert.equal(p.item('@core').source,'legacy');
  // proposal 跨库也必须被拦截
  await assert.rejects(()=>h.d.submit('proposal',{library:'role',space:'whalefall',kind:'core',target:'@core',version:'1',text:'跨库提案'}),/已切换/);
  assert.equal((await api(fleet.select('project'),'review',{space:'default'},{operator:true})).plans.length,0);
});

test('298-4：大脑中枢主题卡直接添加入口（仅列本空间有效本地记忆，支持多选提炼、撤销与切库清空）',async t=>{
  const {lib,s}=lab(t);
  const m1=remember(s,{kind:'preference',claim:'汇报先结论',body:'每周汇报先说结论再展开风险'},true).item;
  const m2=remember(s,{kind:'fact',claim:'周报周五截止',body:'周报固定在每周五下午提交'},true).item;
  goals(s,'长期目标不可作为主题卡依据');
  ingest(s,{title:'外部文档',source:'ext.md',body:'外部文档原文不可直接作为主题卡依据'});
  s.add({id:'@core',kind:'core',claim:'核心人格',body:'已核准人格不可作为主题卡依据',source:'reviewer',status:'fixed'});

  const okJson=obj=>new Response(JSON.stringify(obj),{status:200,headers:{'Content-Type':'application/json'}});
  const {Desk}=loadDeskEnv(async(_u,init)=>{
    const body=JSON.parse(init.body);
    if(body.op==='libraries')return okJson({epoch:'e1',create:false,entries:[{id:'project',name:'Project',space:'default'}]});
    return okJson(await api(lib,body.op,body.args,{operator:true}));
  },()=>true);

  const h=makeDesk(Desk,{page:'brain',followSession:false,library:'project',space:'default'});
  t.after(()=>h.d.dispose());
  await h.d.refresh();

  // 大脑中枢必须可见「＋ 提炼主题卡」入口与 #add-card 表单
  assert.ok(h.main.innerHTML.includes('＋ 提炼主题卡'));
  assert.ok(h.main.innerHTML.includes('id="add-card"'));
  assert.ok(h.main.innerHTML.includes('data-op="distill"'));

  // 打开提炼面板 -> 自动加载本空间可提炼记忆，严格过滤掉 goal/document/core
  await h.d.action('addCard',{});
  assert.equal(h.addCard.hidden,false);
  const candIds=h.d.cardDraft.candidates.map(x=>x.id);
  assert.ok(candIds.includes(m1.id)&&candIds.includes(m2.id));
  assert.equal(candIds.includes('@core'),false);
  assert.equal(h.d.cardDraft.candidates.some(x=>['goal','document','core'].includes(x.kind)),false);

  // 选入两条记忆并提交提炼
  await h.d.action('cardPick',{id:m1.id,claim:m1.claim,kind:m1.kind,version:m1.version});
  await h.d.action('cardPick',{id:m2.id,claim:m2.claim,kind:m2.kind,version:m2.version});
  assert.equal(h.cardCount.textContent,'2');
  const ids=[m1.id,m2.id],topic='周报与汇报习惯';
  const preview=await api(lib,'card-preview',{ids,topic},{operator:true});
  h.d.cardDraft.preview={...preview,_ids:ids,_topic:topic};
  await h.d.submit('distill',{library:'project',space:'default',topic,approve:true});

  // 验证真实生成主题卡，包含 2 条依据，并可通过撤销提炼安全回滚
  const cards=s.list("kind='card' AND status='active'");
  assert.equal(cards.length,1);
  assert.equal(cards[0].claim,'周报与汇报习惯');
  assert.equal(cards[0].evidence.length,2);
  assert.ok(h.d.banner?.title.includes('主题卡已提炼'));
  assert.equal(h.d.cardDraft,null);

  await h.d.action('undoCard',{id:cards[0].id,version:cards[0].version});
  assert.equal(s.item(cards[0].id).status,'archived');
  assert.equal(s.item(m1.id).status,'active');
});

test('298-5：未绑定会话阻断沿用旧权限、编辑期切会话保留原 sessionId、快速连切拦截迟到回包、80+不可提炼项不漏有效记忆',async t=>{
  const {fleet,entries,p,r}=makeDualFleet(t,'whalefall','鲸落');
  p.add({id:'@core',kind:'core',status:'fixed',claim:'Project旧核',body:'Project旧核',source:'legacy'});
  r.add({id:'@core',kind:'core',status:'fixed',claim:'Role旧核',body:'Role旧核',source:'legacy'});
  fleet.bind({id:'sid-project',header:{cwd:entries[0].workspace}});
  fleet.bind({id:'sid-role',header:{cwd:entries[1].workspace}});

  // 1) 近 81 条均为不可提炼 goal 时，lookup({ q: '', distill: true }) 仍能命中更早的有效本地记忆
  const oldFact=p.add({kind:'fact',claim:'更早可用记忆',body:'用于主题卡提炼',at:1000,status:'active'});
  for(let i=0;i<81;i++)p.add({kind:'goal',claim:'新目标'+i,body:'不可提炼目标',status:'active'});
  const hitByQ=await api(p.library,'lookup',{q:'更早可用',distill:true},{operator:true});
  assert.equal(hitByQ.length,1);
  assert.equal(hitByQ[0].id,oldFact.id);
  const hitEmpty=await api(p.library,'lookup',{q:'',distill:true},{operator:true});
  assert.equal(hitEmpty.some(v=>v.id===oldFact.id),true);

  const origin=await startEmbeddedServer(t,fleet,()=>null);
  const seen=[],hooks={};
  const {Desk}=loadDeskEnv(async(url,init)=>{
    const body=JSON.parse(init.body);seen.push(body);
    const res=await fetch(origin+url,init);
    if(hooks.wait&&body.op==='active-session')await hooks.wait;
    return res;
  },()=>true);

  const makeBoundRoleDesk=()=>{
    const h=makeDesk(Desk,{page:'brain',followSession:true,catalog:{...fleet.list()},info:{name:'鲸落'}});
    t.after(()=>h.d.dispose());
    h.d.hostSessionId='sid-role';
    h.d.applyActiveSession({bound:true,...fleet.resolve('sid-role')},{initial:true});
    h.d.currentDetail={library:'role',space:'whalefall',x:r.item('@core')};
    return h;
  };

  // 2) 切入未绑定会话：严禁沿用旧 Role 会话修改人格
  {
    const h=makeBoundRoleDesk();
    h.d.hostSessionId='sid-unbound';
    await h.d.pollActiveSession();
    assert.equal(h.d.boundSessionId,null);
    assert.equal(h.d.unboundHostSession,'sid-unbound');
    await assert.rejects(()=>h.d.saveManual({action:'core',id:'@core',version:1,library:'role',space:'whalefall',body:'试图沿用旧权限'}),/未绑定记忆库/);
    assert.equal(p.item('@core').version,1);
    assert.equal(r.item('@core').version,1);
    assert.equal(seen.filter(b=>b.op==='manual').length,0);
  }

  // 3) 编辑 Role 期间切至 Project 对话：写入 Role 必须继续携带 sid-role，不得降级为无会话写入
  {
    const h=makeBoundRoleDesk();
    h.d.isEditingScope=()=>true;
    h.d.hostSessionId='sid-project';
    await h.d.pollActiveSession();
    assert.equal(h.d.pendingAutoSwitch?.library,'project');
    assert.equal(h.d.boundSessionId,'sid-role');
    await h.d.saveManual({action:'core',id:'@core',version:1,library:'role',space:'whalefall',body:'保留会话校验的修改'});
    const mReq=seen.findLast(b=>b.op==='manual');
    assert.equal(mReq?.library,'role');
    assert.equal(mReq?.sessionId,'sid-role');
    assert.equal(p.item('@core').version,1);
    assert.equal(r.item('@core').version,2);
  }

  // 4) 对话快速切到 Project 再切回 Role：迟到的 Project 回包不得切走当前 Role 库
  {
    const h=makeBoundRoleDesk();
    let release;hooks.wait=new Promise(ok=>release=ok);
    h.d.hostSessionId='sid-project';
    const slow=h.d.pollActiveSession();
    h.d.setHostSession('sid-role');
    release();
    await slow;
    hooks.wait=null;
    assert.equal(h.d.library,'role');
    assert.equal(h.d.space,'whalefall');
  }
});
