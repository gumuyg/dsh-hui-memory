import {Worker} from 'node:worker_threads';
import {settings} from './options.mjs';
import {requireOk} from './db.mjs';
const pool=new Map();
function stop(s,reason){
  const state=pool.get(s);if(!state)return;
  pool.delete(s);clearTimeout(state.timer);state.worker.terminate();
  for(const job of state.jobs.values())job.reject(reason||new Error('星图已关闭'));
}
function acquire(s){
  const existing=pool.get(s);
  if(existing){clearTimeout(existing.timer);return existing}
  if(pool.size>=2){
    for(const [other,state] of pool)if(!state.jobs.size){stop(other);break}
    requireOk(pool.size<2,'已有两个空间正在查询星图，请稍后重试');
  }
  const worker=new Worker(new URL('./atlas-worker.mjs',import.meta.url),{workerData:{file:s.file,id:s.id},execArgv:[]});
  const state={worker,jobs:new Map(),seq:0};
  pool.set(s,state);s.closeGraph=()=>stop(s);
  worker.on('message',({key,error,view})=>{
    const job=state.jobs.get(key);state.jobs.delete(key);
    if(job)error?job.reject(Error(error)):job.resolve(view);
    if(!state.jobs.size){
      worker.unref();
      state.timer=setTimeout(()=>{if(pool.get(s)===state)stop(s)},60000);
      state.timer.unref();
    }
  });
  worker.on('error',e=>{if(pool.get(s)===state)stop(s,e)});
  worker.on('exit',()=>{if(pool.get(s)===state)stop(s)});
  return state;
}
export async function queryGraph(s,args,embedded,signal){
  const limits=settings(s).atlas;
  const request={...args,limit:args.limit??(embedded?limits.embedded:limits.full)};
  for(let attempt=0;attempt<2;attempt++){
    signal?.throwIfAborted();
    const state=acquire(s),key=++state.seq;
    requireOk(state.jobs.size<6,'星图查询排队已满');
    const result=await new Promise((resolve,reject)=>{
      function cancel(){
        state.jobs.delete(key);reject(signal.reason);
        if(!state.jobs.size)stop(s);
      }
      const finish=f=>value=>{signal?.removeEventListener('abort',cancel);f(value)};
      signal?.addEventListener('abort',cancel,{once:true});
      state.jobs.set(key,{resolve:finish(resolve),reject:finish(reject)});
      state.worker.ref();state.worker.postMessage({key,args:request,embedded});
    });
    signal?.throwIfAborted();
    if(s.one('SELECT n FROM graph_revision').n!==result.rev)continue;
    if(result.invalid)s.event('atlas','anomaly',null,{invalid:result.invalid},'','graph:'+result.rev);
    return {...result,background:true};
  }
  throw Error('图谱正在变化，请重新查询');
}
