import {reindex,connections} from './store.mjs';
import {models,editModel,probe} from './models.mjs';
import {progress,record,configureGrowth,rollbackSkill,discover} from './growth.mjs';
import {offer,borrow,withdraw} from './exchange.mjs';
import {historyPage} from './receipts.mjs';
import {providers,manage,checkProvider} from './provider.mjs';
import {persona,noCopy,archived,open} from './compat.mjs';
import {enqueue} from './idle.mjs';
import {hash,requireOk} from './db.mjs';
import {remember,permit,revoke} from './memory.mjs';
import {configure,groups,settings} from './options.mjs';
import {embed,rebuild,refresh,coverage} from './vectors.mjs';
import {ingest,importBatch} from './docs.mjs';
import {queryGraph} from './background.mjs';
import {recall} from './recall.mjs';
import {preview,replay,revertBatch,deep} from './replay.mjs';
import {distill,deepReplay,goals,undoCard} from './brain.mjs';
import {feedback,reflect,policy,propose,execute,plans,undo,reject,controls} from './evolution.mjs';

export function detail(s,id){
  const x=s.item(id);requireOk(x,'找不到本地记录');
  const versions=s.rows('SELECT version,reason,ts,substr(json_extract(data,\'$.body\'),1,800) AS body FROM versions WHERE id=? ORDER BY version DESC LIMIT 25',id);
  const links=s.rows('SELECT * FROM edges WHERE src=? OR dst=? ORDER BY w DESC LIMIT 80',id,id);
  const evidence=x.evidence.map(r=>{
    const y=s.item(r.id,r.version);
    return {...r,body:y?.body.slice(0,320),current:s.sameEvidence(s.item(r.id),r)&&s.current(s.item(r.id))};
  });
  const extraction=x.kind==='passage'?s.get('extract:'+x.id):null;
  return {x,extraction,current:s.current(x)&&!s.disputed(x),versions,links,evidence};
}
export function summary(s,operator){
  const lib=s.library;
  const counts=s.rows("SELECT kind,status,count(*) n FROM items GROUP BY kind,status");
  return {id:s.id,name:lib.info(s.id).name,operator,spaces:operator?lib.all():[lib.info(s.id)],cfg:settings(s),groups,counts,
    version:'1.0.0-rc.4.0',paused:s.get('paused',false),cursor:s.get('cursor',0),auto:operator?policy(s):null,
    db:operator?s.file:undefined,last:s.rows('SELECT at,op,target FROM audit ORDER BY seq DESC LIMIT 8')};
}
export function entries(s,{group='memory',q='',page=0,status=''}){
  const kinds={memory:['fact','preference','knowledge','lesson','experience','hypothesis'],brain:['goal','core','card'],docs:['document','passage','knowledge'],archive:[]};
  requireOk(Object.hasOwn(kinds,group)&&Number.isInteger(page)&&page>=0&&typeof q==='string'&&q.length<256,'列表参数错误');
  const where=(group==='archive'?"status IN ('superseded','archived')":'kind IN (SELECT value FROM json_each(?))')+
    (group==='brain'?" AND coalesce(json_extract(data,'$.extra.stage'),0)=0":group==='memory'?" AND json_extract(data,'$.zone')='memory'":group==='docs'?" AND json_extract(data,'$.zone')!='memory'":'')+
    (status?' AND (status=? OR kind=? OR json_extract(data,\'$.zone\')=?)':'')+(q?' AND (instr(lower(data),lower(?))>0)':'');
  const args=[...(group==='archive'?[]:[JSON.stringify(kinds[group])]),...(status?[status,status,status]:[]),...(q?[q]:[])];
  const n=s.one('SELECT count(*) n FROM items WHERE '+where,...args).n;
  const rows=s.list(where+' ORDER BY rowid DESC LIMIT 24 OFFSET ?',...args,page*24).map(x=>({...x,current:s.current(x)&&!s.disputed(x),body:x.body.slice(0,320)}));
  return {rows,n,page};
}
export async function api(lib,op,a={},ctx={}){
  const {operator=false,embedded=false,space='default',signal}=ctx;
  requireOk(operator||!a.space||a.space===space,'禁止切换宿主绑定的空间');
  const s=lib.space(operator?a.space||space:space);
  s.busy=(s.busy||0)+1;
  try{return await handle(s,op,a,{operator,embedded,signal})}
  finally{s.busy--;lib.trim()}
}
async function handle(s,op,a,{operator,embedded,signal}){
  const lib=s.library;
  switch(op){
    case 'summary':return summary(s,operator);
    case 'list':return entries(s,a);
    case 'detail':return detail(s,a.id);
    case 'connections':return connections(s,a);
    case 'graph-state':return s.one('SELECT n rev,unixepoch() AS now FROM graph_revision');
    case 'graph':return queryGraph(s,a,embedded,signal);
    case 'search':return recall(s,a.q,{from:a.from,to:a.to,signal});
    case 'preview':return {...preview(s),picks:deep(s),batches:s.rows("SELECT * FROM audit WHERE op IN ('replay','undo-replay') ORDER BY seq DESC LIMIT 16")};
    case 'growth':return progress(s);
    case 'review':return {plans:plans(s),events:s.rows('SELECT seq,payload FROM events ORDER BY seq DESC LIMIT 40').map(e=>({seq:e.seq,...JSON.parse(e.payload)})),
      receipts:s.rows("SELECT payload FROM events WHERE id LIKE 'send:%' ORDER BY seq DESC LIMIT 25").map(e=>JSON.parse(e.payload)).filter(e=>e.result.shown.length)};
    case 'persona':case 'soul':case 'soul-versions':return persona(s,op==='soul-versions');
    case 'archived':return archived(s,a);
    case 'spaces':return {ok:true,spaces:[lib.info(s.id)]};
    case 'unit':{
      const unit=open(s,{id:a.id,perMax:4000});
      requireOk(unit.ok,'记录不存在或不可用');
      return {ok:true,unit};
    }
    case 'providers':return {ok:true,host:s.get('host'),providers:providers(s).items,current:providers(s).current};
    case 'system':return {host:s.get('host'),job:s.get('extractJob'),providers:providers(s),vectors:coverage(s),audit:s.rows('SELECT * FROM audit ORDER BY seq DESC LIMIT 50'),grants:operator?s.rows('SELECT * FROM grants'):[]};
    case 'doc-add':{
      if(!operator)noCopy(s);
      const doc=ingest(s,{title:a.title,body:a.text,source:(a.source||'paste')+'-'+hash([a.title,a.text]).slice(0,12)});
      return {ok:true,document:doc};
    }
  }
  requireOk(operator,'此操作仅可在独立审核台执行');
  switch(op){
    case 'reindex':return reindex(s);
    case 'models':return models(s);
    case 'model-edit':return editModel(s,a.entry);
    case 'model-test':return probe(s,a.id,signal);
    case 'growth-options':return configureGrowth(s,a.patch);
    case 'outcome':return record(s,a);
    case 'discover':return discover(s,a.code);
    case 'stop-skill':return rollbackSkill(s,a.id);
    case 'offer':return offer(s,a);
    case 'borrow':return borrow(s,a.id);
    case 'withdraw':return withdraw(s,a.id);
    case 'old-history':return historyPage(lib,a);
    case 'provider':return manage(s,a);
    case 'provider-save':case 'provider-delete':return manage(s,{...a,action:op==='provider-save'?'save':'delete'});
    case 'provider-test':return checkProvider(s,a.id,signal);
    case 'extract':return enqueue(s,a);
    case 'create':return lib.create(a.id,a.name);
    case 'remember':return remember(s,a.input,true);
    case 'proposal':return propose(s,{kind:a.kind,target:a.target,version:a.version,text:a.text});
    case 'reject':return reject(s,a.id);
    case 'approve':return execute(s,a.id,'reviewer');
    case 'undo':return undo(s,a.id);
    case 'controls':return controls(s,a);
    case 'reflect':return reflect(s);
    case 'feedback':{
      const result=feedback(s,{...a,source:'user'});
      if(result.saved)result.reflection={deferred:true};
      return result;
    }
    case 'replay':return replay(s,a);
    case 'revert':return revertBatch(s,a.id);
    case 'deep':return deepReplay(s);
    case 'distill':return distill(s,a.ids,a.topic);
    case 'goal':return goals(s,a.text);
    case 'undoCard':return undoCard(s,a);
    case 'docs':return importBatch(s,a.files);
    case 'permit':return {id:permit(s,a)};
    case 'revoke':revoke(s,a.id);return {ok:true};
    case 'config':return configure(lib,s,a.patch,!!a.global,a.reset);
    case 'connection':{
      const {tokens,ms,vectors}=await embed(['独立连接测试'],settings(s).resources,signal);
      return {tokens,ms,dimensions:vectors[0].length};
    }
    case 'fill-vectors':return refresh(s,{signal});
    case 'rebuild':return rebuild(s,{signal});
    default:throw Error('未知操作');
  }
}

