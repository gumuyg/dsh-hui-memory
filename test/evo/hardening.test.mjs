import {test} from 'node:test';
import assert from 'node:assert/strict';
import {pair} from './pair.mjs';
import {rank} from '../../lib/evo/recall.mjs';
import {remember} from '../../lib/evo/memory.mjs';
import {issue,authorizedAdmin} from '../../lib/evo/fleet.mjs';
import {advance,progress,configureGrowth} from '../../lib/evo/growth.mjs';
import {now} from '../../lib/evo/db.mjs';
test('正文中日期与写入日期不同，可按原句查找，明确时间过滤仍优先',t=>{
 const {p}=pair(t);
 const x=remember(p,{kind:'fact',claim:'青岚项目 2021-09-25 的观测计划',body:'复核日期为 2021-09-25，登记时间晚于取样。'},true).item;
 const q=x.claim+' '+x.body;
 assert.equal(rank(p,q)[0]?.item.id,x.id);
 assert.equal(rank(p,'2021-09-25').length,0);
 assert.equal(rank(p,q,{from:1600000000,to:1650000000}).length,0);
});
test('本机工作台临时管理凭据按代际失效，换发撤销旧授权',t=>{
 const {root,fleet}=pair(t);
 assert.equal(authorizedAdmin(fleet,'no'),false);
 const code=issue(root);assert.equal(authorizedAdmin(fleet,code),true);
 assert.equal(authorizedAdmin(fleet,code,now()+901),false);
 issue(root);assert.equal(authorizedAdmin(fleet,code),false);
});
test('模型只接收统计及预设方向，不接受越权目标，总开关或暂停时不启动',async t=>{
 const {p}=pair(t);p.gate={ready:()=>true};let calls=0;
 const client=async(s,instruction,input)=>{
   calls++;assert.ok(!JSON.stringify(input).includes('不能外发'));return {value:{method:'exec',decision:'proceed'}};
 };
 p.event('recall','miss',null,{query:'不能外发'});
 configureGrowth(p,{enabled:false});await advance(p,null,client);assert.equal(calls,0);
 configureGrowth(p,{enabled:true});await advance(p,null,client);
 assert.equal(calls,1);assert.equal(progress(p).jobs[0].state,'blocked');
 assert.ok(!p.get('live'));
});

test('后台总开关在模型评估期间关闭，已排队方法不能生效',async t=>{
 const {p}=pair(t);p.gate={ready:()=>true};
 p.event('recall','degraded',null,{});
 await advance(p,undefined,async()=>{
   configureGrowth(p,{enabled:false});
   return {value:{method:'source',decision:'proceed'}};
 });
 assert.equal(progress(p).jobs[0].state,'queued');assert.ok(!p.get('live'));
});
