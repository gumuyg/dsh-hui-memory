import {now,requireOk,ref,available,uid} from './db.mjs';
import {cardPreview} from './brain.mjs';
import {canPerform} from './checks.mjs';
import {plans} from './evolution.mjs';
import {quota} from './growth.mjs';
import {links} from './topics.mjs';
import {primary} from './memory.mjs';
import {unsuitable} from './meaning.mjs';

// 当前是否真的能参与自动参考（不含参考开关、审批或依据有效性）。
function eligible(s, x) {
  if (x.zone !== 'memory' || x.kind === 'core' || x.conflict || x.truth === 'inference' ||
      !s.current(x) || s.disputed(x) || unsuitable(x, now())) return false;
  const o = s.get('attention', {});
  if (x.kind === 'preference') return o.context !== false && o.preferences !== false;
  if (x.kind === 'card') return o.context !== false && o.cards !== false;
  if (x.kind === 'goal') return o.goals !== false;
  return o.context !== false;
}

function assess(s,x,action,version){
  let reason=canPerform(s,x,action,version),preview;
  if(!reason&&action==='approve-card'){
    if(s.current(x))reason='当前版本已核准';
    else if(!x.evidence.length||x.evidence.some(r=>!s.sameEvidence(s.item(r.id),r)))reason='依据已变化，请重新提炼';
    else{
      try{
        preview=cardPreview(s,x.evidence.map(e=>e.id),x.claim);
        reason=preview.reason||(preview.id!==x.id||preview.body!==x.body?'正文与完整依据不符，请重新提炼':'');
      }catch(e){reason=e.message}
    }
  }
  return {allowed:!reason,reason,action,preview};
}
export function reviewInfo(s,x){
  const mark=s.approval(x);
  const card=x.kind==='card'&&x.source==='extract';
  const local=x.zone==='memory'&&(card||primary.includes(x.kind))&&!x.extra.stage;
  const staleApproved=card&&mark&&!s.current(x);
  const candidate=local&&(!mark||staleApproved)&&
    (x.status==='pending'||(x.source==='reviewer'||card)&&available(x));
  const action=candidate?(card?'approve-card':x.status==='pending'?'confirm':'ratify'):null;
  const {allowed=false,reason=''}=action?assess(s,x,action,x.version):{};
  const reviewState=mark&&!staleApproved?(mark.action==='ratify'?'ratified':'approved'):
    candidate?(
      x.conflict?'conflict':
      x.status==='pending'?'pending':
      card?(allowed?'recheck':'stale'):'historical'
    ):null;
  const undoable=!!mark&&mark.version===x.version&&['confirm','ratify','approve-card'].includes(mark.action);
  return {action,allowed,reason,reviewState,eligible:eligible(s,x),undoable};
}
export function recentTraces(s){
  const last=s.get('traceIndex',-1);
  return last<0?[]:Array.from({length:24},(_,i)=>s.get('trace:'+((last-i+24)%24))).filter(Boolean);
}
export function inbox(s){
  const memories=[],cards=[];
  for(const x of s.list("json_extract(data,'$.zone')='memory' AND (status='pending' OR (status IN ('active','deep','fixed') AND json_extract(data,'$.source') IN ('reviewer','extract'))) ORDER BY rowid DESC")){
    const info=reviewInfo(s,x);
    if(info.action)(info.action==='approve-card'?cards:memories).push({...x,...info});
  }
  const traces=recentTraces(s);
  return {memories,cards,quota:quota(s),traces,plans:plans(s).filter(p=>p.state==='pending'),suggestions:links(s).filter(x=>x.state==='pending')};
}
export function reviewBatch(s,items,actor='workbench',grant=null){
  requireOk(Array.isArray(items)&&items.length>0&&items.length<=50,'请选择 1–50 项');
  return {results:items.map(({id,version,action})=>{
    try{return s.atomic(()=>{
      requireOk(['confirm','ratify','approve-card'].includes(action),'不支持的审核动作');
      requireOk(typeof id==='string'&&id&&Number.isSafeInteger(version)&&version>0,'审核项无效');
      const x=s.item(id),{reason}=assess(s,x,action,version);
      requireOk(!reason,reason);
      const patch=action==='confirm'?{status:'active',truth:'reported',source:'reviewer'}:action==='ratify'?{}:{status:'active'};
      const y=s.update(id,version,patch,'review-'+action);
      s.approveVersion(y,action,actor,grant);
      s.event('memory','reviewed',y,{action,before:ref(x),actor,grant});
      return {id,version:y.version,ok:true,reason:''};
    })}catch(e){
      s.log('review-blocked',String(id),{action,version,reason:e.message});
      return {id,version,ok:false,reason:e.message};
    }
  })};
}
export function undoReviewPreview(s,{id,version}={}){
  requireOk(typeof id==='string'&&id&&Number.isSafeInteger(version)&&version>0,'缺少对象或版本');
  const x=s.item(id);
  requireOk(x,'对象不存在或版本已变化，请刷新');
  requireOk(version<=x.version,'对象版本无效');
  const raw=s.get('approved:'+id);
  requireOk(raw&&['confirm','ratify','approve-card'].includes(raw.action),'没有可撤销的核准');
  const mode=s.approval(x)?'restore':'keep-changes';
  const prior=s.item(id,raw.version-1);
  const before={claim:prior?.claim??'',body:prior?.body??'',status:prior?.status??'(无历史版本)',version:raw.version-1};
  const after={claim:x.claim,body:x.body,status:x.status,version:x.version};
  const changed=before.body!==after.body||before.claim!==after.claim||before.status!==after.status;
  const downstream=[];
  for(const c of s.list("kind='card'")){
    if(!Array.isArray(c.evidence)||!c.evidence.some(r=>r.id===id))continue;
    downstream.push({id:c.id,kind:c.kind,claim:c.claim,version:c.version,status:c.status,current:!!s.current(c),
      impact:mode==='restore'?'恢复审核前状态会写入新版本（reason=review-undo），引用本记录的主题卡将失效，需要时重新提炼。'
        :'仅撤销核准标记、不改当前版本；引用本记录的已核准内容保持原样（有其他修改时仍以各自校验为准）。'});
    if(downstream.length>=12)break;
  }
  return {id,version:x.version,mode,canUndo:true,
    approval:{action:raw.action,version:raw.version,actor:raw.actor,at:raw.at,grant:raw.grant||null},
    downstream,diff:{changed,before,after},
    note:mode==='restore'?'将恢复审核前的状态并写入新版本':'审核后已有后续修改；不会覆盖新版本，仅撤销核准标记并保留当前正文'};
}
export function undoReview(s,{id,version,keepChanges=false}={}){
  return s.atomic(()=>{
    const x=s.item(id);
    requireOk(x?.version===version,'对象不存在或版本已变化，请刷新');
    const raw=s.get('approved:'+id);
    if(keepChanges){
      requireOk(raw&&['confirm','ratify','approve-card'].includes(raw.action),'没有可撤销的核准');
      requireOk(!s.approval(x),'当前版本没有后续修改；请使用普通撤销');
      s.run('DELETE FROM state WHERE key=?','approved:'+id);
      s.log('review-undo',id,{approval:raw,before:ref(x),after:ref(x),keepChanges:true});
      s.event('memory','review-undone',x,{action:raw.action,keepChanges:true,grant:raw.grant||null});
      return x;
    }
    const r=s.approval(x);
    requireOk(r?.version===version&&['confirm','ratify','approve-card'].includes(r.action),'该审核已变化或不能撤销');
    const old=s.item(id,version-1);
    const y=s.update(id,version,{...old,status:r.action==='approve-card'?'pending':old.status},'review-undo');
    s.log('review-undo',id,{before:r,after:ref(y),at:now()});
    return y;
  });
}

// ── 受控代办：只有主人在可信工作台签发的限时/限次委托，模型工具才能代审。──
// 授权绑定当前会话、库/空间、明确对象版本与动作；不含改写正文、人格、授权与跨库。
export const DELEGATE_ACTIONS=['confirm','ratify','approve-card'];
const GRANTS_KEY='reviewGrants';
const grantsOf=s=>{const list=s.get(GRANTS_KEY,[]);return Array.isArray(list)?list:[]};
const saveGrants=(s,list)=>s.set(GRANTS_KEY,list);
const grantView=g=>{
  const remaining=Math.max(0,g.count-g.used),expired=g.expiresAt<=now();
  return {id:g.id,sessionHint:String(g.sessionId||'').slice(0,8),count:g.count,used:g.used,remaining,
    expiresAt:g.expiresAt,createdAt:g.createdAt,actions:g.actions,targetCount:g.targets.length,
    targets:g.targets,revoked:!!g.revoked,revokedAt:g.revokedAt||null,expired,
    state:g.revoked?'revoked':expired?'expired':remaining>0?'active':'exhausted'};
};
export function listGrants(s,{sessionId,sessionOnly=false}={}){
  const list=grantsOf(s);
  return (sessionOnly?list.filter(g=>g.sessionId===sessionId):list).map(grantView);
}
export function issueGrant(s,{targets,count,ttlSeconds,sessionId}={}){
  requireOk(typeof sessionId==='string'&&sessionId,'请先让工作台跟随当前对话并绑定会话，再签发委托');
  requireOk(Array.isArray(targets)&&targets.length>0&&targets.length<=50,'请选择 1–50 个受控代办对象');
  const seen=new Set(),clean=[];
  for(const item of targets){
    requireOk(item&&typeof item.id==='string'&&Number.isSafeInteger(item.version)&&item.version>0&&DELEGATE_ACTIONS.includes(item.action),'委托对象或动作无效');
    const key=item.id+'|'+item.version+'|'+item.action;
    if(seen.has(key))continue;
    seen.add(key);
    const x=s.item(item.id);
    requireOk(x&&x.version===item.version,'对象版本已变化，请刷新后再选择');
    const info=reviewInfo(s,x);
    requireOk(info.action===item.action&&info.allowed===true,'所选对象当前不可执行该动作：'+(info.reason||'请刷新'));
    if(item.action==='approve-card')requireOk(x.kind==='card'&&x.source==='extract','仅可委托明确列出的待核主题卡');
    else requireOk(x.kind!=='card'&&primary.includes(x.kind)&&x.zone==='memory','仅可委托普通本地记忆的确认或追认');
    clean.push({id:item.id,version:item.version,action:item.action,kind:x.kind});
  }
  requireOk(clean.length,'委托对象无效');
  const n=Number.isSafeInteger(count)?count:clean.length;
  requireOk(n>=1&&n<=clean.length,'委托次数应在 1–'+clean.length+' 之间');
  const ttl=Number.isSafeInteger(ttlSeconds)?ttlSeconds:3600;
  requireOk(ttl>=60&&ttl<=86400,'委托有效期应在 60 秒–24 小时之间');
  const t=now(),library=s.library.key||'local';
  const grant={id:uid(),library,space:s.id,sessionId,count:n,used:0,actions:[...new Set(clean.map(x=>x.action))],
    targets:clean,expiresAt:t+ttl,revoked:false,createdAt:t,createdBy:'workbench'};
  saveGrants(s,[...grantsOf(s),grant]);
  s.log('review-grant',grant.id,{library,space:s.id,sessionHint:sessionId.slice(0,8),targets:clean.length,count:n,expiresAt:grant.expiresAt});
  s.event('memory','delegation-granted',null,{grantId:grant.id,count:n,targets:clean.length,expiresAt:grant.expiresAt});
  return grantView(grant);
}
export function revokeGrant(s,{id}={}){
  const list=grantsOf(s),g=list.find(x=>x.id===id);
  requireOk(g,'未找到该委托授权');
  if(!g.revoked){g.revoked=true;g.revokedAt=now();saveGrants(s,list);s.log('review-grant-revoke',g.id,{at:g.revokedAt});}
  return grantView(g);
}
export function delegatedReview(s,{grantId,items,sessionId}={}){
  requireOk(typeof grantId==='string'&&grantId&&Array.isArray(items)&&items.length>0&&items.length<=50,'请提供委托编号与 1–50 个审核项');
  return s.atomic(()=>{
    const list=grantsOf(s),g=list.find(x=>x.id===grantId);
    requireOk(g,'未找到该委托授权');
    requireOk(!g.revoked,'该委托已撤销');
    requireOk(g.expiresAt>now(),'该委托已过期');
    requireOk(typeof sessionId==='string'&&g.sessionId===sessionId,'该委托不属于当前会话');
    requireOk((g.library||'local')===(s.library.key||'local')&&g.space===s.id,'该委托不属于当前库或空间');
    let remaining=g.count-g.used;
    requireOk(remaining>0,'该委托次数已用完');
    const results=new Array(items.length),run=[],runIdx=[];
    for(let i=0;i<items.length;i++){
      const it=items[i];
      const covered=it&&g.targets.some(x=>x.id===it.id&&x.version===it.version&&x.action===it.action);
      if(!covered){results[i]={id:it?.id,version:it?.version,ok:false,reason:'不在本次委托授权范围或版本/动作不符'};continue;}
      if(remaining<=0){results[i]={id:it.id,version:it.version,ok:false,reason:'本次委托可用次数已用完'};continue;}
      remaining--;run.push({id:it.id,version:it.version,action:it.action});runIdx.push(i);
    }
    if(run.length){
      const out=reviewBatch(s,run,'agent_delegated',g.id);
      let successes=0;
      out.results.forEach((r,k)=>{results[runIdx[k]]=r;if(r.ok)successes++;});
      if(successes){g.used+=successes;saveGrants(s,list);}
      s.log('delegation-use',g.id,{sessionHint:sessionId.slice(0,8),granted:run.length,successes,used:g.used,count:g.count});
      s.event('memory','delegation-used',null,{grantId:g.id,requested:run.length,successes});
    }
    return {grantId:g.id,remaining:Math.max(0,g.count-g.used),count:g.count,used:g.used,expiresAt:g.expiresAt,results};
  });
}
