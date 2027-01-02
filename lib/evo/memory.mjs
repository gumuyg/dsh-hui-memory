import {multi,tentative} from './meaning.mjs';
import {uid,valid,hash,now,ref,Space,requireOk} from './db.mjs';

export const primary=['fact','preference','experience','lesson','knowledge','hypothesis'];
export function remember(s,input,human=false){
  valid('input',input);
  requireOk(input.claim.trim()&&input.body.trim()&&(input.until==null||input.until>(input.at??now())),'主张、正文或有效时间无效');
  return s.atomic(()=>{
    const same=s.list("digest=? AND json_extract(data,'$.zone')='memory' AND status NOT IN ('superseded','archived')",hash(input.body))
      .find(x=>x.kind===input.kind&&x.claim===input.claim&&x.body===input.body&&
        (input.at===undefined?!x.extra.dated:x.at===input.at)&&x.until===(input.until??null)&&
        !x.conflict&&s.current(x)&&!s.disputed(x)&&(human||x.source==='agent'));
    if(same){s.event('memory','duplicate',same);return {item:same,duplicate:true}}
    const peers=s.list("kind=? AND json_extract(data,'$.claim')=? AND status IN ('fixed','active','deep') LIMIT 10",input.kind,input.claim).filter(x=>s.current(x));
    const inference=!human||input.kind==='hypothesis'||tentative(input.body);
    const conflict=!multi(input.claim)&&peers.some(x=>(input.until??Infinity)>x.at&&(x.until??Infinity)>(input.at??now()));
    const item=s.add({...input,extra:{dated:input.at!==undefined},source:human?'operator':'agent',status:conflict||inference?'pending':'active',
      confidence:inference?Math.min(.49,input.confidence??.4):input.confidence??.8,
      truth:inference?'inference':conflict?'disputed':input.kind==='experience'?'firsthand':'reported',conflict});
    for(const peer of peers)s.link(item.id,peer.id,'待核',.55,[ref(item),ref(peer)]);
    s.event('memory',conflict?'conflict':inference?'pending':'created',item,{related:peers.map(x=>x.id)});
    return {item,duplicate:false};
  });
}

export function permit(s,{reader,ids,scope='read',expires}){
  requireOk(s.library.info(reader)&&![s.id,reader].some(id=>s.library.setting('retired',[]).includes(id))&&reader!==s.id&&['read','inject'].includes(scope),'授权方向或用途无效');
  requireOk(Array.isArray(ids)&&ids.length>0&&ids.length<=100&&Number.isSafeInteger(expires)&&expires>now(),'范围或期限无效');
  // 注册表仅存寻址提示，无正文与权限。缺少源库授权时一律拒绝。
  const key='sources:'+reader;
  return s.atomic(()=>{
    const id=uid(),refs=[...new Set(ids)].map(i=>{
      const x=s.item(i);
      requireOk(s.current(x)&&!s.disputed(x)&&[...primary,'passage'].includes(x.kind),'仅限当前、无冲突的本地记忆和资料片段');
      return ref(x);
    });
    s.run('INSERT INTO grants VALUES(?,?,?,?,0,?)',id,reader,scope,expires,JSON.stringify(refs));
    s.library.save(key,[...new Set([...s.library.setting(key,[]),s.id])]);
    s.event('access','permit',null,{id,reader,scope,expires,count:refs.length});s.log('permit',id,{reader,scope,expires});
    return id;
  });
}
export function revoke(s,id){
  return s.atomic(()=>{
    requireOk(s.run('UPDATE grants SET revoked=1 WHERE id=? AND revoked=0',id).changes,'授权已失效');
    s.event('access','revoke',null,{id});s.log('revoke',id);
  });
}
export function shared(s,inject=false){
  const out=new Map(),lib=s.library;
  for(const owner of lib.setting('sources:'+s.id,[])){
    if(owner===s.id||!lib.info(owner)||[owner,s.id].some(id=>lib.setting('retired',[]).includes(id)))continue;
    let b;
    try{
      b=new Space(lib.path(owner),owner,{readonly:true});
      const grants=b.rows('SELECT * FROM grants WHERE reader=? AND expires>? AND revoked=0',s.id,now());
      for(const grant of grants){
        if(grant.scope!==(inject?'inject':'read'))continue;
        for(const r of JSON.parse(grant.refs)){
          const x=b.item(r.id);
          if(x?.version!==r.version||!b.current(x)||b.disputed(x))continue;
          const {id,kind,claim,body,confidence,importance,at,until,version,truth,zone,strength,status}=x;
          out.set(owner+'/'+id,{id,space:owner,kind,claim,body,confidence,importance,at,until,version,truth,zone,strength,status,shared:true,
            extra:{historical:x.extra?.historical,unsafe:x.extra?.unsafe,format:x.extra?.format,scope:x.extra?.scope},
            permission:{id:grant.id,scope:grant.scope,expires:grant.expires}});
        }
      }
    }catch{ /* 目标离线或格式异常时不提供该空间记录 */ }
    finally{b?.close()}
  }
  return [...out.values()];
}

export function revise(s,p){
  const x=s.item(p.target);
  requireOk(primary.includes(x.kind)&&x.zone==='memory','仅能修正本地记忆');
  if(p.kind==='confirm'){
    requireOk(x.status==='pending'&&!x.conflict,'需先解决冲突');
    return s.update(x.id,x.version,{truth:'reported',status:'active',source:'reviewer'},p.id);
  }
  const old=s.update(x.id,x.version,{status:'superseded'},p.id);
  const corrected=s.add({kind:x.kind,claim:x.claim,body:p.text,truth:'reported',source:'reviewer',
    importance:x.importance,replaces:x.id,status:x.status==='fixed'?'fixed':'active'},p.id);
  s.link(corrected.id,x.id,'更正',1,[ref(old),ref(corrected)]);
  s.event('memory','corrected',corrected,{old:x.id});
  return corrected;
}
