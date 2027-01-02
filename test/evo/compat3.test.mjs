import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {Library} from '../../lib/evo/db.mjs';
import {legacyTools} from '../../lib/evo/compat.mjs';
import {api} from '../../lib/evo/api.mjs';
function fixture(t){
 const lib=new Library(mkdtempSync(join(tmpdir(),'compat3-')));t.after(()=>lib.close());
 const s=lib.space(),tools={};legacyTools(s,(key,d,a,f)=>tools[key]=f);
 return {s,lib,tools};
}
test('工具只能提交外部资料，审核后方可入库，不能跨空间写回',async t=>{
 const {s,lib,tools}=fixture(t);
 const v=tools.hui_doc_add({title:'办法',text:'走廊配色为淡蓝。'});
 assert.equal(s.list("kind='document'").length,0);
 await assert.rejects(api(lib,'import-review',{id:v.id,accept:true}),/审核/);
 const a=await api(lib,'import-review',{id:v.id,accept:true},{operator:true});
 assert.equal(s.item(a.id).zone,'external');
 assert.equal(tools.hui_intake({}).items.length,1);assert.ok(tools.hui_collect({}).enabled);
 await assert.rejects(api(lib,'import-review',{id:v.id,accept:true},{operator:true}));
 lib.save('sources:default',['other']);
 assert.throws(()=>tools.hui_doc_add({title:'新资料',text:'来自其他空间'}));
 assert.throws(()=>tools.hui_intake({action:'done'}));
});
test('人格变更只生成提案，触碰不强化，未闭合只读，禁止批准工具',t=>{
 const {s,tools}=fixture(t);
 assert.equal(Object.keys(tools).length,23);assert.equal(typeof tools.hui_card_propose,'function');assert.equal(tools.hui_proposal_apply,undefined);
 const x=s.add({kind:'fact',claim:'任务',body:'整理笔记'});
 const p=tools.hui_brain_write({id:x.id,version:1,content:'整理研究笔记。'});
 assert.equal(p.state,'pending');assert.equal(tools.hui_persona_migrate({}).count,0);
 assert.throws(()=>tools.hui_loop({action:'close'}));assert.ok(tools.hui_loop({}).items);
 assert.equal(tools.hui_touch({ids:[x.id]}).observed,1);
 assert.equal(s.item(x.id).version,1);assert.equal(s.one('SELECT count(*) n FROM feedback').n,0);
 assert.throws(()=>tools.hui_touch({ids:['other/'+x.id]}));
 assert.equal(s.list("kind='core'").length,0);
});
test('旧人格只读工具不能展示未核准或已归档正文',t=>{
 const {s,tools}=fixture(t);
 const x=s.add({kind:'core',status:'fixed',source:'reviewer',claim:'正式',body:'审核通过的署名'});
 s.add({kind:'core',status:'active',source:'agent',claim:'建议',body:'未经审核的身份'});
 assert.equal(tools.hui_soul({}).soul,'审核通过的署名');
 s.update(x.id,1,{status:'archived'},'withdraw');
 assert.doesNotMatch(JSON.stringify(tools.hui_soul_versions({})),/署名|身份/);
});
