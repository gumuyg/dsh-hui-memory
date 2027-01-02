import {test} from 'node:test';
import assert from 'node:assert/strict';
import {pair} from './pair.mjs';
import {remember} from '../../lib/evo/memory.mjs';
import {ref,now} from '../../lib/evo/db.mjs';
import {rank} from '../../lib/evo/recall.mjs';
import {terms} from '../../lib/evo/db.mjs';
import {reindex,connections} from '../../lib/evo/store.mjs';
test('中文全词、未登录词和中英文混排，重建不改事实与版本',t=>{
  const {p}=pair(t);
  const x=remember(p,{kind:'fact',claim:'南京市',body:'南京市长江大桥设有 DSH42 调度站。'},true).item;
  assert.ok(terms(x.body).some(v=>v.length>2&&/^[一-龥]+$/.test(v)));
  assert.ok(terms('潮汐星环').includes('星环'));
  p.run('DELETE FROM words');reindex(p);
  for(const q of ['南京市','长江大桥','dsh42','调度站'])assert.equal(rank(p,q)[0].item.id,x.id);
  assert.deepEqual(p.item(x.id),x);assert.equal(p.one('SELECT count(*) n FROM versions').n,1);
});
test('关系保留方向、时间、权重及证据版本，未来关系不能作为既成事实',t=>{
  const {p}=pair(t),a=p.add({kind:'fact',claim:'站点',body:'南京市'}),b=p.add({kind:'fact',claim:'列车',body:'快车'});
  p.link(a.id,b.id,'共现',.65,[ref(a)],now()+3600);
  const [e]=connections(p,{}).rows;
  assert.equal(e.current,false);assert.equal(e.src,a.id);assert.equal(e.w,.65);
  assert.equal(e.causal,false);
  p.link(a.id,b.id,'因果',.8,[]);
  assert.equal(connections(p,{q:'列车',kind:'因果'}).rows[0].current,false);
});

import {graph} from '../../lib/evo/atlas.mjs';
test('星图可从正文命中上限外记录，不泄露正文，归档后不再显示',t=>{
  const {p}=pair(t);
  p.atomic(()=>{
    for(let i=0;i<1003;i++)p.add({id:'test'+i,kind:'fact',claim:'测试记录'+i,body:'关键词'+i+'唯一原句'});
  });
  const base=graph(p,{limit:1000},true),visible=new Set(base.nodes.map(n=>n.id));
  const x=p.list().find(r=>!visible.has(r.id));
  const result=graph(p,{limit:1000,q:x.body},true);
  assert.equal(result.nodes[0].id,x.id);assert.ok(!JSON.stringify(result).includes(x.body));
  p.update(x.id,1,{status:'archived'},'archive');
  assert.equal(graph(p,{limit:1000,q:x.body},true).nodes.length,0);
});
