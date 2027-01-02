import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Library} from '../../lib/evo/db.mjs';
import {contextFor,attention,evidenceText,identity} from '../../lib/evo/adaptive.mjs';
import {planFor,prefixOf} from '../../lib/evo/context.mjs';
import {inject} from '../../lib/evo/recall.mjs';
function open(t){
 const lib=new Library(mkdtempSync(join(tmpdir(),'brain3-')));
 t.after(()=>lib.close());return lib.space();
}
test('偏好开关对初次与后续都生效，已核人格仍是单份，任务格式优先',async t=>{
 const s=open(t);
 for(let k=0;k<2;k++)s.add({kind:'core',claim:'身份',body:'我的名字是清泉。',status:'fixed',source:'reviewer'});
 s.add({kind:'preference',claim:'图纸偏好',body:'图纸标注偏好粉色。'});
 s.add({claim:'图纸',body:'图纸为第六版。'});
 attention(s,{preferences:false,goals:false,context:true});
 const q='图纸有几个版本？分两行作答。';
 const a=await inject(s,q,{workspace:'lab',session:'abc',once:true,plan:{tokens:2000,resident:300}});
 assert.doesNotMatch(a.text,/粉色/);
 const b=contextFor(s,q,{tokens:2000},true);
 assert.doesNotMatch(evidenceText(s,b),/粉色/);
 assert.equal(identity(s,b.coreBytes).split('清泉').length,2);
 assert.equal((await inject(s,q,{workspace:'lab',session:'abc',once:true})).text,'');
});
test('仅相同前缀及模型复用已测用量，压缩和切换回到估算',t=>{
 const s=open(t),first={role:'user',content:[{text:'早'.repeat(6000)}]},last={role:'user',content:[{text:'好'}]};
 const decision={messages:[first,last]},model={provider:'authorized',model:'demo'};
 const meter={...model,count:1,total:3900,prefix:prefixOf([first])};
 const calc=()=>planFor(s,'好',decision,last,model,meter);
 assert.equal(calc().measured,3900);assert.ok(calc().used<10000);
 model.model='new';assert.equal(calc().measured,0);
 model.model='demo';first.content[0].text='短摘要';assert.equal(calc().measured,0);
});
