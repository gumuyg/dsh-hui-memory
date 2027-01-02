import {hash,now,uid,requireOk} from './db.mjs';
import {createHash} from 'node:crypto';
import {resources,embeddingReady,model,loaded} from './resources.mjs';
export {model};
import {setTimeout as wait} from 'node:timers/promises';
import {settings} from './options.mjs';
export const profile=hash(model);
const input=x=>[x.claim,x.body].join('\n').slice(0,model.chars);
const eligible="status IN ('active','deep','fixed') AND kind NOT IN ('document','core','policy','entity','issue') AND coalesce(json_extract(data,'$.extra.reasoning'),0)=0";
let queue=Promise.resolve(),waiting=0;
export async function embed(texts,cfg,signal){
  requireOk(texts.length>0&&texts.length<=cfg.batch&&waiting<8,'嵌入队列已满');
  const started=performance.now();
  signal?.throwIfAborted();
  const clock=new AbortController();
  const cancel=signal?AbortSignal.any([clock.signal,signal]):clock.signal;
  let timer;
  function arm(ms){
    clearTimeout(timer);
    if(cfg.timing)cfg.timing.deadlineMs=ms;
    timer=setTimeout(()=>clock.abort(new DOMException('语义查询超时','TimeoutError')),Math.max(0,ms-(performance.now()-started)));
    timer.unref();
  }
  arm(cfg.timeout);
  waiting++;
  const task=queue.then(async()=>{
    cancel.throwIfAborted();
    if(cfg.timing)cfg.timing.queueMs=performance.now()-started;
    // 语义查询到期降级时，允许冷加载连接在 loadTimeout 内完成装载，避免触发 Ollama 499 反复中止。
    const net=cfg.loadTimeout>cfg.timeout
      ?(signal?AbortSignal.any([AbortSignal.timeout(cfg.loadTimeout),signal]):AbortSignal.timeout(cfg.loadTimeout)):cancel;
    const get=async(path,opts={})=>{
      const res=await fetch(model.endpoint+path,{...opts,signal:net,redirect:'error'});
      requireOk(res.ok,'Ollama '+res.status);return res.json();
    };
    // 与版本检查并行。仅明确未驻留时延长本次等待，排队时间仍计入总额。
    if(cfg.timing&&cfg.coldTimeout>cfg.timeout){
      const probe=AbortSignal.any([cancel,AbortSignal.timeout(800)]);
      cfg.timing.residency='unknown';
      loaded(probe).then(models=>{
        if(!timer||probe.aborted||!Array.isArray(models)||!models.every(x=>typeof x?.digest==='string'&&x.digest))return;
        const warm=models.some(x=>x.digest===model.digest);
        cfg.timing.residency=warm?'warm':'cold';
        cfg.timing.probeMs=performance.now()-started-cfg.timing.queueMs;
        if(!warm)arm(cfg.coldTimeout);
      }).catch(()=>{});
    }
    const tags=await get('/api/tags');
    requireOk(tags.models.some(x=>x.name===model.model&&x.digest===model.digest),'BGE-M3 版本不符');
    const sent=performance.now();
    if(cfg.timing)cfg.timing.tagsMs=sent-started-cfg.timing.queueMs;
    const out=await get('/api/embed',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({
      model:model.model,input:texts.map(t=>t.slice(0,model.chars)),truncate:false,keep_alive:cfg.keep+'s',options:{num_ctx:2048}
    })});
    if(cfg.timing)Object.assign(cfg.timing,{httpMs:performance.now()-sent,
      loadMs:out.load_duration==null?null:out.load_duration/1e6,computeMs:out.prompt_eval_duration==null?null:out.prompt_eval_duration/1e6});
    requireOk(out.embeddings?.length===texts.length&&out.embeddings.every(v=>v.length===1024&&v.every(Number.isFinite)),'响应维度、数量或数值异常');
    return {vectors:out.embeddings.map(v=>Float32Array.from(v)),tokens:out.prompt_eval_count||0,ms:(out.total_duration||0)/1e6};
  });
  queue=task.catch(()=>{}).finally(()=>{waiting--});
  // 队列自行串行收尾，调用方在自身截止时间立即降级，不必等候正在运行的批次。
  const deadline=Promise.withResolvers();
  const stop=()=>deadline.reject(cancel.reason);
  cancel.addEventListener('abort',stop,{once:true});
  try{return await Promise.race([task,deadline.promise])}
  finally{clearTimeout(timer);timer=null;cancel.removeEventListener('abort',stop)}
}
export async function warmup(s,signal){
  const cfg=settings(s).resources;
  if(!cfg.online||!s.get('generation')||waiting>0||signal?.aborted)return {skipped:true};
  if(!await embeddingReady(resources()))return {skipped:true,reason:'resources'};
  const res=await embed(['预热'],{...cfg,timeout:Math.min(cfg.timeout,30000)},signal);
  return {warmed:true,ms:res.ms};
}
export function coverage(s){
  const a=s.get('generation');
  const total=s.one('SELECT count(*) n FROM items WHERE '+eligible).n;
  const count=a?.profile===profile?s.one(`SELECT count(*) n FROM vectors v JOIN items i ON v.id=i.id
    WHERE v.generation=? AND v.stamp=i.digest||':'||json_extract(data,'$.claim') AND `+eligible,a.id).n:0;
  return {total,count,missing:total-count,untrusted:s.one("SELECT count(*) n FROM legacy WHERE tbl IN ('embedding_vectors','doc_vectors')").n,
    profile,model,completed:s.get('stagedVectors')?.done??count,build:s.one('SELECT * FROM builds ORDER BY rowid DESC LIMIT 1')||null};
}
export async function rebuild(s,options={}){
  requireOk(!s.building,'本空间已有重建任务');
  s.building=true;
  try{return await build(s,options)}finally{s.building=false}
}
// 仅复用当前空间、当前模型和相同输入。补算完成前不会改变活动代次。
export async function refresh(s,{client=embed,...options}={}){
  const gen=s.get('generation');
  const valid=gen?.profile===profile&&s.one("SELECT 1 FROM builds WHERE id=? AND profile=? AND phase='ready'",gen.id,profile);
  let reused=0,generated=0;
  const enough=resources();
  const result=await rebuild(s,{...options,client:async(texts,cfg,signal,batch)=>{
    const vectors=[],todo=[];
    for(const [i,x] of batch.entries()){
      const row=valid&&s.one('SELECT vec FROM vectors WHERE generation=? AND id=? AND stamp=?',gen.id,x.id,hash(x.body)+':'+x.claim);
      const v=row?.vec?.byteLength===4096?new Float32Array(row.vec.buffer,row.vec.byteOffset,1024):null;
      if(v&&v.every(Number.isFinite)&&v.some(n=>n!==0)){vectors[i]=v;reused++}
      else todo.push(i);
    }
    if(!todo.length)return {vectors};
    if(client===embed)requireOk(await embeddingReady(enough),'资源紧张，保留旧代次');
    const out=await client(todo.map(i=>texts[i]),cfg,signal);
    requireOk(out.vectors.length===todo.length,'模型返回不完整');
    todo.forEach((i,k)=>vectors[i]=out.vectors[k]);generated+=todo.length;
    return {vectors,tokens:out.tokens};
  }});
  return {...result,reused,generated};
}
function checksum(previous,bytes){
  return createHash('sha256').update(previous).update(bytes).digest('hex');
}
// 只复用当前空间连续、逐行校验通过的未激活代次，不从活动索引中猜测进度。
function resumable(s,part,todo,key){
  if(!part||!part.done||part.key!==key||part.done>todo.length)return false;
  let n=0,chain='';
  for(const row of s.stmt('SELECT id,stamp,vec FROM vectors WHERE generation=? ORDER BY id').iterate(part.id)){
    const x=todo[n++];
    if(!x||row.id!==x.id||row.stamp!==x.stamp||row.vec.byteLength!==4096)return false;
    chain=checksum(chain,row.vec);
  }
  return n===part.done&&chain===part.chain;
}
async function build(s,{signal,client=embed,progress=()=>{},available}){
  const cfg=settings(s).resources,enough=resources();
  if(!available&&client===embed)available=()=>embeddingReady(enough);
  const query="SELECT id,version,digest||':'||json_extract(data,'$.claim') AS stamp FROM items WHERE "+eligible+" ORDER BY id";
  const todo=s.rows(query),original=s.get('generation'),key=hash([profile,original,todo]);
  const part=s.atomic(()=>{
    const prior=s.get('stagedVectors');
    let next;
    if(resumable(s,prior,todo,key))next=prior;
    else{
      if(prior?.id&&prior.id!==original?.id&&prior.id!==s.get('previousGeneration')?.id){
        s.run("DELETE FROM vectors WHERE generation=? AND generation IN (SELECT id FROM builds WHERE phase<>'ready')",prior.id);
        s.run("UPDATE builds SET phase='obsolete' WHERE id=? AND phase<>'ready'",prior.id);
      }
      next={id:uid(),key,done:0,tokens:0,chain:''};
      s.run('INSERT INTO builds VALUES(?,?,?,?,?,?)',next.id,profile,todo.length,0,'building',now());
    }
    next.owner=uid();s.set('stagedVectors',next);
    s.run("UPDATE builds SET phase='building',failed=0 WHERE id=?",next.id);
    return next;
  });
  const {id,done:resumed}=part;
  const owns=()=>s.get('stagedVectors')?.owner===part.owner;
  const guard=()=>requireOk(owns(),'重建任务已被其他进程接管');
  try{
    for(let i=resumed;i<todo.length;i+=cfg.batch){
      signal?.throwIfAborted();
      if(available&&!await available()){
        guard();
        s.run("UPDATE builds SET phase='paused' WHERE id=?",id);
        progress({done:part.done,total:todo.length,paused:true});
        do{await wait(2000,null,{signal})}while(!await available());
        guard();
        s.run("UPDATE builds SET phase='building' WHERE id=?",id);
      }
      guard();signal?.throwIfAborted();
      const batch=todo.slice(i,i+cfg.batch).map(r=>s.item(r.id));
      const answer=await client(batch.map(input),cfg,signal,batch);
      signal?.throwIfAborted();
      requireOk(answer.vectors.length===batch.length,'批量返回不完整');
      s.atomic(()=>{
        guard();
        for(const [j,x] of batch.entries()){
          const v=answer.vectors[j];
          requireOk(v instanceof Float32Array&&v.length===1024&&v.every(Number.isFinite)&&v.some(n=>n!==0),'向量无效');
          requireOk(x.version===todo[i+j].version,'重建期间源版本已变化');
          s.run('INSERT INTO vectors VALUES(?,?,?,?)',id,x.id,todo[i+j].stamp,v);
          part.chain=checksum(part.chain,v);
        }
        part.done+=batch.length;part.tokens+=answer.tokens||0;s.set('stagedVectors',part);
      });
      progress({done:part.done,total:todo.length,tokens:part.tokens});
    }
    signal?.throwIfAborted();
    const {done,tokens}=part;
    s.atomic(()=>{
      guard();
      requireOk(hash([profile,original,s.rows(query)])===key,'重建期间源内容已变化');
      requireOk(done===todo.length&&(!done||resumable(s,part,todo,key)),'新索引完整性核验失败');
      s.set('stagedVectors',null);
      const previous=s.get('generation');
      requireOk(hash(previous)===hash(original),'活动代次已切换');
      s.set('previousGeneration',previous);s.set('generation',{profile,id});
      s.run("UPDATE builds SET phase='ready' WHERE id=?",id);
      s.run("DELETE FROM vectors WHERE generation NOT IN (?,?) AND generation IN (SELECT id FROM builds WHERE phase='ready')",id,previous?.id||'');
      s.event('vector','activate',null,{count:done,tokens,profile});
    });
    return {ok:true,id,done,tokens,resumed};
  }catch(e){
    s.atomic(()=>{
      if(owns())s.run('UPDATE builds SET phase=?,failed=? WHERE id=?',signal?.aborted?'paused':'failed',Math.max(0,todo.length-s.get('stagedVectors').done),id);
    });
    throw e;
  }
}

// 最近访问空间共享 48 MiB 上限。只缓存本库的有效代次，从不包含授权投影。
const capacity=12288,hot=new Map();
export function releaseVectors(s){hot.delete(s)}
function matrix(s,gen){
  const rev=s.one('SELECT n FROM graph_revision').n;
  const cache=hot.get(s);
  hot.delete(s);
  if(!s.db.isTransaction&&cache?.rev===rev&&cache.gen===gen){hot.set(s,cache);return cache}
  const total=s.one('SELECT count(*) n FROM vectors WHERE generation=?',gen).n;
  const sql=`SELECT v.id,v.vec,json_extract(data,'$.zone') zone FROM vectors v JOIN items i ON i.id=v.id
    WHERE v.generation=? AND v.stamp=i.digest||':'||json_extract(data,'$.claim') AND `+eligible;
  const rows=s.stmt(sql).iterate(gen);
  if(total>capacity||s.db.isTransaction)return {rows};
  let used=total;
  for(const x of hot.values())used+=x.values.length/1024;
  while(used>capacity){
    const [key,entry]=hot.entries().next().value;hot.delete(key);
    used-=entry.values.length/1024;
  }
  const ids=[],zones=[],values=new Float32Array(total*1024);
  for(const {id,vec,zone} of rows){
    if(vec.byteLength!==4096)continue;
    values.set(new Float32Array(vec.buffer,vec.byteOffset,1024),ids.length*1024);
    ids.push(id);zones.push(zone);
  }
  const entry={ids,zones,values,rev,gen};s.onClose=()=>releaseVectors(s);
  hot.set(s,entry);return entry;
}
export function vectorRank(s,q,threshold,k,channel){
  const gen=s.get('generation');
  if(!q||q.length!==1024||gen?.profile!==profile)return [];
  const best=[];
  function score(id,v,offset,zone){
    if(channel&&(channel==='answers')!==(zone==='memory'))return;
    let sum=0;
    for(let j=0;j<1024;j++)sum+=v[offset+j]*q[j];
    if(sum<threshold||!Number.isFinite(sum))return;
    if(best.length<k||sum>best.at(-1).cos){
      best.push({id,cos:sum});best.sort((a,b)=>b.cos-a.cos);best.length=Math.min(k,best.length);
    }
  }
  const {rows,values,ids,zones}=matrix(s,gen.id);
  if(rows){
    for(const {id,vec,zone} of rows)if(vec.byteLength===4096)score(id,new Float32Array(vec.buffer,vec.byteOffset,1024),0,zone);
  }else for(let i=0;i<ids.length;i++)score(ids[i],values,i*1024,zones[i]);
  return best;
}
