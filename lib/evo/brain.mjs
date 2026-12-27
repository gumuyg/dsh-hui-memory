import {now,ref,hash,requireOk} from './db.mjs';
import {settings} from './options.mjs';
import {deep} from './replay.mjs';
import {primary} from './memory.mjs';

export function distill(s,ids,topic){
  return s.atomic(()=>{
    requireOk(Array.isArray(ids)&&ids.length&&ids.length<=12,'请选择 1–12 条依据');
    const entries=[...new Set(ids)].map(id=>s.item(id));
    requireOk(entries.every(x=>s.current(x)&&!x.conflict&&x.zone==='memory'&&primary.includes(x.kind)&&!['disputed','inference'].includes(x.truth)),'只有可核实的本地记忆可提炼');
    const claim=(topic||entries[0].claim).trim().slice(0,80);
    requireOk(claim,'主题不能为空');
    const id='card-'+hash(claim).slice(0,20),old=s.item(id);
    requireOk(!old||old.status!=='archived','已归档的卡片须先人工恢复');
    const all=new Map(entries.map(x=>[x.id,x]));
    if(old)for(const r of old.evidence){
      const x=s.item(r.id);
      if(!all.has(r.id)&&s.sameEvidence(x,r)&&s.current(x)&&!x.conflict&&all.size<12)all.set(x.id,x);
    }
    const cfg=settings(s).brain,items=[...all.values()].sort((a,b)=>b.importance-a.importance||a.id.localeCompare(b.id));
    const evidence=items.map(x=>ref(x,'原文开头')),body=[...new Set(items.map(x=>x.body.slice(0,70)))].join(' / ');
    const confidence=Math.min(...items.map(x=>x.confidence));
    const historical=items.some(x=>x.extra?.historical);
    const extra={...old?.extra};
    if(historical){extra.historical=true;extra.scope={tense:'past'}}
    else if(extra.historical){delete extra.historical;delete extra.scope}
    const fields={claim,body,evidence,extra,source:'extract',truth:'reported',confidence,
      importance:Math.max(...items.map(x=>x.importance)),until:now()+86400*cfg.days,
      status:confidence>=cfg.threshold?'active':'pending',conflict:false};
    if(old&&!!old.extra.historical===historical&&old.body===body&&s.current(old)&&old.status===fields.status&&old.evidence.length===items.length&&items.every(x=>old.evidence.some(r=>s.sameEvidence(x,r))))return old;
    const x=old?s.update(id,old.version,fields,'distill'):s.add({...fields,id,kind:'card'},'distill');
    for(const r of evidence)s.link(id,r.id,'依据',1,[r]);
    s.event('brain','card',x,{count:evidence.length});return x;
  });
}
export function deepReplay(s){
  return s.atomic(()=>{
    const picks=deep(s),cards=[],issues=[];
    for(const p of picks){
      const x=s.item(p.id);
      if(x.conflict||p.feedback<0){
        issues.push(x.id);s.event('brain','conflict',x,{feedback:p.feedback},'','review:'+hash([x.id,x.version,p.feedback]));continue;
      }
      if((p.feedback>0||x.status==='fixed')&&x.confidence>=settings(s).brain.threshold&&!['inference','disputed'].includes(x.truth)){
        const card=s.item('card-'+hash(x.claim.trim().slice(0,80)).slice(0,20));
        if(card?.status!=='archived')cards.push(ref(distill(s,[x.id])));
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
    const y=s.update(id,version,prior||{status:'archived'},'撤销提炼');
    s.event('brain','undo',y);return y;
  });
}

