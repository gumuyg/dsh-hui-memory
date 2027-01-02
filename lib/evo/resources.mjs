import {cpus,freemem,totalmem} from 'node:os';
import {performance} from 'node:perf_hooks';
function cpu(){
  let idle=0,total=0;
  for(const {times} of cpus()){
    idle+=times.idle;
    for(const n of Object.values(times))total+=n;
  }
  return {idle,total};
}
export function resources(){
  let prior=cpu(),last=performance.now(),busy=false;
  return (extraMiB=0)=>{
    const t=performance.now();
    if(t-last>=1000){
      const next=cpu();
      busy=next.total>prior.total&&(next.idle-prior.idle)/(next.total-prior.total)<.15;
      prior=next;last=t;
    }
    return !busy&&freemem()>=Math.max(1536*1024**2,totalmem()*.1)+extraMiB*1024**2;
  };
}

export const model={model:'bge-m3:latest',digest:'7907646426070047a77226ac3e684fbbe8410524f7b4a74d02837e43f2146bab',
  endpoint:'http://127.0.0.1:11434',dim:1024,queryPrefix:'',documentPrefix:'',chars:1600,normalize:'ollama-l2',truncate:false};

// 余量在常驻线与冷启动线之间时，只有同版本模型仍驻留才可以继续。
export const coldMiB=1240;
export async function loaded(signal=AbortSignal.timeout(4500)){
  const res=await fetch(model.endpoint+'/api/ps',{redirect:'error',signal});
  if(!res.ok)throw Error('无法检查本机模型驻留状态');
  return (await res.json()).models;
}
export async function embeddingReady(enough,list=loaded){
  if(!enough())return false;
  if(enough(coldMiB))return true;
  return (await list()).some(x=>x.digest===model.digest)&&enough();
}
