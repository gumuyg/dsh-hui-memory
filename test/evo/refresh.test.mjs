import test from 'node:test';
import assert from 'node:assert/strict';
import {pair} from './pair.mjs';
import {refresh,coverage} from '../../lib/evo/vectors.mjs';
test('增量向量代次只复用同空间并且内容完全匹配的有效向量，错误不换代',async t=>{
  const {p,r}=pair(t),calls=[];
  const client=async a=>{calls.push(a.length);return {vectors:a.map(()=>new Float32Array(1024).fill(.03125))}};
  for(const s of [p,r])s.add({kind:'fact',id:'x',claim:'测试',body:'本地'});
  await refresh(p,{client});await refresh(r,{client});
  p.add({kind:'fact',claim:'新项',body:'独立'});
  const result=await refresh(p,{client});assert.equal(result.reused,1);
  p.update('x',1,{body:'变化'},'correct');
  const old=p.get('generation');
  await assert.rejects(refresh(p,{client:async()=>({vectors:[]})}));
  assert.deepEqual(p.get('generation'),old);
  assert.equal(coverage(p).missing,1);
  await refresh(p,{client});assert.equal(coverage(p).missing,0);
  assert.deepEqual(calls,[1,1,1,1]);
});
