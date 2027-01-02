import {statfsSync} from 'node:fs';
import {cpus,freemem,totalmem} from 'node:os';
import {join} from 'node:path';
import {now,uid,requireOk,tx} from './db.mjs';
import {backup} from './migration.mjs';
import {budget,room,reserve} from './growth.mjs';
import {Worker} from 'node:worker_threads';
import {scout,waiting} from './topics.mjs';
import {model,resources} from './resources.mjs';

export const retired=(lib,id)=>lib.setting('retired',[]).includes(id);
export function lifecycle(s,{action,target,name,confirm}){
  const lib=s.library;
  requireOk(typeof target==='string'&&lib.info(target),'请选择本库空间');
  if(action==='rename'){
    requireOk(typeof name==='string'&&name.trim()&&name.length<=100,'请输入新名称');
    lib.db.prepare('UPDATE spaces SET name=? WHERE id=?').run(name.trim(),target);
  }else{
    requireOk(confirm===target&&!['default',lib.entry?.space].includes(target)&&target!==s.id,'不能更改默认、当前或绑定空间');
    const archive=action==='archive';
    requireOk((archive||action==='restore')&&archive!==retired(lib,target),'操作或状态无效');
    const other=lib.space(target);
    requireOk(!other.busy&&!other.growing,'空间正在使用');
    // 先撤销双向所有旧授予，恢复时也不自动续期。
    for(const a of lib.all()){
      const sp=lib.space(a.id);
      sp.atomic(()=>{
        if(sp===other){
          sp.run('UPDATE grants SET revoked=1');sp.set('paused',true);sp.set('independent',false);
          sp.set('epoch',sp.get('epoch',0)+1);
        }else sp.run('UPDATE grants SET revoked=1 WHERE reader=?',target);
      });
    }
    tx(lib.db,()=>lib.save('retired',[...lib.setting('retired',[]).filter(v=>v!==target),...(archive?[target]:[])]));
  }
  s.log('space-'+action,target);return {ok:true};
}
export function saveCopy(s,confirm){
  const lib=s.library;
  requireOk(confirm===lib.key&&!!confirm,'请确认备份的库');
  const key=uid(),dir=join(lib.home,'offline-copies',key);
  const result=backup(lib,dir);s.log('backup',key,{files:Object.keys(result.files).length});
  return {key,at:result.at,count:Object.keys(result.files).length};
}
export async function inventory(s,signal){
  const check=AbortSignal.any([AbortSignal.timeout(2400),...(signal?[signal]:[])]);
  let local=[],resident=[],network;
  const start=performance.now();
  try{
    for(const kind of ['tags','ps']){
      const r=await fetch(model.endpoint+'/api/'+kind,{signal:check,redirect:'error'});
      const rows=(await r.json()).models;
      requireOk(r.ok&&Array.isArray(rows),'模型目录不可用');
      if(kind==='tags')local=rows.slice(0,64).map(x=>x.name);
      else resident=rows.map(x=>({model:x.name,vram:x.size_vram??null}));
    }
    network=Math.round(performance.now()-start);
  }catch{network=null}
  const dsh=s.get('verified');
  return {local,resident,network,dsh:dsh?.model?[{model:dsh.model,provider:dsh.provider}]:[],apis:[...(s.library.approved||[])].map(([id,x])=>({id,models:x.models,roles:x.roles}))};
}
function cpu(){
  let idle=0,total=0;
  for(const c of cpus()){
    idle+=c.times.idle;total+=Object.values(c.times).reduce((a,b)=>a+b,0);
  }
  return {idle,total};
}
export function health(s){
  const stats=statfsSync(s.library.home),disk=Math.floor(stats.bavail*stats.bsize/1048576);
  const sample=cpu(),last=s.lastCPU;s.lastCPU=sample;
  const busy=last&&sample.total>last.total?Math.round(100*(1-(sample.idle-last.idle)/(sample.total-last.total))):null;
  return {disk,free:Math.floor(freemem()/1048576),ram:Math.floor(totalmem()/1048576),busy,
    latency:s.latency??null,queue:s.get('slice'),independent:s.get('independent',false),service:s.get('serviceAt',0),enabled:budget(s).enabled};
}
const enough=resources();
export async function prepareBatch(s,limit){
  const worker=new Worker(new URL('./scout-worker.mjs',import.meta.url),{
    workerData:{id:s.id,file:s.file,limit},resourceLimits:{maxOldGenerationSizeMb:96},execArgv:[]
  });
  const timer=setTimeout(()=>worker.terminate(),15000);
  try{
    return await new Promise((resolve,reject)=>{
      worker.once('message',resolve);worker.once('error',reject);
      worker.once('exit',()=>reject(Error('索引计算中断')));
    });
  }finally{clearTimeout(timer);await worker.terminate()}
}
export async function scheduleSlice(s,{foreground=false,independent=false}={},stop=()=>false){
  const h=health(s),opts={foreground,independent};
  if(!room(s)||retired(s.library,s.id)||independent&&!s.get('independent'))return {state:'off'};
  if(h.queue?.retryAt>now()||h.busy>85||h.disk<512||!enough()||s.latency>2500&&now()-(s.latencyAt||0)<30)
    return slice(s,{...opts,pressure:true},()=>h);
  if(!waiting(s).length)return {state:'done'};
  let batch;
  try{batch=await prepareBatch(s,foreground?1:4)}
  catch{return slice(s,{...opts,pressure:true})}
  if(stop())return {state:'off'};
  return slice(s,{...opts,batch});
}
// 低优先级补索引按一小段提交。租约、计费、扫描标记与检查点同步持久化。
export function slice(s,{batch,foreground=false,independent=false,pressure=false,time=now()}={},measure=health,available=enough){
  if(retired(s.library,s.id)||!room(s)||independent&&!s.get('independent'))return {state:'off'};
  const h=measure(s),prior=h.queue||{completed:0,attempt:0};
  if(prior.retryAt>time)return {...prior,state:'waiting'};
  const cause=pressure||!available()||h.busy>85||h.disk<512||s.latency>2500&&time-(s.latencyAt||0)<30;
  if(cause)return s.set('slice',{...prior,state:'paused',retryAt:time+10});
  try{
    return s.atomic(()=>{
      const current=s.get('slice');
      if(current?.tick===time||current?.retryAt>time)return current;
      if(independent)s.set('serviceAt',time);
      const count=scout(s,foreground?1:4,batch);
      if(count<0)return {state:'stale'};
      if(count)requireOk(reserve(s,0,1),'预算不足');
      const record={tick:time,completed:(current?.completed||0)+count,attempt:0,
        state:count?foreground?'low':'active':'done',retryAt:time+(foreground?30:10)};
      return s.set('slice',record);
    });
  }catch{
    const attempt=Math.min(7,prior.attempt+1);
    return s.set('slice',{...prior,attempt,state:'paused',retryAt:time+2**attempt});
  }
}
export function service(s,enabled){
  requireOk(typeof enabled==='boolean','请显式选择后台状态');
  s.log('independent',s.id,{enabled});return {enabled:s.set('independent',enabled)};
}
