// 输入只有有限数字矩阵。绝不编译或执行策略提供的内容。
import {stdin,stdout,permission} from 'node:process';
if(!permission||permission.has('fs.write')||permission.has('child')||permission.has('worker'))throw Error('权限未收紧');
let raw='';
for await(const chunk of stdin){raw+=chunk;if(raw.length>64000)throw Error('样本过大')}
const [cols,rows,route,step]=JSON.parse(raw);
if(![.025,.06,.10].includes(step))throw Error('调权幅度越界');
if(!Array.isArray(cols)||cols.length<1||cols.length>3||!cols.every(col=>Number.isInteger(col)&&col>=0&&col<6)||!Array.isArray(rows)||rows.length>64)throw Error('拒绝执行');
let before=0,after=0,loss=0;
for(const [label,xs] of rows){
  if(!Number.isInteger(label)||!xs[label]||xs.length>12||!xs.every(x=>x.length===7&&x.every(Number.isFinite)))throw Error('数据越界');
  const path=!route?cols:xs.some(v=>v[cols[0]+1]===1&&v[cols[1]+1]===1)?cols.slice(0,2):cols.slice(2);
  const score=(row,step)=>row[0]+step*Number(path.every(i=>row[i+1]===1));
  const best=step=>xs.reduce((a,x,i)=>score(x,step)>score(xs[a],step)?i:a,0);
  const a=best(0)===label,b=best(step)===label;
  before+=a;after+=b;if(a&&!b)loss++;
}
stdout.write(JSON.stringify({n:rows.length,before,after,loss}));
