// 只有特征编号能跨授权边界。使用相同的语法约束学习、执行、借鉴和回滚。
const names=['高可信','有原始凭据','教训','亲历','知识','工具'];
export function combination(code){
  if(typeof code!=='string'||!/^(?:both-[0-5]-[0-5]|all-[0-5]-[0-5]-[0-5])$/.test(code))return null;
  const cols=code.split('-').slice(1).map(Number);
  return cols.every((x,i)=>!i||x>cols[i-1])?cols:null;
}
export function route(code){
  if(typeof code!=='string'||!/^route-[0-5]-[0-5]-[0-5]$/.test(code))return null;
  const cols=code.split('-').slice(1).map(Number);
  return cols[0]<cols[1]&&new Set(cols).size===3?cols:null;
}
export function describe(code){
  const r=route(code);
  return r?'先找'+names[r[0]]+'且'+names[r[1]]+'的记录，缺少时回看'+names[r[2]]:combination(code)?.map(i=>names[i]).join('且');
}
export function steps(code,rows){
  const r=route(code);
  if(!r)return combination(code);
  return rows.some(v=>v[r[0]]===1&&v[r[1]]===1)?r.slice(0,2):r.slice(2);
}
export function* candidates(){
  for(let n=2;n<=3;n++)for(let i=0;i<6;i++)for(let j=i+1;j<6;j++){
    if(n===2)yield 'both-'+i+'-'+j;
    else for(let k=j+1;k<6;k++)yield 'all-'+i+'-'+j+'-'+k;
  }

  for(let i=0;i<6;i++)for(let j=i+1;j<6;j++)for(let k=0;k<6;k++)if(k!==i&&k!==j)yield 'route-'+i+'-'+j+'-'+k;
}
