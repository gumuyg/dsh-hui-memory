import test from 'node:test';
import assert from 'node:assert/strict';
import {lab} from './helpers.mjs';
import {now} from '../../lib/evo/db.mjs';
import {revise} from '../../lib/evo/memory.mjs';
import {rank} from '../../lib/evo/recall.mjs';
import {simulate,trialSample} from '../../lib/evo/growth.mjs';

test('按时间前推配对对照：区分事实更新与排序收益，保留历史、撤回和退化反例',async t=>{
  const groups=['冻结','仅更新事实','更新事实并重排'];
  const policy='reflect',at=now()-60,claim='海湾基地代号';
  const hits=(s,q)=>rank(s,q,{inject:true,local:true,asOf:at+60});
  const read=(s,q)=>hits(s,q).map(x=>x.item.body);
  const current='当前海湾基地代号',past='2024-10-15 海湾基地代号';
  const cases=[
    ['port_alpha','174','315','315'],
    ['port_beta','282','419','419'],
    ['port_gamma','396','528','396']
  ];
  const arms=groups.map(name=>{
    const {s}=lab(t);
    s.add({claim,body:'薄雾',at:Date.parse('2024-10-15')/1000,extra:{historical:true}});
    const original=s.add({claim,body:'白帆',at});
    for(const [tag,fact,lesson] of cases){
      s.add({claim:tag,body:fact,kind:'fact',confidence:.95,at});
      s.add({claim:tag,body:lesson,kind:'lesson',confidence:.83,at});
    }
    assert.deepEqual(read(s,current),['白帆'],name);
    return {s,original};
  });

  // 先读旧值，再接收更正。三组都用同一批未参与选策的问题。
  const rows=arms.map(({s,original},i)=>{
    const item=i===0?original:revise(s,{id:'correction',kind:'correct',target:original.id,text:'青岚'});
    assert.deepEqual(read(s,current),[i===0?'白帆':'青岚'],groups[i]);
    assert.deepEqual(read(s,past),['薄雾'],groups[i]);
    const samples=cases.map(([tag,fact,lesson,answer])=>{
      const found=hits(s,tag);
      assert.deepEqual(found.map(x=>x.item.body),[fact,lesson],groups[i]);
      return [found.findIndex(x=>x.item.body===answer),trialSample(found,0,0).rows];
    });

    // 撤回对冻结组同样生效，不能重新启用被取代的版本或拿历史记录补位。
    s.update(item.id,item.version,{status:'archived'},'withdraw');
    assert.deepEqual(read(s,current),[],groups[i]);
    assert.deepEqual(read(s,past),['薄雾'],groups[i]);
    return samples;
  });

  // 第三组只做离线重排。总命中增加仍须单列原先答对、重排后答错的题。
  assert.deepEqual(rows[0],rows[1]);
  assert.deepEqual(rows[1],rows[2]);
  const first=xs=>xs.filter(([label])=>label===0).length;
  const result=await simulate(policy,rows[2]);
  assert.deepEqual([first(rows[0]),first(rows[1]),result.after],[1,1,2]);
  assert.deepEqual(result,{n:3,before:1,after:2,loss:1});
});
