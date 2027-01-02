import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as sleep} from 'node:timers/promises';
import {lab,put} from './helpers.mjs';
import {capture} from '../../lib/evo/docs.mjs';
import {hash} from '../../lib/evo/db.mjs';
import {legacyTools} from '../../lib/evo/compat.mjs';
import {model,profile} from '../../lib/evo/vectors.mjs';
import {recall,inject} from '../../lib/evo/recall.mjs';

const query='阿澄上次发给我听的歌曲叫什么';
function example(t){
  const {s}=lab(t),tools={};
  legacyTools(s,(name,desc,schema,run)=>tools[name]=run);
  put(s,'样品架','阿澄曾经发给我的样品架整理方法。');
  const near=put(s,'下周去听合唱','等周末放假，再一起听那首歌。');
  capture(s,'mock','1','阿澄曾经发给我听的那首歌叫《远星》。');
  return {s,near,ask:()=>tools.hui_recall({query,k:1})};
}
function semantic(t,s,x,cold=false){
  const vec=new Float32Array(1024).fill(1/32);
  s.set('config',{resources:{online:1}});
  s.set('generation',{id:'fixture',profile});
  s.run('INSERT INTO vectors VALUES(?,?,?,?)','fixture',x.id,hash(x.body)+':'+x.claim,Buffer.from(vec.buffer));
  const calls=[];
  t.mock.method(globalThis,'fetch',async(url,{signal})=>{
    calls.push(url.split('/').at(-1));
    if(url.endsWith('/api/ps')&&cold)return Response.json({models:[]});
    if(!url.endsWith('/api/embed'))return Response.json({models:[{name:model.model,digest:model.digest}]});
    if(cold)await sleep(6400,null,{signal});
    return Response.json({embeddings:[Array.from(vec)],prompt_eval_count:13});
  });
  return calls;
}

test('本机确认未驻留时，超过六秒的首查仍只发一次并取得语义',async t=>{
  const {s}=lab(t),x=put(s,'航道','水文站。');
  const calls=semantic(t,s,x,true);
  const out=await recall(s,'潮汐监测');
  t.diagnostic(JSON.stringify({calls,stats:out.stats}));
  assert.equal(out.stats.degraded,false);
  assert.equal(out.stats.cost,13);
  assert.equal(out.stats.timing.residency,'cold');
  assert.equal(out.stats.timing.deadlineMs,12000);
  assert.equal(out.hits[0].item.id,x.id);
  assert.equal(calls.filter(x=>x==='embed').length,1);
});
for(const warm of [false,true])test('歌名查询只有原文时，'+(warm?'高相似经历':'词面近邻')+'不能列为答案',async t=>{
  const {s,near,ask}=example(t);
  if(warm)semantic(t,s,near);
  const x=await ask();
  t.diagnostic(JSON.stringify({answers:x.answers.map(r=>r.claim),raw:x.evidence_only.length}));
  if(warm){
    assert.equal(x.stats.timing.residency,'warm');
    assert.equal(x.stats.timing.deadlineMs,6000);
  }
  assert.equal(x.answers.length,0);
  assert.equal(x.hits.length,0);
  assert.ok(x.evidence_only.some(r=>r.kind==='passage'));
  assert.match(x.note,/只有相关原文/);
  assert.ok(!JSON.stringify(x).includes('远星'));
});
test('明确分享与歌名绑定的事实优先于高相似度的泛泛经历',async t=>{
  const {s,near,ask}=example(t);
  semantic(t,s,near);
  const fact=put(s,'分享记录','阿澄给我听过《远星》。');
  const x=await ask();
  t.diagnostic(JSON.stringify({answers:x.answers.map(r=>r.claim)}));
  assert.equal(x.answers[0]?.id,fact.id);
  assert.ok(JSON.stringify(x.answers).includes('远星'));
});
test('分享者、说话方向或断言不符时，不能靠书名号或相邻句凑答案',async t=>{
  const {s,ask}=example(t);
  for(const text of [
    '小林发给我听的那首歌叫《青山》。','新阿澄给我听过《潮水》。','阿澄发给他的歌叫远方。','阿澄发给他听的那首歌叫《远行》。',
    '阿澄发给我听的歌不是《白云》。','阿澄发给我听的歌可能叫《河流》。',
    '阿澄给我听过一首歌。小林也听过《森林》。','阿澄分享给我的小说叫《海滩》。',
    '阿澄给我听过《雨季》吗？','阿澄给我听过《雨季》和《晴天》。',
    '阿澄给我听过《秋日》。阿澄后来又给我听过《鸣沙》。',
    '阿澄发给我一条消息，小林给我听了《白塔》。'
  ])put(s,text,text);
  const out=await ask();
  assert.deepEqual(out.answers,[]);
  const first=await inject(s,query,{workspace:'local',session:'demo',task:'1',once:true,plan:{resident:0,tokens:1600}});
  assert.equal(first.shown.length,0);
  assert.ok((await recall(s,'样品架')).hits.some(h=>h.item.claim==='样品架'));
});
test('明确歌名可用无书名号的原句，普通听歌回忆仍可查',async t=>{
  const {s,near,ask}=example(t);
  const answer=put(s,'听歌记录','阿澄发给我听的那首歌叫远星。');
  const out=await ask();
  assert.deepEqual(out.answers,[{id:answer.id,claim:answer.claim,title:'远星'}]);
  assert.ok((await recall(s,'下周去听合唱')).hits.some(h=>h.item.id===near.id));
});
test('已确认冷态但上游取消，立即停止且不重发',async t=>{
  const {s}=lab(t),x=put(s,'航道','水文站。');
  const calls=semantic(t,s,x,true);
  const before=s.one('SELECT count(*) n FROM events').n;
  const ac=new AbortController();
  const p=recall(s,'潮汐监测',{signal:ac.signal});
  setTimeout(()=>ac.abort(),120);
  await assert.rejects(p,{name:'AbortError'});
  assert.equal(calls.filter(x=>x==='embed').length,1);
  assert.equal(s.one('SELECT count(*) n FROM events').n,before);
});


test('冷态确认不允许无限等待，超过总时限退回词面且不补发',async t=>{
  const {s}=lab(t),x=put(s,'潮汐监测','潮汐监测由水文站负责。');
  s.set('config',{resources:{online:1}});
  s.set('generation',{id:'fixture',profile});
  let requests=0;
  t.mock.method(globalThis,'fetch',async(url,{signal})=>{
    if(url.endsWith('/api/ps'))return Response.json({models:[]});
    if(url.endsWith('/api/tags'))return Response.json({models:[{name:model.model,digest:model.digest}]});
    requests++;
    await sleep(15000,null,{signal});
    return Response.json({embeddings:[Array(1024).fill(1/32)]});
  });
  const ac=new AbortController();
  try{
    const {stats,hits}=await recall(s,'潮汐监测',{signal:ac.signal});
    t.diagnostic(JSON.stringify(stats));
    assert.equal(stats.timing.residency,'cold');
    assert.equal(stats.timing.deadlineMs,12000);
    assert.ok(stats.timing.failedAtMs>=11900&&stats.timing.failedAtMs<14000);
    assert.equal(stats.degraded,true);
    assert.equal(hits[0].item.id,x.id);
    assert.equal(requests,1);
  }finally{ac.abort()}
});
