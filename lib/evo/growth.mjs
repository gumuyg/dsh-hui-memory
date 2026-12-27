import {fileURLToPath} from 'node:url';
import {execFile} from 'node:child_process';
import {hash,now,requireOk} from './db.mjs';
import {settings} from './options.mjs';
import {methods,jobAt,enqueue,authorized,offers} from './exchange.mjs';

const keys=Object.keys(methods);
const limits={daily:5,seconds:900,tokens:24000};
export const budget=s=>s.get('growth',{enabled:true,...limits});
export const discover=(s,code)=>enqueue(s,code);
const save=(s,j)=>s.set('skill:'+j.id,j);
const spent=(s,t=now()-86400)=>({
  ...s.one("SELECT coalesce(sum(json_extract(details,'$.tokens')),0) tokens,coalesce(sum(json_extract(details,'$.seconds')),0) seconds FROM audit WHERE at>? AND op='growth-cost'",t),
  daily:s.one("SELECT count(*) n FROM audit WHERE at>? AND op='execute'",t).n
});
export function configureGrowth(s,patch){
  const cfg=budget(s);
  for(const [key,value] of Object.entries(patch)){
    requireOk(key==='enabled'?typeof value==='boolean':Object.hasOwn(limits,key)&&Number.isSafeInteger(value)&&value>0&&value<=({tokens:200000,seconds:7200,daily:5})[key],'预算参数无效');
    cfg[key]=value;
  }
  if(!cfg.enabled)s.gate?.interrupt?.();
  s.log('growth-config',s.id,cfg);return s.set('growth',cfg);
}
export function room(s){
  const cfg=budget(s),cost=spent(s);
  return cfg.enabled&&!s.get('paused')&&cost.tokens<cfg.tokens&&cost.seconds<cfg.seconds&&
    cost.daily<Math.min(settings(s).reflection.daily,cfg.daily);
}
export function reserve(s,tokens,seconds){
  return s.atomic(()=>{
    const cfg=budget(s),used=spent(s);
    if(!room(s)||used.tokens+tokens>cfg.tokens||used.seconds+seconds>cfg.seconds)return false;
    s.log('growth-cost',s.id,{tokens,seconds});return true;
  });
}
function check(s){
  s.library.fleet?.check();
  return s.gate?.ready()&&room(s);
}
export function simulate(code,rows,signal){
  return new Promise((ok,fail)=>{
    requireOk(keys.includes(code)&&Array.isArray(rows)&&rows.length<=64&&rows.every(r=>Array.isArray(r)&&r.length===2&&Number.isInteger(r[0])&&Array.isArray(r[1])&&r[1].length<=12&&r[1].every(x=>Array.isArray(x)&&x.length===7&&x.every(Number.isFinite))),'非法沙箱输入');
    const file=fileURLToPath(new URL('./sandbox.mjs',import.meta.url));
    const data=JSON.stringify([keys.indexOf(code),rows]);
    requireOk(data.length<=64000,'试验样本过大');
    const env={ELECTRON_RUN_AS_NODE:'1',SystemRoot:process.env.SystemRoot||''};
    const child=execFile(process.execPath,['--permission','--allow-fs-read='+file,'--max-old-space-size=48',file],
      {windowsHide:true,env,timeout:4500,signal,maxBuffer:8192},(err,out)=>{
        if(err)return fail(Error('隔离试验中断'));
        try{ok(JSON.parse(out))}catch{fail(Error('隔离试验结果无效'))}
      });
    child.stdin.on('error',()=>{});child.stdin.end(data);
  });
}
function features(x){
  return [Number(x.confidence>=.8),Number(!!x.evidence?.length),Number(x.kind==='lesson'),Number(x.kind==='experience'),
    Number(x.kind==='knowledge'),Number(/工具|命令|测试|接口/.test(x.claim||''))];
}
export function trialSample(hits,ms,tokens,job){
  const rows=hits.filter(v=>!v.item.shared).slice(0,12);
  return {ms:Math.ceil(ms),tokens,skill:job?.id,version:job?.version,options:rows.map(x=>x.item.id),
    rows:rows.map(x=>[x.score,...features(x.item)])};
}
const queue=s=>s.get('skill-queue',[]);
function close(s,j,state,why){
  j.state=state;j.reason=why;j.end=now();
  if(s.get('live')===j.id)s.set('live',null);
  s.set('skill-queue',queue(s).filter(k=>k!==j.id));
  s.log(state,j.id,{why});save(s,j);
  if(state==='rolled'){
    s.set('blocked:'+j.code,s.get('reports',[]).at(-1)?.task||true);
    s.event('reflection','wrong',null,{reason:why,strategy:j.code});
  }
  return j;
}
export function rollbackSkill(s,id,why='人工停用'){
  return s.atomic(()=>{
    const j=jobAt(s,id);requireOk(j&&j.state==='limited'&&s.get('live')===id,'无可停用策略');
    return close(s,j,'rolled',why);
  });
}
export function active(s){
  const id=s.get('live');if(!id)return null;
  const j=jobAt(s,id);if(!j||j.state!=='limited')return null;
  if(!authorized(s,j)||j.until<=now()||j.uses>=20){rollbackSkill(s,id,'授权变化或试用期结束');return null}
  return budget(s).enabled&&!s.get('paused')&&s.get('auto',{mode:'ordinary'})?.mode==='ordinary'?j:null;
}
export function applySkill(s,hits){
  const job=active(s);if(!job||!hits.length)return {hits};
  const col=keys.indexOf(job.code);
  const score=v=>v.score+(v.item.shared?0:.025*features(v.item)[col]);
  return {hits:[...hits].sort((a,b)=>score(b)-score(a)),job};
}
export function used(s,j){if(j){j.uses++;save(s,j)}}
const mean=(a,k)=>a.reduce((n,v)=>n+Number(v[k]),0)/Math.max(1,a.length);
function metrics(rows){
  return {count:rows.length,success:mean(rows,'success'),feedback:mean(rows,'vote'),accuracy:mean(rows,'hit'),ms:mean(rows,'ms'),tokens:mean(rows,'tokens')};
}
export function record(s,{task,success,vote,correct}){
  return s.atomic(()=>{
    const delivery=s.one('SELECT payload FROM events WHERE id=?','send:'+task);
    const r=delivery&&JSON.parse(delivery.payload).result;
    const x=r?.experiment;
    requireOk(x&&typeof success==='boolean'&&[1,-1].includes(vote)&&!s.get('rated:'+task)&&
      (correct===''||r.shown.some(o=>o.id===correct)&&x.options.includes(correct)),'需要尚未评价的本库交付凭据');
    const label=x.options.indexOf(correct);
    const row={task,success,vote,label,hit:label>=0&&x.options[label]===r.shown[0]?.id,ms:x.ms,tokens:x.tokens,skill:x.skill,rows:x.rows};
    const reports=s.get('reports',[]);reports.push(row);s.set('reports',reports.slice(-96));s.set('rated:'+task,true);
    s.log('outcome',task,{success,vote,correct,skill:x.skill});
    if(x.skill&&s.get('live')===x.skill){
      const j=jobAt(s,x.skill),b=j.control;
      requireOk(j.version===x.version,'策略版本不符');
      j.actual=metrics(reports.filter(v=>v.skill===j.id));
      const a=j.actual;
      if(!success||vote<0||label<0||a.accuracy<b.accuracy||a.success<b.success||a.feedback<b.feedback||
         a.ms>Math.max(100,b.ms*1.3)||a.tokens>Math.max(200,b.tokens*1.15))rollbackSkill(s,j.id,'任务、用户评价、准确率或成本退化');
      else{j.verified=a.count>=5&&a.accuracy>b.accuracy;save(s,j)}
    }
    return {ok:true};
  });
}
export function progress(s){
  const live=active(s);
  const jobs=s.rows("SELECT val FROM state WHERE key LIKE 'skill:%' ORDER BY rowid DESC LIMIT 60").map(v=>JSON.parse(v.val));
  return {problem:s.get('discovery'),config:budget(s),spent:spent(s),jobs,live:live?.id,methods,offers:offers(s),shares:s.get('shares',[]),
    metrics:metrics(s.get('reports',[])),waiting:queue(s).length};
}
function plan(s,reports){
  const last=reports.at(-1);
  if(s.get('scanned')===last?.task&&s.get('seenIssue',0)===s.one('SELECT max(seq) n FROM events').n)return;
  const issues=s.rows('SELECT seq,payload FROM events WHERE seq>? ORDER BY seq LIMIT 128',s.get('seenIssue',0));
  const evidence=issues.map(a=>JSON.parse(a.payload)).find(v=>['miss','wrong','weak','anomaly','degraded','stale','conflict'].includes(v.type));
  s.set('seenIssue',issues.at(-1)?.seq??s.get('seenIssue',0));s.set('scanned',last?.task||null);
  if(!evidence&&!reports.some(x=>x.vote<0||!x.success||!x.hit))return;
  const priority={miss:'source',wrong:'reflect',weak:'verify',anomaly:'task',degraded:'tool',stale:'skill',conflict:'verify'};
  const order=[priority[evidence?.type],...keys];
  const code=order.find(k=>k&&!s.get('blocked:'+k)&&s.get('tested:'+k)!==(last?.task||'empty'));
  if(!code)return;
  const j=enqueue(s,code);
  j.problem=evidence?.type||'feedback';j.evidence=evidence?.id||last?.task;
  save(s,j);
}
async function assess(s,signal,client){
  const job=jobAt(s,queue(s)[0]);
  if(!client||!job||job.origin||job.assessed||job.state==='testing'||!reserve(s,2000,90))return;
  const schema={type:'object',properties:{method:{type:'string',enum:keys},decision:{type:'string',enum:['proceed','hold']}},required:['method','decision'],additionalProperties:false};
  const sample={metrics:metrics(s.get('reports',[])),problem:job.problem||'review',method:job.code};
  try{
    const {value}=await client(s,'只根据统计选择已有的低风险排序试验。核实、证据、失败教训、任务、技能、工具分别对应 verify、source、reflect、task、skill、tool。数据不足可选择 hold。',sample,schema,signal);
    if(signal?.aborted||!check(s))return;
    s.atomic(()=>{
      const j=jobAt(s,job.id);
      if(j.assessed||j.state==='testing'||queue(s)[0]!==j.id)return;
      if(value?.decision!=='proceed'||!keys.includes(value.method)||s.get('blocked:'+value.method)){
        close(s,j,'blocked','模型建议保留或超出授权范围');return;
      }
      if(j.problem&&!queue(s).some(id=>id!==j.id&&jobAt(s,id).code===value.method)){
        j.code=value.method;[j.goal,j.hypothesis]=methods[j.code];
      }
      j.assessed=now();save(s,j);s.log('hypothesis',j.id,{code:j.code});
    });
  }catch{
    if(!signal?.aborted)close(s,job,'blocked','模型评估暂不可用，停止自动启用');
  }
}
export async function advance(s,signal,client){
  if(!check(s)||s.growing||active(s))return {deferred:true};
  s.growing=true;
  try{
    const reports=s.get('reports',[]);
    if(!queue(s).length)s.atomic(()=>plan(s,reports));
    await assess(s,signal,client);
    if(!check(s)||signal?.aborted)return {deferred:true};
    const j=s.atomic(()=>{
      const job=jobAt(s,queue(s)[0]);
      if(!job)return;
      if(!authorized(s,job))return close(s,job,'blocked','授权已失效');
      if(job.state==='testing'&&now()-job.started<15)return;
      const control=reports.filter(x=>!x.skill&&x.label>=0&&x.rows.length>1).slice(-32);
      if(control.length<4){if(job.state==='waiting')return;job.state='waiting';job.reason='需要至少四条有对照项的独立任务评价';save(s,job);return}
      if(!reserve(s,64,5))return;
      job.control=metrics(control);job.tasks=control.map(x=>hash(x.task));job.started=now();job.state='testing';
      save(s,job);return job;
    });
    if(!j||j.state!=='testing')return {deferred:true};
    const rows=reports.filter(x=>j.tasks.includes(hash(x.task))).map(x=>[x.label,x.rows]);
    try{j.test=await simulate(j.code,rows,signal)}
    catch{j.reason='沙箱已停止，保留检查点'}
    return s.atomic(()=>{
      if(jobAt(s,j.id)?.started!==j.started)return {deferred:true};
      if(!authorized(s,j))return close(s,j,'blocked','授权变化');
      if(signal?.aborted||!check(s)||!j.test){
        j.state='waiting';return save(s,j);
      }
      s.set('tested:'+j.code,reports.at(-1).task);
      const {n,before,after,loss}=j.test;
      if(n!==rows.length||loss||after<=before||j.failure)return close(s,j,'failed','对照无净改善、损失或已知失败，仅作复核');
      if(s.get('auto',{mode:'ordinary'})?.mode!=='ordinary'||s.get('live')||s.get('blocked:'+j.code))return close(s,j,'blocked','未授权自动启用或此前出现退化');
      j.state='limited';j.until=now()+86400;j.uses=0;j.reason='仅调整本地候选顺序，等待独立任务结果';
      s.set('skill-queue',queue(s).filter(id=>id!==j.id));s.set('live',j.id);
      s.log('execute',j.id,{kind:'skill',step:.025});return save(s,j);
    });
  }finally{s.growing=false}
}

