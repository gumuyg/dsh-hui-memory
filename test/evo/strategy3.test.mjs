import {observeShadow} from './shadow-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {Library} from '../../lib/evo/db.mjs';
import {advance,active,rollbackSkill,simulate} from '../../lib/evo/growth.mjs';
import {synthesize,diagnose} from '../../lib/evo/synthesis.mjs';
import {advisories} from '../../lib/evo/catalogue.mjs';

test('自动选择有条件的多步策略，在未参与生成的任务上复验并回退',async t=>{
 const lib=new Library(mkdtempSync(join(tmpdir(),'compose-')));t.after(()=>lib.close());
 const s=lib.space();s.gate={ready:()=>true};
 const sample=(i,a,b,label)=>({task:'任务'+i,label,ms:1,tokens:32,success:!label,hit:!label,vote:label?-1:1,rows:[ [.6,...a],[.59,...b] ]});
 const A=[1,1,0,0,0,0],B=[0,0,0,1,0,0],C=[0,0,1,0,0,0];
 const reports=Array.from({length:15},(_,i)=>i%3===0?sample(i,B,A,1):i%3===1?sample(i,C,B,1):sample(i,A,B,0));
 assert.equal(diagnose(reports).missed,10);
 s.set('reports',reports);const j=synthesize(s,reports);
 assert.match(j.code,/^route-/);assert.equal(j.training.length,9);assert.ok(!j.training.some(k=>j.holdout.includes(k)));
 await advance(s);observeShadow(s);const live=active(s);
 assert.equal(live.test.n,6);assert.equal(live.test.after,6);assert.equal(live.test.loss,0);
 rollbackSkill(s,live.id);assert.equal(active(s),null);
 await assert.rejects(simulate('route-9-0-2',[]));
});
test('只核对已列公开包的精确版本，离线保持待核',async()=>{
 let sent;
 const mock=async(url,opt)=>{sent=opt.body;return new Response(JSON.stringify({marked:[{id:1}]}))};
 const r=await advisories('marked','1.0.1',undefined,mock);
 assert.deepEqual(JSON.parse(sent),{marked:['1.0.1']});assert.equal(r.count,1);
 assert.equal((await advisories('marked','1.0.1',undefined,async()=>{throw Error()})).state,'待核');
 await assert.rejects(advisories('private','1.0.1',undefined,mock));
});
