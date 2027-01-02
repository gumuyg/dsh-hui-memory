import {readFileSync} from 'node:fs';
import {reindex,connections} from './store.mjs';
const pkgVersion=JSON.parse(readFileSync(new URL('../../package.json',import.meta.url),'utf8')).version;
import {reviewImport} from './compat.mjs';
import {models,editModel,probe,serviceOptions} from './models.mjs';
import {progress,record,configureGrowth,rollbackSkill,discover} from './growth.mjs';
import {offer,borrow,withdraw} from './exchange.mjs';
import {historyPage} from './receipts.mjs';
import {providers,manage,checkProvider} from './provider.mjs';
import {persona,noCopy,archived,open} from './compat.mjs';
import {enqueue} from './idle.mjs';
import {hash,requireOk} from './db.mjs';
import {remember,permit,revoke} from './memory.mjs';
import {insights} from './insights.mjs';
import {manual} from './manual.mjs';
import {configure,groups,configuration,saveAttention,settings} from './options.mjs';
import {embed,rebuild,refresh,coverage} from './vectors.mjs';
import {ingest,importBatch} from './docs.mjs';
import {queryGraph} from './background.mjs';
import {recall} from './recall.mjs';
import {awareness,preview,replay,revertBatch,deep} from './replay.mjs';
import {isWorkbench} from './http.mjs';
import {reviewBatch,inbox,undoReview,undoReviewPreview,reviewInfo,recentTraces,listGrants,issueGrant,revokeGrant} from './review.mjs';
import {cardPreview,distill,discoverCards,reviewDrafts,deepReplay,goals,undoCard} from './brain.mjs';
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
  const review=reviewInfo(s,x);
  const latest=x.kind==='card'?recentTraces(s).flatMap(t=>t.rows).find(r=>r.id===id&&r.version===x.version):null;
  return {x,review,latest,extraction,current:s.current(x)&&!s.disputed(x),versions,links,evidence};
}
import {outreach,destination,destinations,configure as configureOutreach} from './outreach.mjs';
export function summary(s,operator){
  const lib=s.library;
  const legacy=operator&&s.item('@core');
  const counts=s.rows("SELECT kind,status,count(*) n FROM items GROUP BY kind,status");
  const {cfg,rev,attention}=configuration(s,choices),coreHeld=counts.some(x=>x.kind==='core'&&x.status==='fixed')&&identity(s,cfg.resources.coreBytes)===null;
  return {idleState:s.get('paused')?'paused':!s.get('growth',{enabled:true}).enabled?'disabled':s.gate?.state?.()||'offline',legacyCore:!!(legacy&&legacy.source==='legacy'&&s.current(legacy)),discovery:operator?discovery(s):null,collect:captureState(s).enabled,capture:captureState(s),attention,rev,lastAdaptive:s.get('lastAdaptive'),id:s.id,name:lib.info(s.id).name,operator,spaces:operator?lib.all().filter(x=>!retired(lib,x.id)):[lib.info(s.id)],retired:operator?lib.all().filter(x=>retired(lib,x.id)):[],cfg,groups,counts,coreHeld,
    cardPending:operator?s.list("kind='card' AND status IN ('pending','active','fixed','deep') AND json_extract(data,'$.source')='extract'").filter(x=>reviewInfo(s,x).action).length:0,
    outreach:operator?outreach(s):null,version:pkgVersion,paused:s.get('paused',false),cursor:s.get('cursor',0),auto:operator?policy(s):null,
    db:operator?s.file:undefined,last:s.rows('SELECT at,op,target FROM audit ORDER BY seq DESC LIMIT 8')};
}
export function entries(s,{group='memory',q='',page=0,status='',layer=''}={}){
  const kinds={memory:['fact','preference','knowledge','lesson','experience','hypothesis'],brain:['goal','core','card'],docs:['document','passage','knowledge'],archive:[]};
  const layers={persona:{group:'brain',kinds:['core']},cards:{group:'brain',kinds:['card']},
    units:{group:'memory',kinds:['fact','preference','lesson','experience','hypothesis']},
    docs:{group:'docs',kinds:['document','passage','knowledge']}};
  requireOk(Object.hasOwn(kinds,group)&&Number.isInteger(page)&&page>=0&&typeof q==='string'&&q.length<256&&typeof layer==='string'&&(!layer||Object.hasOwn(layers,layer)),'列表参数错误');
  if(layer)group=layers[layer].group;
  const listKinds=layer?layers[layer].kinds:kinds[group];
  const grouped=group==='docs'&&status==='grouped';
  if(grouped)status='document';
  const where=(group==='archive'?"status IN ('superseded','archived')":'kind IN (SELECT value FROM json_each(?))')+
    (group==='brain'?" AND coalesce(json_extract(data,'$.extra.stage'),0)=0":group==='memory'?" AND json_extract(data,'$.zone')='memory'":group==='docs'?" AND json_extract(data,'$.zone')!='memory'":'')+
    (status?' AND (status=? OR kind=? OR json_extract(data,\'$.zone\')=?)':'')+(q?' AND (instr(lower(data),lower(?))>0)':'');
  const args=[...(group==='archive'?[]:[JSON.stringify(listKinds)]),...(status?[status,status,status]:[]),...(q?[q]:[])];
  const groups=grouped?" AND status='active' GROUP BY digest,json_extract(data,'$.zone')":'';
  const from=' FROM items WHERE '+where+groups;
  const n=s.one('SELECT count(*) n FROM (SELECT 1'+from+')',...args).n;
  const items=grouped?s.rows('SELECT max(rowid) newest,id,count(*) copies'+from+' ORDER BY newest DESC LIMIT 24 OFFSET ?',...args,page*24)
    .map(r=>({...s.item(r.id),copies:r.copies})):s.list(where+' ORDER BY rowid DESC LIMIT 24 OFFSET ?',...args,page*24);
  const rows=items.map(x=>({...x,current:s.current(x)&&!s.disputed(x),body:x.body.slice(0,320)}));
  let overview=null;
  if(layer){
    const count=sql=>s.one('SELECT count(*) n FROM items WHERE '+sql).n;
    const pendingInbox=inbox(s);
    overview={
      cards:s.list("kind='card' AND json_extract(data,'$.zone')='memory' AND status IN ('active','fixed','deep')")
        .filter(x=>s.current(x)&&!s.disputed(x)).length,
      pending:pendingInbox.memories.length+pendingInbox.cards.length+pendingInbox.plans.length+pendingInbox.suggestions.length,
      archived:count("status IN ('archived','superseded')"),
      layers:{
        persona:count("kind IN ('core','goal')"),
        cards:count("kind='card' AND json_extract(data,'$.zone')='memory'"),
        units:count("kind IN ('fact','preference','lesson','experience','hypothesis') AND json_extract(data,'$.zone')='memory'"),
        docs:count("kind IN ('document','passage','knowledge') AND json_extract(data,'$.zone')!='memory'"),
      },
    };
  }
  return {rows,n,page,...(overview?{overview}:{})};
}
import {retired,lifecycle,saveCopy,inventory,health,service} from './operations.mjs';
import {partitions} from './topics.mjs';
import {withdrawDocument} from './docs.mjs';
import {diary,history,exportChanges,configureDiary,scheduleDay,reviseDay} from './diary.mjs';
import {adaptive,attention,choices,identity} from './adaptive.mjs';
import {investigate,discovery} from './catalogue.mjs';
import {classify,links,proposeLinks,reviewLink} from './topics.mjs';
import {lineage,chronicle,withdrawCapture} from './chronicle.mjs';
import {historyBatch} from './history-batch.mjs';
import {captureState,configureCapture} from './chronicle.mjs';
import {evidencePreview,createEvidenceCandidate} from './evidence.mjs';
export async function api(lib,op,a={},ctx={}){
  const {operator=false,embedded=false,space='default',boundSpace=null,signal,sessionId}=ctx;
  requireOk(operator||!a.space||a.space===space,'禁止切换宿主绑定的空间');
  if(boundSpace)requireOk(!a.space||a.space===boundSpace,'会话绑定空间与请求空间不匹配');
  const id=operator?a.space||space:space;
  requireOk(!retired(lib,id),'空间已归档');
  const s=lib.space(id);
  s.busy=(s.busy||0)+1;
  try{
    if(operator&&['history-apply','collect','approve','review-batch','review-undo','review-grant','review-grant-revoke','evidence-candidate','manual','distill','card-discover','card-dismiss','card-rename','undoCard','undo','reject'].includes(op)){
      requireOk(isWorkbench(ctx),'请在当前工作台核对并确认该操作');
    }
    if(op==='outreach'){
      requireOk(operator,'当前只读');
      return configureOutreach(s,a,ctx);
    }
    if(op==='summary'&&operator)return {...summary(s,true),env:ctx.simulation?{isolated:true,path:s.file,label:'隔离试用 · 不会写入正式库'}:undefined,destination:destination(s,ctx),destinations:destinations(s,ctx)};
    return await handle(s,op,a,{operator,embedded,signal,sessionId})
  }
  finally{s.busy--;lib.trim()}
}
async function handle(s,op,a,{operator,embedded,signal,sessionId}){
  const lib=s.library;
  switch(op){
    case 'lookup':{
      const q=String(a.q||'').slice(0,80);
      const filters=["status IN ('active','fixed','deep')","(json_extract(data,'$.until') IS NULL OR json_extract(data,'$.until')>unixepoch())"];
      if(a.share)filters.push("kind IN ('fact','preference','lesson','experience','knowledge','passage')");
      if(a.distill)filters.push("kind IN ('experience','fact','preference','knowledge','lesson','hypothesis') AND json_extract(data,'$.zone')='memory' AND coalesce(json_extract(data,'$.conflict'),0)=0 AND coalesce(json_extract(data,'$.truth'),'') NOT IN ('disputed','inference')");
      filters.push("instr(lower(json_extract(data,'$.claim')||' '||substr(json_extract(data,'$.body'),1,2000)),lower(?))");
      const rows=s.list(filters.join(' AND ')+' ORDER BY at DESC,id LIMIT 80',q);
      return rows.filter(x=>s.current(x)&&!s.disputed(x))
        .map(x=>({id:x.id,claim:x.claim.slice(0,96),version:x.version,kind:x.kind}));
    }
    case 'adaptive':return adaptive(s);
    case 'summary':return summary(s,operator);
    case 'diary':return diary(s,a);
    case 'list':return entries(s,a);
    case 'detail':return detail(s,a.id);
    case 'link-candidates':return links(s,a.q);
    case 'connections':return connections(s,a);
    case 'graph-state':return s.one('SELECT n rev,unixepoch() AS now FROM graph_revision');
    case 'graph':return queryGraph(s,a,embedded,signal);
    case 'evidence-preview':return evidencePreview(s,a);
    case 'search':return recall(s,a.q,{from:a.from,to:a.to,signal,includeEvidence:true,origin:'workbench'});
    case 'preview':return {awareness:awareness(s),...preview(s),picks:deep(s),batches:s.rows("SELECT * FROM audit WHERE op IN ('replay','undo-replay') ORDER BY seq DESC LIMIT 16")};
    case 'growth':return {...progress(s),insights:insights(s)};
    case 'review':return {turns:s.get('turnReceipts',[]),plans:plans(s),events:s.rows('SELECT seq,payload FROM events ORDER BY seq DESC LIMIT 40').map(e=>({seq:e.seq,...JSON.parse(e.payload)})),
      receipts:s.rows("SELECT payload FROM events WHERE id LIKE 'send:%' ORDER BY seq DESC LIMIT 25").map(e=>JSON.parse(e.payload)).filter(e=>e.result.shown.length).map(e=>{
        if(!operator||!e.result.experiment)return e;
        e.rated=!!s.get('rated:'+e.task);
        e.labels=e.result.experiment.options.map(id=>{
          const x=s.item(id);
          return x?.version===e.result.shown.find(o=>o.id===id)?.version&&s.current(x)&&!s.disputed(x)?x.claim.slice(0,48):null;
        });
        return e;
      })};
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
    case 'review-inbox':return {...inbox(s),delegations:listGrants(s)};
    case 'review-batch':return reviewBatch(s,a.items);
    case 'review-undo-preview':return undoReviewPreview(s,a);
    case 'review-undo':return undoReview(s,a);
    case 'review-grant':return issueGrant(s,{...a,sessionId});
    case 'review-grant-revoke':return revokeGrant(s,a);
    case 'evidence-candidate':{
      requireOk(operator,'仅可在工作台提交待核候选');
      return createEvidenceCandidate(s,a,operator?'workbench':'agent');
    }
    case 'card-discover':return discoverCards(s);
    case 'card-rename':case 'card-dismiss':return reviewDrafts(s,a.items,op==='card-rename');
    case 'card-preview':{
      const p=cardPreview(s,a.ids,a.topic,a.replace);
      return {...p,evidence:p.evidence.map(r=>{
        const x=s.item(r.id);
        return {...r,claim:x.claim,body:x.body,reviewState:reviewInfo(s,x).reviewState};
      })};
    }
    case 'manual':return manual(s,a);
    case 'lifecycle':return lifecycle(s,a);
    case 'save-copy':return saveCopy(s,a.confirm);
    case 'service':return service(s,a.enabled);
    case 'inventory':return inventory(s,signal);
    case 'health':return health(s);
    case 'diary-config':return configureDiary(s,a);
    case 'diary-schedule':return scheduleDay(s,a);
    case 'diary-history':return history(s,a);
    case 'diary-export':return exportChanges(s,a.day);
    case 'services':return serviceOptions(s);
    case 'diary-note':return reviseDay(s,a);
    case 'adapt':return adaptive(s,a.confirm);
    case 'attention':return saveAttention(s,a,attention,choices);
    case 'explore':{
      requireOk(typeof a.enabled==='boolean','请明确选择是否允许自动查询');
      if(!a.enabled)s.gate?.interrupt?.();
      s.log('explore',s.id,{enabled:a.enabled});return s.set('explore',a.enabled);
    }
    case 'catalogue':return investigate(s,a.topic,signal);
    case 'suggest-links':return proposeLinks(s,a);
    case 'review-link':return reviewLink(s,a);
    case 'partitions':return partitions(s);
    case 'withdraw-document':return withdrawDocument(s,a);
    case 'import-inbox':return s.get('import-review',[]);
    case 'import-review':return reviewImport(s,a);
    case 'topic-label':return classify(s,a);
    case 'history-at':return chronicle(s,a);
    case 'lineage':return lineage(s,a.id);
    case 'collect':return configureCapture(s,a);
    case 'history-preview':return historyBatch(s);
    case 'history-apply':requireOk(typeof a.stamp==='string','缺少预览');return historyBatch(s,a.stamp);
    case 'withdraw-capture':return withdrawCapture(s,a.id,a.version);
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
    case 'approve':return execute(s,a.id,'reviewer',undefined,true);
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
    case 'distill':return distill(s,a.ids,a.topic,{approve:a.approve===true,stamp:a.stamp,replace:a.replace});
    case 'goal':return goals(s,a.text);
    case 'undoCard':return undoCard(s,a);
    case 'docs':return importBatch(s,a.files);
    case 'permit':return {id:permit(s,a)};
    case 'revoke':revoke(s,a.id);return {ok:true};
    case 'config':return configure(lib,s,a.patch,!!a.global,a.reset,a.expectedRev);
    case 'connection':{
      const {tokens,ms,vectors}=await embed(['独立连接测试'],settings(s).resources,signal);
      return {tokens,ms,dimensions:vectors[0].length};
    }
    case 'fill-vectors':return refresh(s,{signal});
    case 'rebuild':return rebuild(s,{signal});
    default:throw Error('未知操作');
  }
}
