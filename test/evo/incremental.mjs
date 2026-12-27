// 仅在离线副本上运行。缓存必须来源于同一工作区上一轮有完整清单的备份。
import {Space,Library,hash,requireOk} from '../../lib/evo/db.mjs';
import {restore,backup} from '../../lib/evo/migration.mjs';
import {model,coverage,profile,rebuild,embed} from '../../lib/evo/vectors.mjs';
import {resources,embeddingReady} from '../../lib/evo/resources.mjs';
import {configure,settings} from '../../lib/evo/options.mjs';
import {join} from 'node:path';
import {existsSync,readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
const [from,cache,to,previous]=process.argv.slice(2);
const read=p=>JSON.parse(readFileSync(p));
const files=read(join(cache,'backup.json')).files,prior=read(join(previous,'migration.json'));
function verified(name){
  const f=join(cache,name);
  requireOk(files[name]&&createHash('sha256').update(readFileSync(f)).digest('hex')===files[name],'历史备份校验失败');
  return f;
}
const registry=new DatabaseSync(verified('registry.db'),{readOnly:true});
const priorId=JSON.parse(registry.prepare("SELECT data FROM settings WHERE key='migrationId'").get().data);
registry.close();
requireOk(priorId===prior.migrationId&&priorId&&!existsSync(to),'缓存迁移来源或目标不符');
restore(from,to);
const lib=new Library(to),enough=resources();
let checked=0,reused=0,computed=0;
try{
  const plan=JSON.parse(lib.space().one("SELECT data FROM legacy WHERE tbl='migration-approval'").data);
  requireOk(hash(plan)===lib.setting('approvalHash')&&plan.moves.length,'缺少本轮来源证据');
  const held=new DatabaseSync(join(previous,'spaces','legacy-history.sqlite'),{readOnly:true});
  try{
    for(const {seq,digest} of plan.moves)requireOk(held.prepare("SELECT digest FROM receipts WHERE seq=? AND state='review'").get(seq)?.digest===digest,'缓存来源与本轮工作区不符');
  }finally{held.close()}
  for(const {id} of lib.all()){
    const s=lib.space(id),n=coverage(s).total;
    requireOk(s.get('paused')&&coverage(s).count===0,'仅允许已隔离的空代次');
    if(!n)continue;
    const origin=new Space(verified('space-'+hash(id)+'.db'),id,{readonly:true});
    try{
      const gen=origin.get('generation');
      requireOk(gen?.profile===profile&&!coverage(origin).missing&&origin.one("SELECT 1 FROM builds WHERE id=? AND phase='ready' AND profile=?",gen.id,profile),'向量档案不一致');
      const reusedRows=new Map();
      const result=await rebuild(s,{available:()=>embeddingReady(enough),client:async(inputs,cfg,signal,batch)=>{
        const vectors=[],missing=[];
        for(const [j,x] of batch.entries()){
          const row=origin.one('SELECT * FROM vectors WHERE generation=? AND id=?',gen.id,x.id),old=origin.item(x.id);
          if(!row||!old||old.body!==x.body||old.claim!==x.claim||old.kind!==x.kind){missing.push(j);continue}
          requireOk(x.space===id&&old.space===id&&row.stamp===hash(x.body)+':'+x.claim&&row.vec.byteLength===4096&&
            inputs[j]===[x.claim,x.body].join('\n').slice(0,model.chars),'编号或向量输入不一致');
          vectors[j]=new Float32Array(row.vec.buffer,row.vec.byteOffset,1024);
          reusedRows.set(x.id,row.vec);reused++;
        }
        let tokens=0;
        if(missing.length){
          const fresh=await embed(missing.map(i=>inputs[i]),cfg,signal);
          missing.forEach((i,k)=>vectors[i]=fresh.vectors[k]);computed+=missing.length;
          tokens=fresh.tokens;
          if(computed%32<8)console.error('BGE-M3',computed);
        }
        return {vectors,tokens};
      }});
      requireOk(result.done===n&&coverage(s).missing===0,'代次不完整');
      for(const [key,vec] of reusedRows){
        const out=s.one('SELECT vec FROM vectors WHERE generation=? AND id=?',result.id,key);
        requireOk(out&&Buffer.from(out.vec).equals(vec),'向量复核失败');
      }
      checked+=n;
    }finally{origin.close()}
  }
  requireOk(checked===reused+computed,'条数不符');
  const s=lib.space();
  configure(lib,s,{resources:{...settings(s).resources,online:1}},true);
  backup(lib,to+'.backup');
}finally{lib.close()}
restore(to+'.backup',to+'.check');
const check=new Library(to+'.check');
try{
  const list=check.all().map(({id})=>coverage(check.space(id)));
  requireOk(list.every(x=>x.missing===0)&&list.reduce((v,x)=>v+x.count,0)===checked,'恢复核验失败');
  console.log(JSON.stringify({spaces:list.length,profile,checked,reused,computed,restored:true}));
}finally{check.close()}
