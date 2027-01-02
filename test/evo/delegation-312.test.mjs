import test from 'node:test';
import assert from 'node:assert/strict';
import {lab} from './helpers.mjs';
import {remember} from '../../lib/evo/memory.mjs';
import {inbox} from '../../lib/evo/review.mjs';
import {legacyTools} from '../../lib/evo/compat.mjs';
import {api as direct} from '../../lib/evo/api.mjs';
import {api as panel} from './panel-api.mjs';
import {now} from '../../lib/evo/db.mjs';

const hist=async(s,claim,body)=>s.add({kind:'fact',claim,body,source:'reviewer',status:'active',truth:'reported',confidence:.49});
const pending=(s,claim,body)=>remember(s,{kind:'fact',claim,body}).item;
const toolsFor=s=>{const tools={};legacyTools(s,(name,desc,schema,run)=>tools[name]=run);return tools};
const execFor=sessionId=>({agent:{session:{id:sessionId}}});

test('验收312-D1：受控代办须工作台按对象版本/会话/次数/期限签发，模型只按授权执行并记 agent_delegated', async t => {
  const {lib,s}=lab(t);
  const h=await hist(s,'历史委托规则','历史委托规则：仅合成演练。');
  const p=pending(s,'待核委托规则','待核委托规则：仅合成演练。');
  const tools=toolsFor(s);
  const exec=execFor('sess-A');
  const view=await tools.hui_review({},exec);
  assert.equal(view.canApprove,false);
  assert.deepEqual(view.delegations,[]);
  await assert.throws(()=>tools.hui_review({items:[{id:p.id,version:p.version,action:'confirm'}]},exec),/委托编号/);

  const targets=[{id:h.id,version:h.version,action:'ratify'},{id:p.id,version:p.version,action:'confirm'}];
  await assert.rejects(()=>direct(lib,'review-grant',{targets,count:2,ttlSeconds:600,sessionId:'sess-A'},{operator:true}),/工作台/);
  const g=await panel(lib,'review-grant',{targets,count:2,ttlSeconds:600,sessionId:'sess-A'},{operator:true});
  assert.equal(g.state,'active');
  assert.equal(g.count,2);
  assert.equal(g.remaining,2);
  assert.equal(g.targetCount,2);
  assert.deepEqual([...g.actions].sort(),['confirm','ratify']);
  assert.equal((await tools.hui_review({},exec)).delegations.some(x=>x.id===g.id),true);
  assert.equal((await tools.hui_review({},execFor('sess-B'))).delegations.length,0);

  await assert.throws(()=>tools.hui_review({grantId:g.id,items:[{id:p.id,version:p.version,action:'confirm'}]},execFor('sess-B')),/不属于当前会话/);
  const wrongVersion=await tools.hui_review({grantId:g.id,items:[{id:h.id,version:h.version+9,action:'ratify'}]},exec);
  assert.equal(wrongVersion.results[0].ok,false);
  assert.match(wrongVersion.results[0].reason,/不在本次委托|版本/);
  const wrongAction=await tools.hui_review({grantId:g.id,items:[{id:h.id,version:h.version,action:'correct'}]},exec);
  assert.equal(wrongAction.results[0].ok,false);
  assert.equal(wrongAction.used,0);

  const r=await tools.hui_review({grantId:g.id,items:[{id:h.id,version:h.version,action:'ratify'}]},exec);
  assert.equal(r.results[0].ok,true);
  assert.equal(r.used,1);
  assert.equal(r.remaining,1);
  const hx=s.item(h.id),ap=s.approval(hx);
  assert.equal(ap.actor,'agent_delegated');
  assert.equal(ap.grant,g.id);
  assert.equal(ap.action,'ratify');
  const again=await tools.hui_review({grantId:g.id,items:[{id:h.id,version:h.version,action:'ratify'}]},exec);
  assert.equal(again.results[0].ok,false);
  assert.equal(again.used,1);

  const r2=await tools.hui_review({grantId:g.id,items:[{id:p.id,version:p.version,action:'confirm'}]},exec);
  assert.equal(r2.results[0].ok,true);
  assert.equal(r2.used,2);
  assert.equal(r2.remaining,0);
  await assert.throws(()=>tools.hui_review({grantId:g.id,items:[{id:p.id,version:s.item(p.id).version,action:'confirm'}]},exec),/次数已用完/);

  assert.ok(s.one("SELECT count(*) n FROM audit WHERE op='review-grant'").n>=1);
  assert.ok(s.one("SELECT count(*) n FROM audit WHERE op='delegation-use'").n>=2);
  assert.equal(s.one("SELECT count(*) n FROM audit WHERE op='approval' AND json_extract(details,'$.actor')='agent_delegated'").n,2);
});

test('验收312-D2：委托次数逐项扣减、越界项不执行，撤销/过期立即失效；不可委托改文/人格', async t => {
  const {lib,s}=lab(t);
  const a=pending(s,'委托次数规则甲','委托次数规则甲正文。');
  const b=pending(s,'委托次数规则乙','委托次数规则乙正文。');
  const c=pending(s,'委托次数规则丙','委托次数规则丙正文。');
  const tools=toolsFor(s),exec=execFor('sess-C');
  const g=await panel(lib,'review-grant',{targets:[
    {id:a.id,version:a.version,action:'confirm'},
    {id:b.id,version:b.version,action:'confirm'},
  ],count:1,ttlSeconds:600,sessionId:'sess-C'},{operator:true});
  const out=await tools.hui_review({grantId:g.id,items:[
    {id:a.id,version:a.version,action:'confirm'},
    {id:b.id,version:b.version,action:'confirm'},
    {id:c.id,version:c.version,action:'confirm'},
  ]},exec);
  assert.equal(out.results[0].ok,true);
  assert.equal(out.results[1].ok,false);
  assert.equal(out.results[2].ok,false);
  assert.match(out.results[1].reason,/次数已用完|不在本次委托/);
  assert.equal(out.used,1);
  assert.equal(out.remaining,0);
  assert.equal(s.item(a.id).status,'active');
  assert.equal(s.item(b.id).status,'pending');

  const g2=await panel(lib,'review-grant',{targets:[{id:b.id,version:s.item(b.id).version,action:'confirm'}],count:1,ttlSeconds:600,sessionId:'sess-C'},{operator:true});
  const rev=await panel(lib,'review-grant-revoke',{id:g2.id},{operator:true});
  assert.equal(rev.state,'revoked');
  await assert.throws(()=>tools.hui_review({grantId:g2.id,items:[{id:b.id,version:s.item(b.id).version,action:'confirm'}]},exec),/已撤销/);
  await assert.rejects(()=>direct(lib,'review-grant-revoke',{id:g2.id},{operator:true}),/工作台/);

  const g3=await panel(lib,'review-grant',{targets:[{id:b.id,version:s.item(b.id).version,action:'confirm'}],count:1,ttlSeconds:60,sessionId:'sess-C'},{operator:true});
  await assert.rejects(()=>panel(lib,'review-grant',{targets:[{id:c.id,version:s.item(c.id).version,action:'correct'}],count:1,ttlSeconds:600,sessionId:'sess-C'},{operator:true}),/不可执行该动作|仅可委托|无效/);
  const list=s.get('reviewGrants',[]);
  const raw=list.find(x=>x.id===g3.id);
  raw.expiresAt=now()-1;
  s.set('reviewGrants',list);
  await assert.throws(()=>tools.hui_review({grantId:g3.id,items:[{id:b.id,version:s.item(b.id).version,action:'confirm'}]},exec),/已过期/);
});

