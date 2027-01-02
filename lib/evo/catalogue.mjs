import {verify,createHash,createPublicKey} from 'node:crypto';
import {execFile} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {room,reserve} from './growth.mjs';
export {staticCheck} from './package-scan.mjs';
import {requireOk,now} from './db.mjs';

// 只允许固定公共标识。请求不能携带搜索正文、任何本地标识、会话或可变地址。
const directory={
  schema:{name:'ajv',purpose:'结构化验证',existing:'现有校验器可复用'},
  markdown:{name:'marked',purpose:'资料段落与标题',existing:'先比较内置切分器'},
  headings:{name:'markdown-it',purpose:'结构化标题',existing:'本地按原文行号分段'},
  dates:{name:'dayjs',purpose:'日记日期分区',existing:'本机日期和系统时区'},
  time:{name:'date-fns',purpose:'时态信息',existing:'时间范围已有基础解析'}
};
const root='https://registry.npmjs.org/';
const digest=(alg,b,encoding)=>createHash(alg).update(b).digest(encoding);
const pinned='SHA256:DhQ8wR5APBvFHLF/+Tc+AYvPOdTpcIDqOhxsBHRwC7U';
async function get(url,signal,limit){
  const res=await fetch(url,{signal,redirect:'error',credentials:'omit',referrerPolicy:'no-referrer'});
  requireOk(res.ok&&Number(res.headers.get('content-length'))<=limit,'来源离线或超出体积限制');
  const data=[];let n=0;
  for await(const b of res.body){
    n+=b.length;requireOk(n<=limit,'下载超出限额');data.push(b);
  }
  return Buffer.concat(data);
}
// 查询固定公开版本的直接公告。不能把零命中解释为全部传递依赖安全。
export async function advisories(name,version,signal,request=fetch){
  requireOk(Object.values(directory).some(v=>v.name===name)&&/^\d+\.\d+\.\d+$/.test(version),'超出公开目录');
  try{
    const result=await request(root+'-/npm/v1/security/advisories/bulk',{method:'POST',credentials:'omit',redirect:'error',
      signal,headers:{'Content-Type':'application/json'},body:JSON.stringify({[name]:[version]})});
    requireOk(result.ok&&Number(result.headers.get('content-length'))<=262144,'公告不可用');
    let size=0;const chunks=[];
    for await(const chunk of result.body){size+=chunk.length;requireOk(size<=262144,'公告超限');chunks.push(chunk)}
    const response=JSON.parse(Buffer.concat(chunks));
    requireOk(response&&!Array.isArray(response)&&typeof response==='object'&&Object.keys(response).every(k=>k===name),'公告格式无效');
    const list=response[name]??[];
    requireOk(Array.isArray(list),'公告格式无效');
    return {state:list.length?'存在公告':'直接版本未命中',count:list.length,transitive:'未核验'};
  }catch{return {state:'待核',transitive:'未核验'}}
}
export async function investigate(s,topic,signal){
  requireOk(typeof topic==='string'&&Object.hasOwn(directory,topic),'只允许固定的可信公开目录');
  const {name,purpose,existing}=directory[topic];
  const stop=AbortSignal.any([AbortSignal.timeout(18000),...(signal?[signal]:[])]);
  try{
    const {version,dist,deprecated}=JSON.parse(await get(root+name+'/latest',stop,524288));
    requireOk(!deprecated&&/^\d+\.\d+\.\d+$/.test(version)&&dist.tarball===root+name+'/-/'+name+'-'+version+'.tgz','发布来源未核实');
    const {keys}=JSON.parse(await get(root+'-/npm/v1/keys',stop,65536));
    const key=keys.find(k=>k.keyid===pinned),signature=dist.signatures?.find(k=>k.keyid===pinned);
    requireOk(signature&&key&&(!key.expires||Date.parse(key.expires)>Date.now()),'来源密钥不符合固定信任范围');
    const der=Buffer.from(key.key,'base64');
    requireOk(key.key==='MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEY6Ya7W++7aUPzvMTrezH6Ycx3c+HOKYCcNGybJZSCJq/fd7Qa8uuAKtdIkUQtQiEKERhAmE5lMMJhP8OkDOa2g=='&&verify('sha256',
      Buffer.from(name+'@'+version+':'+dist.integrity),createPublicKey({key:der,format:'der',type:'spki'}),Buffer.from(signature.sig,'base64')),'签名不符');
    const bytes=await get(dist.tarball,stop,3*1024*1024);
    requireOk('sha512-'+digest('sha512',bytes,'base64')===dist.integrity,'包摘要不符');
    const provenance=!!dist.attestations?.url&&String(dist.attestations.url).startsWith(root+'-/npm/v1/attestations/')?'发布方提供声明，未独立核实':'无可核声明';
    const report={name,version,provenance,purpose,existing,at:now(),registry:root,integrity:dist.integrity,signature:true,...await isolatedCheck(bytes,name,version,stop)};
    report.advisories=await advisories(name,version,stop);
    report.fallback={goal:purpose,steps:[existing,'在副本核验原句','提交操作建议'],installed:false};
    if(report.advisories.count||report.advisories.state==='待核')report.decision='拒绝执行';
    stop.throwIfAborted();s.log('public-review',topic,report);return s.set('catalog:'+topic,report);
  }catch(error){s.log('catalog-denied',topic);throw error}
}

export function isolatedCheck(bytes,name,version,signal){
  return new Promise((resolve,reject)=>{
    requireOk(Buffer.isBuffer(bytes)&&bytes.length<=3145728&&Object.values(directory).some(x=>x.name===name)&&/^\d+\.\d+\.\d+$/.test(version),'非法候选');
    const file=fileURLToPath(new URL('./package-scan.mjs',import.meta.url));
    const env={ELECTRON_RUN_AS_NODE:'1',SystemRoot:process.env.SystemRoot||''};
    const child=execFile(process.execPath,['--permission','--allow-fs-read='+file,'--max-old-space-size=80',file,name,version],
      {env,windowsHide:true,timeout:6500,maxBuffer:8192,signal},(err,out)=>{
        if(err)return reject(Error('候选静态检查未通过或超时'));
        try{const data=JSON.parse(out);requireOk(data.executed===false,'结果异常');resolve(data)}catch(e){reject(e)}
      });
    child.stdin.on('error',()=>{});child.stdin.end(bytes);
  });
}
export function discovery(s){
  return {enabled:s.get('explore',true),reports:Object.entries(directory).map(([topic,x])=>({
    topic,purpose:x.purpose,existing:x.existing,name:x.name,review:s.get('catalog:'+topic)
  }))};
}
// 自动查询只由仍有效的资料缺口触发。只发送固定包名，原文和检索词均留在本机。
export async function explore(s,signal,ask=investigate){
  if(!s.gate?.ready()||!s.get('explore',true)||!room(s)||signal?.aborted||s.get('exploreAfter',0)>now())return;
  const job=s.atomic(()=>{
    const events=s.rows("SELECT seq,payload FROM events WHERE seq>? AND json_extract(payload,'$.module')='docs' AND json_extract(payload,'$.type')='weak' ORDER BY seq LIMIT 30",s.get('exploreCursor',0));
    for(const e of events){
      const gap=JSON.parse(e.payload),x=s.item(gap.object);
      if(!x||x.version!==gap.version||!s.current(x)||x.kind!=='document'||x.zone!=='external'){s.set('exploreCursor',e.seq);continue}
      const topic=/^\s*[\[{]/u.test(x.body)?'schema':/^#{1,6}\s/mu.test(x.body)?'headings':
        /\d{4}-\d\d-\d\d/u.test(x.body)?'dates':'markdown';
      if((s.get('catalog:'+topic)?.at||0)>now()-604800){s.set('exploreCursor',e.seq);continue}
      if(!reserve(s,0,25))return;
      s.set('exploreAfter',now()+3600);
      s.log('ability-gap',topic,{seq:e.seq,version:x.version,why:'外部文档缺乏可定位事实，先核验已有分段工具'});
      return {seq:e.seq,topic};
    }
  });
  if(!job)return;
  try{
    const r=await ask(s,job.topic,signal);
    if(!signal?.aborted&&s.get('explore',true)){
      s.set('exploreCursor',job.seq);s.log('ability-check',job.topic,{decision:r.decision});
    }
  }catch{s.log('ability-wait',job.topic,{seq:job.seq})}
}
