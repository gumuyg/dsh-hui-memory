// 输入只有有限数字矩阵。绝不编译或执行策略提供的内容。
import {stdin,stdout,permission} from 'node:process';
if(!permission||permission.has('fs.write')||permission.has('child')||permission.has('worker'))throw Error('权限未收紧');
let raw='';
for await(const chunk of stdin){raw+=chunk;if(raw.length>64000)throw Error('样本过大')}
const [col,rows]=JSON.parse(raw);
if(!Number.isInteger(col)||col<0||col>=6||!Array.isArray(rows)||rows.length>64)throw Error('拒绝执行');
let before=0,after=0,loss=0;
for(const [label,xs] of rows){
  if(!Number.isInteger(label)||!xs[label]||xs.length>12||!xs.every(x=>x.length===7&&x.every(Number.isFinite)))throw Error('数据越界');
  const best=step=>xs.reduce((a,x,i)=>x[0]+step*x[col+1]>xs[a][0]+step*xs[a][col+1]?i:a,0);
  const a=best(0)===label,b=best(.025)===label;
  before+=a;after+=b;if(a&&!b)loss++;
}
stdout.write(JSON.stringify({n:rows.length,before,after,loss}));
