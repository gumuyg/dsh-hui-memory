import {fileURLToPath} from 'node:url';
import {execFile} from 'node:child_process';
import {hash,now,requireOk} from './db.mjs';
import {settings} from './options.mjs';
import {methods,jobAt,enqueue,authorized,offers} from './exchange.mjs';

import {route,steps} from './rules.mjs';
import {combination,multiplier,synthesize,diagnose,distinct,sampleId,identities} from './synthesis.mjs';
const keys=Object.keys(methods);
const limits={daily:5,seconds:900,tokens:24000};
export const budget=s=>s.get('growth',{enabled:true,...limits});
export const discover=(s,code)=>enqueue(s,code);
const save=(s,j)=>s.set('skill:'+j.id,j);
const automaticUse="op='execute' AND coalesce(json_extract(details,'$.actor'),'rule') NOT IN ('reviewer','workbench','agent_delegated')";
export function quota(s){
  const limit=Math.min(settings(s).reflection.daily,budget(s).daily);
  const rows=s.rows('SELECT at,target,details FROM audit WHERE '+automaticUse+' AND at>? ORDER BY at',now()-86400);
  return {used:rows.length,limit,nextAt:rows.length?rows[Math.max(0,rows.length-limit)].at+86400:null,rows};
}
const spent=(s,t=now()-86400)=>({
  ...s.one("SELECT coalesce(sum(json_extract(details,'$.tokens')),0) tokens,coalesce(sum(json_extract(details,'$.seconds')),0) seconds FROM audit WHERE at>? AND op='growth-cost'",t),
  daily:s.one('SELECT count(*) n FROM audit WHERE at>? AND '+automaticUse,t).n
});
export function configureGrowth(s,patch){
  const cfg=budget(s);
  for(const [key,value] of Object.entries(patch)){
    requireOk(key==='enabled'?typeof value==='boolean':Object.hasOwn(limits,key)&&Number.isSafeInteger(value)&&value>0&&value<=({tokens:200000,seconds:7200,daily:5})[key],'预算参数无效');
    cfg[key]=value;
  }
  if(!cfg.enabled){
    s.gate?.interrupt?.();
    if(s.get('live'))rollbackSkill(s,s.get('live'));
  }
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
export function simulate(code,rows,signal,step=.025){
  return new Promise((ok,fail)=>{
    requireOk((keys.includes(code)||combination(code)||route(code))&&Array.isArray(rows)&&rows.length<=64&&rows.every(r=>Array.isArray(r)&&r.length===2&&Number.isInteger(r[0])&&Array.isArray(r[1])&&r[1].length<=12&&r[1].every(x=>Array.isArray(x)&&x.length===7&&x.every(Number.isFinite))),'非法沙箱输入');
    const file=fileURLToPath(new URL('./sandbox.mjs',import.meta.url));
    const data=JSON.stringify([route(code)||combination(code)||[keys.indexOf(code)],rows,!!route(code),step]);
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
export function trialSample(hits,ms,tokens,job,query){
  const rows=hits.filter(v=>!v.item.shared).slice(0,12);
  const sample=rows.every(v=>v.item.body)?hash(rows.map(v=>v.item.id).sort()):null;
  return {sample,family:query?hash(['query',query]):undefined,stage:job?.state,ms:Math.ceil(ms),tokens,skill:job?.id,version:job?.version,options:rows.map(x=>x.item.id),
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
    const failure=s.get('reports',[]).at(-1);
    if(failure?.skill===j.id&&failure.stage!=='shadow'&&failure.sample&&failure.label>=0&&!failure.hit){
      const cases=s.get('regression-cases',[]);
      s.set('regression-cases',[...cases.slice(-63),{task:failure.task,label:failure.label}]);
    }
    // 回滚后旧任务不能改个策略名再度生效。以交付顺序划界，迟到的旧反馈也不参与新一轮。
    s.set('relearn-after',s.one('SELECT max(seq) n FROM events').n);
    for(const x of s.get('reports',[]))for(const key of identities(x))s.set('retired-sample:'+key,true);
  }
  return j;
}
export function rollbackSkill(s,id,why){
  return s.atomic(()=>{
    const j=jobAt(s,id);
    requireOk(j&&s.get('live')===id,'无可停用策略');
    return close(s,j,why?'rolled':'stopped',why||'人工停用');
  });
}
const running=s=>budget(s).enabled&&!s.get('paused')&&s.get('auto',{mode:'ordinary'})?.mode==='ordinary';
function status(s,j){
  if(!authorized(s,j)||j.proof?.length&&!proofCurrent(s,j))return 'stopped';
  if(j.until<=now()||j.state!=='graduated'&&j.uses>=20)return 'expired';
  return j.state;
}
// 查询只投影有效状态。只有交付、评价和后台维护可以结算。
function settle(s){
  const id=s.get('live');if(!id)return;
  const j=jobAt(s,id),state=status(s,j);
  if(state===j.state)return;
  if(state==='stopped')return close(s,j,state,'授权或试验依据已失效');
  return close(s,j,state,'观察期结束，恢复基线');
}
export function active(s){
  const id=s.get('live');if(!id||!running(s))return null;
  const j=jobAt(s,id);
  return j&&['limited','graduated'].includes(status(s,j))?j:null;
}
export function applySkill(s,hits){
  settle(s);
  const live=s.get('live'),job=live&&jobAt(s,live);
  if(!job||!hits.length||!running(s))return {hits};
  if(job.state==='shadow')return {hits,shadow:job};
  if(!['limited','graduated'].includes(job.state))return {hits};
  const cols=steps(job.code,hits.filter(v=>!v.item.shared).slice(0,12).map(v=>features(v.item)));
  const score=v=>{
    if(v.item.shared)return v.score;
    const row=features(v.item);
    return v.score+(job.step??.025)*(cols?Number(cols.every(i=>row[i]===1)):multiplier(job.code,row));
  };
  return {hits:[...hits].sort((a,b)=>score(b)-score(a)),job};
}
export function used(s,j){if(j){j.uses++;save(s,j)}}
const mean=(a,k)=>a.reduce((n,v)=>n+Number(v[k]),0)/Math.max(1,a.length);
function metrics(rows){
  return {count:rows.length,distinct:distinct(rows).length,success:mean(rows,'success'),feedback:mean(rows,'vote'),accuracy:mean(rows,'hit'),ms:mean(rows,'ms'),tokens:mean(rows,'tokens')};
}
function currentEvidence(s,result){
  const sample=result?.experiment;
  return !!sample&&sample.options.every(id=>{
    const live=s.item(id);
    return live&&live.version===result.shown.find(v=>v.id===id)?.version&&s.current(live)&&!s.disputed(live);
  });
}
function proofCurrent(s,j){
  return j.proof?.every(task=>{
    const event=s.one('SELECT payload FROM events WHERE id=?','send:'+task);
    return event&&currentEvidence(s,JSON.parse(event.payload).result);
  });
}
// 只使用当时已交付的本地选项进行配对，影子结果不发送给模型。
function compare(j,x,label){
  const cols=steps(j.code,x.rows.map(row=>row.slice(1)));
  const score=row=>row[0]+(j.step??.025)*(cols?Number(cols.every(i=>row[i+1]===1)):multiplier(j.code,row.slice(1)));
  const best=x.rows.reduce((a,r,i)=>score(r)>score(x.rows[a])?i:a,0);
  return Number(best===label)-Number(label===0);
}
function observe(s,j,row,x){
  if(!running(s)||!authorized(s,j)||j.until<=now()||x.stage&&x.stage!==j.state&&
    !(x.stage==='limited'&&j.state==='graduated'))return;
  const shadow=j.state==='shadow';
  if(!shadow&&(!row.success||row.vote<0||row.label<0)){
    rollbackSkill(s,j.id,'独立任务失败或收到负反馈');return;
  }
  const ids=identities(row);
  if(row.label<0||ids.some(id=>j.excluded?.includes(id)))return;
  if(shadow){
    if(x.rows.length<2)return;
    const delta=compare(j,x,row.label);
    j.shadow.count++;
    if(delta<0){j.shadow.loss++;return close(s,j,'failed','影子对照中旧版正确项被替换')}
    if(delta>0)j.shadow.gain++;
    j.excluded.push(...ids);
    if(row.sample)j.proof.push(row.task);
    if(j.shadow.count>=5&&j.shadow.gain>0&&room(s)){
      if(!proofCurrent(s,j))return close(s,j,'stopped','试验证据已变化');
      j.state='limited';j.uses=0;j.until=now()+86400;j.reason='影子对照通过，限本空间试用';
      s.log('execute',j.id,{kind:'skill',step:j.step??.025});
    }
    return save(s,j);
  }
  const reports=s.get('reports',[]);
  const fresh=distinct(reports.filter(r=>r.skill===j.id&&r.stage!=='shadow'&&!r.degraded),j.excluded||[...(j.training||[]),...j.tasks]);
  const a=j.actual=metrics(fresh),b=j.control;
  save(s,j);
  // 单次调度抖动不能证明排序变慢。严重超时立即停，普通延迟用与基线相同的均值比较。
  const slow=row.ms>Math.max(1000,b.ms*3)||a.count>=3&&a.ms>Math.max(100,b.ms*1.3);
  if(a.count&&(a.accuracy<b.accuracy||a.success<b.success||a.feedback<b.feedback||
     slow||a.tokens>Math.max(200,b.tokens*1.15)||
     row.label===0&&!row.hit))return rollbackSkill(s,j.id,'准确率、已知正确项或成本退化');
  j.verified=a.distinct>=5&&a.accuracy>b.accuracy&&a.success>=b.success&&a.feedback>=b.feedback;
  // 试用后半段单独验收，只有本地有凭据、两段均有净收益且没有丢失原正确项才可保留。
  if(j.state==='limited'&&j.uses>=20&&j.verified&&j.shadow?.gain&&!j.origin&&j.training&&fresh.length>=10){
    const valid=r=>r.sample&&r.family&&r.target&&r.success&&r.hit&&r.vote===1&&r.rows.length>1;
    const improved=rows=>rows.some(r=>r.label>0);
    if(fresh.every(valid)&&improved(fresh.slice(0,5))&&improved(fresh.slice(5))){
      j.proof.push(...fresh.map(r=>r.task));
      if(!proofCurrent(s,j))return close(s,j,'stopped','转正前证据已变化');
      j.state='graduated';j.until=now()+7*86400;j.reason='独立对照通过，仅在本空间保留七天，退化即停止';
      s.log('graduated',j.id,{version:j.version,count:a.count});
    }
  }
  save(s,j);
}
export function record(s,{task,success,vote,correct}){
  return s.atomic(()=>{
    const delivery=s.one('SELECT seq,payload FROM events WHERE id=?','send:'+task);
    const r=delivery&&JSON.parse(delivery.payload).result;
    const x=r?.experiment;
    requireOk(x&&typeof success==='boolean'&&[1,-1].includes(vote)&&!s.get('rated:'+task)&&
      (correct===''||r.shown.some(o=>o.id===correct)&&x.options.includes(correct)),'需要尚未评价的本库交付凭据');
    const label=x.options.indexOf(correct);
    if(x.sample)requireOk(currentEvidence(s,r),'交付证据已经变化');
    const row={task,seq:delivery.seq,sample:x.sample,stage:x.stage,family:x.family,target:x.sample&&correct?hash(['target',correct]):undefined,success,vote,label,hit:label>=0&&x.options[label]===r.shown[0]?.id,ms:x.ms,tokens:x.tokens,skill:x.skill,rows:x.rows};
    s.set('rated:'+task,true);
    s.log('outcome',task,{success,vote,correct,skill:x.skill,degraded:x.degraded});
    if(x.degraded)return {ok:true,excluded:true};
    const reports=s.get('reports',[]);reports.push(row);s.set('reports',reports.slice(-96));
    if(x.skill&&s.get('live')===x.skill){
      const j=jobAt(s,x.skill);
      requireOk(j.version===x.version,'策略版本不符');
      observe(s,j,row,x);
      settle(s);
    }
    return {ok:true};
  });
}
// 留出题、失效交付、回滚前样本和同题改写都不能给下一次评估凑数。
function learningSet(s){
  const fence=s.get('relearn-after',0),held=s.get('holdouts',[]);
  let invalidated=0;
  const reports=s.get('reports',[]).filter(r=>{
    if(r.degraded||fence&&(r.seq<=fence||identities(r).some(k=>s.get('retired-sample:'+k))))return false;
    if(!r.sample)return true;
    const event=s.one('SELECT payload FROM events WHERE id=?','send:'+r.task);
    if(event&&currentEvidence(s,JSON.parse(event.payload).result))return true;
    invalidated++;return false;
  });
  const base=reports.filter(r=>!r.skill);
  const controls=distinct(base.filter(r=>r.rows.length>1&&r.rows[r.label]),held).slice(-32);
  const independent=controls.length,misranked=controls.filter(r=>r.label>0).length;
  const review={independent,misranked,invalidated,needed:Math.max(0,4-independent),
    missing:distinct(base.filter(r=>r.label<0),held).length};
  return {reports,controls,review};
}
export function progress(s){
  const id=s.get('live');
  const jobs=s.rows("SELECT val FROM state WHERE key LIKE 'skill:%' ORDER BY rowid DESC LIMIT 60").map(v=>JSON.parse(v.val));
  const live=jobs.find(j=>j.id===id);
  if(live){
    const state=status(s,live);
    if(live.state!==state){live.state=state;live.reason=state==='expired'?'观察期已到，停止应用':'授权或试验依据已失效'}
  }
  for(const job of jobs){delete job.excluded;delete job.proof}
  const usage=s.one(`SELECT count(*) calls,coalesce(sum(json_extract(details,'$.tokens')),0) tokens,
    count(*)-count(json_extract(details,'$.tokens')) AS unknown,coalesce(sum(json_extract(details,'$.ms')),0) ms
    FROM audit WHERE op='model-usage' AND at>?`,now()-86400);
  const {review,reports}=learningSet(s);
  return {usage,learning:review,diagnosis:diagnose(reports),problem:s.get('discovery'),config:budget(s),spent:spent(s),jobs,live:live&&running(s)&&['limited','graduated'].includes(live.state)?id:undefined,methods,offers:offers(s),shares:s.get('shares',[]),
    metrics:metrics(s.get('reports',[])),waiting:queue(s).length};
}
function plan(s,{reports,controls,review}){
  const last=reports.at(-1);
  if(s.get('scanned')===last?.task&&s.get('seenIssue',0)===s.one('SELECT max(seq) n FROM events').n)return;
  const issues=s.rows('SELECT seq,payload FROM events WHERE seq>? ORDER BY seq LIMIT 128',s.get('seenIssue',0));
  const holds=s.get('review-holds',{});
  const fresh=key=>!holds[key]||!review.needed&&controls.some(r=>identities(r).every(id=>!holds[key].includes(id)));
  const evidence=issues.map(a=>JSON.parse(a.payload)).find(v=>v.module!=='reflection'&&
    !v.result.skipped&&!v.result.degraded&&!v.result.repeat&&v.result.outcome!=='evidence-only'&&
    (!v.result.origin||v.result.origin==='conversation')&&['miss','wrong','weak','anomaly','stale','conflict'].includes(v.type)&&fresh(v.type));
  s.set('seenIssue',issues.at(-1)?.seq??s.get('seenIssue',0));s.set('scanned',last?.task||null);
  const lastBase=reports.findLast(x=>!x.skill);
  const resume=Object.keys(holds).find(fresh);
  if(!evidence&&!resume&&(!fresh('feedback')||!lastBase||s.get('last-plan-base')===lastBase.task||
     !controls.some(x=>x.vote<0||!x.success||!x.hit)))return;
  if(lastBase)s.set('last-plan-base',lastBase.task);
  if(synthesize(s,reports))return;
  const priority={miss:'source',wrong:'reflect',weak:'verify',anomaly:'task',stale:'skill',conflict:'verify'};
  const problem=evidence?.type||resume||'feedback';
  const order=[priority[problem],...keys];
  const code=order.find(k=>k&&!s.get('blocked:'+k)&&s.get('tested:'+k)!==(last?.task||'empty'));
  if(!code)return;
  const j=enqueue(s,code);
  const goal=diagnose(reports).goals[0];
  if(goal){j.goal=goal.title;j.criteria='同等样本下失败数从 '+goal.count+' 降到 '+goal.target+' 或更低，另以独立任务验证';j.objective=goal}
  if(holds[problem]){delete holds[problem];s.set('review-holds',holds)}
  j.problem=problem;j.evidence=evidence?.id||last?.task;j.review=review;
  save(s,j);
}
async function assess(s,signal,client,{review,controls}){
  const job=jobAt(s,queue(s)[0]);
  if(!client||!job||job.origin||job.assessed||job.state==='testing'||!reserve(s,2000,90))return;
  const schema={type:'object',properties:{method:{type:'string',enum:keys},decision:{type:'string',enum:['proceed','hold']}},required:['method','decision'],additionalProperties:false};
  const sample={metrics:metrics(controls),review,problem:job.problem||'review',method:job.code};
  try{
    const {value}=await client(s,'只根据统计选择已有的低风险排序试验。核实、证据、失败教训、任务、技能、工具分别对应 verify、source、reflect、task、skill、tool。independent 是独立对照数，misranked 是正确依据未排首位的次数，missing 表示候选中缺乏正确项，无法靠调序修复。证据不足选 hold。',sample,schema,signal);
    if(signal?.aborted||!check(s))return;
    s.atomic(()=>{
      const j=jobAt(s,job.id);
      if(j.assessed||j.state==='testing'||queue(s)[0]!==j.id)return;
      if(value?.decision!=='proceed'||!keys.includes(value.method)||s.get('blocked:'+value.method)){
        const why=value?.decision==='hold'?'模型建议保留，暂不试用':value?.decision!=='proceed'?'模型未给出有效决定':
          !keys.includes(value.method)?'方法不在授权范围':'该方法已因退化停用';
        if(j.problem&&value?.decision==='hold'){
          s.set('review-holds',{...s.get('review-holds',{}),[j.problem]:controls.flatMap(identities)});
          j.revisit=true;
        }
        close(s,j,'blocked',why);return;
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
  if(s.growing)return {deferred:true};
  if(s.get('live'))s.atomic(()=>settle(s));
  if(!check(s)||s.get('live'))return {deferred:true};
  s.growing=true;
  try{
    const fence=s.get('relearn-after',0);
    const learning=learningSet(s),{reports}=learning;
    if(fence&&!queue(s).length&&distinct(reports.filter(x=>!x.skill&&x.rows[x.label]&&x.rows.length>1)).length<10)return {deferred:true};
    if(!queue(s).length)s.atomic(()=>plan(s,learning));
    await assess(s,signal,client,learning);
    if(!check(s)||signal?.aborted)return {deferred:true};
    const j=s.atomic(()=>{
      const job=jobAt(s,queue(s)[0]);
      if(!job)return;
      if(!authorized(s,job))return close(s,job,'blocked','授权已失效');
      if(job.state==='testing'&&now()-job.started<15)return;
      const control=distinct(reports.filter(x=>!x.skill&&x.label>=0&&x.rows.length>1&&
        (!job.holdout||job.holdout.includes(sampleId(x)))),job.holdout?[]:s.get('holdouts',[])).slice(-32);
      if(control.length<4){
        if(job.state==='waiting'&&job.available===control.length)return;
        job.state='waiting';job.available=control.length;
        job.reason='独立任务评价 '+control.length+' / 4，需同时有可比候选和已标明的正确项';
        save(s,job);return;
      }
      if(job.state!=='testing'&&!reserve(s,64,5))return;
      job.control=metrics(control);job.tasks=control.map(sampleId);job.started=now();job.state='testing';
      save(s,job);return job;
    });
    if(!j||j.state!=='testing')return {deferred:true};
    const byTask=new Map();
    for(const x of reports)if(!x.skill&&x.label>=0&&x.rows.length>1&&!byTask.has(sampleId(x)))byTask.set(sampleId(x),x);
    const rows=j.tasks.map(key=>{const x=byTask.get(key);return [x.label,x.rows]});
    try{j.test=await simulate(j.code,rows,signal,j.step)}
    catch{j.reason='沙箱已停止，保留检查点'}
    return s.atomic(()=>{
      if(jobAt(s,j.id)?.started!==j.started)return {deferred:true};
      if(!authorized(s,j))return close(s,j,'blocked','授权变化');
      if(signal?.aborted||!check(s)||!j.test){
        j.state='waiting';return save(s,j);
      }
      // 检查等待子进程期间发生的修订、争议和撤回，不把失效标注作为启用依据。
      for(const id of [...(j.training||[]),...j.tasks]){
        const sample=byTask.get(id);
        if(!sample)return close(s,j,'blocked','试验样本已过期');
        if(!sample.sample)continue;
        const event=s.one('SELECT payload FROM events WHERE id=?','send:'+sample.task);
        if(!event||!currentEvidence(s,JSON.parse(event.payload).result))return close(s,j,'blocked','试验证据已变化');
      }
      s.set('tested:'+j.code,reports.at(-1).task);
      const {n,before,after,loss}=j.test;
      if(n!==rows.length||loss||after<=before||j.failure)return close(s,j,'failed','对照无净改善、损失或已知失败，仅作复核');
      if(s.get('auto',{mode:'ordinary'})?.mode!=='ordinary'||s.get('live')||s.get('blocked:'+j.code))return close(s,j,'blocked','未授权自动启用或此前出现退化');
      // 旧反例只用于否决，不计作新策略的得分。撤回后不再使用原特征。
      for(const c of s.get('regression-cases',[])){
        const event=s.one('SELECT payload FROM events WHERE id=?','send:'+c.task);
        const data=event&&JSON.parse(event.payload).result;
        if(data&&currentEvidence(s,data)&&compare(j,data.experiment,c.label)<0)
          return close(s,j,'failed','在此前的退化反例中丢失正确项');
      }
      const base=[...(j.training||[]),...j.tasks].map(id=>byTask.get(id));
      j.excluded=base.flatMap(identities);
      j.proof=base.filter(x=>x.sample).map(x=>x.task);
      j.state='shadow';j.until=now()+86400;j.uses=0;j.reason='仅计算候选排序，不影响本轮交付';
      j.shadow={count:0,gain:0,loss:0};
      s.set('skill-queue',queue(s).filter(id=>id!==j.id));s.set('live',j.id);
      s.log('shadow',j.id,{step:j.step??.025});return save(s,j);
    });
  }finally{s.growing=false}
}

