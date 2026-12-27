// 固定输入测量批量、同时请求数、冷启动延迟与精确排序的规模成本。
import {Library,requireOk,hash} from '../../lib/evo/db.mjs';
import {model,embed,profile,vectorRank} from '../../lib/evo/vectors.mjs';
import {defaults} from '../../lib/evo/options.mjs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {mkdtempSync,rmSync} from 'node:fs';
const log=x=>console.log(JSON.stringify(x));
const pct=(a,p)=>a.toSorted((a,b)=>a-b)[Math.ceil(p*a.length)-1];
const clock=()=>performance.now();
const metrics=()=>({rss:Math.round(process.memoryUsage().rss/1048576),peak:Math.round(process.resourceUsage().maxRSS/1024)});
const pool=[];
const text=i=>'工作区 '+i+' 的定期备份保存在第 '+i%17+' 类档案。模型检索校验样本，日期为七月。';
if(!process.argv.includes('--synthetic')){
  let start=clock();
  const a=await embed(['向量测试'],{...defaults.resources,timeout:180000});
  const ps=(await (await fetch(model.endpoint+'/api/ps')).json()).models.find(m=>m.name===model.model);
  log({warmup:clock()-start,digest:ps?.digest,bytes:ps?.size,vram:ps?.size_vram,dim:a.vectors[0].length});
  for(const [batch,concurrency] of [[1,1],[4,1],[8,1],[4,2],[8,2]]){
    const times=[],begin=clock();let n=0,tokens=0;
    const worker=async()=>{
      for(let j=0;j<Math.max(4,Math.ceil(32/batch/concurrency));j++){
        const input=Array.from({length:batch},()=>text(batch*10000+concurrency*1000+(++n)));
        const at=clock();
        const res=await fetch(model.endpoint+'/api/embed',{method:'POST',headers:{'Content-Type':'application/json'},redirect:'error',
          body:JSON.stringify({model:model.model,input,keep_alive:'45s',truncate:false,options:{num_ctx:2048}}),signal:AbortSignal.timeout(120000)});
        requireOk(res.ok,'模型服务错误 '+res.status);
        const out=await res.json();
        requireOk(out.embeddings?.length===batch&&out.embeddings.every(v=>v.length===1024&&v.every(Number.isFinite)),'维度错误');
        tokens+=out.prompt_eval_count||0;
        times.push(clock()-at);pool.push(...out.embeddings.map(v=>Float32Array.from(v)));
      }
    };
    await Promise.all(Array.from({length:concurrency},worker));
    log({batch,concurrency,n,tokens,p50:pct(times,.5),p95:pct(times,.95),perSecond:n*1000/(clock()-begin),...metrics()});
  }
}else{
  for(let k=0;k<100;k++)pool.push(Float32Array.from({length:1024},(_,i)=>Math.sin((i+1)*(k+1))/Math.sqrt(512)));
}
const home=mkdtempSync(join(tmpdir(),'hui-scale-')),lib=new Library(home),s=lib.space();
try{
  s.set('generation',{id:'test',profile});let n=0;
  for(const size of [1000,3000,5000,10000]){
    while(n<size)s.atomic(()=>{
      for(let i=0;i<200;i++){
        const id='case'+(++n),body=text(n);
        s.add({id,claim:body,body});
        s.run('INSERT INTO vectors VALUES(?,?,?,?)','test',id,hash(body)+':'+body,pool[(n-1)%pool.length]);
      }
    });
    const times=[];
    for(let i=0;i<21;i++){
      const t=clock(),hits=vectorRank(s,pool[i],.56,8);
      times.push(clock()-t);
      // 重复填充同一批向量产生并列分，逐位对照精确点积而不假定唯一 ID。
      const expected=pool.map(v=>v.reduce((n,d,j)=>n+d*pool[i][j],0));
      const brute=Array.from({length:size},(_,k)=>expected[k%pool.length]).filter(c=>c>=.56).sort((a,b)=>b-a).slice(0,8);
      requireOk(hits.length>0&&hits.length===brute.length&&hits.every((r,j)=>Math.abs(r.cos-brute[j])<1e-8&&Math.abs(r.cos-expected[(Number(r.id.slice(4))-1)%pool.length])<1e-8),'排序核验失败');
    }
    const cold=times.shift();
    log({size,cold,p50:pct(times,.5),p95:pct(times,.95),uniqueVectors:pool.length,...metrics()});
  }
}finally{lib.close();rmSync(home,{recursive:true,force:true})}

