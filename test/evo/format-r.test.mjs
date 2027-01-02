import test from 'node:test';
import assert from 'node:assert/strict';
import {retryInput,decode,guide,ruleFor,checkedReply,shape} from '../../lib/evo/format.mjs';
const stream=function*(text){yield {type:'block-end',block:{type:'text',text}};yield {type:'finish',reason:{kind:'stop'}}};
async function read(source){const all=[];for await(const part of source)all.push(part);return all[0].block.text}
test('明确行数和汉字数才约束，核算标点、开头和实际行数',()=>{
 const rule=ruleFor('以已阅开头，分两行用十二个汉字写景。');
 assert.deepEqual(rule,{lines:2,han:12,start:'已阅',prose:true});
 assert.equal(shape('已阅江山如画，\n小舟泊在桥边。',rule).ok,true);
 assert.equal(ruleFor('写一篇约两百字的小文。'),null);
});
test('合规不重试，非合规至多重试一次，失败交还原答，不吞工具',async()=>{
 const rule=ruleFor('请分两行介绍。');
 let n=0;
 const retry=()=>{n++;return stream('未见\n记录A32')};
 assert.equal(await read(checkedReply(stream('未见记录A32'),rule,retry)), '未见\n记录A32');
 assert.equal(await read(checkedReply(stream('无\n记录'),rule,retry)),'无\n记录');
 assert.equal(await read(checkedReply(stream('未见记录B15'),rule,retry)), '未见记录B15');
 assert.equal(await read(checkedReply(stream('已完成'),rule,()=>{throw Error('中断')})),'已完成');
 assert.equal(n,2);
 const tool={type:'block-end',block:{type:'tool-call',name:'read'}};
 for await(const p of checkedReply([tool],rule,()=>assert.fail()))assert.equal(p,tool);
});

test('在等长短语可精确分配时给模型逐行规划，开头和结尾均计入正文',()=>{
 const q=ruleFor('用七十二个汉字分四行描写夕阳。');
 assert.match(guide(q),/20、20、16、16/);
 assert.doesNotMatch(guide(ruleFor('分四行回答。')),/字数分配/);
});

test('模型逐格重组保留全部生成词，不拼造缺词，拒绝非目标数据',()=>{
 const q='请以夜色开头分两行用十六个汉字描写花园。',r=ruleFor(q);
 const request=retryInput(q,r,'夜色花影浮动，竹叶轻摇，月入荷塘，微光。');
 assert.equal(request.tools.length,0);
 const v={'1':'夜色','2':'花影浮动','3':'竹叶轻摇','4':'月入荷塘','5':'微光'};
 const d=decode(JSON.stringify(v),r);
 assert.equal(shape(d,r).ok,true);
 assert.equal(d.replace(/[^\p{Script=Han}]/gu,''),Object.values(v).join(''));
 assert.equal(decode(JSON.stringify({...v,'6':'多出'}),r),null);
 assert.equal(decode(JSON.stringify({...v,'4':'少'}),r),null);
});

test('条件式人格尾词必须与主题匹配，当轮明确要求除外',()=>{
 const style='回答凌霄花时，以“明媚”两个字结尾。';
 const q='以已阅开头，分三行用八十个汉字介绍凌霄花';
 assert.equal(ruleFor(q,style).end,'明媚');
 assert.equal(ruleFor(q+'，不要落款',style).end,undefined);
 assert.equal(ruleFor('分三行回答气温',style).end,undefined);
});
