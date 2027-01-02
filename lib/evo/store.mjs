import {now,requireOk,terms} from './db.mjs';

export function reindex(s){
  return s.atomic(()=>{
    s.run('DELETE FROM words');
    let total=0;
    for(const {rowid,data} of s.stmt('SELECT rowid,data FROM items').iterate()){
      const x=JSON.parse(data);
      const text=x.kind==='document'?x.claim:x.claim+' '+x.body;
      s.run('INSERT INTO words(rowid,tokens) VALUES (?,?)',rowid,terms(text).join(' '));total++;
    }
    s.run("INSERT INTO words(words) VALUES('integrity-check')");
    requireOk(s.one('SELECT count(*) n FROM words').n===total,'关键词索引不完整');
    const info={total,version:2,icu:process.versions.icu,at:now()};
    s.log('reindex',s.id,info);return s.set('words-index',info);
  });
}
export function relation(s,r,t=now()){
  const evidence=JSON.parse(r.evidence);
  const causal=['causes','因果','导致','促成'].includes(r.kind);
  const inferred=!evidence.length||['semantic','cooccur','相似','共现','共同标签'].includes(r.kind);
  const valid=r.at<=t&&(!causal||evidence.length>0)&&evidence.every(p=>{
    const x=s.item(p.id);
    return s.sameEvidence(x,p)&&s.current(x,t)&&(!causal||!s.disputed(x)&&x.truth!=='inference');
  });
  return {evidence,causal,valid,inferred};
}
export function connections(s,{q='',kind='',page=0}){
  requireOk(typeof q==='string'&&q.length<=128&&typeof kind==='string'&&kind.length<=80&&Number.isSafeInteger(page)&&page>=0,'筛选无效');
  const where=` FROM edges e JOIN items a ON e.src=a.id JOIN items b ON e.dst=b.id
    WHERE (?='' OR e.kind=?) AND (?='' OR instr(lower(json_extract(a.data,'$.claim')||json_extract(b.data,'$.claim')),lower(?)) OR e.src=? OR e.dst=?)`;
  const args=[kind,kind,q,q,q,q];
  const n=s.one('SELECT count(*) n'+where,...args).n;
  const rows=s.rows('SELECT e.*'+where+' ORDER BY e.at DESC,e.rowid DESC LIMIT 25 OFFSET ?',...args,page*25).map(r=>{
    const a=s.item(r.src),b=s.item(r.dst),meta=relation(s,r);
    return {...r,...meta,from:a.claim,to:b.claim,current:meta.valid&&s.current(a)&&s.current(b)};
  });
  return {rows,page,n,kinds:s.rows('SELECT DISTINCT kind FROM edges ORDER BY kind LIMIT 100').map(x=>x.kind)};
}

