import {normalize,scopeOf,relation,requestOnly} from './meaning.mjs';
import {hash,ref,requireOk,now} from './db.mjs';
import {generate,object,string} from './provider.mjs';
import {settings} from './options.mjs';
export function entity(s,name){
  const claim=normalize(name);
  const id='entity-'+hash(claim).slice(0,24);
  return s.item(id)||s.add({id,claim,body:claim,kind:'entity',source:'extract',truth:'inference'});
}


const fact=object({subject:string,value:string,quote:string});
const format=object({summary:string,facts:{type:'array',maxItems:6,items:fact}});
const clean=x=>typeof x==='string'?x.trim():'';
function validFact(raw,p){
  const subject=clean(raw?.subject),value=clean(raw?.value),quote=clean(raw?.quote);
  if(!subject||!value||!quote||subject.length>60||value.length>120||quote.length>360||subject===value||
    !p.body.includes(quote)||!quote.includes(subject)||!quote.includes(value))return;
  const at=p.body.indexOf(quote);
  const sentence=p.body.slice(0,at).split(/[。！？?!\n]/u).at(-1)+quote+(p.body.slice(at+quote.length).match(/^[^。！？?!\n]*[。！？?!]?/u)?.[0]||'');
  if(requestOnly(/[。！？?!]$/u.test(quote)?quote:sentence))return;
  return {subject,value,quote};
}
// 明确的等值句与模型判断共用证据、主宾实体和冲突路径。
export function extractRules(s,p,remaining){
  const re=/([^。！？\r\n]{1,60}?)\s*(?:并不是|不是|不再是|并非|并不包含|不包括|不喜欢|喜欢|包含|包括|确定为|定为|已?改为|变更为|变为|选用了?|设置为|设为|是|为|[:：=])\s*([^。！？\r\n]{1,150})[。！？]?/gu;
  let n=0;
  for(const [quote,a,b] of p.body.matchAll(re)){
    if(n>=remaining)break;
    if(requestOnly(quote))continue;
    const subject=a.trim(),value=b.trim();
    if(!subject||!value||subject.normalize('NFKC').toLowerCase()===value.normalize('NFKC').toLowerCase())continue;
    const id='fact-'+hash([p.id,quote]).slice(0,24);
    saveFact(s,p,{subject,value,quote},null,id);n++;
  }
  return n;
}
function saveFact(s,p,f,meta,id){
  const {claim,scope}=scopeOf(f.subject,f.quote);
  const subject=entity(s,claim),value=entity(s,f.value);
  const extra={...(meta?{provider:meta}:{rule:true}),subject:subject.id,object:value.id,scope};
  const locator=p.evidence[0].locator+' +'+p.body.indexOf(f.quote);
  const proof=ref(p,locator);
  const peers=s.list("kind='knowledge' AND json_extract(data,'$.claim')=? AND status='active'",subject.claim)
    .filter(x=>x.zone!=='memory'&&x.id!==id&&s.current(x));
  const known=peers.find(x=>x.source===p.id&&x.extra.object===value.id&&x.body===f.quote);
  if(known)return known;
  const conflicts=peers.filter(x=>relation(x.extra,extra)==='conflict');
  const data={kind:'knowledge',source:p.id,claim:subject.claim,body:f.quote,zone:p.zone,status:'active',
    truth:scope.uncertain?'inference':'reported',confidence:meta?Math.min(.7,p.confidence):p.confidence,evidence:[proof],at:scope.start??p.at,until:scope.end===null?p.until:Math.min(scope.end,p.until??Infinity),conflict:!!conflicts.length,extra};
  const old=id&&s.item(id);
  const x=old?s.update(id,old.version,data,'refresh'):s.add(id?{id,...data}:data,'extract');
  s.link(p.id,x.id,'提炼',.95,[proof]);s.link(x.id,subject.id,'主语',1,[proof]);s.link(x.id,value.id,'宾语',1,[proof]);
  for(const other of peers){
    const rel=relation(other.extra,extra);
    if(rel==='apart')continue;
    if(rel==='support'){
      if(other.source!==p.id)s.link(x.id,other.id,'互证',.86,[proof,...other.evidence]);
      continue;
    }
    if(!other.conflict)s.update(other.id,other.version,{conflict:true},'conflict');
    s.link(x.id,other.id,'冲突',1,[proof,...other.evidence]);s.event('docs','conflict',x,{peer:other.id});
  }
  return x;
}
// 卡片只引用经过核对的原话。模型摘要只作旁注，永不写入人格或当成事实注入。
const topicId=(zone,claim)=>'topic-'+hash([zone,claim]).slice(0,28);
export function evolveTopic(s,claim,zone){
  const id=topicId(zone,claim),old=s.item(id);
  const all=s.list("kind='knowledge' AND json_extract(data,'$.claim')=? AND status='active' ORDER BY rowid DESC",claim)
    .filter(x=>x.zone===zone&&x.evidence.length&&s.current(x)&&x.truth!=='inference'&&x.at<=now()&&!['past','future'].includes(x.extra.scope?.tense));
  const winner=all.find(x=>x.extra.decision&&!x.conflict);
  const candidates=winner?all.filter(x=>!x.conflict&&relation(x.extra,winner.extra)!=='conflict'):all;
  const rows=candidates.slice(0,10),cfg=settings(s).brain;
  const uncertain=candidates.some(x=>x.conflict||candidates.some(y=>relation(x.extra,y.extra)==='conflict'));
  if(!rows.length||old?.status==='archived')return;
  const evidence=rows.map(x=>ref(x,x.evidence[0].locator));
  const body=[...new Set(rows.map(x=>x.body))].slice(0,4).join(' / ');
  const confidence=Math.min(...rows.map(x=>x.confidence));
  const state={body,evidence,confidence,conflict:uncertain,status:uncertain||confidence<cfg.threshold?'pending':'active',
    until:Math.min(now()+86400*cfg.days,...rows.map(x=>x.until??Infinity)),
    importance:Math.min(.85,.5+.05*new Set(rows.map(r=>r.source)).size)};
  if(old&&old.body===body&&old.status===state.status&&old.conflict===uncertain&&old.until>now()&&hash(old.evidence)===hash(evidence))return old;
  const card=old?s.update(id,old.version,state,'topic-evolve'):s.add({id,kind:'card',claim,zone,source:'evidence',truth:'reported',...state},'topic-evolve');
  for(const proof of evidence)s.link(card.id,proof.id,'依据',1,[proof]);
  s.event('brain',uncertain?'conflict':'evolved',card,{count:rows.length});
  return card;
}
export async function extract(s,{id,version,offset=0,limit=2},signal,client=generate){
  const doc=s.item(id);
  requireOk(doc?.kind==='document'&&doc.version===version&&s.current(doc),'资料版本已变或已归档');
  requireOk(Number.isInteger(offset)&&offset>=0&&Number.isInteger(limit)&&limit>=1&&limit<=6,'每批处理 1–6 个片段');
  const args="kind='passage' AND status='active' AND json_extract(data,'$.source')=?";
  const total=s.one('SELECT count(*) n FROM items WHERE '+args,id).n;
  const parts=s.list(args+" ORDER BY json_extract(data,'$.extra.start'),rowid LIMIT ? OFFSET ?",id,limit,offset);
  requireOk(parts.length,'无可处理片段');
  const results=[];
  for(const p of parts){
    signal?.throwIfAborted();
    if(p.extra.unsafe||p.extra.format==='code'){results.push({proof:ref(p),skipped:true,facts:[]});continue}
    const cache=s.get('extract:'+p.id);
    if(cache&&s.sameEvidence(p,cache.proof)&&cache.facts?.length){results.push({...cache,duplicate:true});continue}
    const {value,meta}=await client(s,'提取中文事实。summary 写一句概括。facts 每项 subject 为原文中的主题，value 为原文中的值，quote 是同时包含二者的逐字原句。不能确认则 facts 为空。',{text:p.body},format,signal);
    signal?.throwIfAborted();
    const result=s.atomic(()=>{
      const x=s.item(p.id);
      requireOk(x?.version===p.version&&s.item(id)?.version===version&&s.current(x),'生成期间资料已变化');
      const fresh=s.get('extract:'+p.id);
      if(fresh?.facts?.length&&s.sameEvidence(x,fresh.proof))return {...fresh,duplicate:true};
      requireOk(Array.isArray(value?.facts)&&value.facts.length<=6,'提炼结构错误');
      const rules=s.list("kind='knowledge' AND status='active' AND json_extract(data,'$.source')=?",p.id)
        .filter(k=>k.extra.rule&&s.current(k));
      const found=new Map();
      for(const row of value.facts){
        const f=validFact(row,p);
        if(!f)continue;
        // 只在同一原句、同一宾语且主题为完整主语的子串时对齐，禁止模糊跨文档合并。
        const match=rules.find(k=>k.body.includes(f.quote)&&k.claim.includes(f.subject.normalize('NFKC').toLowerCase())&&
          s.item(k.extra.object)?.claim===f.value.normalize('NFKC').toLowerCase());
        const item=match||saveFact(s,p,f,meta);
        found.set(item.id,item);
      }
      const accepted=found.size;
      // 有明确变更但生成遗漏时，已有卡片仍需失效。记录规则来源，不计入模型采纳率。
      for(const k of rules)if(!found.has(k.id)&&s.item(topicId(p.zone,k.claim)))found.set(k.id,k);
      const facts=[...found.keys()].map(id=>ref(s.item(id)));
      for(const claim of new Set([...found.values()].map(x=>x.claim)))evolveTopic(s,claim,p.zone);
      const record={proof:ref(p),summary:clean(value.summary).slice(0,240),meta,accepted,byRule:facts.length-accepted,discarded:value.facts.length-accepted,facts};
      s.set('extract:'+p.id,record);
      s.event('docs',facts.length?'verified':'weak',p,{accepted,byRule:record.byRule,discarded:record.discarded});
      return record;
    });
    results.push(result);
  }
  return {id,version,total,offset,next:offset+parts.length<total?offset+parts.length:null,results};
}

