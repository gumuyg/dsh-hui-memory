import {now,hash,requireOk,available} from './db.mjs';
import {ingest} from './docs.mjs';
import {restricted} from './meaning.mjs';
import {organize} from './evidence.mjs';

// 只索引版本号、时刻与引用。正文仍从原版本读取。
export function indexHistory(s){
  if(s.one("SELECT 1 FROM sqlite_master WHERE name='history_v1'"))return;
  s.atomic(()=>{
    s.db.exec(`CREATE TABLE IF NOT EXISTS moments(id,v,recorded,start,end,PRIMARY KEY(id,v));
      CREATE INDEX IF NOT EXISTS valid_at ON moments(start,end,recorded);
      CREATE TABLE IF NOT EXISTS origins(id,v,parent,pv,locator,PRIMARY KEY(id,v,parent,pv,locator));
      CREATE INDEX IF NOT EXISTS dependents ON origins(parent,pv);
      CREATE TABLE IF NOT EXISTS labels(id,v,title,sub,tags,reason,locked,at,PRIMARY KEY(id,v));
      CREATE TABLE IF NOT EXISTS suggestions(src,dst,sv,dv,kind,score,reason,state,at,PRIMARY KEY(src,dst,sv,dv,kind));
      CREATE VIEW IF NOT EXISTS history_v1 AS SELECT id,version v,data,
        CASE WHEN version=1 THEN json_extract(data,'$.recorded') ELSE ts END recorded,
        json_extract(data,'$.at') start,json_extract(data,'$.until') end FROM versions;
      INSERT OR IGNORE INTO moments SELECT id,v,recorded,start,end FROM history_v1;
      INSERT OR IGNORE INTO origins SELECT h.id,v,json_extract(j.value,'$.id'),json_extract(j.value,'$.version'),json_extract(j.value,'$.locator')
        FROM history_v1 h,json_each(h.data,'$.evidence') j;
      CREATE TRIGGER IF NOT EXISTS timeline_insert AFTER INSERT ON versions BEGIN
        INSERT INTO moments SELECT id,v,recorded,start,end FROM history_v1 WHERE id=new.id AND v=new.version;
        INSERT OR IGNORE INTO origins SELECT new.id,new.version,json_extract(value,'$.id'),json_extract(value,'$.version'),json_extract(value,'$.locator')
          FROM json_each(new.data,'$.evidence');
      END;`);
  });
}
export function lineage(s,id){
  const x=s.item(id);requireOk(x,'未找到本库记录');
  const children=s.rows('SELECT DISTINCT o.id,o.v version FROM origins o JOIN items i ON i.id=o.id AND i.version=o.v WHERE parent=? LIMIT 200',id);
  return {owner:s.id,source:x.source,zone:x.zone,version:x.version,digest:hash(x.body),parents:x.evidence,children,
    timeline:s.rows('SELECT v,recorded,start,end FROM moments WHERE id=? ORDER BY v DESC LIMIT 100',id)};
}
export function chronicle(s,{known=now(),valid=now(),q='',page=0}={}){
  requireOk([known,valid,page].every(x=>Number.isSafeInteger(x)&&x>=0)&&known<=now()&&typeof q==='string'&&q.length<=256,'时态查询无效');
  const version=id=>s.one('SELECT max(v) n FROM moments WHERE id=? AND recorded<=?',id,known)?.n;
  const safe=(x,seen=new Set())=>{
    const current=s.item(x.id);
    if(!available(x,valid)||x.conflict||!current||['archived','pending','superseded'].includes(current.status)||current.conflict||seen.has(x.id)||seen.size>=16)return false;
    return x.evidence.every(r=>{
      const v=version(r.id),e=v&&s.item(r.id,v);
      return e&&v>=r.version&&s.sameEvidence(e,r)&&safe(e,new Set(seen).add(x.id));
    });
  };
  return s.rows(`SELECT m.*,v.data FROM moments m JOIN versions v ON v.id=m.id AND v.version=m.v
    WHERE m.recorded<=? AND m.start<=? AND (m.end IS NULL OR m.end>?) AND
    m.v=(SELECT max(v) FROM moments WHERE id=m.id AND recorded<=?)
    AND instr(lower(json_extract(v.data,'$.claim')||' '||json_extract(v.data,'$.body')),lower(?))
    ORDER BY m.recorded DESC,m.id LIMIT 100 OFFSET ?`,known,valid,valid,known,q,page*100)
    .flatMap(({data,recorded})=>{
      const x=JSON.parse(data);if(!safe(x)||['document','entity'].includes(x.kind))return [];
      return [{id:x.id,version:x.version,claim:x.claim,text:x.body.slice(0,350),kind:x.kind,truth:x.truth,source:x.source,
        confidence:x.confidence,valid:[x.at,x.until],recorded,evidence:x.evidence,scope:x.extra.scope}];
    });
}
export {restricted};
export function captureState(s){
  const blocked=s.library.capture===false?'宿主已禁用自动采集':s.library.setting('sources:'+s.id,[]).length?'跨空间读取保护中':'';
  const mode=s.get('collect',true)?s.get('captureMode',s.library.capture==='opt-in'?'off':'user'):'off';
  return {enabled:!blocked&&mode!=='off',mode:blocked?'off':mode,blocked};
}
export function configureCapture(s,{mode,enabled}){
  mode??=enabled===true?'user':'off';
  requireOk(['off','important','user','exchange'].includes(mode),'采集范围无效');
  return s.atomic(()=>{
    const {blocked}=captureState(s);
    requireOk(mode==='off'||!blocked,blocked);
    s.set('collect',mode!=='off');s.set('captureMode',mode);
    s.log('capture-mode',s.id,{mode});
    return captureState(s);
  });
}
export function automatic(s,{session,turn,text,temporary,tool,completed=false,reply=false}){
  const cfg=captureState(s);
  if(!cfg.enabled||reply&&cfg.mode!=='exchange')return null;
  if(cfg.mode==='important'&&(typeof text!=='string'||!/^(?:请|帮我)?(?:记住|记下|记得|记录一下)/u.test(text.trim())))return null;
  if(!session||!turn||temporary||tool||typeof text!=='string'||!text.trim()||text.length>12000||/<\/?(?:think|thinking|analysis|reasoning)\b/i.test(text)||restricted.test(text.normalize('NFKC')))return null;
  const source=(reply?'reply-':completed?'task-':'turn-')+hash([session,turn]),id='doc-'+hash(['internal',source]).slice(0,28);
  const old=s.item(id);
  if(old&&(old.status!=='active'||old.body!==text))return null;
  return s.atomic(()=>{
    const result=ingest(s,{source,title:reply?'会话回答':completed?'已完成任务记录':'会话原文',body:text},'internal');
    if(!reply&&!completed&&!result.duplicate&&result.facts)organize(s,s.item(result.id),true);
    return result;
  });
}
export function withdrawCapture(s,id,version){
  return s.atomic(()=>{
    const x=s.item(id);
    requireOk(x?.zone==='internal'&&x.kind==='document'&&x.status==='active','仅可撤回内部采集');
    const doc=s.update(id,version,{status:'archived'},'withdraw');
    s.event('docs','withdraw',doc);return {ok:true};
  });
}
