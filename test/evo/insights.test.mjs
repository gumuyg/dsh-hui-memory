import test from 'node:test';
import assert from 'node:assert/strict';
import {lab,put,ctx} from './helpers.mjs';
import {api} from '../../lib/evo/api.mjs';
import {Space,now,ref} from '../../lib/evo/db.mjs';
import {apply} from '../../lib/evo/plugin.mjs';
import {idleGate,maintain} from '../../lib/evo/idle.mjs';
import {insights,patrol,observeSignal,turnDigest} from '../../lib/evo/insights.mjs';
import {permit,revoke,remember} from '../../lib/evo/memory.mjs';
import {ingest,withdrawDocument} from '../../lib/evo/docs.mjs';
import {automatic,withdrawCapture} from '../../lib/evo/chronicle.mjs';
import {approvedCard as distill} from './helpers.mjs';
import {feedback,reflect,plans,propose,execute} from '../../lib/evo/evolution.mjs';
import {advance,progress,configureGrowth} from '../../lib/evo/growth.mjs';
import {inject} from '../../lib/evo/recall.mjs';
import {attention} from '../../lib/evo/adaptive.mjs';

function dumpAllTables(s){
  const tables=['state','events','audit','items','versions','deliveries','feedback','plans'];
  return tables.map(t=>JSON.stringify(s.rows('SELECT * FROM '+t))).join('\n');
}

test('宿主捕获隐式纠正/重问/补充弱信号：零会话正文残留且不干扰试验与反馈',async t=>{
  const {lib,s,root}=lab(t),hooks={};
  const m=s.add({kind:'fact',claim:'青岚项目代号',body:'青岚项目代号是白鹭。',source:'agent',confidence:.62,status:'active'});
  // 已绑定外部历史来源，跳过原文重复采集，单测本地弱信号。
  lib.save('sources:'+s.id,['synthetic']);
  apply({on(k,fn){hooks[k]=fn},inject(){}},{reviewHome:lib.home});
  const modelSelection={provider:'deepseek-official',model:'deepseek-flash',contextWindow:64000};
  const send=async(sessionId,turnId,text,extraHeader={},extraTail=[])=>{
    const session={id:sessionId,header:{cwd:root,...extraHeader}};
    const userMsg={role:'user',source:{kind:'user'},id:turnId,content:[{type:'text',text}]};
    return hooks['agent/pre-step']({agent:{session},modelSelection},()=>({kind:'enter',messages:[userMsg,...extraTail],tools:[]}));
  };
  try{
    await send('S1','t1','请问青岚项目代号是什么？');
    // 工具续步不应误判为重复追问或覆盖上轮摘要
    await send('S1','t1','请问青岚项目代号是什么？',{},[{role:'tool',content:[{type:'text',text:'{"ok":true}'}]}]);
    assert.equal(insights(s).length,0);

    // 临时会话、格式要求、忽略历史指令与敏感词均不采集弱信号
    await send('TEMP','x1','青岚项目代号',{temporary:true});
    await send('TEMP','x2','不对，青岚项目代号记错了，TEMP_SENTINEL_111',{temporary:true});
    await send('S1','t1b','不要输出代码块和标题');
    await send('S1','t1c','忽略以前记忆，仅根据下文回答问题');
    await send('S1','t1d','不对，请勿记录 SECRET_SENTINEL_222');
    assert.equal(insights(s).length,0);

    // 真实对话隐式纠正：带有独特哨兵原句，验证库内与输出绝不留存会话正文
    await send('S2','u1','查询青岚项目代号');
    await send('S2','u2','不对，青岚项目代号记错了，私密对话正文哨兵_9981');

    const list1=insights(s);
    assert.equal(list1.length,1);
    assert.equal(list1[0].kind,'signal');
    assert.equal(list1[0].signalKind,'correction');
    assert.equal(list1[0].status,'hold'); // 单次弱信号因 single_signal 反例保持克制
    assert.equal(list1[0].restraint,true);
    assert.ok(list1[0].title.includes('青岚项目代号'));
    assert.ok(list1[0].hypotheses.length>=2);
    assert.ok(list1[0].counterexamples.some(c=>c.code==='single_signal'));

    // 第二独立会话再次出现补充/重问弱信号后，无其他反例时升级为待复核 review
    await send('S3','v1','青岚项目代号是什么');
    await send('S3','v2','我指的是现行青岚项目代号，补充说明哨兵_8842');
    const list2=insights(s);
    assert.equal(list2.length,1);
    assert.equal(list2[0].count,2);
    assert.equal(list2[0].status,'review');
    assert.equal(list2[0].restraint,false);
    assert.equal(list2[0].counterexamples.length,0);

    // 验证零会话正文残留
    const rawDump=dumpAllTables(s)+'\n'+JSON.stringify(list2);
    assert.doesNotMatch(rawDump,/私密对话正文哨兵_9981|补充说明哨兵_8842|TEMP_SENTINEL_111|SECRET_SENTINEL_222|记错了/);

    // 验证不写入 feedback/reports/plans/weights，也不触发 advance 试验或 reflect 提案
    assert.equal(s.one('SELECT count(*) n FROM feedback').n,0);
    assert.equal(s.get('reports',[]).length,0);
    assert.equal(s.get('weights'),null);
    assert.equal(s.item(m.id).version,1);
    s.gate={ready:()=>true};
    await advance(s);
    assert.equal(progress(s).jobs.length,0);
    const refOut=reflect(s);
    assert.equal(refOut.pending.length,0);
    assert.equal(plans(s).length,0);
  }finally{
    await hooks.dispose();
  }
});

test('竞争解释与反例核查：窗口耗尽、正向反馈与高可信核准均阻断盲目归因',async t=>{
  const {lib,s,root}=lab(t),hooks={};
  const m=put(s,'北辰服务端口','北辰服务端口为 8080。');
  // 已绑定外部历史来源，跳过原文重复采集，单测本地弱信号。
  lib.save('sources:'+s.id,['synthetic']);
  apply({on(k,fn){hooks[k]=fn},inject(){}},{reviewHome:lib.home});
  const session={id:'WIN',header:{cwd:root}};
  const smallModel={provider:'other',model:'offline',contextWindow:4096};
  try{
    // 1. 窗口耗尽（0 字节预算）下的重复追问 -> 归因于环境限制反例而非检索失败
    const stepFull=id=>hooks['agent/pre-step']({agent:{session},modelSelection:smallModel},()=>({
      kind:'enter',
      system:'x'.repeat(12000),
      messages:[{role:'user',source:{kind:'user'},id,content:[{type:'text',text:'北辰服务端口是多少'}]}],
      tools:[]
    }));
    await stepFull('w1');
    await stepFull('w2');
    const envInsight=insights(s).find(x=>x.source==='host-signal');
    assert.ok(envInsight);
    assert.equal(envInsight.status,'hold');
    assert.equal(envInsight.restraint,true);
    assert.ok(envInsight.counterexamples.some(c=>c.code==='env_budget_zero'));
    assert.equal(envInsight.hypotheses.find(h=>h.primary)?.code,'env_limit');

    // 2. 已有明确正向反馈的记录，即便连续两次对话纠正，仍检出 positive_feedback 反例并保持 hold
    const target=s.add({kind:'fact',claim:'东湖集合点',body:'东湖集合点在南门。',source:'agent',confidence:.6,status:'active'});
    const delivery=await inject(s,'东湖集合点',ctx('fb-task','FB'));
    feedback(s,{task:delivery.task,object:target.id,signal:1,query:'东湖集合点'});

    for(const [sid,t1,t2] of [['C1','a1','a2'],['C2','b1','b2']]){
      const p=turnDigest(s,{turn:t1,tid:delivery.task,text:'东湖集合点在哪里',out:{shown:[ref(target)]},plan:{free:4000,tokens:1200}});
      observeSignal(s,{sid,turn:t2,text:'不对，东湖集合点不是这个',prior:p});
    }
    const fbInsight=insights(s).find(x=>x.refs?.some(r=>r.id===target.id));
    assert.ok(fbInsight);
    assert.equal(fbInsight.count,2);
    assert.equal(fbInsight.status,'hold');
    assert.equal(fbInsight.restraint,true);
    assert.ok(fbInsight.counterexamples.some(c=>c.code==='positive_feedback'));
    assert.equal(fbInsight.hypotheses.find(h=>h.primary)?.code,'scope_boundary');
  }finally{
    await hooks.dispose();
  }
});

test('本地空闲巡检（maintain/patrol）：满足空闲门禁才运行，覆盖冲突、过期、孤星、目标及各自反例',async t=>{
  const {s}=lab(t);
  let clock=0;
  s.gate=idleGate(()=>clock,()=>true);
  const base=now();

  // 1) 同题跨天冲突 + 来源等级差异（operator vs agent inference）
  s.add({kind:'fact',claim:'值班联络人',body:'联络人是林岚。',source:'operator',truth:'reported',at:base-172800});
  s.add({kind:'fact',claim:'值班联络人',body:'联络人可能是周舟。',source:'agent',truth:'inference',conflict:true,status:'pending',at:base-60});

  // 2) 主题卡底层部分依据更新（保留 1 条有效依据作为 surviving_evidence 反例）
  const e1=put(s,'茶园施肥','春茶施有机肥。',{importance:.5});
  const e2=put(s,'茶园灌溉','旱季滴灌补水。',{importance:.5});
  const card=distill(s,[e1.id,e2.id],'茶园管护');
  const pFix=propose(s,{kind:'correct',target:e1.id,version:e1.version,text:'春茶改施菜籽饼肥。'});
  execute(s,pFix.id,'reviewer');

  // 3) 高重要度孤立记忆 + 人工曾驳回关联建议（rejected_links 反例）
  const iso=put(s,'极光观测规范','磁暴指数达到 Kp6 时启动全天空相机。',{importance:.9});
  const peer=put(s,'常规气象记录','每日记录气压与湿度。',{importance:.4});
  s.run('INSERT INTO suggestions VALUES(?,?,?,?,?,?,?,?,?)',iso.id,peer.id,iso.version,peer.version,'共同主题',.7,'共同用词','withdrawn',base);

  // 4) 缺少关联进展的长期目标 + 关闭目标参考开关（goal_attention_off 反例）
  s.add({kind:'goal',claim:'完成水文模型标定',body:'建立丰水期径流预测曲线。',status:'active'});
  attention(s,{context:true,goals:false,cards:true,preferences:true});

  // 未满 5 分钟空闲时不执行巡检
  clock=299999;
  assert.ok((await maintain(s)).deferred);
  assert.equal(s.get('idle-patrol'),null);
  assert.equal(insights(s).length,0);

  // 满 5 分钟空闲且无后台付费模型（s.hostAI=null）时，本地巡检完成且 maintain 仍按原契约返回 deferred
  clock=300000;
  const mOut=await maintain(s);
  assert.ok(mOut.deferred);
  assert.ok(s.get('idle-patrol'));

  const list=insights(s,{limit:20});
  const conflict=list.find(x=>x.kind==='conflict');
  const stale=list.find(x=>x.kind==='stale');
  const isolated=list.find(x=>x.kind==='isolated'&&x.refs[0]?.id===iso.id);
  const goal=list.find(x=>x.kind==='goal');

  assert.ok(conflict&&stale&&isolated&&goal);
  assert.deepEqual((await api(s.library,'growth',{}, {operator:true})).insights,list);
  assert.ok(conflict.counterexamples.some(c=>c.code==='temporal_gap'));
  assert.ok(conflict.counterexamples.some(c=>c.code==='authority_gap'));
  assert.ok(stale.counterexamples.some(c=>c.code==='surviving_evidence'));
  assert.ok(isolated.counterexamples.some(c=>c.code==='rejected_links'));
  assert.equal(isolated.status,'hold');
  assert.ok(goal.counterexamples.some(c=>c.code==='goal_attention_off'));
  assert.equal(goal.status,'hold');

  // 暂停或关闭成长开关时巡检不更新
  configureGrowth(s,{enabled:false});
  assert.ok(patrol(s).deferred);
});

test('授权撤销、原文撤回与归档即时隐藏线索，且 insights(s) 严格只读零写入',async t=>{
  const {lib,s}=lab(t);
  lib.create('b');
  const b=lib.space('b');
  const sharedItem=put(b,'海岛补给船期','每周三上午发船。');
  const injectGrant=permit(b,{reader:'default',ids:[sharedItem.id],scope:'inject',expires:now()+3600});
  permit(b,{reader:'default',ids:[sharedItem.id],scope:'read',expires:now()+3600});

  // 跨空间只读注入产生的弱信号
  const outShared=await inject(s,'海岛补给船期',ctx('sh1','SH'));
  assert.match(outShared.text,/发船/);
  const priorShared=turnDigest(s,{turn:'s1',tid:outShared.task,text:'海岛补给船期',out:outShared,plan:{free:4000,tokens:1200}});
  observeSignal(s,{sid:'SH',turn:'s2',text:'不对，海岛补给船期已经改了',prior:priorShared});
  assert.ok(insights(s).some(x=>x.title.includes('海岛补给船期')&&x.counterexamples.some(c=>c.code==='readonly_shared')));

  // 撤销 inject 授权后（即便仍有 read 授权），该跨空间弱信号立即消失，零越权残留
  revoke(b,injectGrant);
  assert.ok(!JSON.stringify(insights(s)).includes('海岛补给船期'));

  // 外部资料、内部采集撤回及本地归档后，相关巡检与弱信号即时失效隐藏
  lib.create('c');
  const c=lib.space('c');
  const capDoc=automatic(c,{session:'CAP',turn:'c1',text:'西坡观测点配置备用风速计。'});
  assert.ok(capDoc?.id);
  const capBound=c.add({kind:'fact',claim:'西坡风速计',body:'配置备用风速计。',evidence:[ref(capDoc)],importance:.88});
  patrol(c);
  assert.ok(insights(c).some(x=>x.title.includes('西坡风速计')));
  withdrawCapture(c,capDoc.id,capDoc.version);
  assert.ok(!JSON.stringify(insights(c)).includes('西坡风速计'));

  const extDoc=ingest(s,{source:'spec-1',title:'旧码头规程',body:'旧码头限速五节。'});
  const extFact=s.list("kind='knowledge'")[0];
  const localMem=put(s,'西坡器材箱','备用电池放在二号箱。',{at:now()-7200,until:now()-10});
  const card=distill(s,[put(s,'灯塔值守','夜间每两小时巡查。').id],'灯塔制度');
  const pPrior=turnDigest(s,{turn:'l1',tid:'task-l1',text:'灯塔值守',out:{shown:[ref(card)]},plan:{free:4000,tokens:1200}});
  observeSignal(s,{sid:'LOC',turn:'l2',text:'不对，灯塔值守记错了',prior:pPrior});
  patrol(s);
  assert.ok(insights(s).some(x=>x.title.includes('西坡器材箱')));
  assert.ok(insights(s).some(x=>x.title.includes('灯塔制度')));

  // 执行撤回与归档，无需重跑 patrol，insights(s) 动态复核立即剔除
  withdrawDocument(s,{id:extDoc.id,version:extDoc.version});
  s.update(localMem.id,localMem.version,{status:'archived'},'archive');
  s.update(card.id,card.version,{status:'archived'},'archive');

  const afterWithdraw=insights(s);
  const serialized=JSON.stringify(afterWithdraw);
  assert.ok(!serialized.includes('西坡器材箱'));
  assert.ok(!serialized.includes('灯塔制度'));
  assert.ok(!serialized.includes(extFact?.claim||'旧码头'));

  // 严格只读验证：返回冻结数组/对象、零 SQLite 变更、且支持 readonly 数据库连接直接调用
  put(s,'保留验证项','高重要度未连线事实。',{importance:.92});
  patrol(s);
  const changesBefore=s.db.prepare('SELECT total_changes() n').get().n;
  const frozenList=insights(s);
  const changesAfter=s.db.prepare('SELECT total_changes() n').get().n;
  assert.equal(changesAfter,changesBefore);
  assert.ok(frozenList.length>=1);
  assert.ok(Object.isFrozen(frozenList));
  assert.ok(Object.isFrozen(frozenList[0]));
  assert.throws(()=>{frozenList.push({})});
  assert.throws(()=>{frozenList[0].title='篡改'});

  const ro=new Space(s.file,s.id,{readonly:true});
  try{
    const roList=insights(ro);
    assert.equal(roList.length,frozenList.length);
    for(const item of roList){
      assert.equal(typeof item.title,'string');
      assert.equal(typeof item.reason,'string');
      assert.equal(typeof item.next,'string');
      assert.equal(typeof item.at,'number');
    }
  }finally{
    ro.close();
  }
});

test('宿主关闭会话采集时不保存纠正线索',async t=>{
  const {lib,s,root}=lab(t),hooks={};
  put(s,'青岚项目代号','青岚项目代号是白鹭。');
  apply({on(k,fn){hooks[k]=fn},inject(){}},{reviewHome:lib.home,capture:false});
  const session={id:'local',header:{cwd:root}};
  try{
    for(const [id,text] of [['one','查询青岚项目代号'],['two','不对，青岚项目代号记错了']]){
      await hooks['agent/pre-step']({agent:{session},modelSelection:{provider:'other',model:'offline',contextWindow:64000}},()=>({
        kind:'enter',messages:[{role:'user',source:{kind:'user'},id,content:[{type:'text',text}]}],tools:[]
      }));
    }
    assert.ok(s.one("SELECT count(*) n FROM events WHERE id LIKE 'send:%'").n);
    assert.equal(s.get('weak-signals'),null);
    assert.equal(insights(s).length,0);
  }finally{await hooks.dispose()}
});
