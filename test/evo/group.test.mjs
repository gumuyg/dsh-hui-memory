import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Fleet,catalog} from '../../lib/evo/fleet.mjs';
import {pair} from './pair.mjs';
import {rotate,recover} from '../../lib/evo/group.mjs';

test('双库同时拒写，切换、回退在首库后中断均整体恢复，保全绑定和所有新版本',t=>{
  const {root,fleet,entries,p,r}=pair(t);
  const session={id:'saved',header:{cwd:entries[0].workspace}};
  fleet.bind(session);
  assert.throws(()=>rotate(root,'switch'),/仍有/);
  for(const s of [p,r])s.add({id:'draft',kind:'fact',claim:'甲',body:s.library.key});
  fleet.close();
  for(const mode of ['switch','rollback']){
    const a=catalog(root);
    assert.throws(()=>rotate(root,mode,()=>{throw Error('模拟中断')}),/模拟中断/);
    assert.throws(()=>new Fleet(root),/恢复/);
    recover(root);assert.deepEqual(catalog(root),a);
    const result=rotate(root,mode);
    assert.notEqual(result.generation,a.generation);
    const next=new Fleet(root);
    try{
      assert.equal(next.bind(session).id,'project');
      for(const [id,lib] of next.libs){
        const s=lib.space();
        if(mode==='switch'){
          s.update('draft',1,{body:id+'新正文'},'edit');
          s.add({id:'new',kind:'fact',claim:'乙',body:'新增'});
          s.add({id:'delete',kind:'fact',claim:'丙',body:'旧版'});
          s.update('delete',1,{status:'archived'},'delete');
        }else{
          assert.equal(s.item('new').body,'新增');assert.equal(s.item('draft').body,id+'新正文');
          assert.equal(s.item('draft',1).body,id);assert.equal(s.item('delete').status,'archived');
          assert.equal(s.item('delete',1).body,'旧版');assert.equal(s.get('paused'),true);
        }
      }
    }finally{next.close()}
  }
});

import {importPair} from '../../lib/evo/group.mjs';
import {join} from 'node:path';
import {readdirSync} from 'node:fs';
test('离线双库仅从冻结输入复制，新目录重建关键词并默认停用授权，不回写源目录',t=>{
  const {root,fleet,p}=pair(t);
  p.add({id:'seed',kind:'fact',claim:'原始内容',body:'原文内容'});
  fleet.close();
  const source=join(root,catalog(root).generation);
  const before=readdirSync(source,{recursive:true});
  const copy=join(root,'copy');
  importPair(source,copy);
  const next=new Fleet(copy);
  try{
    assert.equal(next.select('project').space().item('seed').body,'原文内容');
    assert.equal(next.select('role').space().item('seed'),null);
    assert.equal(next.select('role').space().get('paused'),true);
    assert.equal(next.select('project').space().get('words-index').version,2);
    assert.deepEqual(readdirSync(source,{recursive:true}),before);
  }finally{next.close()}
});
