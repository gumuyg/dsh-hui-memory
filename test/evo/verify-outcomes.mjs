// 独立验收进程。只读合成任务、候选结果和原始输入，不接收策略、权重或记忆 ID。
import {gunzipSync} from 'node:zlib';
import {stdin,stdout,permission} from 'node:process';
if(!permission||['fs.write','child','worker'].some(x=>permission.has(x)))throw Error('执行器未隔离');
let raw='';
for await(const buf of stdin){raw+=buf;if(raw.length>32000)throw Error('超出验收规模')}
const verdict=JSON.parse(raw).map(({mode,source,results})=>{
 const check=value=>{
  if(mode===0)return Number(value)===JSON.parse(source).reduce((n,item)=>n+item.qty*item.price,0);
  if(mode===1)return value===new URLSearchParams(source).get('sku');
  if(mode===2)return gunzipSync(Buffer.from(value,'base64'),{maxOutputLength:256}).toString()===source;
  throw Error('只允许预置任务');
 };
 return results.map(check);
});
stdout.write(JSON.stringify(verdict));
