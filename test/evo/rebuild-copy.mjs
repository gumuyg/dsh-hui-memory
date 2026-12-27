// 只允许对独立演练的备份恢复到新目录。记录计数与时延，禁止输出正文、来源、原空间名。
import {restore} from '../../lib/evo/migration.mjs';
import {Library,requireOk,hash} from '../../lib/evo/db.mjs';
import {rebuild,coverage,vectorRank,profile,model} from '../../lib/evo/vectors.mjs';
import {coldMiB} from '../../lib/evo/resources.mjs';
import {freemem,totalmem} from 'node:os';
import {join} from 'node:path';
import {existsSync} from 'node:fs';
const [from,to]=process.argv.slice(2);
requireOk(from&&to&&!existsSync(to)&&existsSync(join(from,'backup.json')),'请传入离线备份和新目标目录');
restore(from,to);
const lib=new Library(to);
const log=o=>console.log(JSON.stringify(o));
let rebuilt=0,checked=0,failed=0,paused=0;
try{
  const jobs=lib.all().map(({id})=>({id,size:coverage(lib.space(id)).total})).sort((a,b)=>a.size-b.size);
  for(const [index,job] of jobs.entries()){
    const s=lib.space(job.id),prior=coverage(s);
    requireOk(s.get('paused')&&!s.get('auto')&&!s.one('SELECT 1 FROM grants WHERE revoked=0'),'仅限已隔离的恢复副本');
    const start=performance.now();
    const sql="SELECT length(json_extract(data,'$.body')) n FROM items WHERE status IN ('active','fixed','deep') AND kind NOT IN ('document','core','policy','entity','issue')";
    const lengths=s.rows(sql).map(x=>x.n);
    log({index,n:prior.total,chars:lengths.reduce((a,n)=>a+n,0),max:Math.max(0,...lengths),legacy:prior.untrusted});
    if(!prior.total)continue;
    // 本机实测CPU加载约占 1240 MiB，保留系统下限，避免在冷载入后反复停启。
    const running=await (await fetch(model.endpoint+'/api/ps',{signal:AbortSignal.timeout(4500),redirect:'error'})).json();
    const reserve=Math.max(1536,Math.ceil(totalmem()/10485760));
    const cold=running.models.some(m=>m.digest===model.digest)?0:coldMiB;
    const free=Math.floor(freemem()/1048576);
    if(free<reserve+cold){
      log({index,paused:true,freeMiB:free,reserveMiB:reserve,coldMiB:cold,remaining:prior.total});
      paused++;process.exitCode=2;continue;
    }
    const fingerprint=()=>hash([s.rows('SELECT id,digest,version FROM items ORDER BY id'),s.rows('SELECT * FROM edges ORDER BY src,dst,kind')]);
    const before=fingerprint();
    try{
      const result=await rebuild(s,{progress:p=>{if(p.paused||p.done%64===0)log({index,...p,seconds:Math.round((performance.now()-start)/1000)})}});
      const after=coverage(s);
      requireOk(after.count===prior.total&&after.missing===0&&after.untrusted===prior.untrusted&&before===fingerprint(),'覆盖率或原数据核验失败');
      let samples=0;
      for(const r of s.rows('SELECT vec FROM vectors WHERE generation=? ORDER BY id LIMIT 5',result.id)){
        const best=vectorRank(s,new Float32Array(r.vec.buffer,r.vec.byteOffset,1024),.98,1);
        requireOk(best.length===1&&best[0].cos>.99,'自检索失败');samples++;
      }
      rebuilt+=after.count;checked+=samples;log({index,count:after.count,samples,tokens:result.tokens,elapsed:performance.now()-start});
    }catch(e){failed++;log({index,failed:true,reason:String(e.message).slice(0,90)});process.exitCode=1}
  }
  log({spaces:jobs.length,profile,rebuilt,checked,failed,paused});
}finally{lib.close()}

