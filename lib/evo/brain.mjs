import {now,ref,hash,requireOk} from './db.mjs';
import {settings} from './options.mjs';
import {deep} from './replay.mjs';
import {primary} from './memory.mjs';

import {cardBytes,cardLimit,cardRows} from './card-format.mjs';

export function sourceReady(s,x){
  return !!x&&x.zone==='memory'&&primary.includes(x.kind)&&!x.extra.stage&&s.current(x)&&
    !s.disputed(x)&&x.truth!=='inference'&&(!!s.approval(x)||x.source==='operator'&&x.confidence>=settings(s).brain.threshold);
}
export function cardPreview(s,ids,topic,replace){
  requireOk(Array.isArray(ids)&&ids.length&&ids.length<=12&&ids.every(id=>typeof id==='string'),'请选择 1–12 条依据');
  const all=new Map(ids.map(id=>[id,s.item(id)]));
  const claim=(topic||all.values().next().value?.claim||'').trim();
  requireOk(claim&&claim.length<=80,'主题名应为 1–80 字');
  const id='card-'+hash(claim).slice(0,20),old=s.item(id);
  requireOk(!old||old.kind==='card'&&old.zone==='memory'&&old.status!=='archived','同名卡不可用，请先核对或恢复');
  const editing=replace?editableCard(s,replace):null;
  requireOk(!editing||!old||editing.id===id,'已有同名卡，请换一个标题');
  for(const r of editing?[]:old?.evidence||[]){
    const x=s.item(r.id);
    if(!all.has(r.id)&&s.sameEvidence(x,r)&&s.current(x)&&!s.disputed(x))all.set(x.id,x);
  }
  const items=[...all.values()];
  requireOk(items.every(x=>x&&s.current(x)&&!s.disputed(x)&&x.zone==='memory'&&primary.includes(x.kind)&&!x.extra.stage&&x.truth!=='inference'),'只有可核实的本地记忆可提炼');
  items.sort((a,b)=>b.importance-a.importance||a.id.localeCompare(b.id));
  const evidence=items.map(x=>ref(x,'完整正文')),body=cardRows(items).join(' / ');
  const bytes=cardBytes({claim,body}),limit=cardLimit;
  const missing=items.filter(x=>!sourceReady(s,x)).map(x=>x.id);
  const reason=items.length>12?'合并后超过 12 条依据，请拆卡':bytes>limit?'完整卡片需 '+bytes+' B，超过 '+limit+' B，请拆卡或精简原文':
    missing.length?'请先追认或核准来源 '+missing.join('、'):'';
  const stamp=hash([s.library.key||s.library.home,s.id,claim,old?.version,editing?.id,editing?.version,items.map(x=>[x.version,s.reviewDigest(x)]),missing]);
  const prior=editing||old;
  const previous=prior?(()=>{
    const oldIds=new Set(prior.evidence.map(r=>r.id)),newIds=new Set(evidence.map(r=>r.id));
    return {...prior,
      added:evidence.filter(r=>!oldIds.has(r.id)).map(r=>r.id),
      removed:prior.evidence.filter(r=>!newIds.has(r.id)).map(r=>r.id)};
  })():null;
  return {id,claim,body,bytes,limit,evidence,previous,stamp,allowed:!reason,reason,missing,
    historical:items.some(x=>x.extra.historical),importance:Math.max(...items.map(x=>x.importance)),confidence:Math.min(...items.map(x=>x.confidence))};
}
export function distill(s,ids,topic,decision){
  return s.atomic(()=>{
    const p=cardPreview(s,ids,topic,decision?.replace);
    const {id,claim,body,evidence,confidence,importance,previous}=p;
    const old=previous?.id===id?previous:null;
    requireOk(p.bytes<=p.limit&&evidence.length<=12,p.reason);
    if(decision?.replace||decision?.stamp)requireOk(decision.stamp===p.stamp,'选择或依据已更新，请刷新预览');
    if(decision?.approve)requireOk(decision.stamp===p.stamp&&p.allowed,p.reason||'预览已变化，请重新确认');
    if(decision?.replace&&!old)s.update(previous.id,previous.version,{status:'archived'},'card-rename');
    const active=p.allowed&&decision?.approve===true;
    if(old&&old.body===body&&s.current(old)&&old.evidence.length===evidence.length&&evidence.every(r=>old.evidence.some(e=>s.sameEvidence(s.item(r.id),e))))return old;
    requireOk(!old||!s.current(old)||active,'已有生效卡，合并前请先预览并确认');
    const extra={...old?.extra};
    if(p.historical){extra.historical=true;extra.scope={tense:'past'}}
    else if(extra.historical){delete extra.historical;delete extra.scope}
    const fields={claim,body,evidence,extra,source:'extract',truth:'reported',confidence,importance,
      until:now()+86400*settings(s).brain.days,status:active?'active':'pending',conflict:false};
    const x=old?s.update(id,old.version,fields,'distill'):s.add({...fields,id,kind:'card'},'distill');
    if(active)s.approveVersion(x,'distill');
    if(old)s.run("DELETE FROM edges WHERE src=? AND kind='依据'",id);
    for(const r of evidence)s.link(id,r.id,'依据',1,[r]);
    s.event('brain','card',x,{count:evidence.length});return x;
  });
}
// 只处理本空间的草稿或因依据变化而失效的卡，不能借改名覆盖别的卡。
function editableCard(s,{id,version}){
  const x=s.item(id);
  requireOk(x&&x.version===version&&x.kind==='card'&&x.source==='extract'&&x.zone==='memory'&&
    !x.extra.stage&&['pending','active','deep','fixed'].includes(x.status)&&!s.current(x),'主题卡已生效或版本变化，请刷新');
  return x;
}
export function reviewDrafts(s,items,rename=false){
  requireOk(Array.isArray(items)&&items.length&&items.length<=50,'请选择 1–50 张待核主题卡');
  return s.atomic(()=>{
    let changed=0;
    for(const item of items){
      const x=editableCard(s,item);
      if(rename){
        const title=typeof item.title==='string'&&item.title.trim();
        requireOk(title&&title.length<=80,'请输入 1–80 字的标题');
        if(title===x.claim)continue;
        const ids=x.evidence.map(e=>e.id);
        const p=cardPreview(s,ids,title,item);
        requireOk(x.status==='pending'&&p.body===x.body&&x.evidence.every(e=>s.sameEvidence(s.item(e.id),e)),'依据已变化，请单独修改并预览');
        distill(s,ids,title,{stamp:p.stamp,replace:item});
        changed++;
        continue;
      }
      const y=s.update(x.id,x.version,{status:'archived'},'card-dismiss');
      s.log('card-dismiss',x.id,{version:y.version,actor:'workbench'});
    }
    return rename?{changed}:{dismissed:items.length};
  });
}

// 已有卡即使标题不同也算覆盖。保留归档和驳回历史，防止用同一依据反复提案。
function coveredSources(s){
  return new Set(s.list("kind='card' AND json_extract(data,'$.zone')='memory'").flatMap(c=>c.evidence.map(e=>e.id)));
}
function suggestCard(s,x,covered){
  if(covered.has(x.id)||x.extra.stage||s.disputed(x)||x.truth==='inference'||!s.current(x))return;
  const title=x.claim.trim().split(/[：:]/,1)[0].trim()||x.claim.trim();
  if(!title||title.length>80||s.item('card-'+hash(title).slice(0,20))||cardBytes({claim:title,body:x.body})>cardLimit)return;
  const card=distill(s,[x.id],title,{approve:false});
  s.log('card-proposal',card.id,{actor:'rule',version:card.version});
  return ref(card);
}
export function discoverCards(s){
  return s.atomic(()=>{
    const covered=coveredSources(s),limit=settings(s).replay.limit;
    let created=0;
    const rows=s.rows(`SELECT substr(key,10) id FROM state WHERE key GLOB 'approved:*' ORDER BY rowid DESC`);
    for(const {id} of rows){
      if(covered.has(id))continue;
      const x=s.item(id);
      if(!x||x.zone!=='memory'||!primary.includes(x.kind)||!s.approval(x))continue;
      if(s.one("SELECT sum(signal) total FROM feedback WHERE object=? AND source='user'",id).total<0)continue;
      if(suggestCard(s,x,covered)&&++created>=limit)break;
    }
    return {created};
  });
}
export function deepReplay(s){
  return s.atomic(()=>{
    const picks=deep(s),cards=[],issues=[],covered=coveredSources(s),threshold=settings(s).brain.threshold;
    for(const p of picks){
      const x=s.item(p.id);
      if(x.conflict||p.feedback<0){
        issues.push(x.id);s.event('brain','conflict',x,{feedback:p.feedback},'','review:'+hash([x.id,x.version,p.feedback]));continue;
      }
      if(s.approval(x)||(p.feedback>0||x.status==='fixed')&&x.confidence>=threshold){
        const card=suggestCard(s,x,covered);
        if(card)cards.push(card);
      }
    }
    s.set('deepRound',s.get('deepRound',0)+1);
    s.event('replay','deep-review',null,{cards,issues});return {picks,cards,issues};
  });
}
export function goals(s,text){
  requireOk(typeof text==='string'&&text.trim()&&text.length<=500,'目标内容无效');
  return s.atomic(()=>{
    const x=s.add({kind:'goal',claim:text,body:text,truth:'reported',importance:1});
    s.event('brain','goal',x);return x;
  });
}
export function undoCard(s,{id,version}){
  return s.atomic(()=>{
    const x=s.item(id);
    requireOk(x?.kind==='card'&&x.version===version,'主题卡版本不符');
    const prior=s.item(id,version-1);
    requireOk(s.one('SELECT reason FROM versions WHERE id=? AND version=?',id,version)?.reason==='distill','仅可撤销最后一次提炼');
    const y=s.update(id,version,prior?{...prior,status:'pending'}:{status:'archived'},'撤销提炼');
    s.event('brain','undo',y);return y;
  });
}
