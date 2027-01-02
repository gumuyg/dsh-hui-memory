import test from 'node:test';
import assert from 'node:assert/strict';
import {lab} from './helpers.mjs';
import {inject} from '../../lib/evo/recall.mjs';
import {contextFor,evidenceText} from '../../lib/evo/adaptive.mjs';
import {now} from '../../lib/evo/db.mjs';
function fixture(t,rows){
 const {s}=lab(t);
 for(const [body,opts] of rows)s.add({claim:body,body,...opts});
 return s;
}
const call=(s,q)=>inject(s,q,{workspace:'lab',session:'trial',plan:{tokens:1550,resident:0}});
test('长问题对具体主体关系重排，拒绝故事、推测和已撤回来源',async t=>{
 const s=fixture(t,[['值守组长笛手是鱼舟。'],['值守组长笛手是天晴。',{truth:'inference'}],['值守组长笛手是秋水。',{status:'archived'}]]);
 const out=await call(s,'我们值守组里究竟是哪位朋友吹长笛？请不要把剧本里的角色也算在内。');
 assert.match(out.text,/鱼舟/);assert.doesNotMatch(out.text,/天晴|秋水/);
});
test('支出异词召回仍以有效版本为准',async t=>{
 const s=fixture(t,[['车辆检修费用由方舟处理。'],['车辆检修费用以前由恬静处理。',{extra:{historical:true}}]]);
 const out=await call(s,'当下汽车修理的花销究竟应该找哪一位同事办理？只给名字。');
 assert.match(out.text,/方舟/);assert.doesNotMatch(out.text,/恬静/);
});
test('同主体多项声明并存，保留否定而不提升虚构、过期或冲突声明',async t=>{
 const s=fixture(t,[['展柜可放彩釉。'],['展柜也允许放银器。'],['展柜不可放丝绸。'],['展柜可以放砚台。',{conflict:true}],['展柜可放砾石。',{extra:{scope:{end:now()-2}}}]]);
 const out=await call(s,'展柜里准许摆放哪两类藏品？只列出确认过能够摆进去的物品。');
 for(const v of ['彩釉','银器','不可放丝绸'])assert.ok(out.text.includes(v));
 assert.doesNotMatch(out.text,/砚台|砾石/);
});
test('工序联查在明确前置、后置锚点间补全证据，撤回后不得回填',async t=>{
 const s=fixture(t,[['硅片入仓前需要清洗。'],['清洗之后要吹干才能入仓。'],['清洗之后也许需要晾晒。',{truth:'inference'}]]);
 const q='硅片入仓需要按顺序进行哪两步？只给操作。';
 const out=await call(s,q);
 assert.match(out.text,/清洗/);assert.match(out.text,/吹干/);assert.doesNotMatch(out.text,/晾晒/);
 const f=contextFor(s,q,{tokens:1200},true);
 const y=s.list().find(x=>x.body.includes('吹干'));s.update(y.id,y.version,{status:'archived'},'withdraw');
 assert.doesNotMatch(evidenceText(s,f),/吹干/);
});
test('无关联的长任务、忽略历史与显式拒用均不扩大注入范围',async t=>{
 const s=fixture(t,[['气象站旧版文件仅作参考。'],['校内通知已完成。']]);
 assert.equal((await call(s,'请你帮我设计一场音乐表演，回答不要复述别的任务。')).text,'');
 assert.equal((await call(s,'不要引用历史，只写气象站的旧版文件。')).text,'');
});
