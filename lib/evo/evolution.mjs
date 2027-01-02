import {safeError} from './safe.mjs';
import {canPerform} from './checks.mjs';
import {cardRows} from './card-format.mjs';
import {reserve,budget,quota,rollbackSkill} from './growth.mjs';
import {evolveTopic} from './extract.mjs';
import {object,string} from './provider.mjs';
import {now,uid,ref,hash,requireOk,clamp} from './db.mjs';
import {settings} from './options.mjs';
import {revise} from './memory.mjs';
import {rank} from './recall.mjs';

export function feedback(s,{task,object,signal,query='',source='user'}){
  return s.atomic(()=>{
    const receipt=s.one('SELECT payload FROM events WHERE id=?','send:'+task);
    const x=s.item(object);
    requireOk(['user','test'].includes(source)&&typeof query==='string'&&query.length<=512&&[1,-1].includes(signal),'反馈来源、信号或对照问题不符');
    const r=receipt&&JSON.parse(receipt.payload).result.shown.find(a=>a.id===object);
    requireOk(r&&s.sameEvidence(x,r)&&s.current(x),'未交付、非本地或已变化的对象');
    const saved=s.run('INSERT OR IGNORE INTO feedback(task,object,version,source,signal,at) VALUES (?,?,?,?,?,?)',task,object,x.version,source,signal,now()).changes;
    if(saved){
      s.event('recall',signal>0?'used':'wrong',x,{source,signal,query},task,'feedback:'+hash([task,object]));
      const experiment=JSON.parse(receipt.payload).result.experiment;
      const skill=experiment?.stage==='shadow'?null:experiment?.skill;
      if(signal<0&&skill&&s.get('live')===skill)rollbackSkill(s,skill,'独立任务标记误召');
      const active=s.get('applied:'+x.id),p=active&&get(s,active.id);
      const delivery=s.one('SELECT seq FROM events WHERE id=?','send:'+task);
      if(p?.state==='done'&&delivery.seq>active.seq&&s.sameEvidence(x,p.kind==='focus'?p.result:p.proof)){
        const outcome=p.outcome||{positive:0,negative:0};
        outcome[signal>0?'positive':'negative']++;
        p.outcome=outcome;save(s,p);s.event('reflection','observed',x,{plan:p.id,signal,source},task);
        if(signal<0&&p.actor==='rule'){
          controls(s,{ids:[]});
          if(source==='user'){
            try{const done=undo(s,p.id);done.automaticRollback=true;save(s,done)}catch{s.log('manual-rollback',p.id,{why:'版本发生变化，保护现版'})}
          }
        }
      }
    }
    return {saved};
  });
}
export const plans=s=>s.rows('SELECT data FROM plans ORDER BY rowid DESC LIMIT 80').map(r=>JSON.parse(r.data));
const get=(s,id)=>JSON.parse(s.one('SELECT data FROM plans WHERE id=?',id)?.data||'null');
const save=(s,p)=>{s.run('INSERT OR REPLACE INTO plans VALUES(?,?)',p.id,JSON.stringify(p));return p};
const weight=(s,id)=>Object.hasOwn(s.get('weights',{}),id)?s.get('weights')[id]:0;
function evaluate(s,p){
  const hits=rank(s,p.query,{local:true,asOf:p.created}),i=hits.findIndex(h=>h.item.id===p.target);
  return {position:i+1,score:i<0?0:hits[i].score,rr:i<0?0:1/(i+1)};
}
// 只改变原有摘录的顺序，禁止增删事实或由模型改写正文。
function focusPreview(s,x,q){
  if(x.kind!=='card'||!q||x.source!=='extract'||x.evidence.length<2||!ordinary(s,x))return;
  const sources=x.evidence.map(e=>s.item(e.id));
  if(sources.some(r=>!ordinary(s,r)))return;
  if(!s.approval(x))return;
  const rows=cardRows(sources);
  const position=rows.findIndex(line=>line.includes(q));
  if(position<=0||x.body!==rows.join(' / '))return;
  const after=[...rows.slice(position,position+1),...rows.slice(0,position),...rows.slice(position+1)].join(' / ');
  if(after.indexOf(q)>=x.body.indexOf(q)||Buffer.byteLength(after)!==Buffer.byteLength(x.body))return;
  return {before:x.body,after};
}
export function propose(s,{kind,target,text='',version},cause=null){
  return s.atomic(()=>{
    const x=s.item(target),rule=settings(s).reflection;
    requireOk(x&&x.version===version,'对象不存在或版本已变化');
    requireOk(['confirm','correct','core','tune','focus','classify','archive','protect','resolve'].includes(kind),'不支持的方案');
    if(kind==='tune'||kind==='focus')requireOk(cause?.module==='recall'&&['used','wrong'].includes(cause.type)&&cause.object===target,'只接受独立反馈');
    if(['correct','core','classify'].includes(kind))requireOk(typeof text==='string'&&text.trim()&&text.length<=(kind==='classify'?60:4000),'请输入有效提案');
    if(['confirm','correct'].includes(kind)){
      const reason=canPerform(s,x,kind,version);requireOk(!reason,reason);
    }
    if(kind==='resolve')requireOk(x.kind==='knowledge'&&x.zone!=='memory'&&x.conflict&&s.current(x),'请选择待核实的资料主张');
    if(kind==='classify')requireOk(['memory','work','code','lang','life','mood','plan','study','person','other'].includes(text),'未知分区');
    if(kind==='core')requireOk(['core','experience','fact','goal','preference'].includes(x.kind)&&x.zone==='memory'&&s.current(x)&&!x.conflict&&x.truth!=='inference','人格建议需引用有效本地依据');
    const p={id:uid(),kind,target,version,text,epoch:s.get('epoch',0),created:now(),expires:now()+rule.ttl,state:'pending',
      proof:ref(x),event:cause?.id||'',preview:{before:x.body.slice(0,600),after:text||kind}};
    if(kind==='focus'){
      p.query=cause.result.query;p.sign=cause.result.signal;
      p.preview=focusPreview(s,x,p.query);
      requireOk(p.sign===1&&p.preview,'主题卡缺少可验证的原文');
      p.baseline={position:x.body.indexOf(p.query)+1};
    }
    if(kind==='tune'){
      p.query=cause.result.query;p.sign=cause.result.signal;
      const before=weight(s,x.id);
      p.preview={before,after:clamp(before+p.sign*.025,-.15,.15)};
      p.baseline=evaluate(s,p);
    }
    if(kind==='resolve')p.preview.after='人工采信本条原文，保留其他冲突记录待核实';
    s.log('propose',p.id,{kind,target,version});
    return save(s,p);
  });
}
const automatic=Symbol('ordinary');
export const policy=s=>s.get('auto',{mode:'ordinary'});
function ordinary(s,x){
  return x&&x.zone==='memory'&&['fact','knowledge','experience','lesson','preference','card'].includes(x.kind)&&
    ['active','deep'].includes(x.status)&&x.importance<.8&&!x.extra.historical&&!x.extra.anchored&&!s.disputed(x)&&
    x.truth!=='inference'&&s.current(x);
}
function checkSamples(s,p){
  const seen=new Set([p.query]);
  const list=[];
  for(const {payload} of s.rows("SELECT payload FROM events WHERE id LIKE 'feedback:%' ORDER BY seq DESC LIMIT 50")){
    const e=JSON.parse(payload),q=e.result.query;
    if(e.object!==p.target||!q||seen.has(q)||!s.sameEvidence(s.item(e.object),{id:e.object,version:e.version}))continue;
    seen.add(q);list.push({query:q,sign:e.result.signal});
    if(list.length>=5)break;
  }
  return list;
}
function commit(s,p,actor,verify,workbench=false){
  const x=s.item(p.target),t=now();
  requireOk(x?.version===p.version&&p.epoch===s.get('epoch',0)&&p.expires>t,'方案已过期或对象版本已变化');
  if(['confirm','correct','core'].includes(p.kind)){
    const reason=canPerform(s,x,p.kind,p.version);requireOk(!reason,reason);
  }
  if(actor!=='reviewer'){
    requireOk(!s.get('paused'),'反思已暂停');
    const q=quota(s);requireOk(q.used<q.limit,'最近 24 小时自动调整已达上限');
    const a=policy(s);
    const authorized=actor===automatic&&a?.mode==='ordinary'||actor==='rule'&&a?.expires>t&&a.ids.includes(x.id);
    requireOk(s.gate?.ready()&&p.assessment?.decision==='verify'&&authorized&&p.kind==='tune'&&ordinary(s,x),'缺少人工审核或预授权');
    const source=s.one('SELECT payload FROM events WHERE id=?',p.event);
    const event=source&&JSON.parse(source.payload);
    requireOk(event?.object===x.id&&event.result.signal===p.sign&&event.result.query===p.query&&
      s.one('SELECT 1 FROM feedback WHERE task=? AND object=? AND signal=?',event.task,x.id,p.sign),'缺少独立任务反馈');
    actor='rule';
  }
  if(p.kind==='tune'){
    requireOk(s.current(x)&&!x.conflict&&weight(s,x.id)===p.preview.before&&p.preview.before!==p.preview.after,'调权依据已失效');
    const check=evaluate(s,p);
    requireOk(p.query&&check.position&&hash(check)===hash(p.baseline),'对照样本缺失或基线已变化');
    const samples=checkSamples(s,p);
    const earlier=samples.map(a=>evaluate(s,{...p,query:a.query}));
    s.set('weights',{...s.get('weights',{}),[x.id]:p.preview.after});
    p.result=evaluate(s,p);
    requireOk((p.result.score-check.score)*p.sign>0&&(p.result.rr-check.rr)*p.sign>=0,'对照验证失败');
    p.validation=samples.map((a,i)=>({before:earlier[i].rr,after:evaluate(s,{...p,query:a.query}).rr,sign:a.sign}));
    if(actor==='rule')requireOk((p.result.rr-check.rr)*p.sign>0&&p.validation.every(v=>(v.after-v.before)*v.sign>=0),'未改善对照排名或存在回退，停止自动执行');
  }else{
    let y;
    switch(p.kind){
      case 'focus':{
        requireOk(workbench,'主题卡内容变更必须在工作台重新核准');
        const expected=focusPreview(s,x,p.query);
        requireOk(expected&&hash(expected)===hash(p.preview),'主题卡依据或顺序已变化');
        y=s.update(x.id,x.version,{body:expected.after},p.id);
        s.approveVersion(y,'focus');
        p.validation={before:p.baseline.position,after:y.body.indexOf(p.query)+1,bytes:Buffer.byteLength(y.body)};
        requireOk(p.validation.after>0&&p.validation.after<p.validation.before&&hash(x.evidence)===hash(y.evidence),'主题卡验证失败');
        break;
      }
      case 'resolve':{
        requireOk(x.conflict&&s.current(x)&&x.kind==='knowledge','冲突依据已变化');
        const other=s.list("kind='knowledge' AND json_extract(data,'$.claim')=? AND status='active'",x.claim);
        requireOk(!other.some(v=>v.id!==x.id&&v.extra.decision&&!v.conflict&&s.current(v)&&x.extra.object!==v.extra.object),'已采信冲突主张，请先撤销旧决定');
        y=s.update(x.id,x.version,{conflict:false,extra:{...x.extra,decision:p.id}},p.id);
        evolveTopic(s,x.claim,x.zone);
        break;
      }
      case 'core':
        y=x.kind==='core'?s.update(x.id,x.version,{body:p.text,claim:p.text},p.id):
          s.add({kind:'core',claim:p.text,body:p.text,truth:'reported',status:'fixed',source:'reviewer',evidence:[ref(x)]},p.id);break;
      case 'classify':y=s.update(x.id,x.version,{extra:{...x.extra,region:p.text}},'classify');break;
      case 'archive':y=s.update(x.id,x.version,{status:'archived'},p.id);break;
      case 'protect':
        requireOk(s.current(x)&&!x.conflict,'非当前记录');
        y=s.update(x.id,x.version,{status:'fixed'},p.id);break;
      default:y=revise(s,p);
    }
    if(workbench&&actor==='reviewer'&&['confirm','correct'].includes(p.kind))s.approveVersion(y,p.kind);
    p.result=ref(y);p.targetAfter=s.item(x.id).version;
    requireOk(s.item(y.id)?.version===y.version,'写后验证失败');
  }
  requireOk(!verify||verify(p)===true,'验收未通过，事务已回滚');
  p.actor=actor;p.state='done';p.applied=t;
  s.event(p.kind==='core'?'brain':'reflection','executed',x,{id:p.id,kind:p.kind});
  if(['tune','focus'].includes(p.kind))s.set('applied:'+x.id,{id:p.id,seq:s.one('SELECT max(seq) n FROM events').n});
  s.log('execute',p.id,{actor,kind:p.kind});return save(s,p);
}
export function execute(s,id,actor,verify,workbench=false){
  try{return s.atomic(()=>{
    const p=get(s,id);
    requireOk(p?.state==='pending','缺少方案或已处理');
    return commit(s,p,actor,verify,workbench);
  })}catch(e){
    s.log('blocked',String(id),{reason:safeError(e).slice(0,160)});
    throw e;
  }
}
export function reject(s,id){
  return s.atomic(()=>{
    const p=get(s,id);requireOk(p?.state==='pending','方案已处理');
    p.state='rejected';s.log('reject',id);return save(s,p);
  });
}
export function undo(s,id){
  return s.atomic(()=>{
    const p=get(s,id);
    if(p?.state==='undone'&&p.automaticRollback)return p;
    requireOk(p?.state==='done','没有可撤销的执行');
    const x=s.item(p.target);
    if(p.kind==='tune'){
      requireOk(weight(s,x.id)===p.preview.after&&x.version===p.version,'已有后续修改');
      s.set('weights',{...s.get('weights',{}),[x.id]:p.preview.before});
    }else{
      requireOk(x.version===p.targetAfter&&s.item(p.result.id).version===p.result.version,'已有后续修改');
      if(p.result.id!==p.target)s.update(p.result.id,p.result.version,{status:'archived'},'undo:'+id);
      if(p.targetAfter!==p.version){
        const old=s.item(x.id,p.version);
        s.update(x.id,x.version,p.kind==='focus'?{...old,status:'pending'}:old,'undo:'+id);
      }
    }
    if(p.kind==='resolve')evolveTopic(s,x.claim,x.zone);
    p.state='undone';s.log('undo',id);s.event('reflection','undone',x,{id});return save(s,p);
  });
}
export function controls(s,{paused,ids,expires,ordinaryMode}){
  return s.atomic(()=>{
    if(typeof paused==='boolean')s.set('paused',paused);
    if(typeof ordinaryMode==='boolean')s.set('auto',ordinaryMode?{mode:'ordinary'}:null);
    if(ids!==undefined){
      requireOk(Array.isArray(ids)&&ids.length<=32&&(!ids.length||Number.isSafeInteger(expires)&&expires>now()&&expires<=now()+604800&&ids.every(id=>s.current(s.item(id)))),'预授权需明确对象，最长七天');
      s.set('auto',ids.length?{ids,expires}:null);
    }
    const result={paused:s.get('paused',false),auto:policy(s)};
    s.log('controls',s.id,result);return result;
  });
}
const issues={wrong:'减少误召',miss:'核对召回缺口',conflict:'复核冲突证据',floor:'检查触底原因',anomaly:'检查分类与关系',degraded:'修复语义服务',stale:'更新失效证据',weak:'核验提炼质量',duplicate:'复查重复来源'};
export function reflect(s){
  const cfg=settings(s).reflection;
  return s.atomic(()=>{
    const cursor=s.get('cursor',0);
    if(s.get('paused')||now()-s.get('lastReflect',0)<cfg.interval)return {cursor,processed:0,stopped:true};
    const events=s.rows('SELECT seq,payload FROM events WHERE seq>? ORDER BY seq LIMIT ?',cursor,cfg.events);
    const pending=[],problems={};
    for(const row of events){
      const e=JSON.parse(row.payload);
      if(e.module==='reflection'||e.module==='recall'&&(e.result.skipped==='budget'||e.result.origin&&e.result.origin!=='conversation'))continue;
      if(issues[e.type])problems[e.type]=(problems[e.type]||0)+1;
      if(e.module==='recall'&&['used','wrong'].includes(e.type)&&e.result.query){
        const x=s.item(e.object);
        if(!s.sameEvidence(x,{id:e.object,version:e.version})||!s.current(x)||x.conflict)continue;
        const kind=e.result.signal===1&&focusPreview(s,x,e.result.query)?'focus':'tune';
        const p=propose(s,{target:x.id,version:x.version,kind},e);pending.push(p.id);
      }
    }
    const top=Object.keys(problems).sort((a,b)=>problems[b]-problems[a])[0];
    if(top)s.set('discovery',{problem:top,goal:issues[top],count:problems[top],at:now()});
    const next=events.at(-1)?.seq??cursor;
    s.set('cursor',next);s.set('lastReflect',now());
    const result={cursor:next,processed:events.length,problems,pending};
    if(events.length)s.log('diagnose',s.id,result);
    return result;
  });
}
function candidate(s,result){
  const rules=policy(s);
  if(!rules||rules.expires<=now())return null;
  for(const p of plans(s).reverse()){
    if(p.state!=='pending'||p.assessment||p.expires<=now()||p.epoch!==s.get('epoch',0)||s.item(p.target)?.version!==p.version)continue;
    if(p.kind==='tune'&&ordinary(s,s.item(p.target))&&(rules.mode==='ordinary'||rules.ids?.includes(p.target)))return p;
  }
  return null;
}
function optimize(s,result,p){
  if(!p)return result;
  try{
    const actor=policy(s)?.mode==='ordinary'?automatic:'rule';
    result.executed=execute(s,p.id,actor).id;
  }catch{
    controls(s,{ids:[]});result.stopped=true;
  }
  return result;
}
export const cycle=reflect;
const decisionSchema=object({decision:{type:'string',enum:['verify','hold']},reason:string});
export async function autoReflect(s,signal,client=s.hostAI){
  if(!budget(s).enabled||!client||!s.gate?.ready()||signal?.aborted||s.get('paused'))return {deferred:true,processed:0};
  if(s.reflecting)return {stopped:true,processed:0};
  s.reflecting=true;s.busy=(s.busy||0)+1;
  try{
    const result=reflect(s),p=candidate(s,result);
    if(!p)return result;
    const q=quota(s);
    if(q.used>=q.limit)return {...result,limited:true};
    // 只给模型可核对的统计量。判断可以拦截优化，不能代替授权、样本或结果核验。
    if(!reserve(s,2400,90))return {...result,limited:true};
    const sample={signal:p.sign,position:p.baseline.position,kind:p.kind,diagnosis:result.problems};
    if(p.kind==='focus')sample.excerpt={old:p.baseline.position,next:p.preview.after.indexOf(p.query)+1,sameEvidence:true};
    else sample.weight=p.preview;
    try{
      const {value,meta}=await client(s,p.kind==='focus'?'判断同一组原文在长度不变时，正反馈匹配的摘录位置能否更靠前。满足才选择 verify，否则 hold。':'判断是否值得做一次可回退的排序实验。position 从 1 开始。signal 为 1 表示用户需要这条，应当提高权重；-1 表示误召，应当降低权重。比较 weight.after 和 weight.before。建议符合方向且 position 有效的实验进入 verify，有疑虑选 hold。用中文简述理由。',sample,decisionSchema,signal);
      if(!budget(s).enabled||!s.gate.ready()||signal?.aborted)return {...result,deferred:true};
      requireOk(['verify','hold'].includes(value?.decision)&&typeof value.reason==='string','模型意见无效');
      const ready=s.atomic(()=>{
        const cur=get(s,p.id);
        if(s.get('paused')||!budget(s).enabled||cur?.state!=='pending'||cur.expires<=now()||s.item(p.target)?.version!==p.version)return false;
        cur.assessment={decision:value.decision,reason:value.reason.slice(0,300),meta};save(s,cur);
        s.log('ai-assessment',p.id,{decision:value.decision});return value.decision==='verify';
      });
      return ready?optimize(s,result,p):{...result,held:true};
    }catch{
      if(signal?.aborted||!s.gate.ready())return {...result,deferred:true};
      s.atomic(()=>{
        const cur=get(s,p.id);
        if(cur?.state==='pending'&&!cur.assessment){cur.assessment={decision:'hold',reason:'模型不可用，保留人工审核'};save(s,cur)}
        s.log('ai-unavailable',p.id);
      });return {...result,held:true};
    }
  }finally{s.reflecting=false;s.busy--}
}
