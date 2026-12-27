// 只接收同一工作区、同一空间、已有整批重建记录的离线副本，逐项校验后生成新代次。
import {Space,Library,hash,requireOk} from '../../lib/evo/db.mjs';
import {restore,backup} from '../../lib/evo/migration.mjs';
import {model,coverage,profile,rebuild,vectorRank} from '../../lib/evo/vectors.mjs';
import {configure,settings} from '../../lib/evo/options.mjs';
import {join} from 'node:path';
import {existsSync} from 'node:fs';
const [from,cache,to]=process.argv.slice(2);
requireOk(from&&cache&&to&&!existsSync(to),'需要独立演练备份、同源向量库及新目录');
restore(from,to);
const lib=new Library(to);
let checked=0;
try{
  for(const {id} of lib.all()){
    const s=lib.space(id),n=coverage(s).total;
    requireOk(s.get('paused')&&coverage(s).count===0,'仅允许已隔离的空代次');
    if(!n)continue;
    const origin=new Space(join(cache,'space-'+hash(id)+'.db'),id,{readonly:true});
    try{
      const gen=origin.get('generation');
      requireOk(gen?.profile===profile&&coverage(origin).count===n&&
        origin.one("SELECT 1 FROM builds WHERE id=? AND phase='ready' AND profile=?",gen.id,profile),'空间或向量档案不一致');
      const rows=origin.rows('SELECT * FROM vectors WHERE generation=? ORDER BY id',gen.id);
      let i=0;
      const result=await rebuild(s,{client:async inputs=>({vectors:inputs.map(text=>{
        const row=rows[i++],x=s.item(row.id),old=origin.item(row.id);
        requireOk(x&&x.id===old.id&&x.space===id&&old.space===id&&old.body===x.body&&old.claim===x.claim&&
          x.kind===old.kind&&row.stamp===hash(x.body)+':'+x.claim&&row.vec.byteLength===4096&&
          text===[x.claim,x.body].join('\n').slice(0,model.chars),'编号或向量输入不一致');
        return new Float32Array(row.vec.buffer,row.vec.byteOffset,1024);
      })})});
      requireOk(i===n&&coverage(s).missing===0,'代次不完整');
      for(const row of rows){
        const out=s.one('SELECT vec FROM vectors WHERE generation=? AND id=?',result.id,row.id);
        requireOk(out&&Buffer.from(out.vec).equals(row.vec),'向量复核失败');
        const best=vectorRank(s,new Float32Array(out.vec.buffer,out.vec.byteOffset,1024),.99,1);
        requireOk(best.length===1&&best[0].cos>.99,'自召回失败');checked++;
      }
    }finally{origin.close()}
  }
  const s=lib.space(lib.all()[0].id);
  configure(lib,s,{resources:{...settings(s).resources,online:1}},true);
  backup(lib,to+'.backup');
}finally{lib.close()}
restore(to+'.backup',to+'.check');
const check=new Library(to+'.check');
try{
  const list=check.all().map(({id})=>coverage(check.space(id)));
  requireOk(list.every(x=>x.missing===0)&&list.reduce((v,x)=>v+x.count,0)===checked,'恢复核验失败');
  console.log(JSON.stringify({spaces:list.length,profile,checked,restored:true}));
}finally{check.close()}

