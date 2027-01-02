import {hash,now,ref,requireOk,terms} from './db.mjs';
import {profile,vectorRank} from './vectors.mjs';
import {relation} from './store.mjs';
const segment=new Intl.Segmenter('zh-CN',{granularity:'word'});
const valid=k=>typeof k==='string'&&/^[\p{L}\p{N}][\p{L}\p{N} ·-]{0,28}$/u.test(k);
const words=x=>[...new Set([...segment.segment(x.normalize('NFKC').toLowerCase().slice(0,240))]
  .filter(m=>m.isWordLike&&valid(m.segment)&&m.segment.length>=2&&m.segment.length<=24&&!/^(一个|我们|今天|当前|关于|历史|资料|记录|可以|会话|原文|没有|需要|什么|用户|\d+)$/u.test(m.segment)).map(m=>m.segment))];
const visible=(s,x)=>s.current(x)&&!s.disputed(x)&&x.truth!=='inference';
const latest=(s,id)=>s.one('SELECT * FROM labels WHERE id=? ORDER BY v DESC LIMIT 1',id);
function invalidate(s,id){
  s.run('UPDATE graph_revision SET n=n+1');
  s.run('INSERT INTO graph_delta(src) VALUES(?)',id);
}
export function label(s,x,row=latest(s,x.id)){
  if(!row?.title)return;
  const proof=JSON.parse(row.reason);
  if(!row.locked&&(!s.sameEvidence(x,proof.self)||proof.peers.some(r=>{
    const y=s.item(r.id);return !s.sameEvidence(y,r)||!visible(s,y);
  })))return;
  return {key:'topic-'+hash(row.title).slice(0,16),title:row.title,sub:row.sub,tags:JSON.parse(row.tags),
    reason:proof.why,locked:!!row.locked,version:row.v};
}
export function classify(s,{id,version,title,sub='',tags=[],unlock=false},peers=null){
  return s.atomic(()=>{
    const x=s.item(id),prev=latest(s,id);
    requireOk(x?.version===version&&s.current(x),'记录已变化');
    if(peers&&(prev?.locked||x.extra.region))return;
    requireOk(unlock||valid(title)&&(!sub||valid(sub))&&Array.isArray(tags)&&tags.length<=6&&tags.every(valid),'主题名或标签无效');
    const proof={self:ref(x),peers:peers?.map(y=>ref(y))||[],why:unlock?'取消固定':peers?'共同实体、语义近邻或有效连接':'人工指定'};
    const v=(prev?.v||0)+1;
    s.run('INSERT INTO labels VALUES(?,?,?,?,?,?,?,?)',id,v,unlock?'':title,sub,JSON.stringify(tags),JSON.stringify(proof),Number(!unlock&&!peers),now());
    s.log('topic-version',id,{v,previous:v-1});invalidate(s,id);
    return {version:v};
  });
}
// 只在同一物理库的当前空间内形成候选。文本和向量只用来发现，不证明因果。
function candidates(s,{id}){
  const gen=s.get('generation');
  const x=s.item(id);
  requireOk(x&&visible(s,x),'缺少可核验的记忆');
  const names=words(x.claim+' '+x.body.slice(0,90)),hits=new Map();
  const push=(key,score,why)=>{
    if(key===id||hits.get(key)?.score>=score)return;
    const y=s.item(key);
    if(!y||!visible(s,y)||['core','issue','document','entity','policy'].includes(y.kind))return;
    const both=names.filter(w=>(y.claim+' '+y.body.slice(0,200)).toLowerCase().includes(w));
    if(!both.length&&score<.84)return;
    hits.set(key,{y,score:Math.min(.98,score+.035*both.length),why,both});
  };
  if(gen?.profile===profile){
    const row=s.one('SELECT vec FROM vectors WHERE generation=? AND id=? AND stamp=?',gen.id,id,hash(x.body)+':'+x.claim);
    if(row?.vec.length===4096)for(const h of vectorRank(s,new Float32Array(row.vec.buffer,row.vec.byteOffset,1024),.68,9))push(h.id,h.cos,'语义相近');
  }
  const phrase=terms(names.slice(0,4).join(' ')).slice(0,8).map(w=>'"'+w+'"').join(' OR ');
  if(phrase)for(const r of s.rows('SELECT i.id FROM words JOIN items i ON i.rowid=words.rowid WHERE words MATCH ? ORDER BY rank LIMIT 12',phrase))push(r.id,.61,'共同用词');
  for(const edge of s.rows('SELECT * FROM edges WHERE src=? OR dst=? ORDER BY w DESC LIMIT 8',id,id)){
    if(edge.w>=.75&&relation(s,edge).valid&&!/冲突|待核|更正/.test(edge.kind))push(edge.src===id?edge.dst:edge.src,edge.w,'已有证据关系');
  }
  return {id,version:x.version,gen:gen?.id||'',names,hits:[...hits.values()].sort((a,b)=>b.score-a.score).slice(0,5)
    .map(({y,...p})=>({...p,ref:ref(y)}))};
}
export function proposeLinks(s,{id}={}){
  return commitLinks(s,candidates(s,{id}));
}
function commitLinks(s,{id,version,gen,names,hits}){
  return s.atomic(()=>{
    const x=s.item(id);
    requireOk(x?.version===version&&visible(s,x)&&gen===(s.get('generation')?.id||''),'证据已变化');
    const votes=new Map(),peers=[];
    for(const {ref:p,score,why,both} of hits){
      const y=s.item(p.id);
      if(y?.version!==p.version||!visible(s,y))continue;
      for(const word of both)votes.set(word,(votes.get(word)||0)+score);
      if(both.length)peers.push(y);
      const kind=x.extra.subject&&x.extra.subject===y.extra.subject?'同一主体':both.length?'共同主题':'语义相似';
      const [a,b]=x.id<y.id?[x,y]:[y,x];
      s.run('INSERT OR IGNORE INTO suggestions VALUES(?,?,?,?,?,?,?,?,?)',a.id,b.id,a.version,b.version,kind,score,
        why+(both.length?' · '+both.slice(0,3).join('、'):''),'pending',now());
    }
    const title=[...votes].sort((a,b)=>b[1]-a[1])[0]?.[0];
    if(title&&!label(s,x))classify(s,{id,version:x.version,title,sub:names.find(w=>w!==title)||'',tags:[...votes.keys()].filter(k=>k!==title).slice(0,4)},peers);
    s.set('scanned:'+id,[x.version,gen]);
    return {count:hits.length,topic:label(s,x)};
  });
}
export function waiting(s,limit=1){
  const gen=s.get('generation')?.id||'';
  return s.list(`status IN ('active','fixed') AND kind IN ('knowledge','fact','preference','experience','lesson','passage')
    AND NOT EXISTS(SELECT 1 FROM state WHERE key='scanned:'||items.id AND json_extract(val,'$[0]')=items.version AND json_extract(val,'$[1]')=?)
    ORDER BY rowid DESC LIMIT ?`,gen,limit);
}
const revision=s=>s.one('SELECT n FROM graph_revision').n;
export function scanBatch(s,limit){
  const gen=s.get('generation')?.id||'',rev=revision(s);
  const rows=waiting(s,limit).map(x=>visible(s,x)?candidates(s,x):{id:x.id,version:x.version,gen});
  return {rows,rev,gen,file:s.file};
}
export function scout(s,limit=4,batch=scanBatch(s,limit)){
  return s.atomic(()=>{
    if(batch.file!==s.file||revision(s)!==batch.rev||(s.get('generation')?.id||'')!==batch.gen||batch.rows.length>limit)return -1;
    for(const row of batch.rows){
      const seen=s.get('scanned:'+row.id);
      if(seen?.[0]===row.version&&seen[1]===row.gen)return -1;
    }
    for(const row of batch.rows){
      if(row.hits)commitLinks(s,row);
      else s.set('scanned:'+row.id,[row.version,row.gen]);
    }
    return batch.rows.length;
  });
}
export function links(s,q=''){
  requireOk(typeof q==='string'&&q.length<=128,'无效搜索');
  return s.rows(`SELECT p.rowid ticket,p.* FROM suggestions p JOIN items a ON a.id=p.src AND a.version=p.sv JOIN items b ON b.id=p.dst AND b.version=p.dv
    WHERE state IN ('pending','accepted') AND instr(lower(json_extract(a.data,'$.claim')||json_extract(b.data,'$.claim')||reason),lower(?))
    ORDER BY p.at DESC,p.score DESC LIMIT 100`,q).flatMap(r=>{
    const a=s.item(r.src),b=s.item(r.dst);
    return visible(s,a)&&visible(s,b)?[{...r,from:a.claim,to:b.claim,since:Math.max(a.at,b.at),until:Math.min(a.until??Infinity,b.until??Infinity)}]:[];
  });
}
export function reviewLink(s,{ticket,accept}){
  return s.atomic(()=>{
    const r=s.one('SELECT * FROM suggestions WHERE rowid=?',ticket);
    requireOk(typeof accept==='boolean'&&r&&r.state!=='withdrawn','已失效');
    const a=s.item(r.src),b=s.item(r.dst);
    requireOk(!accept||a.version===r.sv&&b.version===r.dv&&visible(s,a)&&visible(s,b),'证据已变化');
    const kind='审核关联';
    if(accept){
      requireOk(!s.one('SELECT 1 FROM edges WHERE src=? AND dst=? AND kind=?',a.id,b.id,kind),'已存在');
      s.link(a.id,b.id,kind,r.score,[ref(a),ref(b)]);
    }else if(r.state==='accepted'){
      s.run('DELETE FROM edges WHERE src=? AND dst=? AND kind=?',a.id,b.id,kind);
      s.run('UPDATE graph_revision SET n=n+1');
      s.run('INSERT INTO graph_delta(src,dst,kind) VALUES(?,?,?)',a.id,b.id,kind);
    }
    s.run('UPDATE suggestions SET state=? WHERE rowid=?',accept?'accepted':'withdrawn',ticket);
    s.log('link-review',String(ticket),{accept,src:r.src,dst:r.dst,sv:r.sv,dv:r.dv});
    return {ok:true};
  });
}

// 汇总当前有效的子主题交叉情况。产生建议，绝不修改人工锁或事实。
export function partitions(s){
  const children=new Map(),parents=new Map();
  function add(map,key,value){if(!map.has(key))map.set(key,new Set());map.get(key).add(value)}
  for(const r of s.rows("SELECT l.* FROM labels l JOIN (SELECT id,max(v) v FROM labels GROUP BY id) USING(id,v) WHERE title<>'' AND sub<>''")){
    const x=s.item(r.id);
    if(!x||!visible(s,x)||!label(s,x,r))continue;
    add(children,r.title,r.sub);add(parents,r.sub,r.title);
  }
  const multiple=m=>[...m].filter(([,xs])=>xs.size>1).slice(0,30);
  return {split:multiple(children).map(([title,v])=>({title,subs:[...v]})),merge:multiple(parents).map(([sub,v])=>({sub,titles:[...v]}))};
}
