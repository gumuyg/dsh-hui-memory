import {hash,now,ref,requireOk} from './db.mjs';
import {settings} from './options.mjs';
import {entity,extractRules} from './extract.mjs';
export {entity};

export function splitText(body,limit){
  const out=[];
  for(const m of body.matchAll(/[^\r\n]+/gu)){
    let start=m.index;
    const end=start+m[0].length;
    while(start<end){
      let stop=Math.min(start+limit,end);
      if(stop<end){
        const last=body.slice(start,stop).search(/[。！？.!?]\s*[^。！？.!?]*$/u);
        if(last>=limit*.4)stop=start+last+1;
        if(/[\uD800-\uDBFF]/.test(body[stop-1]))stop--;
      }
      const text=body.slice(start,stop);
      if(text.trim())out.push({start,stop,text});
      start=stop;
    }
  }
  return out;
}
export function ingest(s,{source,title,body,until=null,version},zone='external'){
  requireOk(['internal','external'].includes(zone)&&typeof source==='string'&&source.trim()&&source.length<=240&&
    typeof title==='string'&&title.trim()&&title.length<=256&&typeof body==='string'&&body.trim()&&body.length<=4000000,'资料来源、标题或正文不合法');
  requireOk(until===null||Number.isSafeInteger(until)&&until>now(),'资料有效期无效');
  const id='doc-'+hash([zone,source]).slice(0,28),cfg=settings(s).docs;
  const chunks=splitText(body,cfg.chunk);
  requireOk(chunks.length>0&&chunks.length<=10000,'请分批导入资料');
  return s.atomic(()=>{
    const old=s.item(id);
    requireOk(!old||old.status==='active','归档资料不能被直接改写');
    if(old?.status==='active'&&old.body===body&&old.claim===title&&old.until===until)return {id,version:old.version,duplicate:true,changed:0};
    requireOk(!old||version===old.version,'已有同来源资料，请核对更新版本');
    const summary=chunks.slice(0,4).map(c=>c.text.slice(0,60));
    const fields={kind:'document',claim:title,body,source,zone,truth:'reported',confidence:zone==='external'?.65:.75,
      status:'active',until,extra:{summary,abstract:summary.join(' · ').slice(0,120)}};
    const doc=old?s.update(id,version,fields,'import'):s.add({id,...fields},'import');
    const previous=new Set(s.rows("SELECT id FROM items WHERE json_extract(data,'$.source')=? AND kind='passage' AND status='active'",id).map(x=>x.id));
    const counts=new Map(),index=chunks.map(c=>{
      const k=hash(c.text),i=counts.get(k)||0;counts.set(k,i+1);
      const pid='part-'+hash([id,k,i]).slice(0,28);previous.delete(pid);return {...c,pid};
    });
    for(const pid of previous){
      const x=s.item(pid);s.update(pid,x.version,{status:'archived'},'replace');
    }
    let changed=0,facts=0,kept=0;
    for(const {start,stop,text,pid} of index){
      requireOk(doc.body.slice(start,stop)===text,'证据定位失败');
      const x=s.item(pid),proof=ref(doc,start+'–'+stop);
      const keep=x?.status==='active'&&x.body===text&&x.until===until;
      const data={kind:'passage',zone,claim:title,body:text,source:id,status:'active',confidence:doc.confidence,until,evidence:[proof],extra:{start,stop}};
      const p=x?s.update(pid,x.version,data,keep?'relocate':'refresh'):s.add({id:pid,...data},'extract');
      s.link(id,pid,'包含',1,[proof]);
      if(keep){kept++;continue}
      changed++;
      facts+=extractRules(s,p,cfg.facts-facts);
      for(const m of text.matchAll(/(?:#|《)([\p{L}\p{N}_-]{2,30})/gu))s.link(pid,entity(s,m[1]).id,'主题',.8,[ref(p)]);
    }
    const result={id,version:doc.version,changed,kept,removed:previous.size,facts,parts:index.length};
    s.event('docs',facts||!changed?'indexed':'weak',doc,result);
    if(old)s.event('docs','stale',doc,{old:version});
    return result;
  });
}
export function importBatch(s,files){
  requireOk(Array.isArray(files)&&files.length>0&&files.length<=50,'请一次导入 1–50 份资料');
  return files.map((f,i)=>{
    try{return {index:i,ok:true,...ingest(s,f)}}
    catch(e){return {index:i,ok:false,error:e.message}}
  });
}
export function capture(s,session,turn,text){
  // 调用方只传真实用户输入，不采集内部上下文、模型推演、工具或授权来源。
  return ingest(s,{source:'turn-'+hash([session,turn]),title:'会话原文',body:text},'internal');
}

