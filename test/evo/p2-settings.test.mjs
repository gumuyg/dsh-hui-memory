import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {lab} from './helpers.mjs';
import {api} from '../../lib/evo/api.mjs';
import {remember} from '../../lib/evo/memory.mjs';
import {configure,settings} from '../../lib/evo/options.mjs';
import {refresh as refreshVec,coverage} from '../../lib/evo/vectors.mjs';
import {inject} from '../../lib/evo/recall.mjs';

function loadSettingsDesk(fetchImpl,confirmImpl=()=>true){
  const wb=readFileSync(new URL('../../lib/evo/workbench.js',import.meta.url),'utf8');
  const pages=readFileSync(new URL('../../lib/evo/pages.js',import.meta.url),'utf8');
  const dash=readFileSync(new URL('../../lib/evo/dashboard.js',import.meta.url),'utf8');
  const panels=readFileSync(new URL('../../lib/evo/panels.js',import.meta.url),'utf8');
  const map=readFileSync(new URL('../../lib/evo/map.js',import.meta.url),'utf8');
  const storageLog=[];
  const historyLog=[];
  const ctx={
    fetch:fetchImpl,AbortController,DOMException,Error,URLSearchParams,
    location:{search:'',hash:'',pathname:'/'},
    sessionStorage:{getItem:()=>'',setItem:(k,v)=>storageLog.push(['session',k,v])},
    localStorage:{getItem:()=>null,setItem:(k,v)=>storageLog.push(['local',k,v])},
    history:{replaceState:(_a,_b,u)=>historyLog.push(String(u))},
    setTimeout,clearTimeout,css:'',
    document:{createElement:()=>({})},
    prompt:()=>null,confirm:confirmImpl,
    edgeName:k=>k,
  };
  const mod=vm.runInNewContext(`
    const module={exports:{}},React=null;
    ${wb}
    ${pages}
    ${dash}
    ${panels}
    ${map}
    ({Desk,renderDeliveryDiag,renderConnResult,prose,redact});
  `,ctx);
  return {...mod,storageLog,historyLog};
}

function makeDeskHarness(Desk,overrides={}){
  const toast={classList:{toggle(){}},textContent:''};
  const bar={innerHTML:'',querySelector:()=>null};
  const strip={innerHTML:'',querySelector:()=>null};
  const main={innerHTML:'',classList:{toggle(){}}};
  const detail={innerHTML:'',querySelector:()=>null,scrollIntoView(){}};
  const hitsEl={innerHTML:''};
  const probeRes={innerHTML:''};
  const probeNotice={hidden:true,innerHTML:''};
  const probeInput={value:'',focus(){},select(){}};
  const probeBox={
    hidden:true,dataset:{targetId:''},scrollIntoView(){},
    querySelector:s=>s==='input[name="q"]'?probeInput:s==='.probe-notice'?probeNotice:null
  };
  const searchInput={value:''};
  const searchForm={elements:{q:searchInput},querySelector:s=>s==='input[name="q"]'?searchInput:null};
  const connRes={innerHTML:''};
  const connBadge={className:'badge',textContent:'未测试'};
  const receiptRes={innerHTML:''};
  const settingsPanel={hidden:true,open:false,scrollIntoView(){}};
  const cfgErr={hidden:true,textContent:'',innerHTML:''};
  const cfgForm={querySelector:s=>s==='.form-error'?cfgErr:null};
  const ver={textContent:''};
  const d=Object.create(Desk.prototype);
  Object.assign(d,{
    rev:1,embedded:false,library:'project',space:'default',admin:null,edit:true,page:'resources',theme:'auto',
    filter:{},map:{},rows:[],views:new Map(),traceTrail:[],traceCtx:null,focusPlanId:null,
    lastAttentionChange:null,_pendingWrite:null,_pendingWriteAuth:null,_lastWriteOutcome:null,_lastWriteDetail:'',_refreshStage:'',_lastLoadedPlans:null,
    _pendingDocPrefill:null,_docUpdateSourceId:null,_docUpdateLock:null,
    _troubleCtx:null,_returnFromTrouble:null,_connCheck:null,_lastSystem:null,_lastSearchSnap:null,
    catalog:{epoch:'e1',create:true,entries:[{id:'project',name:'Project'},{id:'role',name:'Role'}]},
    info:{id:'default',name:'主记忆',operator:true,paused:false,collect:true,discovery:{enabled:false,reports:[]},cursor:0,attention:{context:true,goals:true,cards:true,preferences:true},counts:[],spaces:[{id:'default',name:'主记忆'},{id:'s2',name:'空间2'}],retired:[],groups:{},cfg:{resources:{online:0,keep:300,timeout:165000,queryTimeout:6000,batch:8,context:8192,reserve:4096},recall:{tokens:1600},reflection:{daily:5}}},
    abort:new AbortController(),
    el:{querySelectorAll:()=>[]},
    $:sel=>({
      '.toast':toast,'.bar':bar,'.statstrip':strip,'main':main,'#detail':detail,'#version':ver,
      '#hits':hitsEl,'#probe-result':probeRes,'#probe-box':probeBox,'form[data-op="search"]':searchForm,
      '#conn-result':connRes,'#conn-badge':connBadge,'#receipt-result':receiptRes,'#settings':settingsPanel,'form[data-op="config"]':cfgForm,
      '.shell':{clientWidth:1200}
    })[sel]||null,
    ...overrides
  });
  return {d,toast,bar,main,detail,hitsEl,probeRes,probeBox,probeInput,probeNotice,searchInput,connRes,connBadge,receiptRes,settingsPanel,cfgForm,cfgErr};
}

test('P2-B4-1：语义检索全状态矩阵（暂无可建索引/关开关/无索引/满覆盖降级/手测连接/恢复复查/补齐复用1新增1）',async t=>{
  const {lib,s}=lab(t);
  let mockModelCalls=0;
  let searchMode='normal';
  let connMode='ok';
  const unitVec=(seed)=>{const v=new Float32Array(1024);v[seed%1024]=1;return v};
  const mockEmbed=async (texts)=>{mockModelCalls++;return {vectors:texts.map((_,i)=>unitVec(i+1)),tokens:7,ms:77.1}};

  const okJson=obj=>new Response(JSON.stringify(obj),{status:200,headers:{'Content-Type':'application/json'}});
  const {Desk}=loadSettingsDesk(async (_url,init)=>{
    const body=JSON.parse(init.body);
    if(body.op==='libraries')return okJson({epoch:'e1',create:true,entries:[{id:'project',name:'Project'}]});
    if(body.op==='connection'){
      mockModelCalls++;
      if(connMode==='fail')return new Response(JSON.stringify({error:'Ollama 不可达'}),{status:400,headers:{'Content-Type':'application/json'}});
      return okJson({tokens:7,ms:77.1,dimensions:1024});
    }
    if(body.op==='fill-vectors'){
      const res=await refreshVec(s,{client:mockEmbed,available:async ()=>true});
      return okJson(res);
    }
    if(body.op==='search'){
      const real=await api(lib,'search',body.args,{operator:true});
      if(searchMode==='degraded')return okJson({hits:real.hits,stats:{...real.stats,degraded:true}});
      if(searchMode==='semantic'){
        return okJson({
          hits:real.hits.map(x=>({...x,cos:0.86,reasons:[...new Set([...x.reasons,'语义'])]})),
          stats:{...real.stats,degraded:false}
        });
      }
      return okJson(real);
    }
    try{
      return okJson(await api(lib,body.op,body.args,{operator:true}));
    }catch(e){
      return new Response(JSON.stringify({error:e.message}),{status:400,headers:{'Content-Type':'application/json'}});
    }
  });

  const h=makeDeskHarness(Desk,{page:'resources',systemPanel:async ()=>''});

  // 1) 无可建索引条目（0 / 0）：不宣称空间为空，不推重建，0 次模型调用
  await h.d.refresh();
  assert.equal(mockModelCalls,0);
  assert.ok(h.main.innerHTML.includes('暂无可建索引的条目（0 / 0）'));
  assert.equal(h.main.innerHTML.includes('空空间'),false);
  assert.equal(h.main.innerHTML.includes('全量重建当前空间向量'),false);

  // 2) 新增「周报格式」偏好，开关关闭 -> 明确普通查询行为并注记手动测试仍会请求本机模型
  const rec1=remember(s,{kind:'preference',claim:'周报格式',body:'周报先给结论，再列风险'},true).item;
  await h.d.refresh();
  assert.equal(mockModelCalls,0);
  assert.ok(h.main.innerHTML.includes('已关闭'));
  assert.ok(h.main.innerHTML.includes('手动连接测试仍会向本机模型发送测试文本'));
  assert.ok(h.main.innerHTML.includes('尚无可用索引（0 / 1）'));

  // 3) 开启 online=1 但无活动向量代次 -> 词面检索不误标语义命中
  configure(lib,s,{resources:{...settings(s).resources,online:1}},true);
  await h.d.refresh();
  assert.equal(mockModelCalls,0);
  assert.ok(h.main.innerHTML.includes('已开启'));
  h.d.page='recall';
  await h.d.submit('search',{q:'周报格式'});
  assert.ok(h.hitsEl.innerHTML.includes('本次未出现语义命中依据'));
  assert.equal(h.hitsEl.innerHTML.includes('语义命中</span'),false);

  // 4) 补齐第 1 条向量 -> 覆盖完整（1 / 1）但模拟服务中断降级（degraded=true）
  await refreshVec(s,{client:mockEmbed,available:async ()=>true});
  assert.deepEqual({c:coverage(s).count,t:coverage(s).total,m:coverage(s).missing},{c:1,t:1,m:0});
  searchMode='degraded';
  h.d.page='memory';
  h.probeBox.dataset.targetId=rec1.id;
  await h.d.submit('probe',{id:rec1.id,version:rec1.version,library:'project',space:'default',q:'周报格式'});
  assert.ok(h.probeRes.innerHTML.includes('按文字找到了这条记录'));
  assert.ok(h.probeRes.innerHTML.includes('语义检索这次没能完成'));
  assert.ok(h.probeRes.innerHTML.includes('检查语义检索'));

  // 直达设置：0 次自动模型请求，不推重建
  const callsBeforeTrouble=mockModelCalls;
  await h.d.action('openTrouble',{kind:'semantic',fromPage:'memory'});
  assert.equal(mockModelCalls,callsBeforeTrouble);
  assert.ok(h.main.innerHTML.includes('正在排查：刚才为何未用上语义检索'));
  assert.ok(h.main.innerHTML.includes('覆盖完整（1 / 1 · 待建 0）'));
  assert.ok(h.main.innerHTML.includes('无需重建索引'));

  // 5) 手动测连接先失败再成功：同步更新 #conn-badge，不改开关、不覆原查询
  connMode='fail';
  await h.d.action('testConnection',{});
  assert.equal(mockModelCalls,callsBeforeTrouble+1);
  assert.equal(h.connBadge.textContent,'已测：连接失败');
  assert.ok(h.connRes.innerHTML.includes('本机服务连接失败'));
  assert.ok(h.connRes.innerHTML.includes('11434'));

  connMode='ok';
  await h.d.action('testConnection',{});
  assert.equal(mockModelCalls,callsBeforeTrouble+2);
  assert.equal(h.connBadge.textContent,'已测：可连接');
  assert.ok(h.connRes.innerHTML.includes('本机服务连接成功'));
  assert.ok(h.connRes.innerHTML.includes('1024 维'));
  assert.ok(h.connRes.innerHTML.includes('77 ms'));

  // 6) 返回原问题：不自动检索，手动查找后展示「本条靠语义命中」与同问题复查对照
  const callsBeforeReturn=mockModelCalls;
  await h.d.action('returnToTrouble',{});
  assert.equal(h.d.page,'memory');
  assert.equal(mockModelCalls,callsBeforeReturn);
  assert.equal(h.probeInput.value,'周报格式');
  assert.ok(h.probeNotice.innerHTML.includes('已回到原位置（未自动重新查找）'));

  searchMode='semantic';
  await h.d.submit('probe',{id:rec1.id,version:rec1.version,library:'project',space:'default',q:'周报格式'});
  assert.ok(h.probeRes.innerHTML.includes('同问题复查对照'));
  assert.ok(h.probeRes.innerHTML.includes('本条靠语义命中'));
  assert.ok(h.probeRes.innerHTML.includes('本条已靠语义找到'));

  // 7) 新增第 2 条记录 -> 补齐缺失向量：复用 1 条、新生成 1 条，回读 2 / 2
  remember(s,{kind:'fact',claim:'周报提交方式',body:'统一发项目群并抄送负责人'},true);
  h.d.page='resources';
  await h.d.refresh();
  assert.ok(h.main.innerHTML.includes('待补齐（可用 1 / 2 · 待建 1）'));
  await h.d.change('fill-vectors',{});
  assert.ok(h.d.banner.body.includes('复用 1 条、新生成 1 条'));
  assert.ok(h.d.banner.body.includes('可用 2 / 2 条，待建 0 条'));
});

test('P2-B4-2：记忆注入与快照交付排障（空快照首屏先答结论、仅 tokens=0 不误判、非空本地空 shown、无近期证据报暂时无法判断）',async t=>{
  const {lib,s}=lab(t);
  const rec=remember(s,{kind:'preference',claim:'周报格式',body:'周报先给结论，再列风险'},true).item;
  const okJson=obj=>new Response(JSON.stringify(obj),{status:200,headers:{'Content-Type':'application/json'}});
  const {Desk,renderDeliveryDiag}=loadSettingsDesk(async (_url,init)=>{
    const body=JSON.parse(init.body);
    if(body.op==='libraries')return okJson({epoch:'e1',create:true,entries:[{id:'project',name:'Project'}]});
    return okJson(await api(lib,body.op,body.args,{operator:true}));
  });

  // 1) 无近期快照事件 -> 首屏直说「暂时无法判断」
  const h0=makeDeskHarness(Desk,{page:'memory'});
  await h0.d.action('checkReceipts',{id:rec.id,version:rec.version});
  assert.ok(h0.receiptRes.innerHTML.includes('暂时无法判断'));

  // 2) 真实 inject 写入 bytes=0 & plan.free=0 空快照（receipts 仍为 0）
  await inject(s,'按周报格式写本周周报',{
    workspace:'w-demo',session:'sess-empty-1',once:true,
    plan:{level:'light',tokens:0,window:8192,used:28476,free:0,measured:0,estimated:true}
  });
  const rev=await api(lib,'review',{},{operator:true});
  assert.equal(rev.receipts.length,0);

  await h0.d.action('checkReceipts',{id:rec.id,version:rec.version});
  assert.ok(h0.receiptRes.innerHTML.includes('这次没有剩余空间，快照为空'));
  assert.ok(h0.receiptRes.innerHTML.includes('检查窗口与预留'));
  assert.ok(h0.receiptRes.innerHTML.includes('保守字节估算（不可直接等同真实 token）'));
  assert.ok(h0.receiptRes.innerHTML.includes('历史尝试，不代表一定是本轮对话'));
  assert.ok(h0.receiptRes.innerHTML.includes('新会话'));
  assert.ok(h0.receiptRes.innerHTML.includes('新版首轮空投不占名额，预算恢复且有相关内容后，同一会话可补投一次'));
  assert.ok(renderDeliveryDiag([{module:'injection',type:'delivery',result:{bytes:0,plan:{held:true}}}],[],{name:'主记忆'},'Project').includes('整段暂缓'));

  // 召回页与设置页同样展示该诊断
  const hRec=makeDeskHarness(Desk,{page:'recall',systemPanel:async ()=>''});
  assert.ok((await hRec.d.render('recall')).includes('这次没有剩余空间，快照为空'));
  const hRes=makeDeskHarness(Desk,{page:'resources',systemPanel:async ()=>''});
  assert.ok((await hRes.d.render('resources')).includes('这次没有剩余空间，快照为空'));
  s.add({kind:'core',status:'fixed',source:'reviewer',claim:'合成身份',body:'风'.repeat(1200)});
  await hRes.d.refresh();
  assert.ok(hRes.main.innerHTML.includes('当前已审核身份超过独立核心预算'));
  assert.ok(!hRes.main.innerHTML.includes('风'.repeat(20)));

  // 3) 仅有 tokens=0 但 free>0 时，绝不误判“没有剩余空间”
  const onlyTokensZero=renderDeliveryDiag([
    {module:'injection',type:'delivery',at:1700000000,task:'t1',result:{arrival:true,bytes:0,shown:[],plan:{window:8192,used:100,free:4000,tokens:0,measured:0,estimated:true}}}
  ],[],{name:'主记忆'},'Project');
  assert.equal(onlyTokensZero.includes('这次没有剩余空间'),false);
  assert.ok(onlyTokensZero.includes('不能直接归因为没有剩余空间'));

  // 4) 非空投递但本地 shown 为空
  const foreignOnly=renderDeliveryDiag([
    {module:'injection',type:'delivery',at:1700000001,task:'t2',result:{arrival:false,bytes:240,shown:[],plan:{window:32768,used:500,free:28000,tokens:850,measured:420,estimated:false}}}
  ],[],{name:'主记忆'},'Project');
  assert.ok(foreignOnly.includes('未包含本空间展示项'));
  assert.ok(foreignOnly.includes('跨空间只读证据'));
});

test('P2-B4-3：只读边界、固定参数不可调、切库切空间/失权清态、迟到响应拦截、URL/存储0写入与保存后回读失败',async t=>{
  const {lib,s}=lab(t);
  remember(s,{kind:'preference',claim:'周报格式',body:'周报先给结论，再列风险'},true);
  let failSummary='',failSummaryAfterWrite='',delayConn=null,cfgWrites=0;
  const okJson=obj=>new Response(JSON.stringify(obj),{status:200,headers:{'Content-Type':'application/json'}});
  const errJson=(st,msg)=>new Response(JSON.stringify({error:msg}),{status:st,headers:{'Content-Type':'application/json'}});
  let operatorMode=false;
  const {Desk,storageLog,historyLog}=loadSettingsDesk(async (_url,init)=>{
    const body=JSON.parse(init.body);
    if(body.op==='libraries')return okJson({epoch:'e1',create:true,entries:[{id:'project',name:'Project'},{id:'role',name:'Role'}]});
    if(body.op==='summary'){
      if(failSummary==='500'){failSummary='';return errJson(500,'摘要读取超时')}
      if(failSummary==='403'){failSummary='';return errJson(403,'审核台会话已过期，请从终端重新打开')}
      return okJson(await api(lib,'summary',body.args,{operator:operatorMode}));
    }
    if(body.op==='config'){
      cfgWrites++;
      try{
        const out=await api(lib,'config',body.args,{operator:true});
        if(failSummaryAfterWrite){failSummary=failSummaryAfterWrite;failSummaryAfterWrite='';}
        return okJson(out);
      }catch(e){return errJson(400,e.message)}
    }
    if(body.op==='connection'){
      if(delayConn)return new Promise(r=>{delayConn=()=>r(okJson({tokens:5,ms:50,dimensions:1024}))});
      return okJson({tokens:5,ms:50,dimensions:1024});
    }
    try{return okJson(await api(lib,body.op,body.args,{operator:operatorMode}))}
    catch(e){return errJson(400,e.message)}
  });

  // 1) 只读模式：展示可执行操作、隐藏写/测试按钮，查询不进 URL/Storage
  const hRo=makeDeskHarness(Desk,{page:'resources',embedded:true,admin:null,edit:false,systemPanel:async ()=>''});
  hRo.d._troubleCtx={library:'project',space:'default',kind:'semantic',fromPage:'recall',q:'',qMasked:true,prevStats:{degraded:true,anySemanticHit:false,hitsCount:0}};
  await hRo.d.refresh();
  assert.equal(hRo.main.innerHTML.includes('data-act="fill-vectors"'),false);
  assert.equal(hRo.main.innerHTML.includes('data-act="rebuild"'),false);
  assert.equal(hRo.main.innerHTML.includes('data-act="testConnection"'),false);
  assert.equal(hRo.main.innerHTML.includes('保存本库资源参数'),false);
  assert.ok(hRo.main.innerHTML.includes('您可查看'));
  assert.ok(hRo.main.innerHTML.includes('返回原问题手动复查'));
  assert.equal(historyLog.some(u=>u.includes('周报')),false);
  assert.equal(storageLog.some(x=>JSON.stringify(x).includes('周报')),false);

  // 2) 固定参数不可调，keep=0 说明仅出现一次，参数校验失败保留输入
  operatorMode=true;
  const hEd=makeDeskHarness(Desk,{page:'resources',embedded:true,edit:true,systemPanel:async ()=>''});
  await hEd.d.refresh();
  assert.ok(hEd.main.innerHTML.includes('语义检索等待上限（毫秒）：6000（固定不可调）'));
  assert.ok(hEd.main.innerHTML.includes('嵌入批量：8（固定不可调）'));
  assert.match(hEd.main.innerHTML,/name="coreBytes" min="0" max="8192" value="3584"/);
  for(const coreBytes of ['','-1','8193','1.5','abc'])await assert.rejects(hEd.d.submit('config',{coreBytes}),/独立核心预算/);
  assert.equal(cfgWrites,0);
  assert.equal((hEd.main.innerHTML.match(/0 表示请求后释放/g)||[]).length,1);
  await hEd.d.run(null,()=>hEd.d.submit('config',{queryTimeout:'6000',batch:'8',timeout:'165000',keep:'300',context:'4096',reserve:'4096',online:'0'}),hEd.cfgForm);
  assert.equal(hEd.cfgErr.hidden,false);
  assert.ok(hEd.cfgErr.textContent.includes('上下文预留不足'));

  // 3) 保存资源参数成功但回读 500 -> 持久提示成功但回读失败，点重试核实清错不重发
  cfgWrites=0;failSummaryAfterWrite='500';
  await hEd.d.submit('config',{queryTimeout:'6000',batch:'8',timeout:'165000',keep:'600',context:'16384',reserve:'4096',online:'1'});
  assert.equal(cfgWrites,1);
  assert.equal(hEd.d.banner.readbackFailed,true);
  assert.ok(hEd.d.banner.title.includes('保存物理库资源参数请求已成功'));
  await hEd.d.refresh();
  assert.equal(cfgWrites,1);
  assert.equal(hEd.d.banner.readbackFailed,undefined);
  assert.equal(settings(s).resources.keep,600);

  // 4) 保存资源参数成功但回读 403 会话过期 -> 撤销可写且保留写成功，绝不报「本次操作未写入」
  cfgWrites=0;failSummaryAfterWrite='403';
  await hEd.d.submit('config',{queryTimeout:'6000',batch:'8',timeout:'165000',keep:'0',context:'16384',reserve:'4096',online:'0'});
  assert.equal(cfgWrites,1);
  assert.equal(hEd.d.edit,false);
  assert.ok(hEd.d.banner.title.includes('保存物理库资源参数请求已成功'));
  assert.equal(hEd.d.banner.body.includes('本次操作未写入'),false);

  // 5) 失权清态与迟到连接响应拦截
  const hRace=makeDeskHarness(Desk,{page:'resources',embedded:false,edit:true,systemPanel:async ()=>''});
  hRace.d._troubleCtx={library:'project',space:'default',fromPage:'memory',q:'周报格式'};
  hRace.d._lastSearchSnap={library:'project',space:'default',q:'周报格式'};
  delayConn=true;
  const pendingConn=hRace.d.action('testConnection',{});
  hRace.d.expireAuth('session','审核台会话已过期');
  assert.equal(hRace.d._troubleCtx,null);
  assert.equal(hRace.d._lastSearchSnap,null);
  assert.equal(hRace.d._connCheck,null);
  hRace.d.space='s2';
  hRace.d.rev++;
  delayConn();
  await pendingConn;
  assert.equal(hRace.d._connCheck,null);
});

test('P2-B4-4（评审项1）：双窗口资源防覆盖/防误撤、写后回读漂移、响应中断/503/200坏正文不误导重提与 health 500 阶段准确',async t=>{
  const {lib,s}=lab(t);
  configure(lib,s,{resources:{...settings(s).resources,online:1,keep:450}},true);
  let cfgWrites=0,vecWrites=0,confirmMsgs=[],onAfterConfigWrite=null,configFailMode='',vecFailMode='',health500=false;
  const okJson=obj=>new Response(JSON.stringify(obj),{status:200,headers:{'Content-Type':'application/json'}});
  const errJson=(st,msg)=>new Response(JSON.stringify({error:msg}),{status:st,headers:{'Content-Type':'application/json'}});

  const {Desk}=loadSettingsDesk(async (_url,init)=>{
    const body=JSON.parse(init.body);
    if(body.op==='libraries')return okJson({epoch:'e1',create:true,entries:[{id:'project',name:'Project'}]});
    if(body.op==='health'){
      if(health500){health500=false;return errJson(500,'健康检查超时')}
      return okJson({free:4096,disk:50000,busy:10,latency:5,independent:false,service:0,queue:{}});
    }
    if(body.op==='config'){
      cfgWrites++;
      if(configFailMode==='net'){
        configFailMode='';
        await api(lib,'config',body.args,{operator:true}); // 服务端实际已保存
        throw new TypeError('Failed to fetch');
      }
      if(configFailMode==='bad200'){
        configFailMode='';
        await api(lib,'config',body.args,{operator:true});
        return new Response('<html>bad</html>',{status:200,headers:{'Content-Type':'text/html'}});
      }
      const res=await api(lib,'config',body.args,{operator:true});
      if(onAfterConfigWrite){const fn=onAfterConfigWrite;onAfterConfigWrite=null;fn();}
      return okJson(res);
    }
    if(body.op==='fill-vectors'){
      vecWrites++;
      if(vecFailMode==='503'){vecFailMode='';return new Response('Service Unavailable',{status:503})}
      return okJson({ok:true,done:1,reused:1,generated:0});
    }
    try{return okJson(await api(lib,body.op,body.args,{operator:true}))}
    catch(e){return errJson(400,e.message)}
  },msg=>{confirmMsgs.push(msg);return true;});

  // 1) 甲乙同开设置（online=1, keep=450），乙先关 online=0，甲只改 keep=600 并确认 -> 0 写入，乙改动不被覆盖
  const hA=makeDeskHarness(Desk,{page:'resources',edit:true});
  await hA.d.refresh();
  assert.equal(hA.d.info.cfg.resources.online,1);
  assert.equal(hA.d.info.cfg.resources.keep,450);

  // 乙关闭语义
  configure(lib,s,{resources:{...settings(s).resources,online:0,keep:450}},true);
  cfgWrites=0;confirmMsgs.length=0;
  await hA.d.submit('config',{queryTimeout:'6000',batch:'8',timeout:'165000',keep:'600',context:'8192',reserve:'4096',online:'1'});
  assert.ok(confirmMsgs[0].includes('模型保留秒数：450 秒 → 600 秒'));
  assert.equal(cfgWrites,0); // 0 次写入！
  assert.equal(settings(s).resources.online,0); // 乙关闭的语义未被重开！
  assert.equal(settings(s).resources.keep,450);
  assert.ok(hA.d.banner.title.includes('本次未写入'));
  assert.ok(hA.d.banner.body.includes('模型保留秒数：450 秒 → 600 秒'));
  assert.ok(hA.d.banner.body.includes('语义查询 已关闭'));

  // 2) 撤销防误撤他人改动：甲当前看到 online=0, keep=450；乙改成 keep=300；甲点撤销 -> 0 写入，不误撤
  configure(lib,s,{resources:{...settings(s).resources,online:0,keep:300}},true);
  cfgWrites=0;
  await hA.d.change('config',{reset:'undo',global:true});
  assert.equal(cfgWrites,0);
  assert.equal(settings(s).resources.keep,300);
  assert.ok(hA.d.banner.title.includes('已取消撤销（未写入）'));

  // 3) 写入成功后、页面回读前，乙改成 keep=120 且关闭语义 -> 标题、正文、短提示一致区分「已保存」与「当前设置已再次变化」
  onAfterConfigWrite=()=>{configure(lib,s,{resources:{...settings(s).resources,online:0,keep:120}},true)};
  await hA.d.submit('config',{queryTimeout:'6000',batch:'8',timeout:'165000',keep:'500',context:'8192',reserve:'4096',online:'1'});
  assert.ok(hA.d.banner.title.includes('已保存，但回读发现当前设置已再次变化'));
  assert.ok(hA.d.banner.body.includes('模型保留 500 秒'));
  assert.ok(hA.d.banner.body.includes('模型保留 120 秒'));
  assert.ok(hA.toast.textContent.includes('当前设置已再次变化'));
  assert.equal(hA.toast.textContent.includes('已生效并回读核实'),false);

  // 4) 服务端已保存 510 秒但响应中断（网络错误 / 200 坏正文）-> 结果未确认+只读核对，绝不引导重复提交，0 重发
  cfgWrites=0;configFailMode='net';
  await hA.d.run(null,()=>hA.d.submit('config',{queryTimeout:'6000',batch:'8',timeout:'165000',keep:'510',context:'8192',reserve:'4096',online:'0'}),hA.cfgForm);
  assert.equal(cfgWrites,1);
  assert.equal(settings(s).resources.keep,510);
  assert.equal(hA.cfgErr.hidden,true); // 不经 run() 误报「提交未完成，请修改后重新提交」！
  assert.ok(hA.d.banner.title.includes('结果未确认'));
  assert.ok(hA.d.banner.body.includes('模型保留 510 秒'));
  assert.ok(hA.d.banner.body.includes('切勿盲目重复提交'));

  // 200 坏正文同理
  cfgWrites=0;configFailMode='bad200';
  await hA.d.run(null,()=>hA.d.submit('config',{queryTimeout:'6000',batch:'8',timeout:'165000',keep:'520',context:'8192',reserve:'4096',online:'0'}),hA.cfgForm);
  assert.equal(cfgWrites,1);
  assert.ok(hA.d.banner.title.includes('结果未确认'));
  assert.ok(hA.d.banner.body.includes('模型保留 520 秒'));

  // 补齐向量遇到 503 同样结果未确认且不误导重复执行
  vecWrites=0;vecFailMode='503';
  await hA.d.change('fill-vectors',{});
  assert.equal(vecWrites,1);
  assert.ok(hA.d.banner.title.includes('结果未确认'));
  assert.ok(hA.d.banner.body.includes('切勿重复执行'));

  // 5) 保存后快照读取成功，随后 health 返回 500 -> 明确标明「读取运行与备份状态失败」，绝不误报「读取快照投递记录失败」
  health500=true;
  await hA.d.submit('config',{queryTimeout:'6000',batch:'8',timeout:'165000',keep:'530',context:'8192',reserve:'4096',online:'0'});
  assert.equal(hA.d.banner.readbackFailed,true);
  assert.ok(hA.d.banner.title.includes('保存物理库资源参数请求已成功'));
  assert.ok(hA.d.banner.title.includes('读取运行与备份状态失败'));
  assert.equal(hA.d.banner.title.includes('读取快照投递记录'),false);
});

test('P2-B4-5（评审项2&3）：同问题同版本才对照、换记录/换词不混比、资料页片段原路返回保筛选、单返回按钮无残留、敏感查询不回填明文、区分本条与其他语义命中',async t=>{
  const {lib,s}=lab(t);
  const weekly=remember(s,{kind:'preference',claim:'周报格式',body:'周报先给结论，再列风险'},true).item;
  const monthly=remember(s,{kind:'preference',claim:'月报格式',body:'月报先列指标，再看趋势'},true).item;
  const docRes=(await api(lib,'docs',{files:[{source:'weekly.md',title:'周报约定',body:'# 交付\n周报截止日是周五。'}]},{operator:true}))[0];
  const passage=s.list("kind='passage'")[0];
  assert.ok(docRes.id&&passage);

  let mode='degraded';
  const okJson=obj=>new Response(JSON.stringify(obj),{status:200,headers:{'Content-Type':'application/json'}});
  const {Desk}=loadSettingsDesk(async (_url,init)=>{
    const body=JSON.parse(init.body);
    if(body.op==='libraries')return okJson({epoch:'e1',create:true,entries:[{id:'project',name:'Project'}]});
    if(body.op==='search'){
      const real=await api(lib,'search',body.args,{operator:true});
      if(mode==='degraded')return okJson({hits:real.hits,stats:{...real.stats,degraded:true}});
      if(mode==='other_semantic'){
        // 返回中其他条含语义，但 weekly 本条不含语义
        return okJson({
          hits:[
            ...real.hits.map(x=>x.item.id===weekly.id?{...x,cos:0,reasons:['词面']}:{...x,cos:0.85,reasons:['语义']}),
            ...(real.hits.some(x=>x.item.id!==weekly.id)?[]:[{item:monthly,cos:0.85,score:0.8,reasons:['语义']}])
          ],
          stats:{...real.stats,degraded:false}
        });
      }
      return okJson({hits:real.hits.map(x=>({...x,cos:0.88,reasons:[...new Set([...x.reasons,'语义'])]})),stats:{...real.stats,degraded:false}});
    }
    try{return okJson(await api(lib,body.op,body.args,{operator:true}))}
    catch(e){return new Response(JSON.stringify({error:e.message}),{status:400,headers:{'Content-Type':'application/json'}})}
  });

  // 1) 记忆库带筛选试查周报降级 -> 去设置 -> 保存配置后仅 1 个返回按钮 -> 返回保留筛选且无残留返回按钮 -> 换查月报不出现周报对照
  const h=makeDeskHarness(Desk,{page:'memory',filter:{status:'preference'},systemPanel:async ()=>''});
  h.probeBox.dataset.targetId=weekly.id;
  await h.d.submit('probe',{id:weekly.id,version:weekly.version,library:'project',space:'default',q:'周报先给结论'});
  await h.d.action('openTrouble',{kind:'semantic',fromPage:'memory'});
  assert.equal((h.main.innerHTML.match(/data-act="returnToTrouble"/g)||[]).length,1);
  // 保存资源参数后仍只有 1 个返回按钮（#trouble-return-bar 内）
  await h.d.submit('config',{queryTimeout:'6000',batch:'8',timeout:'165000',keep:'320',context:'8192',reserve:'4096',online:'0'});
  assert.equal((h.main.innerHTML.match(/data-act="returnToTrouble"/g)||[]).length,1);

  await h.d.action('returnToTrouble',{});
  assert.equal(h.d.page,'memory');
  assert.equal(h.d.filter.status,'preference'); // 原筛选保留！
  assert.equal(h.d.banner,null); // 返回后无残留横幅或第二个返回按钮！
  assert.equal(h.main.innerHTML.includes('returnToTrouble'),false);

  // 改选月报格式并查找 -> 绝不出现周报与月报的复查对照！
  await h.d.action('inspect',{id:monthly.id});
  h.probeBox.dataset.targetId=monthly.id;
  mode='semantic';
  await h.d.submit('probe',{id:monthly.id,version:monthly.version,library:'project',space:'default',q:'月报格式'});
  assert.equal(h.probeRes.innerHTML.includes('复查对照'),false);

  // 2) 召回页换问题复查 -> 绝不拿旧问题对照
  h.d.page='recall';mode='degraded';
  await h.d.submit('search',{q:'周报格式'});
  await h.d.action('openTrouble',{kind:'semantic',fromPage:'recall'});
  await h.d.action('returnToTrouble',{});
  assert.equal(h.d.page,'recall');
  assert.equal(h.searchInput.value,'周报格式');
  mode='semantic';
  await h.d.submit('search',{q:'月报格式'});
  assert.equal(h.hitsEl.innerHTML.includes('复查对照'),false);

  // 3) 排查期间原记录从 v1 升级到 v2 -> 返回提示版本变化，查找按新版本独立展示不与旧版混比
  h.d.page='memory';h.d.filter={};mode='degraded';
  h.probeBox.dataset.targetId=weekly.id;
  await h.d.submit('probe',{id:weekly.id,version:1,library:'project',space:'default',q:'周报先给结论'});
  await h.d.action('openTrouble',{kind:'semantic',fromPage:'memory'});
  s.update(weekly.id,1,{importance:0.95},'bump-v2');
  await h.d.action('returnToTrouble',{});
  assert.ok(h.probeNotice.innerHTML.includes('从排查时的 v1 更新为 v2'));
  assert.ok(h.probeNotice.innerHTML.includes('下方「查找依据」'));
  assert.equal(h.probeNotice.innerHTML.includes('上方「查找依据」'),false);
  assert.equal(h.probeNotice.hidden,false);
  mode='other_semantic';
  await h.d.submit('probe',{id:weekly.id,version:2,library:'project',space:'default',q:'周报先给结论'});
  assert.equal(h.probeNotice.hidden,true);
  assert.equal(h.probeNotice.innerHTML,'');
  assert.ok(h.probeRes.innerHTML.includes('记录版本已变（v1 → v2）'));
  assert.equal(h.probeRes.innerHTML.includes('同问题复查对照'),false);
  // 4) 同时验证区分「其他结果有语义命中」与「本条靠语义找到」
  assert.ok(h.probeRes.innerHTML.includes('本条未靠语义命中'));
  assert.ok(h.probeRes.innerHTML.includes('其他返回结果中有语义命中'));

  // 5) 从资料页的片段进入排障 -> 返回资料页（而非记忆库）并保留筛选与原片段选中
  const hDoc=makeDeskHarness(Desk,{page:'docs',filter:{status:'passage'},systemPanel:async ()=>''});
  hDoc.probeBox.dataset.targetId=passage.id;
  mode='degraded';
  await hDoc.d.submit('probe',{id:passage.id,version:passage.version,library:'project',space:'default',q:'周五'});
  await hDoc.d.action('openTrouble',{kind:'semantic',fromPage:'docs'});
  await hDoc.d.action('returnToTrouble',{});
  assert.equal(hDoc.d.page,'docs');
  assert.equal(hDoc.d.filter.status,'passage');
  assert.equal(hDoc.d.selectedId,passage.id);

  // 6) 敏感查询在记忆试查与召回页去设置再返回：输入框留空，绝不回填明文或占位符
  const SEC='SYNTH_BACK_99';
  const hSec=makeDeskHarness(Desk,{page:'memory',systemPanel:async ()=>''});
  hSec.probeBox.dataset.targetId=weekly.id;
  hSec.probeInput.value='old-val';
  await hSec.d.submit('probe',{id:weekly.id,version:2,library:'project',space:'default',q:`token=${SEC} 周报`});
  await hSec.d.action('openTrouble',{kind:'semantic',fromPage:'memory'});
  assert.equal(hSec.main.innerHTML.includes(SEC),false);
  await hSec.d.action('returnToTrouble',{});
  assert.equal(hSec.probeInput.value,'');
  assert.equal(hSec.probeInput.value.includes('敏感信息已遮蔽'),false);
  assert.ok(hSec.probeNotice.innerHTML.includes('为防明文回填已留空'));

  hSec.d.page='recall';hSec.searchInput.value='old-val';
  await hSec.d.submit('search',{q:`password=${SEC} 周报`});
  await hSec.d.action('openTrouble',{kind:'semantic',fromPage:'recall'});
  await hSec.d.action('returnToTrouble',{});
  assert.equal(hSec.searchInput.value,'');
  assert.equal(hSec.searchInput.value.includes('敏感信息已遮蔽'),false);
  assert.ok(hSec.hitsEl.innerHTML.includes('为防明文回填已留空'));
});
