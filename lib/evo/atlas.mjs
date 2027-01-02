import {organizeAtlas,relationIndex,relationPath} from '../atlas.js';
import {now,requireOk} from './db.mjs';
import {label} from './topics.mjs';
import {relation} from './store.mjs';
import {settings} from './options.mjs';

const cache=new WeakMap();
function load(s,signal){
  const rev=s.one('SELECT n FROM graph_revision').n,t=now(),prior=cache.get(s);
  const old=prior?.expires>t&&prior.at<=t?prior:null;
  if(old?.rev===rev)return {...old,refresh:{mode:'cached',items:0,edges:0}};
  const seq=s.one('SELECT max(seq) n FROM graph_delta').n||0;
  const rows=old&&seq>old.seq&&seq-old.seq<=512?s.rows('SELECT * FROM graph_delta WHERE seq>?',old.seq):[];
  const incremental=rows.length>0&&rows.length===seq-old.seq&&rows.length===rev-old.rev;
  const dirty=new Set(),relink=new Map();
  const entries=incremental?new Map(old.entries):new Map(),links=incremental?new Map(old.links):new Map();
  let expires=incremental?old.expires:Number.MAX_SAFE_INTEGER,invalid=0;
  const key=r=>JSON.stringify([r.src,r.dst,r.kind]);
  for(const row of rows){
    if(row.kind===null)dirty.add(row.src);
    else relink.set(key(row),row);
  }
  function update(x){
    if(x.until>t)expires=Math.min(expires,x.until);
    if(x.at>t)expires=Math.min(expires,x.at);
    const row=s.one('SELECT * FROM labels WHERE id=? ORDER BY v DESC LIMIT 1',x.id);
    const topic=row&&label(s,x,row);
    const node=s.current(x,t)?{id:x.id,version:x.version,kind:x.kind,claim:x.claim,strength:x.strength,status:x.status,
      semantic:topic,manual:x.extra.region,anchored:x.status==='fixed',zone:x.zone,conflict:x.conflict}:null;
    entries.set(x.id,{node,refs:[...x.evidence,...(row?JSON.parse(row.reason).peers:[])].map(e=>e.id)});
  }
  if(incremental){
    // 证据跨越多层卡片时，失效与恢复必须传播到全部依赖者。
    const reverse=new Map();
    for(const [id,v] of entries)for(const dep of v.refs){
      if(!reverse.has(dep))reverse.set(dep,[]);
      reverse.get(dep).push(id);
    }
    for(const id of dirty)for(const child of reverse.get(id)||[])dirty.add(child);
    for(const id of dirty){signal?.throwIfAborted();update(s.item(id))}
    for(const [k,r] of links)if(r.evidence.some(p=>dirty.has(p.id)))relink.set(k,r);
  }else for(const {data} of s.stmt('SELECT data FROM items').iterate()){
    signal?.throwIfAborted();update(JSON.parse(data));
  }
  function edge(r){
    if(r.at>t)expires=Math.min(expires,r.at);
    const {evidence,causal,valid}=relation(s,r,t);
    const factor=causal?1:({依据:1,提炼:.95,主题:.85,包含:.9,semantic:.85,cooccur:.55,冲突:.3})[r.kind]||.75;
    links.set(key(r),{...r,evidence,causal,valid,weight:r.w*factor});
  }
  if(incremental){
    for(const r of relink.values()){
      const record=s.one('SELECT * FROM edges WHERE src=? AND dst=? AND kind=?',r.src,r.dst,r.kind);
      if(record)edge(record);else links.delete(key(r));
    }
  }else for(const r of s.stmt('SELECT * FROM edges').iterate())edge(r);
  // 可见性、主题与边都未变化的回放只替换元数据，复用分区、最短路索引和桥统计。
  if(incremental&&!relink.size&&[...dirty].every(id=>{
    const a=old.entries.get(id)?.node,b=entries.get(id)?.node;
    return a&&b&&a.claim===b.claim&&a.manual===b.manual&&JSON.stringify(a.semantic)===JSON.stringify(b.semantic);
  })){
    const byId=new Map(old.byId);
    for(const id of dirty)byId.set(id,{...byId.get(id),...entries.get(id).node});
    const nodes=old.nodes.map(n=>dirty.has(n.id)?byId.get(n.id):n);
    const refresh={mode:'delta',items:dirty.size,edges:0,reused:true};
    const data={...old,nodes,byId,entries,rev,expires,at:t,seq,refresh};
    cache.set(s,data);return data;
  }
  const nodes=[],edges=[];
  for(const {node} of entries.values())if(node)nodes.push(node);
  for(const r of links.values()){
    if(!entries.get(r.src)?.node||!entries.get(r.dst)?.node)continue;
    if(!r.valid){invalid++;continue}
    edges.push(r);
  }
  const refresh={mode:incremental?'delta':'full',items:incremental?dirty.size:entries.size,edges:incremental?relink.size:links.size};
  const view=organizeAtlas(nodes,edges),byId=new Map(view.nodes.map(n=>[n.id,n]));
  const index=relationIndex(view.nodes,view.edges);
  const regions=new Set(view.regions.map(r=>r.key));
  for(const n of view.nodes){
    n.degree=n.connections;
    n.cross=[...new Set([...n.tags,...index.get(n.id).map(r=>byId.get(r.id).regionKey)])].filter(k=>k!==n.regionKey&&regions.has(k));
  }
  const data={...view,byId,index,rev,expires,at:t,entries,links,seq,invalid,refresh};cache.set(s,data);return data;
}


// 正权转负对数，最短距离对应全路径权重乘积的最大值。
function strongest(view,start,end){
  const dist=new Map([[start,0]]),prev=new Map(),heap=[];
  function push(x){
    let i=heap.length;
    while(i>0){
      const p=(i-1)>>1;if(heap[p].d<=x.d)break;
      heap[i]=heap[p];i=p;
    }
    heap[i]=x;
  }
  function pop(){
    const head=heap[0],last=heap.pop();
    if(!heap.length)return head;
    let i=0;
    while(2*i+1<heap.length){
      let j=2*i+1;if(heap[j+1]?.d<heap[j].d)j++;
      if(heap[j].d>=last.d)break;
      heap[i]=heap[j];i=j;
    }
    heap[i]=last;return head;
  }
  push({id:start,d:0});
  while(heap.length){
    const current=pop();
    if(current.d!==dist.get(current.id))continue;
    if(current.id===end)break;
    for(const {id,edge} of view.index.get(current.id)){
      if(!(edge.weight>0))continue;
      const d=current.d-Math.log(edge.weight);
      if(d>=(dist.get(id)??Infinity))continue;
      dist.set(id,d);prev.set(id,{from:current.id,edge});push({id,d});
    }
  }
  if(!dist.has(end))return null;
  const ids=[end],edges=[];
  for(let x=prev.get(end);x;x=prev.get(x.from)){ids.push(x.from);edges.push(x.edge)}
  return {ids:ids.reverse(),edges:edges.reverse(),weight:Math.exp(-dist.get(end))};
}
export function graph(s,{from,to,mode='short',region='',topic='',focus='',q='',cross=false,limit,offset=0}={},embedded=false,signal){
  const cfg=settings(s).atlas,cap=limit??(embedded?cfg.embedded:cfg.full);
  requireOk((embedded?[1000,2000,3000]:[1000,2000,3000,5000,10000,20000]).includes(cap),'星图档位不支持');
  requireOk(Number.isSafeInteger(offset)&&offset>=0&&typeof q==='string'&&q.length<=200&&['short','strong','causal'].includes(mode),'星图参数无效');
  const view=load(s,signal);
  let path=null;
  if(from&&to){
    requireOk(view.index.has(from)&&view.index.has(to),'端点不存在或已失效');
    if(mode==='strong')path=strongest(view,from,to);
    else if(mode==='causal'){
      const index=new Map(view.nodes.map(n=>[n.id,[]]));
      for(const edge of view.edges)if(edge.causal)index.get(edge.src).push({id:edge.dst,edge});
      path=relationPath({index},from,to);
    }else path=relationPath(view,from,to);
  }
  if(path){
    path.steps=path.edges.map(e=>({reason:e.kind,from:view.byId.get(e.src).claim,to:view.byId.get(e.dst).claim,
      recorded:e.at,confidence:e.w,proofs:e.evidence.length}));
    if(mode!=='causal'&&path.edges.length){
      const omit=path.edges[0],alt=relationPath({nodes:view.nodes,edges:view.edges.filter(e=>e!==omit)},from,to);
      if(alt)path.alternative=alt.ids.map(id=>view.byId.get(id).claim);
    }
  }
  let pool=topic?view.nodes.filter(n=>n.topic===topic||n.semantic?.sub===topic):view.nodes;
  if(region)pool=pool.filter(n=>n.regionKey===region&&(!cross||n.cross.length));
  if(q){
    const match=new Set(s.rows("SELECT id FROM items WHERE instr(lower(json_extract(data,'$.body')),lower(?))",q).map(r=>r.id));
    pool=pool.filter(n=>match.has(n.id)||n.claim.toLowerCase().includes(q.toLowerCase())||n.id.includes(q));
  }
  let nodes=path?path.ids.map(id=>view.byId.get(id)):pool.slice(offset,offset+cap);
  if(!path&&!offset&&focus&&!nodes.some(n=>n.id===focus)&&pool.some(n=>n.id===focus))nodes=[view.byId.get(focus),...nodes.slice(0,cap-1)];
  const ids=new Set(nodes.map(n=>n.id));
  const regions=view.regions.map(r=>({...r,ids:r.ids.filter(id=>ids.has(id)),cross:r.ids.reduce((n,id)=>n+Number(view.byId.get(id).cross.length>0),0)}));
  const edges=path?path.edges:view.edges.filter(e=>ids.has(e.src)&&ids.has(e.dst));
  return {rev:view.rev,expires:view.expires,invalid:view.invalid,refresh:view.refresh,total:view.nodes.length,matched:pool.length,regions,bridges:view.bridges,nodes,edges,path,cap,offset};
}
