import test from 'node:test';
import assert from 'node:assert/strict';
import {lab,put} from './helpers.mjs';
import {apply} from '../../lib/evo/plugin.mjs';
import {capture} from '../../lib/evo/docs.mjs';

function toolsAt(t){
  const tools={},hooks={};
  t.after(()=>hooks.dispose?.());
  const {lib,s}=lab(t);
  apply({on(k,fn){hooks[k]=fn},inject([k],fn){
    if(k==='tools')fn({tools:{register:r=>{tools[r.name]=r}}});
  }},{reviewHome:lib.home,capture:false});

  const run=async(name,args)=>{
    const v=await tools[name].execute(args);
    assert.deepEqual(JSON.parse(JSON.stringify(v)),v,'工具返回值必须可无损往返 JSON');
    return v;
  };
  return {s,run};
}

test('召回工具无损 JSON：空结果、只有原文、按需核对与资料检索',async t=>{
  const {s,run}=toolsAt(t),query='mockgarden';
  const empty=await run('hui_recall',{query,k:5});
  assert.equal(empty.stats.outcome,'empty');
  capture(s,'session','turn','上次看过 mockgarden 的资料。');
  for(const k of [5,8]){
    const v=await run('hui_recall',{query,k});
    assert.equal(v.answers.length,0);
    assert.equal(v.evidence_only.length,1);
    assert.equal(Object.hasOwn(v,'reading'),false);
    const r=await run('hui_recall',{query,k,readEvidence:true});
    assert.match(r.reading[0].quote,/mockgarden/);
    assert.equal(r.reading[0].verified,false);
  }
  assert.equal((await run('hui_doc_search',{query,k:8})).hits.length,1);
});

test('召回工具无损 JSON：有答案时不带空字段，摘要与正文边界不拆代理对',async t=>{
  const {s,run}=toolsAt(t),query='观测笔记';
  const body=query.padEnd(239,'甲')+'🌊'+'乙'.repeat(558)+'🐋'+'。';
  const x=put(s,query,body);
  const v=await run('hui_recall',{query,k:5,readEvidence:true});
  assert.equal(v.answers[0].id,x.id);
  assert.equal(Object.hasOwn(v,'reading'),false);
  assert.equal(v.hits[0].snippet,body.slice(0,239));
  assert.equal(v.hits[0].item.body,body.slice(0,799));
  assert.equal(s.item(x.id).body,body);
});

test('坏原文按编号提示，不吞掉同批正常命中，不写回原记录',async t=>{
  const {s,run}=toolsAt(t),query='青岚样本';
  const bad=put(s,query+'甲',query+'甲\ud800。');
  const good=put(s,query+'乙',query+'乙。');
  const v=await run('hui_recall',{query,k:8});
  assert.ok(v.hits.some(h=>h.id===good.id));
  assert.ok(v.answers.some(h=>h.id===good.id));
  assert.ok(!v.answers.some(h=>h.id===bad.id));
  assert.ok(v.warnings.some(w=>w.id===bad.id&&w.field==='body'));
  assert.equal(s.item(bad.id).body,bad.body);
});
