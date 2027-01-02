import {idleHost} from './helpers.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {lab,put,ctx} from './helpers.mjs';
import {Library,now,ref} from '../../lib/evo/db.mjs';
import {settings,configure} from '../../lib/evo/options.mjs';
import {ingest} from '../../lib/evo/docs.mjs';
import {manage,providers} from '../../lib/evo/provider.mjs';
import {extract} from '../../lib/evo/extract.mjs';
import {saveMessage} from '../../lib/evo/compat.mjs';
import {queryGraph} from '../../lib/evo/background.mjs';
import {rank,inject} from '../../lib/evo/recall.mjs';
import {propose,feedback,autoReflect,execute,plans,controls,undo,policy} from '../../lib/evo/evolution.mjs';
import {api} from '../../lib/evo/api.mjs';
import {permit} from '../../lib/evo/memory.mjs';

test('独立回执默认触发可逆调权，自动流程不能改写核心和保护事实',async t=>{
  const {s,lib}=lab(t);
  configure(lib,s,{reflection:{...settings(s).reflection,interval:0}});
  put(s,'园林','苏州园林');put(s,'园林笔记','扬州园林');
  const order=()=>rank(s,'园林').map(x=>x.item);
  const [first,last]=order(),out=await inject(s,'园林',ctx('t'));
  const p=propose(s,{target:first.id,version:first.version,kind:'core',text:'保持好奇'});
  assert.throws(()=>execute(s,p.id,'rule'));
  const r=await api(lib,'feedback',{task:out.task,object:last.id,signal:1,query:'园林'},{operator:true});
  assert.ok(r.reflection.deferred);idleHost(s);r.reflection=await autoReflect(s);
  assert.ok(r.reflection.executed);assert.equal(order()[0].id,last.id);
  assert.equal(plans(s)[0].actor,'rule');
  undo(s,r.reflection.executed);
  assert.equal(order()[0].id,first.id);
  controls(s,{ordinaryMode:false});assert.equal(policy(s),null);
  controls(s,{ordinaryMode:true});assert.equal(policy(s).mode,'ordinary');
  const x=put(s,'受保护记忆','重要内容',{importance:1});
  const shown=await inject(s,'受保护记忆',ctx('t2','other'));
  feedback(s,{task:shown.task,object:x.id,query:'受保护记忆',signal:-1});
  assert.equal((await autoReflect(s)).executed,undefined);
  assert.equal(s.item(x.id).version,1);
});
test('生成服务独立配置、权限与过期校验，模型只能提出评估',async t=>{
  const {lib,s}=lab(t);lib.create('B');
  assert.throws(()=>manage(s,{action:'save',id:'a',model:'qwen',port:80}));
  assert.throws(()=>manage(s,{action:'save',id:'a',model:'qwen',token:'no'}));
  const a={action:'save',id:'a',model:'qwen',port:12648};
  await assert.rejects(api(lib,'provider',a));
  manage(s,a);assert.throws(()=>manage(s,a));manage(s,{action:'select',id:'a'});
  assert.ok(providers(s).enabled);assert.equal(providers(lib.space('B')).items.length,0);
  const x=put(s,'春游','行程');const out=await inject(s,'春游',ctx('t'));
  feedback(s,{task:out.task,object:x.id,signal:1,query:'春游'});
  idleHost(s);const result=await autoReflect(s,null,async(_,ins,input)=>{
    assert.ok(!JSON.stringify(input).includes('春游'));
    return {value:{decision:'hold',reason:'暂缓'},meta:{provider:'a'}};
  });
  assert.ok(result.held);assert.equal(plans(s)[0].assessment.decision,'hold');
  assert.equal(s.get('weights'),null);manage(s,{action:'delete',id:'a'});assert.equal(providers(s).current,null);
});
const extractFrom=async(s,name,body,subject,value)=>{
  const doc=ingest(s,{title:name,source:name,body});
  return extract(s,doc,null,async()=>({meta:{model:'fixture'},value:{summary:'旁注',facts:[{subject,value,quote:body},{subject,value:'伪造',quote:'缺失依据'}]}}));
};
test('跨资料互证、动态卡片、冲突审核与撤销，生成内容不能冒充原文',async t=>{
  const {s}=lab(t);
  const a=await extractFrom(s,'a','飞船代号定为北辰。','飞船代号','北辰');
  assert.equal(a.results[0].accepted,1);assert.equal(a.results[0].discarded,1);
  const b=await extractFrom(s,'b','飞船代号选用了北辰。','飞船代号','北辰');
  assert.equal(s.one("SELECT count(*) n FROM edges WHERE kind='互证'").n,1);
  const card=s.list("kind='card'")[0];assert.equal(card.version,2);assert.equal(card.evidence.length,2);
  assert.ok((await extract(s,b,null,()=>assert.fail('不应重复推理'))).results[0].duplicate);
  const c=await extractFrom(s,'c','飞船代号变为青鸟。','飞船代号','青鸟');
  const x=s.item(c.results[0].facts[0].id);assert.ok(x.conflict);
  assert.equal(s.item(card.id).status,'pending');
  assert.equal((await inject(s,'飞船代号',ctx('t'))).text,'');
  const p=propose(s,{target:x.id,version:x.version,kind:'resolve'});
  assert.throws(()=>execute(s,p.id,'rule'));
  execute(s,p.id,'reviewer');
  assert.equal(s.item(card.id).status,'active');
  const delivered=await inject(s,'飞船代号',ctx('t2','S2'));
  assert.match(delivered.text,/青鸟/);assert.doesNotMatch(delivered.text,/北辰|伪造|旁注/);
  undo(s,p.id);assert.equal(s.item(card.id).status,'pending');
  assert.equal(s.list("kind='core'").length,0);
});
test('等待模型期间更新资料会使旧结果失败，事务不写回',async t=>{
  const {s}=lab(t);
  const data={title:'临时',source:'d',body:'代号改为A。'},doc=ingest(s,data);
  await assert.rejects(extract(s,doc,null,async()=>{
    ingest(s,{...data,version:1,body:'代号改为B。'});
    return {value:{facts:[{subject:'代号',value:'A',quote:data.body}]},meta:{}};
  }),/已变化/);
  assert.equal(s.list("kind='card'").length,0);
});
test('动作条只接受绑定会话和公开消息，历史授权阻断自动写回',async t=>{
  const {s,lib}=lab(t);lib.create('B');
  const session={snapshotEvents:()=>[{type:'assistant/message',data:{message:{id:'m',role:'assistant',content:[
    {type:'text',text:'正式回答'},{type:'reasoning',text:'思考'},{type:'tool-call',text:'参数'},{type:'text',internal:true,text:'私有'}]}}}]};
  const sessions=new Map([['s',new WeakRef(session)]]),args={sessionId:'s',messageId:'m'};
  assert.throws(()=>saveMessage(s,sessions,{...args,sessionId:'other'}));
  const x=saveMessage(s,sessions,args);assert.equal(s.item(x.document.id).body,'正式回答');
  assert.ok(saveMessage(s,sessions,args).document.duplicate);
  const b=lib.space('B'),other=put(b,'另一库');
  permit(b,{reader:'default',ids:[other.id],expires:now()+60});
  assert.throws(()=>saveMessage(s,sessions,args));await assert.rejects(api(lib,'doc-add',{title:'标题',text:'授权消息'}));
});
test('只读后台线程增量更新、证据级联失效、取消、跨连接和跨空间隔离',async t=>{
  const {s,lib}=lab(t);lib.create('B');
  const x=put(s,'代码调试'),y=put(s,'任务反馈');
  const z=s.add({kind:'card',claim:'主题',body:'测试',evidence:[ref(x)]});
  s.link(x.id,y.id,'因果',.85,[ref(x)]);
  const query=()=>queryGraph(s,{},true);
  const a=await query();assert.ok(a.background);assert.equal(a.refresh.mode,'full');
  const stamp=()=>api(lib,'graph-state',{},{embedded:true});
  assert.equal((await stamp()).rev,a.rev);
  assert.equal(a.expires,Number.MAX_SAFE_INTEGER);
  await assert.rejects(api(lib,'graph-state',{space:'B'}));
  assert.equal((await query()).refresh.mode,'cached');
  const fresh=s.update(y.id,y.version,{strength:.43},'replay');
  const delta=await query();
  assert.ok((await stamp()).rev>a.rev);
  assert.equal(delta.refresh.reused,true);
  assert.equal(delta.nodes.find(n=>n.id===y.id).strength,.43);
  assert.equal(delta.nodes.find(n=>n.id===y.id).version,fresh.version);
  assert.deepEqual(delta.edges,a.edges);
  const other=new Library(lib.home);try{
    other.space().update(x.id,1,{status:'archived'},'archive');
  }finally{other.close()}
  const b=await query();assert.equal(b.refresh.mode,'delta');assert.equal(b.refresh.items,2);
  assert.deepEqual(b.nodes.map(n=>n.id),[y.id]);assert.equal(b.edges.length,0);assert.equal(s.current(s.item(z.id)),false);
  assert.equal((await queryGraph(lib.space('B'),{},true)).total,0);
  const abort=new AbortController();const p=queryGraph(s,{},true,abort.signal);abort.abort();
  await assert.rejects(p,{name:'AbortError'});
  assert.equal((await query()).total,1);
  await assert.rejects(queryGraph(s,{limit:10000},true));
});

test('模型截短属性名或漏掉明确变更时按原文交叉校验，不将规则结果记为模型命中',async t=>{
  const {s}=lab(t);
  const process=async(source,body,facts)=>{
    const d=ingest(s,{title:source,source,body});
    return (await extract(s,d,null,async()=>({meta:{model:'fixture'},value:{facts}}))).results[0];
  };
  const first='图书馆地址定为南街。',second='图书馆地址选用了南街。';
  await process('一',first,[{quote:first,subject:'图书馆地址',value:'南街'}]);
  await process('二',second,[{quote:second,subject:'图书馆',value:'南街'}]);
  assert.equal(s.list("kind='knowledge'").length,2);
  assert.equal(s.one("SELECT count(*) n FROM edges WHERE kind='互证'").n,1);
  assert.equal(s.list("kind='card'")[0].version,2);
  const res=await process('三','图书馆地址已改为北街。',[]);
  assert.equal(res.accepted,0);assert.equal(res.byRule,1);
  assert.equal(s.list("kind='card'")[0].status,'pending');
  assert.equal((await inject(s,'图书馆地址',ctx('t'))).text,'');
});
test('前一批阻塞时，排队查询在自己的时限内返回且取消后绝不派发',async t=>{
  const {embed,model}=await import('../../lib/evo/vectors.mjs');
  const {promise,resolve}=Promise.withResolvers();
  let requests=0;
  const real=globalThis.fetch;
  globalThis.fetch=async url=>{
    requests++;
    if(url.endsWith('/api/tags')){
      await promise;return Response.json({models:[{name:model.model,digest:model.digest}]});
    }
    return Response.json({embeddings:[Array(1024).fill(.03125)]});
  };
  t.after(()=>globalThis.fetch=real);
  const slow=embed(['慢任务'],{batch:1,timeout:1500,keep:0});
  const timer=setTimeout(resolve,500);
  const before=performance.now();
  try{
    await assert.rejects(embed(['应超时'],{batch:1,timeout:25,keep:0}),{name:'TimeoutError'});
    assert.ok(performance.now()-before<350);
    const stop=new AbortController(),queued=embed(['取消'],{batch:1,timeout:1500,keep:0},stop.signal);
    stop.abort();
    await assert.rejects(queued,{name:'AbortError'});
    assert.equal(requests,1);
  }finally{clearTimeout(timer);resolve();await slow}
  assert.equal(requests,2);
});
test('无效授权不得留下来源提示，显式授权撤销后保留写回保护',async t=>{
  const {lib,s}=lab(t);lib.create('B');const b=lib.space('B');
  assert.throws(()=>permit(b,{reader:'default',ids:['不存在'],expires:now()+100}));
  assert.deepEqual(lib.setting('sources:default',[]),[]);
  const x=await api(lib,'doc-add',{title:'正文',text:'授权前自行撰写'});
  assert.ok(x.ok);assert.ok(s.item(x.document.id));
});
test('旧 HTTP 入口与新审核台共享本地服务、人格、权限和版本检查',async t=>{
  const {lib,s}=lab(t);
  const {serve}=await import('../../lib/evo/http.mjs');
  const {origin,token,server}=await serve(lib);
  t.after(()=>server.close());
  const call=async(route,body)=>{
    const r=await fetch(origin+'/hui-memory/'+route,{headers:{'x-hui-review':token,'content-type':'application/json'},method:body?'POST':'GET',body:body?JSON.stringify(body):undefined});
    return {status:r.status,data:await r.json()};
  };
  const entry={id:'demo',model:'sample',name:'示例',port:11434};
  assert.equal((await call('provider-save',entry)).status,200);
  assert.equal((await call('provider-save',entry)).status,400);
  assert.equal((await call('providers')).data.providers.length,1);
  assert.equal((await call('provider-delete',{id:'demo'})).status,200);
  const x=put(s,'偏好','简短回答'),p=propose(s,{kind:'core',target:x.id,version:1,text:'保持简洁'});
  execute(s,p.id,'reviewer');
  for(const name of ['soul','persona'])assert.equal((await call(name)).data.soul,'保持简洁');
  assert.equal((await call('soul',{text:'覆盖'})).status,400);
  assert.ok((await call('soul-versions')).data.versions.length);
  undo(s,p.id);assert.equal((await call('soul')).data.soul,'');
});
test('动作条已存资料后，自动注入不将通用会话标题当作对话依据',async t=>{
  const {s}=lab(t);
  const session={snapshotEvents:()=>[{type:'assistant/message',data:{message:{id:'m',role:'assistant',content:[{type:'text',text:'白鹭。'}]}}}]};
  saveMessage(s,new Map([['s',new WeakRef(session)]]),{sessionId:'s',messageId:'m'});
  assert.ok(rank(s,'会话回答').length);
  assert.equal((await inject(s,'请只回答收到。',ctx('t'))).text,'');
  assert.match((await inject(s,'白鹭',ctx('u'))).text,/白鹭/);
});
