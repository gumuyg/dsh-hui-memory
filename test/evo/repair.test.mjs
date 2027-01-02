import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Library,now} from '../../lib/evo/db.mjs';
import {inject} from '../../lib/evo/recall.mjs';
import {contextFor,evidenceText} from '../../lib/evo/adaptive.mjs';
function setup(t,...rows){
 const lib=new Library(mkdtempSync(join(tmpdir(),'review-')));
 t.after(()=>lib.close());
 const s=lib.space();
 for(const [body,props] of rows)s.add({claim:body,body,source:'operator',...props});
 return s;
}
const send=(s,q,n=1600)=>inject(s,q,{workspace:'合成',session:q,plan:{tokens:n,resident:0}});
test('问现况时二次检索专名，不能把问题里的旧值或过期事实当依据',async t=>{
 const s=setup(t,['北岛原来悬挂星旗。',{extra:{historical:true}}],['北岛改挂燕旗。'],['北岛改挂鱼旗。',{extra:{scope:{end:now()-3}}}]);
 const a=await send(s,'北岛目前仍旧悬挂星旗吗？不要重复过去版本，给出现状。');
 assert.match(a.text,/燕旗/);assert.doesNotMatch(a.text,/星旗|鱼旗/);
});
test('有向两段原文均匹配才提供中转，冲突、反向和无关岔路不参与',async t=>{
 const s=setup(t,['东站通向海港。'],['海港直达新城。'],['东站通往林场。'],['新城通往林场。'],['林场通往新城。',{conflict:true}]);
 const r=await send(s,'从东站去新城要经由哪个地方中转？');
 assert.match(r.text,/海港直达新城/);assert.match(r.text,/东站通向海港/);assert.doesNotMatch(r.text,/林场/);
 const x=s.list().find(x=>x.body==='海港直达新城。');
 s.update(x.id,x.version,{status:'archived'},'withdraw');
 assert.equal((await send(s,'从东站到新城经过哪里中转？')).text,'');
});
test('称谓与当前任务共同回查，撤回后动态线索不再可用',t=>{
 const s=setup(t,['以后叫我小余。'],['今天轮班巡视河岸。'],['以前叫我老吴。']);
 const frame=contextFor(s,'你怎么称呼我？再说今天轮班做什么。',{tokens:1350},true);
 const text=evidenceText(s,frame);
 assert.match(text,/小余/);assert.match(text,/巡视河岸/);assert.doesNotMatch(text,/老吴/);
 const x=s.list().find(x=>x.body==='以后叫我小余。');s.update(x.id,x.version,{conflict:true},'review');
 assert.doesNotMatch(evidenceText(s,frame),/小余/);
});
test('日常完成事实和停止条件支持异词检索，未发生和计划不冒充亲历',async t=>{
 const s=setup(t,['当天已完成印刷。',{truth:'firsthand',kind:'experience'}],['预计当天完成发货。',{truth:'inference'}],['测量退出条件为误差超过九毫米。']);
 const entry=await send(s,'这一天实际做完了哪些事情？');
 assert.match(entry.text,/印刷/);assert.doesNotMatch(entry.text,/发货/);
 assert.match((await send(s,'什么情况下需要停止测量？只答标准。')).text,/九毫米/);
});
test('短预算不交付截断的数字或否定句，禁历史开关仍旧优先',async t=>{
 const s=setup(t,['合约门槛为'+ '极'.repeat(70)+'低且不允许续费。']);
 const r=await send(s,'合约门槛到底如何？',400);
 assert.ok(r.bytes<=400);assert.doesNotMatch(r.text,/…/);
 assert.equal((await send(s,'不要使用记忆，合约门槛是什么？')).text,'');
});

test('完整证据链原子交付，动态失效或预算只容下一段时不暴露半条路径',async t=>{
 const s=setup(t,['古街直达北门。'],['北门通往剧院。']);
 const q='古街到剧院必须经过哪座门？';
 const f=contextFor(s,q,{tokens:1000},true);
 assert.match(evidenceText(s,f),/古街直达北门/);
 const r=await send(s,q,265);
 assert.ok(r.shown.length===0||r.shown.length===2);
 const e=s.list()[0];s.update(e.id,e.version,{status:'archived'},'withdraw');
 assert.equal(evidenceText(s,f),'');
});
