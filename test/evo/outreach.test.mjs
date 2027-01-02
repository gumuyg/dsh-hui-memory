import test from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {lab} from './helpers.mjs';
import {Fleet,initialize} from '../../lib/evo/fleet.mjs';
import {apply} from '../../lib/evo/plugin.mjs';
import {api} from '../../lib/evo/api.mjs';
import {allowedMinutes,beijingTime} from '../../lib/evo/outreach-time.mjs';
import {outreach,configure,tick,answered,drawSlots} from '../../lib/evo/outreach.mjs';

const at=(h,m=0,d=4)=>new Date(Date.UTC(2027,0,d,h-8,m));
const plan={balanceGuard:false,enabled:true,sessionId:'chat-one',model:'small',provider:'demo',days:[1,2],mode:'window',offPeak:false,windows:[['08:00','08:01'],['12:00','12:01'],['18:00','18:01'],['22:00','22:01']],gap:30,quiet:true,limit:4,from:'23:00',to:'08:00',rev:0};
function setup(t){
  let fleet;t.after(()=>fleet?.close());
  const {root}=lab(t),dir=join(root,'hub'),sent=[];
  initialize(dir,['ocean','hill'].map(id=>({id,name:id,workspace:join(root,id),space:'default'})));
  fleet=new Fleet(dir);
  const agent={session:{id:'chat-one',header:{cwd:join(root,'ocean')}},model:{current:()=>({provider:'demo',model:'small'})},
    status:'idle',inbox:{hasPending:false},followup:m=>sent.push(m)};
  const {s}=fleet.bind(agent.session);
  const host={sessionId:agent.session.id,getAgent:id=>id===agent.session.id?agent:null};
  return {s,agent,host,sent,other:fleet.libs.get('hill').space('default')};
}
test('主动发话默认关闭，任意库均只接受本空间真实会话，禁用可保存时间草稿',async t=>{
  const {s,other,host,agent}=setup(t);
  assert.equal(outreach(s).enabled,false);
  assert.throws(()=>configure(other,plan,host));
  assert.throws(()=>configure(s,plan,{}));
  agent.session.header.temporary=true;
  assert.throws(()=>configure(s,plan,host));
  await assert.rejects(api(s.library,'outreach',plan,{...host,space:s.id}));
  const draft=await api(other.library,'outreach',{...plan,enabled:false},{operator:true,space:other.id});
  assert.deepEqual(draft.windows,plan.windows);
  assert.equal(outreach(s).rev,0);
  assert.throws(()=>configure(other,{...plan,enabled:false},host));
});
test('主动发话拒绝无效模式、时段、间隔、次数和星期',t=>{
  const {s,host}=setup(t);
  for(const patch of [{mode:'fixed'},{windows:[]},{windows:[['10:00','10:00']]},{windows:[['24:00','00:00']]},{gap:0},{gap:1441},{quiet:'false'},{limit:0},{limit:1441},{maxGap:29},{maxGap:1441},{maxGap:30.2},{maxGap:null},{limit:1.2},{days:[]},{days:[7]},{from:'10:60'}])
    assert.throws(()=>configure(s,{...plan,...patch},host));
});
test('星期与跨午夜静默、时刻去重、回复解锁、每日限额、次日恢复',t=>{
  const {s,host,sent,other}=setup(t);
  configure(s,plan,host);
  const run=(...args)=>tick(s,host.getAgent,at(...args));
  run(8,0,3);run(1);run(7,59);assert.equal(sent.length,0);
  run(8);run(8);run(12);
  assert.equal(sent.length,1);assert.equal(sent[0].source.kind,'hui-trigger');
  assert.match(sent[0].content[0].text,/当前北京时间：2027-01-04 周一 08:00/);
  answered(s,'other');run(18);assert.equal(sent.length,1);
  answered(s,host.sessionId);run(18);assert.equal(sent.length,1);run(22);assert.equal(sent.length,2);
  answered(s,host.sessionId);run(23);run(1,0,5);run(8,0,5);assert.equal(sent.length,3);
  assert.equal(outreach(other).enabled,false);
  assert.equal(outreach(s,at(8,0,5)).used,1);
});
test('忙碌、模型变化和工作区漂移不改投，关闭后不触发',t=>{
  const {s,host,agent,sent}=setup(t);
  const saved=configure(s,plan,host);
  agent.status='running';tick(s,host.getAgent,at(8));agent.status='idle';tick(s,host.getAgent,at(8));
  const original=agent.model;agent.model={current:()=>({provider:'demo',model:'different'})};
  tick(s,host.getAgent,at(12));agent.model=original;
  const cwd=agent.session.header.cwd;agent.session.header.cwd=join(cwd,'else');
  tick(s,host.getAgent,at(18));agent.session.header.cwd=cwd;
  configure(s,{...plan,enabled:false,rev:saved.rev},{});
  tick(s,host.getAgent,at(22));assert.equal(sent.length,0);
});

test('模拟宿主由随机时段触发进入模型流，只执行一次，无工具、无采集，拒绝重复轮次',async t=>{
  const {s,host,sent}=setup(t),hooks={},calls=[],agent=host.getAgent(host.sessionId);
  const llm={async *stream(request){calls.push(request);yield {type:'finish',reason:{kind:'stop'}}}};
  const services={agents:{get:host.getAgent},llm};
  apply({on(k,fn){hooks[k]=fn},inject([key],fn){if(services[key])fn({get:k=>services[k]})}},
    {reviewHome:s.library.fleet.home});
  try{
    configure(s,plan,host);
    tick(s,host.getAgent,at(8));
    const step=()=>hooks['agent/pre-step']({agent,modelSelection:agent.model.current()},()=>({kind:'enter',messages:sent}));
    assert.equal((await step()).kind,'enter');
    const run=()=>hooks['llm/stream']({...agent.model.current(),sessionId:host.sessionId,messages:sent,tools:[{name:'fake'}],maxTokens:8192},
      ()=>assert.fail('不应进入普通工具流'));
    for await(const chunk of run())assert.equal(chunk.type,'finish');
    assert.throws(run);
    assert.equal((await step()).kind,'reject');
    assert.equal(calls.length,1);
    assert.equal(calls[0].tools,undefined);assert.equal(calls[0].maxTokens,512);
    assert.equal(s.one('SELECT count(*) AS n FROM deliveries').n,0);
    assert.equal(s.one('SELECT count(*) AS n FROM events').n,0);
    assert.equal(outreach(s).waiting,true);
    hooks['agent/status']({agent,status:'idle'});
    await hooks['agent/pre-step']({agent,modelSelection:agent.model.current()},()=>({kind:'enter',messages:[
      {role:'user',source:{kind:'user'},id:'real',content:[{type:'text',text:'今天真好'}]}]}));
    assert.equal(outreach(s).waiting,false);
  }finally{await hooks.dispose()}
});
test('重新打开库仍限制当日次数，未回复不跨天重发，更新设置不能重置额度',t=>{
  const {s,host,sent}=setup(t);
  configure(s,{...plan,windows:[['08:00','08:01']],limit:1},host);
  tick(s,host.getAgent,at(8));
  const fleet=new Fleet(s.library.fleet.home);
  try{
    const reopened=fleet.libs.get('ocean').space('default');
    configure(reopened,{...plan,windows:[['12:00','12:01'],['18:00','18:01']],limit:1,rev:1},host);
    tick(reopened,host.getAgent,at(12));
    assert.equal(sent.length,1);
    configure(reopened,{...plan,windows:[['12:00','12:01'],['18:00','18:01']],limit:2,rev:2},host);
    tick(reopened,host.getAgent,at(12,0,5));
    assert.equal(sent.length,1);
    answered(reopened,host.sessionId);
    tick(reopened,host.getAgent,at(18,0,5));
    assert.equal(sent.length,2);
  }finally{fleet.close()}
});

test('全天模式扣除自定义跨夜静默后只在可用时段随机，按自然日去重，不因重启重抽',t=>{
  const {s,host,sent}=setup(t);
  const p={...plan,mode:'anytime',windows:[],from:'18:00',to:'10:00',limit:5,gap:30};
  configure(s,p,host);
  tick(s,host.getAgent,at(0));
  const first=s.get('outreachDraw');
  const fleet=new Fleet(s.library.fleet.home);
  try{
    const reopened=fleet.libs.get('ocean').space('default');
    tick(reopened,host.getAgent,at(1));
    assert.deepEqual(reopened.get('outreachDraw'),first);
    assert.equal(first.slots.length,5);
    for(const [i,m] of first.slots.entries()){
      assert.ok(m>=600&&m<1080&&(!i||m-first.slots[i-1]>=30));
      tick(reopened,host.getAgent,at(0,m));
      answered(reopened,host.sessionId);
      tick(reopened,host.getAgent,at(0,m));
    }
    assert.equal(sent.length,5);
    tick(reopened,host.getAgent,at(0,0,5));
    assert.equal(reopened.get('outreachDraw').day,'2027-01-05');
  }finally{fleet.close()}
});
test('时段模式合并重叠、跨夜按当天星期，全天可关闭免打扰，两种模式仅从交集抽取',t=>{
  const {s,host}=setup(t);
  const windows=[['22:00','02:00'],['01:30','03:00'],['12:00','12:45']];
  const p={...plan,windows,from:'23:30',to:'01:00',limit:24,gap:1};
  const a=allowedMinutes(p);
  assert.equal(a.length,255);
  assert.equal(a[0],60);assert.equal(a.at(-1),1409);
  assert.equal(allowedMinutes({...p,mode:'anytime',quiet:false}).length,1440);
  assert.deepEqual(allowedMinutes({...p,windows:[['00:00','00:59']]}),[]);
  assert.throws(()=>configure(s,{...p,windows:[['00:00','00:59']]},host));
  configure(s,p,host);
  tick(s,host.getAgent,at(1,0,3));assert.equal(s.get('outreachDraw'),null);
  tick(s,host.getAgent,at(0));
  assert.ok(s.get('outreachDraw').slots.every(m=>a.includes(m)));
  assert.notDeepEqual(drawSlots(a,4,1,()=>0),drawSlots(a,4,1,()=>0.999));
});
test('旧版定点配置不会自行转为随机发话，保留星期、免打扰和配额',t=>{
  const {s,host,sent}=setup(t);
  s.set('outreach',{enabled:true,rev:8,days:[1],from:'18:00',to:'10:00',times:['11:00'],limit:5,sessionId:host.sessionId});
  tick(s,host.getAgent,at(11));assert.equal(sent.length,0);
  const p=outreach(s);
  assert.equal(p.enabled,false);assert.equal(p.legacy,true);assert.equal(p.limit,5);
  assert.deepEqual(p.days,[1]);assert.equal(p.from,'18:00');assert.equal(p.to,'10:00');
  assert.equal('times' in p,false);
});
test('跳过错过的机会，跨日遵守最小间隔，重新保存不能增加当日额度',t=>{
  const {s,host,sent}=setup(t);
  const p={...plan,quiet:false,windows:[['00:01','00:02'],['23:59','00:00']],gap:30};
  configure(s,p,host);
  tick(s,host.getAgent,at(0));tick(s,host.getAgent,at(12));assert.equal(sent.length,0);
  tick(s,host.getAgent,at(23,59));answered(s,host.sessionId);
  tick(s,host.getAgent,at(0,1,5));assert.equal(sent.length,1);
  tick(s,host.getAgent,at(23,59,5));assert.equal(sent.length,2);
  configure(s,{...p,rev:1,limit:1},host);
  tick(s,host.getAgent,at(23,59,5));assert.equal(sent.length,2);
});

test('北京时间的工作日、周末、法定节假日边界与低峰默认值',t=>{
  const {s,host}=setup(t);
  const defaults=outreach(s);
  assert.equal(defaults.offPeak,true);
  assert.equal(defaults.enabled,false);
  const pool=allowedMinutes(defaults);
  assert.equal(pool.length,17*60);
  for(const m of [0,539,720,839,1080,1439])assert.ok(pool.includes(m));
  for(const m of [540,719,840,1079])assert.ok(!pool.includes(m));
  assert.equal(beijingTime(new Date('2026-12-31T16:00:00Z')).day,'2027-01-01');
  for(const iso of ['2027-01-01','2027-01-02','2027-02-08','2027-09-15','2026-10-01']){
    const {hasPeak}=beijingTime(new Date(iso+'T03:00:00Z'));
    assert.equal(hasPeak,false);
    assert.equal(allowedMinutes(defaults,hasPeak).length,1440);
  }
  const p={...plan,windows:[['09:00','12:00']],offPeak:true,days:[1,5],quiet:false};
  configure(s,p,host);
  tick(s,host.getAgent,at(8,0,1));
  assert.equal(s.get('outreachDraw').slots.length>0,true);
  tick(s,host.getAgent,at(8));
  assert.deepEqual(s.get('outreachDraw').slots,[]);
});
test('低峰抽取不越界，全天模式可在高峰发话，用户未授权不能绕过峰值过滤',t=>{
  const {s,host,sent}=setup(t);
  t.mock.method(Math,'random',()=>0);
  const cfg={...plan,windows:[],offPeak:true,quiet:false,limit:24};
  configure(s,cfg,host);
  tick(s,host.getAgent,at(10));
  const slots=s.get('outreachDraw').slots;
  assert.ok(slots.length>0&&slots.every(m=>allowedMinutes(cfg).includes(m)));
  assert.throws(()=>configure(s,{...cfg,rev:1,mode:'anytime'},host));
  configure(s,{...cfg,rev:1,mode:'anytime',offPeak:false},host);
  assert.equal(sent.length,0);
  tick(s,host.getAgent,at(10,0,5));
  assert.equal(sent.length,1);
  assert.match(sent[0].content[0].text,/周二 10:00/);
});
test('3.17 只读查看下一次抽中的发话机会，排除已消费的分钟与失效计划',t=>{
  const {s,host,sent}=setup(t);
  configure(s,plan,host);
  assert.equal(outreach(s,at(7)).nextSlot,null);
  tick(s,host.getAgent,at(7));
  const draw=s.get('outreachDraw');
  assert.equal(outreach(s,at(7)).nextSlot,'08:00');
  assert.equal(outreach(s,at(8,1)).nextSlot,'12:00');
  assert.equal(outreach(s,at(23)).nextSlot,null);
  assert.equal(outreach(s,at(7,0,5)).nextSlot,null);
  assert.deepEqual(s.get('outreachDraw'),draw);
  assert.equal(sent.length,0);
  tick(s,host.getAgent,at(8));
  assert.equal(outreach(s,at(8)).nextSlot,'12:00');
  assert.equal(outreach(s,at(8)).waiting,true);
  configure(s,{...plan,rev:1,enabled:false},host);
  assert.equal(outreach(s,at(8)).nextSlot,null);
});

test('按随机间隔抽取超过24次，停留在窗口内，未回复不续发',t=>{
  const {s,host,sent}=setup(t);
  const rule={...plan,mode:'anytime',offPeak:false,windows:[],limit:48,quiet:false,gap:2,maxGap:5};
  assert.equal(configure(s,rule,host).maxGap,5);
  tick(s,host.getAgent,at(8));
  const {slots}=s.get('outreachDraw');
  assert.equal(slots.length,48);
  assert.ok(slots[0]>=480&&slots[0]<485);
  for(let i=1;i<slots.length;i++)assert.ok(slots[i]-slots[i-1]>=2&&slots[i]-slots[i-1]<=5);
  for(const m of slots.slice(0,2))tick(s,host.getAgent,at(0,m));
  assert.equal(sent.length,1);
  for(const m of slots.slice(2)){
    answered(s,plan.sessionId);
    tick(s,host.getAgent,at(0,m));
    tick(s,host.getAgent,at(0,m));
  }
  assert.equal(sent.length,47);
  assert.equal(outreach(s,at(23)).used,47);
});
test('跨过静默区重新抽取，按最短间隔避开过密时段',t=>{
  const {s,host}=setup(t);
  configure(s,{...plan,gap:3,maxGap:6,limit:60,windows:[['08:00','08:30'],['10:00','10:30']],quiet:true,from:'08:12',to:'10:15'},host);
  tick(s,host.getAgent,at(8));
  const {slots}=s.get('outreachDraw');
  assert.ok(slots.every(m=>m>=480&&m<492||m>=615&&m<630));
  assert.ok(slots.some(m=>m>=615)&&slots.some(m=>m<492));
});

test('自动跟随仅认本库正常交流，固定、静默、过期配置、未回复与换模保护',async t=>{
  const {s,host,sent,agent,other}=setup(t),replies=[];
  const second={...agent,session:{id:'chat-two',header:{...agent.session.header}},followup:m=>replies.push(m)};
  s.library.fleet.bind(second.session);
  const getAgent=id=>id===second.session.id?second:host.getAgent(id);
  const ctx={...host,getAgent};
  answered(s,host.sessionId);
  configure(s,{...plan,follow:true,targetId:host.sessionId},ctx);
  answered(s,second.session.id);
  assert.equal(other.get('outreachRecent',[]).length,0);
  assert.equal(configure(s,{preferences:true,limit:50,maxGap:50,rev:1,enabled:false,targetId:'xxx'},ctx).enabled,true);
  assert.throws(()=>configure(s,{preferences:true,rev:1,gap:2},ctx));
  tick(s,getAgent,at(8));
  assert.equal(replies.length,1);
  answered(s,host.sessionId);tick(s,getAgent,at(12));
  assert.equal(sent.length,0);
  answered(s,second.session.id);
  second.model={current:()=>({provider:'demo',model:'large'})};
  tick(s,getAgent,at(18));assert.equal(replies.length,1);
  assert.throws(()=>configure(s,{...plan,rev:2,follow:true,targetId:host.sessionId},ctx));
  configure(s,{...plan,rev:2,follow:false,targetId:host.sessionId},ctx);
  answered(s,second.session.id);
  tick(s,getAgent,at(22));assert.equal(sent.length,1);
  second.session.header.temporary=true;
  assert.throws(()=>configure(s,{...plan,rev:3,follow:false,targetId:second.session.id,model:'large'},ctx));
  second.session.header.temporary=false;second.session.header.deleted=true;
  assert.throws(()=>configure(s,{...plan,rev:3,follow:false,targetId:second.session.id,model:'large'},ctx));
});

test('固定草稿只保存选中会话，自动保存不会暗中开启、改绑或解锁',t=>{
  const {s,host}=setup(t);
  const draft=configure(s,{rev:0,preferences:true,pin:host.sessionId,enabled:true,limit:60},host);
  assert.equal(draft.enabled,false);assert.equal(draft.follow,false);
  assert.equal(draft.target,host.sessionId.slice(-8));
  assert.throws(()=>configure(s,{rev:1,preferences:true,pin:'other'},host));
  configure(s,{...plan,rev:1,targetId:host.sessionId,follow:false},host);
  tick(s,host.getAgent,at(8));
  const next=configure(s,{rev:2,preferences:true,pin:null,follow:true,limit:35},host);
  assert.equal(next.follow,false);assert.equal(next.waiting,true);
  assert.equal(next.target,draft.target);assert.equal(next.limit,35);
});

const wallet=(amount,bonus='0')=>({status:'ready',value:[{currency:'CNY',balance:amount}],bonusWallets:[{currency:'CNY',balance:bonus}]});
function guarded(t){
  const f=setup(t);
  const config={...plan,provider:'deepseek-account'};
  delete config.balanceGuard;
  f.agent.model.current=()=>({provider:config.provider,model:config.model});
  return {...f,config,run:(hour,getBalance)=>tick(f.s,f.host.getAgent,at(hour),false,undefined,{getBalance})};
}
test('余额保护默认覆盖旧计划，低余额不占次数，充值和赠送合计恰好一元恢复',async t=>{
  const {s,config,host,sent,run}=guarded(t);
  assert.equal(outreach(s).balanceGuard,true);
  configure(s,config,host);
  const old=s.get('outreach');delete old.balanceGuard;s.set('outreach',old);
  assert.equal(outreach(s).balanceGuard,true);
  let checks=0;
  const low=async()=>{checks++;return wallet('0.99999999999999999')};
  await run(7,low);assert.equal(checks,0);
  await run(8,low);await run(8,low);
  assert.equal(checks,1);assert.equal(sent.length,0);
  const p=outreach(s,at(8));
  assert.equal(p.used,0);assert.equal(p.waiting,false);assert.equal(p.enabled,true);
  assert.match(p.last.result,/余额不足/);
  await run(12,async()=>wallet('9.5e-1','.05'));
  assert.equal(sent.length,1);assert.equal(outreach(s,at(12)).used,1);
  await run(18,low);assert.equal(checks,1);
  answered(s,host.sessionId);
  await run(22,async()=>wallet('2'));
  assert.equal(sent.length,2);
  assert.doesNotMatch(JSON.stringify(s.get('outreachState')),/9999999|9\.5e/);
});
test('余额缺失、查询失败、非人民币或非法金额均跳过，不复用之前的余额',async t=>{
  const {s,config,host,sent,run}=guarded(t);
  configure(s,config,host);
  await run(8,undefined);
  await run(12,()=>{throw Error('不可记录的账户信息')});
  await run(18,async()=>({status:'ready',value:[{currency:'USD',balance:'50'}],bonusWallets:[]}));
  await run(22,async()=>wallet('2','NaN'));
  assert.equal(sent.length,0);assert.equal(outreach(s,at(22)).used,0);
  assert.match(outreach(s).last.result,/无法核实余额/);
  assert.doesNotMatch(JSON.stringify(s.get('outreachState')),/不可记录/);
});
test('余额保护只查绑定账号，开关仅影响本空间，关闭后不查余额',async t=>{
  const {s,other,host,sent}=setup(t);
  assert.throws(()=>configure(s,{...plan,balanceGuard:'false'},host));
  configure(s,{...plan,balanceGuard:true},host);
  let checks=0;
  const run=h=>tick(s,host.getAgent,at(h),false,undefined,{getBalance:()=>{checks++;return wallet('2')}});
  await run(8);
  assert.equal(sent.length,0);assert.equal(checks,0);
  const p=configure(s,{preferences:true,rev:1,balanceGuard:false},host);
  assert.equal(p.balanceGuard,false);assert.equal(outreach(other).balanceGuard,true);
  await run(12);
  assert.equal(sent.length,1);assert.equal(checks,0);
});
test('查余额期间关闭计划或会话转忙，不按旧状态唤醒',async t=>{
  const {s,config,agent,host,sent,run}=guarded(t);
  configure(s,config,host);
  await run(8,async()=>{agent.status='running';return wallet('4')});
  assert.equal(sent.length,0);
  agent.status='idle';
  await run(12,async()=>{configure(s,{...config,enabled:false,rev:1},host);return wallet('4')});
  assert.equal(sent.length,0);assert.equal(outreach(s,at(12)).used,0);
});
test('宿主定时器使用内置账号查询，低余额不执行 followup，切换保护不重抽时间',async t=>{
  const {s,config,host,sent}=guarded(t),hooks={},calls=[];
  const services={agents:{get:host.getAgent},llm:{},deepseekAccount:{getBalance:async meta=>{
    calls.push(meta);return wallet('0.08');
  }}};
  const ctx={get:k=>services[k],on(k,fn){hooks[k]=fn},inject([key],fn){if(services[key])fn(ctx)}};
  t.mock.timers.enable({apis:['Date','setInterval'],now:+at(8)});
  configure(s,config,host);
  apply(ctx,{reviewHome:s.library.fleet.home});
  try{
    t.mock.timers.tick(15000);
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(calls.length,1);
    assert.deepEqual(Object.keys(calls[0]).sort(),['locale','timezoneOffsetSeconds','version']);
    assert.equal(sent.length,0);
    assert.match(outreach(s).last.result,/余额不足/);
    const before=s.get('outreachDraw');
    await api(s.library,'outreach',{preferences:true,rev:1,balanceGuard:false,space:s.id},{...host,operator:true});
    assert.deepEqual(s.get('outreachDraw'),{...before,rev:2});
  }finally{await hooks.dispose()}
});
test('余额请求挂起时超时跳过，迟到结果无权发话',async t=>{
  const {s,config,host,sent,run}=guarded(t);
  configure(s,config,host);
  t.mock.timers.enable({apis:['setTimeout']});
  let finish;
  const pending=run(8,()=>new Promise(resolve=>{finish=resolve}));
  t.mock.timers.tick(5001);
  await pending;
  finish(wallet('10'));
  await Promise.resolve();
  assert.equal(sent.length,0);assert.match(outreach(s).last.result,/无法核实余额/);
});
