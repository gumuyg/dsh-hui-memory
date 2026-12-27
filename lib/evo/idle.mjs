import {routeFor} from './models.mjs';
import {advance,budget,reserve,room} from './growth.mjs';
import {resources} from './resources.mjs';
import {performance} from 'node:perf_hooks';
import {now,requireOk,uid} from './db.mjs';
import {autoReflect} from './evolution.mjs';
import {extract} from './extract.mjs';

const delay=300000;
// 空闲状态不从磁盘继承。重启、进入新会话和最后一个并行任务结束，均重新计满五分钟。
export function idleGate(clock=()=>performance.now(),enough=resources()){
  let last=clock(),work,closed=false;
  const running=new Set();
  function touch(id,status){
    last=clock();
    if(id&&status==='running')running.add(id);
    if(id&&status==='idle')running.delete(id);
    work?.abort();
  }
  function ready(){
    return !closed&&!running.size&&clock()-last>=delay&&enough()&&!work?.signal.aborted;
  }
  return {ready,touch,interrupt(){work?.abort()},close(){closed=true;work?.abort()},
    check(){if(work&&!ready())work.abort()},
    async run(fn){
      if(work||!ready())return {deferred:true};
      work=new AbortController();
      try{return await fn(work.signal)}
      finally{work=null}
    }};
}

export function enqueue(s,a){
  const x=s.item(a.id);
  requireOk(x?.kind==='document'&&x.version===a.version&&s.current(x),'资料已变化');
  const host=s.get('host');
  requireOk(host?.model&&host.at>now()-90,'尚无已绑定的 DSH 模型，请先在审核宿主完成对话');
  return s.atomic(()=>{
    const old=s.get('extractJob');
    requireOk(!old||!['waiting','working'].includes(old.state),'另有提炼任务尚未结束');
    const job={key:uid(),id:a.id,version:a.version,state:'waiting',offset:0,accepted:0,byRule:0,discarded:0,
      model:host.model,provider:host.provider,at:now()};
    s.set('extractJob',job);s.log('queue-extract',a.id,{version:a.version});return job;
  });
}
export async function maintain(s){
  if(!s.gate||s.get('paused')||!budget(s).enabled)return {deferred:true};
  return s.gate.run(async signal=>{
    s.library.fleet?.check();
    const trial=await advance(s,signal,routeFor(s,'generate'));
    if(!room(s)||signal.aborted)return {...trial,deferred:true};
    const pending=s.get('extractJob');
    if(!pending||!['working','waiting'].includes(pending.state))return autoReflect(s,signal,routeFor(s,'reflect'));
    const client=routeFor(s,'extract');if(!client)return {deferred:true};
    const job=s.atomic(()=>{
      const j=s.get('extractJob');
      if(j.key!==pending.key||j.state==='working'&&now()-j.started<210)return null;
      if(j.model!==client.model||j.provider!==client.provider){
        j.state='changed';s.set('extractJob',j);return null;
      }
      if(!reserve(s,8000,90))return null;
      j.state='working';j.started=now();s.set('extractJob',j);return j;
    });
    if(!job)return;
    try{
      const result=await extract(s,{...job,limit:1},signal,async(...args)=>{
        const reply=await client(...args);
        requireOk(!s.get('paused')&&budget(s).enabled&&s.gate.ready(),'提炼已暂停');
        return reply;
      });
      const row=result.results[0];
      for(const k of ['accepted','byRule','discarded'])job[k]+=row[k]||0;
      job.offset=result.next??result.total;
      job.state=result.next===null?'done':'waiting';
    }catch(error){
      job.state=signal.aborted||s.get('paused')||!budget(s).enabled?'waiting':'failed';
      if(job.state==='failed')job.failure=error instanceof SyntaxError?'格式无效':error?.name==='TimeoutError'?'生成超时':'模型或材料核验未通过';
    }
    s.atomic(()=>{
      if(s.get('extractJob')?.key===job.key){
        s.set('extractJob',job);
        s.log('extract-'+job.state,job.id,{offset:job.offset,failure:job.failure});
      }
    });
    return job;
  });
}

