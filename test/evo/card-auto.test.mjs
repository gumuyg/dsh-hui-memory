import test from 'node:test';
import assert from 'node:assert/strict';
import {lab} from './helpers.mjs';
import {api} from './panel-api.mjs';
import {api as direct} from '../../lib/evo/api.mjs';
import {reviewBatch,inbox} from '../../lib/evo/review.mjs';
import {remember} from '../../lib/evo/memory.mjs';
import {cardPreview,distill,deepReplay} from '../../lib/evo/brain.mjs';
import {maintain} from '../../lib/evo/idle.mjs';

const ctx={operator:true};
const ref=({id,version})=>({id,version});
function source(s,name,kind='preference'){
  const {item}=remember(s,{kind,claim:name+'：测试说明',body:name+'相关原文。',confidence:1});
  assert.ok(reviewBatch(s,[{...ref(item),action:'confirm'}]).results[0].ok);
  return s.item(item.id);
}
test('六条已核准来源，异名旧卡覆盖一条，仅为其余五条生成待核卡',async t=>{
  const {lib,s}=lab(t);
  const xs=['一','二','三','四','五','六'].map((n,i)=>source(s,n,['lesson','fact'][i]));
  const ids=[xs[0].id],p=cardPreview(s,ids,'已有标题');
  const old=distill(s,ids,p.claim,{approve:true,stamp:p.stamp});
  s.add({kind:'lesson',source:'reviewer',claim:'未追认',body:'不能提炼',confidence:1});
  source(s,'超限'.repeat(150));
  const result=await api(lib,'card-discover',{},ctx);
  assert.equal(result.created,5);
  const cards=inbox(s).cards;
  assert.equal(cards.length,5);
  assert.ok(cards.every(x=>x.allowed&&!s.current(x)&&x.confidence===.49));
  assert.equal((await api(lib,'summary',{},ctx)).cardPending,5);
  assert.deepEqual(s.item(old.id),old);
  for(const x of xs)assert.deepEqual(s.item(x.id),x);
  assert.equal((await api(lib,'card-discover',{},ctx)).created,0);
  assert.equal(deepReplay(s).cards.length,0);
  const r=await api(lib,'review-batch',{items:cards.map(x=>({...ref(x),action:'approve-card'}))},ctx);
  assert.ok(r.results.every(x=>x.ok));assert.equal(inbox(s).cards.length,0);
  assert.equal((await api(lib,'summary',{},ctx)).cardPending,0);
});
test('无反馈、未固定的核准来源可空闲发现，暂停期间不提案，深度回放也可发现',async t=>{
  const {s}=lab(t);
  source(s,'本地规则');
  s.gate={ready:()=>true,run:fn=>fn(new AbortController().signal)};
  s.set('paused',true);await maintain(s);assert.equal(inbox(s).cards.length,0);
  s.set('paused',false);await maintain(s);assert.equal(inbox(s).cards.length,1);
  source(s,'另一规则');assert.equal(deepReplay(s).cards.length,1);
  assert.equal(inbox(s).cards.length,2);
});
test('仅工作台可批量驳回，拒绝过期版本、混入普通记忆或已生效卡，不反复提案',async t=>{
  const {lib,s}=lab(t),x=source(s,'一');
  source(s,'二');source(s,'三');
  await assert.rejects(direct(lib,'card-discover',{},ctx),/工作台/);
  await api(lib,'card-discover',{},ctx);
  const [a,b,c]=inbox(s).cards;
  const reject=(...items)=>api(lib,'card-dismiss',{items:items.map(ref)},ctx);
  await assert.rejects(direct(lib,'card-dismiss',{items:[ref(a)]},ctx),/工作台/);
  await assert.rejects(reject(a,x));await assert.rejects(reject(a,{...b,version:5}));
  assert.equal(inbox(s).cards.length,3);
  reviewBatch(s,[{...ref(c),action:'approve-card'}]);
  await assert.rejects(reject(s.item(c.id)));
  await reject(a,b);
  assert.equal(inbox(s).cards.length,0);
  assert.equal((await api(lib,'card-discover',{},ctx)).created,0);
  assert.equal(deepReplay(s).cards.length,0);
  assert.deepEqual(s.item(x.id),x);
});
test('批量改名不覆盖同名卡，不核准，失败回滚整批',async t=>{
  const {lib,s}=lab(t);
  source(s,'原名一');source(s,'原名二');
  await api(lib,'card-discover',{},ctx);
  const before=inbox(s).cards;
  const rename=titles=>api(lib,'card-rename',{items:before.map((x,i)=>({...ref(x),title:titles[i]}))},ctx);
  await assert.rejects(rename(['重名','重名']),/同名/);
  assert.deepEqual(inbox(s).cards,before);
  assert.equal((await rename(['新名一','新名二'])).changed,2);
  const cards=inbox(s).cards;
  assert.equal(cards.length,2);
  for(const x of cards){
    assert.equal(x.status,'pending');
    assert.equal(x.body,before.find(b=>b.evidence[0].id===x.evidence[0].id).body);
  }
});
test('来源改版后暂停参考并显示重审，修改标题和依据必须重新预览，改名不留双份',async t=>{
  const {lib,s}=lab(t),x=source(s,'初版');
  await api(lib,'card-discover',{},ctx);
  const [a]=inbox(s).cards;
  reviewBatch(s,[{...ref(a),action:'approve-card'}]);
  s.update(x.id,x.version,{strength:.6},'settle');
  assert.equal(inbox(s).cards.length,0);
  const y=s.update(x.id,x.version+1,{body:'已重新核对。'},'manual-edit');
  const [stale]=inbox(s).cards;
  assert.equal(stale.allowed,false);assert.equal((await api(lib,'summary',{},ctx)).cardPending,1);
  reviewBatch(s,[{...ref(y),action:'ratify'}]);
  const args={ids:[x.id],topic:'新标题',replace:ref(stale)};
  const p=await api(lib,'card-preview',args,ctx);
  assert.equal(p.body,y.body);
  await assert.rejects(api(lib,'distill',{...args,stamp:'旧'},ctx));
  const draft=await api(lib,'distill',{...args,stamp:p.stamp},ctx);
  assert.equal(draft.status,'pending');assert.equal(s.item(a.id).status,'archived');
  assert.equal(inbox(s).cards.length,1);
  await assert.rejects(api(lib,'distill',{...args,stamp:p.stamp},ctx));
  assert.ok(reviewBatch(s,[{...ref(draft),action:'approve-card'}]).results[0].ok);
  assert.ok(s.current(s.item(draft.id)));
});
