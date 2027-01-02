import {clamp,now,hash,requireOk,ref,terms} from './db.mjs';
import {settings} from './options.mjs';


export function decay(x,t,c,signals=[]){
  const hours=Math.max(0,t-x.lastSettle)/3600;
  const rate=c.lambda*({lesson:.85,preference:.75,hypothesis:1.5}[x.kind]||1)*(1.5-x.importance)/(1+Math.log1p(x.uses)*.15);
  let strength=x.strength*Math.exp(-rate*hours),uses=x.uses;
  for(const f of signals){
    if(f.signal>0){strength+=(1-strength)*c.gain*f.signal;uses++}
    else strength*=1+c.gain*f.signal;
  }
  strength=clamp(strength);
  const fixed=x.status==='fixed';
  const maturity=x.extra?.emotion>=.9?1:1-Math.exp(-Math.max(0,t-x.at)/2592000);
  const status=fixed?'fixed':strength<=c.floor?'archived':strength<c.deep?'deep':'active';
  return {strength:fixed?Math.max(x.strength,strength):strength,uses,status,maturity,rate,lastSettle:Math.max(x.lastSettle,t)};
}
const where="kind IN ('experience','fact','preference','lesson','knowledge','hypothesis') AND status IN ('active','fixed','deep') AND json_extract(data,'$.zone')='memory'";
function calculation(s,at){
  const {memory,replay}=settings(s);
  const due=s.list(where+` AND (json_extract(data,'$.lastSettle')<=? OR id IN (SELECT object FROM feedback WHERE settled=0))
    ORDER BY json_extract(data,'$.lastSettle'),id LIMIT ?`,at-3600*replay.hours,replay.batch);
  const rows=due.map(x=>{
    const all=s.rows('SELECT * FROM feedback WHERE object=? AND settled=0 AND at<=? ORDER BY at,task',x.id,at);
    const good=all.filter(f=>s.sameEvidence(x,{id:x.id,version:f.version})&&s.current(x,at)&&!x.conflict);
    const y=decay(x,at,memory,good);
    const links=good.length?s.rows("SELECT * FROM edges WHERE src=? AND kind IN ('related','关联','共现')",x.id)
      .map(e=>({...e,next:clamp(e.w+.02*good.reduce((n,f)=>n+f.signal,0))})):[];
    return {...ref(x),from:x.strength,prior:x.status,...y,tasks:all.map(f=>f.task),valid:good.length,links};
  });
  const id=hash([s.id,s.get('epoch',0),at,memory,replay,rows]);
  return {id,at,rows};
}
export const preview=s=>calculation(s,now());
export function replay(s,{at,id},verify){
  return s.atomic(()=>{
    requireOk(Number.isInteger(at)&&at<=now()&&now()-at<=600,'回放试算已过期');
    const plan=calculation(s,at);
    requireOk(id===plan.id&&plan.rows.length&&!s.get('batch:'+id),'试算已变化、为空或已提交');
    const changes=[];
    for(const r of plan.rows){
      const {strength,uses,status,lastSettle}=r;
      const x=s.update(r.id,r.version,{strength,uses,status,lastSettle},'settle');
      for(const task of r.tasks)s.run('UPDATE feedback SET settled=1 WHERE task=? AND object=?',task,x.id);
      for(const e of r.links)s.run('UPDATE edges SET w=? WHERE src=? AND dst=? AND kind=?',e.next,e.src,e.dst,e.kind);
      changes.push(ref(x));
      if(status!==r.prior)s.event('replay',status==='archived'?'floor':status,x,{batch:id});
    }
    requireOk(!verify||verify(changes),'批次验证失败');
    s.event('replay','settled',null,{id,count:changes.length,feedback:plan.rows.reduce((n,r)=>n+r.valid,0)});
    s.set('batch:'+id,plan);s.log('replay',id,{count:changes.length});return {id,changes};
  });
}
export function revertBatch(s,id){
  return s.atomic(()=>{
    const plan=s.get('batch:'+id);
    requireOk(plan&&!plan.undone,'无可撤销批次');
    for(const r of plan.rows){
      const old=s.item(r.id,r.version);
      s.update(r.id,r.version+1,old,'settle');
      for(const task of r.tasks)s.run('UPDATE feedback SET settled=0 WHERE task=? AND object=?',task,r.id);
      for(const e of r.links)requireOk(s.run('UPDATE edges SET w=? WHERE src=? AND dst=? AND kind=? AND w=?',e.w,e.src,e.dst,e.kind,e.next).changes,'关系已变化');
    }
    s.set('batch:'+id,{undone:true});s.log('undo-replay',id);return {count:plan.rows.length};
  });
}
export function deep(s){
  const {limit,explore}=settings(s).replay;
  const goals=new Set(s.list("kind='goal' AND status='active' AND coalesce(json_extract(data,'$.extra.stage'),0)=0 LIMIT 32").flatMap(x=>terms(x.body)));
  const feedback=new Map(s.rows("SELECT object,count(*) n,sum(signal) total FROM feedback WHERE source='user' GROUP BY object").map(r=>[r.object,r]));
  const top=[],rest=[],round=s.get('deepRound',0);
  const push=(arr,v,score)=>{arr.push(v);arr.sort((a,b)=>b[score]-a[score]);if(arr.length>limit)arr.pop()};
  for(const {data} of s.stmt('SELECT data FROM items WHERE '+where).iterate()){
    const x=JSON.parse(data);
    if(!s.current(x))continue;
    const f=feedback.get(x.id)||{n:0,total:0};
    const goal=terms(x.claim).some(k=>goals.has(k)),impact=['lesson','experience'].includes(x.kind);
    const value=.23*x.importance+.14*x.confidence+.17*Number(goal)+.12*(1-x.strength)*x.importance+.12*Number(impact)+
      .09*Number(x.conflict||f.total<0)+.07*Math.min(1,f.n/5)+.06*Math.abs(f.total)/(1+f.n);
    const row={...ref(x),claim:x.claim,goal,impact,feedback:f.total,conflict:x.conflict,value,novelty:(parseInt(hash([x.id,round]).slice(0,6),16)/0xffffff)/(1+f.n)};
    push(top,row,'value');push(rest,row,'novelty');
  }
  const picks=top.slice(0,limit-Math.floor(limit*explore));
  for(const x of [...rest,...top])if(picks.length<limit&&!picks.includes(x))picks.push(x);
  return picks;
}


// 观测只用于解释状态，不复写权重，不会成为用户反馈。
export function awareness(s,limit=8){
  const {floor,deep}=settings(s).memory;
  const out={protected:[],isolated:[],fading:[],emotional:[],open:[]};
  const take=(k,x)=>{if(out[k].length<limit)out[k].push({...ref(x),claim:x.claim,strength:x.strength})};
  for(const x of s.list(where+" ORDER BY json_extract(data,'$.strength') LIMIT 1500")){
    if(!s.current(x)||s.disputed(x))continue;
    if(x.status==='fixed')take('protected',x);
    else if(x.strength<=Math.max(floor,deep))take('fading',x);
    if(x.extra.emotion>=.8)take('emotional',x);
    if(out.isolated.length<limit&&!s.one('SELECT 1 FROM edges WHERE src=? OR dst=? LIMIT 1',x.id,x.id))take('isolated',x);
  }
  for(const x of s.list("kind IN ('goal','issue') AND status='active' ORDER BY at DESC LIMIT 100"))
    if(s.current(x)&&!s.disputed(x)&&!x.extra.stage)take('open',x);
  return out;
}
