// 上限包含主题分组名、引号、标点及换行，首轮与逐轮使用相同正文。
export const cardLimit=640;
export const cardLabel='【相关主题】\n';
export const cardText=x=>'[记录] '+JSON.stringify(x.claim===x.body?x.body:x.claim+' · '+x.body)+'\n';
export const cardBytes=x=>Buffer.byteLength(cardLabel+cardText(x));
export const cardRows=items=>[...new Set(items.map(x=>x.body))];
export function trace(s,rows,phase){
  if(!rows.length)return;
  const n=(s.get('traceIndex',-1)+1)%24;
  s.atomic(()=>{
    s.set('traceIndex',n);
    s.set('trace:'+n,{at:Math.floor(Date.now()/1000),phase,rows:rows.slice(0,30).map(r=>r.stage==='selected'?{...r,bytes:0}:r)});
  });
}
