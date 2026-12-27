import {hash,requireOk} from './db.mjs';
import {publicMessage} from './output.mjs';
import {ingest} from './docs.mjs';
import {deep,preview} from './replay.mjs';
import {propose,plans} from './evolution.mjs';
import {shared} from './memory.mjs';
import {recall} from './recall.mjs';

const str={type:'string',minLength:1,maxLength:2048};
const num={type:'integer',minimum:1,maximum:12000};
const args=(properties={},required=[])=>({type:'object',properties,required,additionalProperties:false});
const take=(n,max=20)=>Math.max(1,Math.min(max,Number.isInteger(n)?n:8));
export const noCopy=s=>requireOk(!s.library.setting('sources:'+s.id,[]).length,'曾启用跨库读取，禁止自动写回。请在审核台人工核实来源。');
export function saveMessage(s,sessions,{sessionId,messageId}){
  noCopy(s);
  const session=sessions?.get(sessionId)?.deref();
  requireOk(session&&typeof messageId==='string'&&messageId,'请在当前空间打开来源会话');
  const event=session.snapshotEvents().findLast(e=>e.type==='assistant/message'&&e.data?.message?.id===messageId);
  const text=publicMessage(event?.data?.message);
  requireOk(text,'消息不存在或没有公开正文');
  const document=ingest(s,{title:'会话回答',source:'reply-'+hash([sessionId,messageId]),body:text},'internal');
  return {ok:true,document};
}
export function persona(s,versions=false){
  const all=s.list("kind='core' ORDER BY rowid DESC LIMIT 40");
  const active=all.filter(x=>s.current(x)&&!s.disputed(x));
  const data={ok:true,soul:active.map(x=>x.body).join('\n'),cores:active.map(({id,version,claim,source})=>({id,version,claim,source})),
    stale:all.length-active.length,cards:s.one("SELECT count(*) n FROM items WHERE kind='card' AND status='active'").n};
  if(versions)data.versions=s.rows("SELECT id,version,reason,ts,substr(json_extract(data,'$.body'),1,1200) body FROM versions WHERE json_extract(data,'$.kind')='core' ORDER BY rowid DESC LIMIT 30");
  return data;
}
export function archived(s,{space,limit=50,batch,since,reason}={}){
  requireOk(!space||space===s.id,'仅支持当前空间');
  requireOk(batch==null&&since==null&&!reason,'本接口未兼容旧批次、时间及原因筛选');
  const n=Number(limit);
  requireOk(Number.isSafeInteger(n)&&n>=1&&n<=100,'归档条数应为 1–100');
  const where="status='archived' AND kind IN ('fact','knowledge','preference','lesson','experience','hypothesis') AND json_extract(data,'$.zone')='memory'";
  const items=s.rows('SELECT id,kind,version,at FROM items WHERE '+where+' ORDER BY at DESC,id LIMIT ?',n);
  return {ok:true,items,total:s.one('SELECT count(*) n FROM items WHERE '+where).n,note:'只展示本空间已归档的记忆编号，原文请在审核台查看'};
}
export function open(s,a){
  const ids=a.refs??[a.id||a.ref||a.code];
  requireOk(Array.isArray(ids)&&ids.length&&ids.length<=10&&ids.every(x=>typeof x==='string'&&x.length),'请提供记录编号');
  const external=shared(s),items=[];
  let room=take(a.maxChars??5000,12000);
  for(const raw of ids){
    const id=raw.replace(/^#/,''),x=s.item(id)||external.find(r=>r.space+'/'+r.id===id);
    if(!x||!x.shared&&(!s.current(x)||s.disputed(x))||['core','policy','issue'].includes(x.kind)){
      items.push({ref:id,ok:false});continue;
    }
    const offset=Math.max(0,Math.trunc(a.offset||0)),text=x.body.slice(offset,offset+Math.min(room,take(a.perMax??1000,4000)));
    items.push({ref:id,id,code:id,ok:true,version:x.version,kind:x.kind,truth:x.truth,text,space:x.space,
      truncated:text.length+offset<x.body.length,source:x.shared?'只读授权':x.source});
    room-=text.length;if(!room)break;
  }
  const single=a.id&&items[0]?.ok?{...items[0],body:items[0].text}:{};
  return {...single,items,bytes:Buffer.byteLength(items.map(x=>x.text||'').join(''))};
}
export function legacyTools(s,register){
  register('hui_open','展开当前有效的本地或获授权记录。',args({id:str,ref:str,code:str,refs:{type:'array',items:str,maxItems:10},offset:{type:'integer',minimum:0},maxChars:num,perMax:num}),a=>open(s,a));
  for(const [name,docs] of [['hui_recall',false],['hui_doc_search',true]]){
    register(name,docs?'检索当前空间可用的内外资料。':'按主题检索当前空间有效记录，返回依据和编号。',args({query:str,k:num},['query']),async(a,e)=>{
      const {hits,stats}=await recall(s,a.query,{signal:e?.signal,documents:docs});
      return {stats,hits:hits.slice(0,take(a.k)).map(h=>{
        const x=h.item,id=x.shared?x.space+'/'+x.id:x.id;
        return {id,code:id,claim:x.claim,snippet:x.body.slice(0,240),score:h.score,cos:h.cos,status:x.status,strength:x.strength,
          item:{...x,body:x.body.slice(0,800)},reasons:h.reasons};
      })};
    });
  }
  register('hui_archived','只列本地已归档记忆编号，不展开原文。',args({space:str,limit:{type:'integer',minimum:1,maximum:100}}),a=>archived(s,a));
  register('hui_stat','当前空间记录统计。',args(),()=>({space:s.id,counts:s.rows('SELECT status,count(*) n FROM items GROUP BY status')}));
  register('hui_spaces','仅显示当前绑定的记忆空间。',args(),()=>({spaces:[s.library.info(s.id)]}));
  register('hui_map','查看当前记录一跳连接。',args({id:str},['id']),a=>{
    const x=s.item(a.id);requireOk(s.current(x)&&!s.disputed(x),'记录不可用');
    const links=s.rows('SELECT * FROM edges WHERE src=? OR dst=? ORDER BY w DESC LIMIT 60',x.id,x.id)
      .filter(e=>[e.src,e.dst].every(id=>{const v=s.item(id);return s.current(v)&&!s.disputed(v)&&!['core','policy','issue'].includes(v.kind)})&&
        JSON.parse(e.evidence).every(r=>s.sameEvidence(s.item(r.id),r)&&s.current(s.item(r.id))))
      .map(({src,dst,w,kind})=>({src,dst,w,kind}));
    return {links};
  });
  for(const name of ['hui_soul','hui_persona','hui_soul_versions'])register(name,'只读查看人格核心或版本。',args(),()=>persona(s,name==='hui_soul_versions'));
  register('hui_soul_correct','提交人格待审建议，不能直接执行。',args({id:str,version:num,content:str,why:str,axis:str},['content']),a=>{
    noCopy(s);
    const cores=persona(s).cores;
    const x=cores.find(c=>c.id===a.id)||(!a.id&&cores.length===1?cores[0]:null);
    requireOk(x,'请明确唯一的人格核心编号');
    const p=propose(s,{kind:'core',target:x.id,version:a.version??x.version,text:a.content});
    return {id:p.id,state:p.state};
  });
  register('hui_replay','仅试算待结算批次。',args({apply:{type:'boolean'}}),a=>{
    requireOk(!a.apply,'回放提交仅限审核台');
    const plan=preview(s);return {batch:plan.id,count:plan.rows.length};
  });
  register('hui_dream','查看深度回放建议，不产生强化。',args(),()=>({items:deep(s)}));
  for(const name of ['hui_review','hui_reflect'])register(name,'只读查看待审建议与消费进度。',args(),()=>({cursor:s.get('cursor',0),paused:s.get('paused',false),
    items:plans(s).filter(x=>x.state==='pending').map(({id,kind,target,version})=>({id,kind,target,version}))}));
}

