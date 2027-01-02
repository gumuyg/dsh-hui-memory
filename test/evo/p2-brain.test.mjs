import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {lab} from './helpers.mjs';
import {api} from '../../lib/evo/api.mjs';
import {remember} from '../../lib/evo/memory.mjs';
import {attention,choices,contextFor,evidenceText} from '../../lib/evo/adaptive.mjs';
import {recall} from '../../lib/evo/recall.mjs';
import {approvedCard as distill} from './helpers.mjs';
import {goals,undoCard} from '../../lib/evo/brain.mjs';
import {propose,execute} from '../../lib/evo/evolution.mjs';
import {persona} from '../../lib/evo/compat.mjs';

function loadBrainDesk(fetchImpl,confirmImpl=()=>true){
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
  };
  return vm.runInNewContext(`
    const module={exports:{}},React=null;
    ${wb}
    ${pages}
    ${dash}
    ${panels}
    ${map}
    ({Desk,sameAttention,attentionEffective,describeAttentionDiff,describeAttentionState});
  `,ctx);
}

test('P2-B2-1：合成库周报样本四组参考开关矩阵与手动检索边界一致',async t=>{
  const {s}=lab(t);
  const pref=remember(s,{kind:'preference',claim:'周报格式',body:'周报先给结论，再列风险'},true).item;
  const goal=goals(s,'每周五汇总周报，跟踪交付风险');
  const q='按周报格式写本周周报，先给结论再列风险';
  const plan={tokens:2000};
  const check=async()=>{
    const manual=await recall(s,q);
    const frame=contextFor(s,q,plan,true);
    const ev=evidenceText(s,frame);
    return {
      manualPref:manual.hits.some(x=>x.item.id===pref.id),
      refPref:frame.selected.some(x=>x.id===pref.id)&&ev.includes('先给结论'),
      refGoal:frame.selected.some(x=>x.id===goal.id)&&ev.includes('每周五汇总周报')
    };
  };

  // 1) 初始四项全开
  assert.deepEqual(await check(),{manualPref:true,refPref:true,refGoal:true});

  // 2) 单独关偏好：手动仍可查到，偏好不进参考，目标仍进参考
  attention(s,{context:true,goals:true,cards:true,preferences:false});
  assert.deepEqual(await check(),{manualPref:true,refPref:false,refGoal:true});

  // 3) 恢复偏好、关闭相关上下文，目标仍开：偏好勾选保留，但暂不进参考；目标仍进参考
  attention(s,{context:false,goals:true,cards:true,preferences:true});
  assert.equal(choices(s).preferences,true);
  assert.equal(choices(s).cards,true);
  assert.deepEqual(await check(),{manualPref:true,refPref:false,refGoal:true});

  // 4) 恢复原设置
  attention(s,{context:true,goals:true,cards:true,preferences:true});
  assert.deepEqual(await check(),{manualPref:true,refPref:true,refGoal:true});
});

test('P2-B2-2：人格提案提交前为0、提交待审仍为0、批准后为1且不伪造回执；主题卡依据有效性与撤销一致',async t=>{
  const {lib,s}=lab(t);
  const pref=remember(s,{kind:'preference',claim:'周报格式',body:'周报先给结论，再列风险'},true).item;

  assert.equal(persona(s,true).cores.length,0);
  const rev0=await api(lib,'review',{},{operator:false});
  assert.equal(rev0.receipts.length,0);

  const p=propose(s,{kind:'core',target:pref.id,version:pref.version,text:'汇报时始终先给结论并标注关键风险'});
  assert.equal(persona(s,true).cores.length,0);
  const rev1=await api(lib,'review',{},{operator:false});
  assert.equal(rev1.plans.filter(x=>x.kind==='core'&&x.state==='pending').length,1);
  assert.equal(rev1.receipts.length,0);

  execute(s,p.id,'reviewer');
  const pAfter=persona(s,true);
  assert.equal(pAfter.cores.length,1);
  assert.equal(pAfter.versions.length,1);
  const rev2=await api(lib,'review',{},{operator:false});
  assert.equal(rev2.plans.filter(x=>x.kind==='core'&&x.state==='pending').length,0);
  assert.equal(rev2.receipts.length,0);

  // 主题卡依据追踪与撤销提炼
  const card=distill(s,[pref.id],'汇报规范');
  const det1=await api(lib,'detail',{id:card.id},{operator:false});
  assert.equal(det1.current,true);
  assert.equal(det1.evidence.length,1);
  assert.equal(det1.evidence[0].current,true);
  const undone=undoCard(s,{id:card.id,version:card.version});
  assert.equal(undone.status,'archived');
});

test('P2-B2-3：双窗口防覆盖（普通保存/确认中漂移/写后回读漂移/回读失败）、单入口撤销与状态口径一致',async t=>{
  let serverAtt={context:true,goals:true,cards:true,preferences:true};
  let onConfirm=()=>true;
  let onAfterWrite=null;
  let failNextSummary=false;
  const calls=[];
  const okJson=obj=>new Response(JSON.stringify(obj),{status:200,headers:{'Content-Type':'application/json'}});
  const {Desk,attentionEffective,describeAttentionDiff}=loadBrainDesk(async (_url,init)=>{
    const body=JSON.parse(init.body);
    calls.push(body.op);
    if(body.op==='summary'){
      if(failNextSummary){failNextSummary=false;return new Response(JSON.stringify({error:'网络抖动回读失败'}),{status:500,headers:{'Content-Type':'application/json'}})}
      return okJson({id:'default',name:'主记忆',operator:true,version:'1.0.0-next.3.4',attention:{...serverAtt},counts:[{kind:'card',status:'pending',n:1}],spaces:[{id:'default',name:'主记忆'}],retired:[],groups:{},cfg:{resources:{online:false}}});
    }
    if(body.op==='libraries')return okJson({epoch:'e1',create:true,entries:[{id:'project',name:'Project'}]});
    if(body.op==='attention'){
      const {context,goals,cards,preferences}=body.args;
      serverAtt={context,goals,cards,preferences};
      const written={...serverAtt};
      if(onAfterWrite){const fn=onAfterWrite;onAfterWrite=null;fn();}
      return okJson(written);
    }
    if(body.op==='soul-versions')return okJson({ok:true,soul:'',cores:[],stale:0,cards:0,versions:[]});
    if(body.op==='review')return okJson({plans:[],events:[],receipts:[]});
    if(body.op==='list')return okJson({rows:[],n:0,page:0});
    if(body.op==='goal')return okJson({id:'goal-1',kind:'goal',version:1,status:'active',claim:body.args.text,body:body.args.text});
    if(body.op==='remember')return okJson({duplicate:false,item:{id:'pref-2',kind:'preference',version:1,status:'active',conflict:false,claim:body.args.input.claim,body:body.args.input.body}});
    return okJson({});
  },()=>onConfirm());

  // 关闭 context 时 preferences/cards 勾选状态保留但标明暂不参与
  const eff=attentionEffective({context:false,goals:true,cards:true,preferences:true},'preferences');
  assert.equal(eff.inactiveByContext,true);
  assert.ok(eff.text.includes('暂不参与'));
  assert.ok(describeAttentionDiff({context:true,goals:true,cards:true,preferences:true},{context:true,goals:true,cards:true,preferences:false})[0].includes('暂停'));

  const makeDesk=()=>{
    const toast={classList:{toggle(){}},textContent:''};
    const bar={innerHTML:'',querySelector:()=>null};
    const strip={innerHTML:'',querySelector:()=>null};
    const main={innerHTML:'',classList:{toggle(){}}};
    const ver={textContent:''};
    const d=Object.create(Desk.prototype);
    Object.assign(d,{
      rev:1,embedded:true,library:'project',space:'default',edit:false,page:'brain',theme:'auto',filter:{},
      catalog:{epoch:'e1',create:true,entries:[{id:'project',name:'Project'}]},
      info:{id:'default',name:'主记忆',operator:false,attention:{...serverAtt},counts:[{kind:'card',status:'pending',n:1}],spaces:[{id:'default',name:'主记忆'}],retired:[],groups:{},cfg:{resources:{online:false}}},
      abort:new AbortController(),lastAttentionChange:null,_pendingWrite:null,_pendingWriteAuth:null,_lastWriteOutcome:null,
      el:{querySelectorAll:()=>[]},
      $:sel=>({'.toast':toast,'.bar':bar,'.statstrip':strip,'main':main,'#version':ver,'#detail':null,'.shell':{clientWidth:1024}})[sel]||null,
    });
    return {d,main,toast};
  };

  // 1) 只读模式展示参考范围与人格，且存在待核卡时不误报从未建立过卡片，计数文案不误称“有效”
  const {d,main}=makeDesk();
  const roHtml=await d.brainPanel('Project');
  assert.ok(roHtml.includes('对话参考范围与偏好控制'));
  assert.ok(roHtml.includes('已审核人格与审核流程'));
  assert.ok(roHtml.includes('只读查看'));
  assert.equal(roHtml.includes('data-op="attention"'),false);
  assert.equal(roHtml.includes('第一步建议'),false);
  assert.ok(roHtml.includes('待核 1'));
  assert.equal(roHtml.includes('有效 2 条'),false);

  // 2A) 双窗口场景1：甲打开大脑，乙关闭目标，甲只改偏好并确认保存 -> 检测到目标已变，不写入，展示最新值与原计划修改
  d.edit=true;d.info.operator=true;
  serverAtt={context:true,goals:false,cards:true,preferences:true}; // 乙已关闭目标
  calls.length=0;
  await d.change('attention',{context:true,goals:true,cards:true,preferences:false});
  assert.equal(calls.includes('attention'),false); // 不得写入！
  assert.equal(serverAtt.goals,false); // 乙的改动未被覆盖
  assert.ok(d.banner.title.includes('本次未写入'));
  assert.ok(d.banner.body.includes('偏好参考'));
  assert.ok(d.banner.body.includes('长期目标参考（已暂停）'));

  // 2B) 双窗口场景2：甲保存暂停偏好成功 -> 点恢复，停在确认框时乙关闭目标，甲确认 -> 确认后写入前核对拦截，不覆盖乙
  serverAtt={context:true,goals:true,cards:true,preferences:true};
  d.info.attention={...serverAtt};
  await d.change('attention',{context:true,goals:true,cards:true,preferences:false});
  assert.equal(serverAtt.preferences,false);
  assert.ok(d.lastAttentionChange&&d.lastAttentionChange.before.preferences===true);
  calls.length=0;
  onConfirm=()=>{serverAtt={context:true,goals:false,cards:true,preferences:false};return true;}; // 确认弹窗期间乙关闭目标
  await d.action('restoreAttention',{});
  onConfirm=()=>true;
  assert.equal(calls.includes('attention'),false); // 确认后核对拦截，未写入！
  assert.equal(serverAtt.goals,false);
  assert.equal(d.lastAttentionChange,null);
  assert.ok(d.banner.title.includes('已取消恢复'));

  // 2C) 双窗口场景3：甲开启偏好，在写入响应与刷新之间乙又关闭偏好 -> 以新读到的值展示，撤下恢复按钮
  serverAtt={context:true,goals:true,cards:true,preferences:false};
  d.info.attention={...serverAtt};
  onAfterWrite=()=>{serverAtt={context:true,goals:true,cards:true,preferences:false};}; // 写完后、refresh 读 summary 前乙关闭偏好
  await d.change('attention',{context:true,goals:true,cards:true,preferences:true});
  assert.equal(d.info.attention.preferences,false);
  assert.equal(d.lastAttentionChange,null); // 失效恢复快照已撤下
  assert.ok(d.banner.title.includes('已再次变化'));
  assert.ok(d.banner.body.includes('偏好参考（已暂停）'));
  assert.equal(main.innerHTML.includes('恢复上一组设置'),false);

  // 2D) 回读失败：提示尚未核实且不自动重发写入
  serverAtt={context:true,goals:true,cards:true,preferences:true};
  d.info.attention={...serverAtt};
  calls.length=0;
  failNextSummary=true;
  await assert.rejects(()=>d.change('attention',{context:true,goals:true,cards:true,preferences:false}),/网络抖动回读失败/);
  assert.equal(calls.filter(x=>x==='attention').length,0);
  calls.length=0;
  onAfterWrite=()=>{failNextSummary=true;};
  await d.change('attention',{context:true,goals:true,cards:true,preferences:false});
  assert.equal(calls.filter(x=>x==='attention').length,1); // 未自动重发！
  assert.equal(d.lastAttentionChange,null);
  assert.ok(d.banner.title.includes('失败（尚未核实'));
  assert.ok(main.innerHTML.includes('未自动重发'));

  // 3) 关闭目标参考后新建目标：不报“生效中”，明确“自动参考已暂停”；超 360 字目标与保护状态目标真实边界
  serverAtt={context:true,goals:false,cards:true,preferences:false};
  d.info.attention={...serverAtt};
  await d.change('goal',{text:'每周五汇总周报，跟踪交付风险'});
  assert.equal(d.banner.title.includes('生效中'),false);
  assert.ok(d.banner.title.includes('自动参考已暂停'));
  // 关闭偏好后新增偏好：banner 区分已保存与自动参考已暂停
  await d.change('remember',{input:{kind:'preference',claim:'新偏好',body:'简洁列出风险'}});
  assert.ok(d.banner.title.includes('自动参考已暂停'));
  assert.ok(d.banner.body.includes('手动查找'));
});

test('P2-B2-4：主题卡仅保留单一可撤销入口且撤销后不可来回切换；长目标与保护目标参考条件与详情一致',async t=>{
  const {lib,s}=lab(t);
  const pref1=remember(s,{kind:'preference',claim:'周报格式',body:'周报先给结论，再列风险'},true).item;
  const pref2=remember(s,{kind:'preference',claim:'风险分级',body:'高风险项标红并注明负责人'},true).item;

  // 1) 主题卡首次提炼 -> 撤销归档 -> 详情与折叠区均无第二个撤销按钮，刷新后也不可再次撤销复活
  const card=distill(s,[pref1.id],'汇报规范');
  const detailPanel={innerHTML:'',querySelector:()=>null};
  const {Desk}=loadBrainDesk(async (_url,init)=>{
    const body=JSON.parse(init.body);
    return new Response(JSON.stringify(await api(lib,body.op,body.args,{operator:true})),{status:200,headers:{'Content-Type':'application/json'}});
  });
  const d=Object.create(Desk.prototype);
  Object.assign(d,{
    rev:1,library:'project',space:'default',edit:true,page:'brain',
    catalog:{epoch:'e1',entries:[{id:'project',name:'Project'}]},
    info:{id:'default',name:'主记忆',operator:true,attention:choices(s)},
    abort:new AbortController(),
    el:{querySelectorAll:()=>[]},
    $:sel=>sel==='#detail'?detailPanel:sel==='.shell'?{clientWidth:1200}:null,
  });

  await d.inspect(card.id,false);
  assert.equal((detailPanel.innerHTML.match(/data-act="undoCard"/g)||[]).length,1); // 仅 1 个入口！

  // 撤销首次提炼 -> 归档 -> 不再提供撤销提炼（防止复活为 active）
  undoCard(s,{id:card.id,version:card.version});
  await d.inspect(card.id,false);
  assert.equal((detailPanel.innerHTML.match(/data-act="undoCard"/g)||[]).length,0);
  assert.equal(s.item(card.id).status,'archived');

  // 重新提炼两版（v1 -> v2 distill）-> 撤销退回 v1（v3 reason='撤销提炼'）-> 撤销后不再出现撤销按钮
  const card2=distill(s,[pref1.id],'汇报结构');
  const card2v2=distill(s,[pref1.id,pref2.id],'汇报结构');
  assert.equal(card2v2.version,2);
  await d.inspect(card2v2.id,false);
  assert.equal((detailPanel.innerHTML.match(/data-act="undoCard"/g)||[]).length,1);
  const card2Undone=undoCard(s,{id:card2v2.id,version:card2v2.version});
  assert.equal(card2Undone.version,3);
  await d.inspect(card2Undone.id,false);
  assert.equal((detailPanel.innerHTML.match(/data-act="undoCard"/g)||[]).length,0);

  // 非提炼修改（classify）后也不应显示撤销提炼
  const card3=distill(s,[pref2.id],'风险提示');
  s.update(card3.id,card3.version,{extra:{...card3.extra,region:'work'}},'classify');
  await d.inspect(card3.id,false);
  assert.equal((detailPanel.innerHTML.match(/data-act="undoCard"/g)||[]).length,0);

  // 2) 保护状态目标 & 366 字目标 vs 短活跃目标的真实 contextFor 边界与详情说明一致
  const shortGoal=goals(s,'每周五汇总周报并跟踪交付风险');
  const longGoal=goals(s,'每周五汇总周报并跟踪交付风险：'+'细则'.repeat(180));
  assert.ok(longGoal.body.length>360);
  const fixedGoal=goals(s,'每周五固定核对周报风险清单');
  const pProt=propose(s,{kind:'protect',target:fixedGoal.id,version:fixedGoal.version});
  execute(s,pProt.id,'reviewer');
  assert.equal(s.item(fixedGoal.id).status,'fixed');

  const frame=contextFor(s,'每周五周报风险汇总',{tokens:3000},true);
  assert.equal(frame.selected.some(x=>x.id===shortGoal.id),true);
  assert.equal(frame.selected.some(x=>x.id===longGoal.id),false);
  assert.equal(frame.selected.some(x=>x.id===fixedGoal.id),false);

  await d.inspect(longGoal.id,false);
  assert.ok(detailPanel.innerHTML.includes('超过 360 字'));
  await d.inspect(fixedGoal.id,false);
  assert.ok(detailPanel.innerHTML.includes('保护'));
  assert.ok(detailPanel.innerHTML.includes('不会自动进入对话参考'));
});

test('P2-B2-5：写后回读 500 重试成功清旧错；写后回读 403 失权区分“已保存成功、读取时失权”；写请求本身 403 仍报未写入',async ()=>{
  let serverAtt={context:true,goals:true,cards:true,preferences:true};
  let nextSummaryStatus=200;
  let expireAdminOnSummary=false;
  let expireAdminOnWrite=false;
  const calls=[];
  const okJson=obj=>new Response(JSON.stringify(obj),{status:200,headers:{'Content-Type':'application/json'}});
  const {Desk}=loadBrainDesk(async (_url,init)=>{
    const body=JSON.parse(init.body);
    calls.push({op:body.op});
    if(body.op==='libraries')return okJson({epoch:'e1',create:true,entries:[{id:'project',name:'Project'}]});
    if(body.op==='summary'){
      if(nextSummaryStatus!==200){const st=nextSummaryStatus;nextSummaryStatus=200;return new Response(JSON.stringify({error:'服务端回读超时'}),{status:st,headers:{'Content-Type':'application/json'}})}
      if(expireAdminOnSummary){
        expireAdminOnSummary=false;
        return new Response(JSON.stringify({error:'审核台会话已过期，请从终端重新打开'}),{status:403,headers:{'Content-Type':'application/json'}});
      }
      return okJson({id:body.args.space||'default',name:'主记忆',operator:true,version:'1.0.0-next.3.6',attention:{...serverAtt},counts:[],spaces:[{id:'default',name:'主记忆'},{id:'s2',name:'空间2'}],retired:[],groups:{},cfg:{resources:{online:false}}});
    }
    if(body.op==='attention'){
      if(expireAdminOnWrite){
        expireAdminOnWrite=false;
        return new Response(JSON.stringify({error:'审核台会话已过期，请从终端重新打开'}),{status:403,headers:{'Content-Type':'application/json'}});
      }
      const {context,goals,cards,preferences}=body.args;
      serverAtt={context,goals,cards,preferences};
      return okJson({...serverAtt});
    }
    if(body.op==='soul-versions')return okJson({ok:true,soul:'',cores:[],stale:0,cards:0,versions:[]});
    if(body.op==='review')return okJson({plans:[],events:[],receipts:[]});
    if(body.op==='list')return okJson({rows:[],n:0,page:0});
    return okJson({});
  },()=>true);

  const makeDesk=(space='default')=>{
    const toast={classList:{toggle(){}},textContent:''};
    const bar={innerHTML:'',querySelector:()=>null};
    const strip={innerHTML:'',querySelector:()=>null};
    const main={innerHTML:'',classList:{toggle(){}}};
    const ver={textContent:''};
    const d=Object.create(Desk.prototype);
    Object.assign(d,{
      rev:1,embedded:true,library:'project',space,admin:'adm-1',edit:true,page:'brain',theme:'auto',filter:{},
      catalog:{epoch:'e1',create:true,entries:[{id:'project',name:'Project'}]},
      info:{id:space,name:space==='default'?'主记忆':'空间2',operator:true,attention:{...serverAtt},counts:[],spaces:[{id:'default',name:'主记忆'},{id:'s2',name:'空间2'}],retired:[],groups:{},cfg:{resources:{online:false}}},
      abort:new AbortController(),views:new Map(),lastAttentionChange:null,_pendingWrite:null,_pendingWriteAuth:null,_lastWriteOutcome:null,
      el:{querySelectorAll:()=>[]},
      $:sel=>({'.toast':toast,'.bar':bar,'.statstrip':strip,'main':main,'#version':ver,'#detail':null,'.shell':{clientWidth:1024}})[sel]||null,
    });
    return {d,main,toast,bar};
  };

  // 1) 关闭偏好成功，回读一次 500，然后点「重试核实」读取成功 -> 清掉旧错，显示最新实际状态，不重复写入
  const f1=makeDesk();
  calls.length=0;
  // 让 pre-write summary 通过，随后 refresh 的 summary 返回 500
  let seenAtt=false;
  const {Desk:Desk1}=loadBrainDesk(async (_url,init)=>{
    const body=JSON.parse(init.body);
    calls.push({op:body.op,hasAdmin:!!init.headers['x-hui-admin']});
    if(body.op==='summary'){
      if(seenAtt&&nextSummaryStatus!==200){const st=nextSummaryStatus;nextSummaryStatus=200;return new Response(JSON.stringify({error:'回读500'}),{status:st,headers:{'Content-Type':'application/json'}})}
      return okJson({id:'default',name:'主记忆',operator:true,version:'1.0.0-next.3.4',attention:{...serverAtt},counts:[],spaces:[{id:'default',name:'主记忆'}],retired:[],groups:{},cfg:{resources:{online:false}}});
    }
    if(body.op==='attention'){seenAtt=true;const {context,goals,cards,preferences}=body.args;serverAtt={context,goals,cards,preferences};return okJson({...serverAtt})}
    if(body.op==='soul-versions')return okJson({ok:true,soul:'',cores:[],stale:0,cards:0,versions:[]});
    if(body.op==='review')return okJson({plans:[],events:[],receipts:[]});
    if(body.op==='list')return okJson({rows:[],n:0,page:0});
    return okJson({});
  },()=>true);
  Object.setPrototypeOf(f1.d,Desk1.prototype);
  nextSummaryStatus=500;
  await f1.d.change('attention',{context:true,goals:true,cards:true,preferences:false});
  assert.equal(serverAtt.preferences,false);
  assert.equal(calls.filter(c=>c.op==='attention').length,1);
  assert.equal(f1.d.banner.readbackFailed,true);
  assert.ok(f1.main.innerHTML.includes('重试核实'));

  // 点「重试核实」（refresh）读取成功 -> 清掉旧错误，显示最新实际状态，未自动重写
  await f1.d.refresh();
  assert.equal(calls.filter(c=>c.op==='attention').length,1); // 仍只有 1 次写入
  assert.equal(f1.d.banner.readbackFailed,undefined);
  assert.equal(f1.main.innerHTML.includes('回读核实失败'),false);
  assert.ok(f1.d.banner.body.includes('偏好参考（已暂停）'));
  assert.ok(f1.d.banner.body.includes('未自动重新写入'));

  // 2) 开启偏好成功，回读遇到会话过期 403 -> 明确保存已成功、读取时会话已过期，不误报“未写入”或“设置已再次变化”
  serverAtt={context:true,goals:true,cards:true,preferences:false};
  calls.length=0;
  let seenWrite2=false;
  const {Desk:Desk2}=loadBrainDesk(async (_url,init)=>{
    const body=JSON.parse(init.body);
    calls.push({op:body.op});
    if(body.op==='libraries')return okJson({epoch:'e1',create:true,entries:[{id:'project',name:'Project'}]});
    if(body.op==='summary'){
      if(seenWrite2)return new Response(JSON.stringify({error:'审核台会话已过期，请从终端重新打开'}),{status:403,headers:{'Content-Type':'application/json'}});
      return okJson({id:body.args.space||'default',name:'主记忆',operator:true,version:'1.0.0-next.3.6',attention:{...serverAtt},counts:[],spaces:[{id:'default',name:'主记忆'},{id:'s2',name:'空间2'}],retired:[],groups:{},cfg:{resources:{online:false}}});
    }
    if(body.op==='attention'){seenWrite2=true;const {context,goals,cards,preferences}=body.args;serverAtt={context,goals,cards,preferences};return okJson({...serverAtt})}
    if(body.op==='soul-versions')return okJson({ok:true,soul:'',cores:[],stale:0,cards:0,versions:[]});
    if(body.op==='review')return okJson({plans:[],events:[],receipts:[]});
    if(body.op==='list')return okJson({rows:[],n:0,page:0});
    return okJson({});
  },()=>true);
  const f2=makeDesk('default');
  Object.setPrototypeOf(f2.d,Desk2.prototype);
  await f2.d.change('attention',{context:true,goals:true,cards:true,preferences:true});
  assert.equal(serverAtt.preferences,true);
  assert.equal(calls.filter(c=>c.op==='attention').length,1);
  assert.equal(f2.d.edit,false);
  assert.match(f2.bar.innerHTML,/会话已过期 · 只读/);
  assert.equal(f2.d.banner.body.includes('本次操作未写入'),false);
  assert.ok(f2.d.banner.title.includes('保存请求已成功'));
  assert.equal(f2.toast.textContent.includes('设置已再次变化'),false);
  assert.ok(f2.toast.textContent.includes('保存请求已成功'));

  // 3) 对照：写入请求本身返回 403 会话过期 -> 仍必须明确报“本次操作未写入”并撤销可写态
  serverAtt={context:true,goals:true,cards:true,preferences:true};
  expireAdminOnWrite=true;
  const f3=makeDesk('default');
  await f3.d.run(null,()=>f3.d.change('attention',{context:true,goals:true,cards:true,preferences:false}));
  assert.equal(serverAtt.preferences,true); // 未写入
  assert.equal(f3.d.edit,false);
  assert.ok(f3.d.banner.body.includes('本次操作未写入'));
});
