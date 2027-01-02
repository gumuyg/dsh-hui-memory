import {ref,requireOk} from './db.mjs';
import {primary} from './memory.mjs';
import {fragment,multi} from './meaning.mjs';

const editable=[...primary,'goal'];
const local=[...editable,'core','card'];

function checkClaim(s,x,claim){
  if(!primary.includes(x.kind)||multi(claim))return;
  const peers=s.list("kind=? AND json_extract(data,'$.claim')=? AND id<>? AND status IN ('active','fixed','deep')",x.kind,claim,x.id);
  requireOk(!peers.some(p=>p.zone==='memory'&&s.current(p)),'已有同名主张，请先核对冲突');
}

// 仅供审核人路由调用。版本表同时承担撤销凭据，撤销本身也生成新版本。
export function manual(s,{action,id,version,body,confirm}){
  requireOk(typeof id==='string'&&id&&Number.isSafeInteger(version)&&version>0,'缺少对象或版本');
  return s.atomic(()=>{
    const x=s.item(id);
    requireOk(x?.version===version,'对象不存在或版本已变化，请刷新');
    requireOk(x.zone==='memory'&&local.includes(x.kind)&&!x.extra.stage,'仅支持本空间本地记忆');
    let item;
    if(action==='undo'){
      const {reason}=s.one('SELECT reason FROM versions WHERE id=? AND version=?',id,version);
      if(reason==='manual-create-core'){
        item=s.update(id,version,{status:'archived'},'manual-undo');
      }else{
        requireOk(['manual-edit','manual-core','manual-archive'].includes(reason),'当前版本没有可撤销的人工操作');
        const old=s.item(id,version-1);
        requireOk(s.current(old)&&!s.disputed(old),'原版本已过期或依据已变化');
        if(reason==='manual-archive'||old.claim!==x.claim)checkClaim(s,old,old.claim);
        item=s.update(id,version,old,'manual-undo');
      }
    }else{
      requireOk(s.current(x)&&!s.disputed(x),'记录不可用、存在争议或依据已变化');
      if(action==='archive'){
        requireOk(confirm===true,'归档需要人工确认');
        item=s.update(id,version,{status:'archived'},'manual-archive');
      }else if(action==='core'){
        requireOk(confirm===true&&['core','experience','fact','goal','preference'].includes(x.kind)&&x.truth!=='inference','请核实本地依据并确认人格变更');
        if(body===undefined&&x.kind==='core')body=x.body;
        requireOk(typeof body==='string'&&body.trim()&&body.length<=4000&&!fragment(body),'人格正文无效');
        const patch={body,claim:body,source:'reviewer',status:'fixed',truth:'reported'};
        if(x.kind==='core'){
          requireOk(x.source!=='reviewer'||x.status!=='fixed'||body!==x.body,'人格已经核准，正文未变化');
          item=s.update(id,version,patch,'manual-core');
        }else{
          requireOk(!s.list("kind='core' AND status='fixed'").some(c=>c.body===body&&c.source==='reviewer'&&s.current(c)),'该人格已核准');
          item=s.add({...patch,kind:'core',evidence:[ref(x)]},'manual-create-core');
        }
      }else{
        requireOk(action==='edit'&&editable.includes(x.kind)&&x.truth!=='inference','仅支持直接修订普通记忆与目标');
        requireOk(typeof body==='string'&&body.trim()&&body!==x.body&&body.length<=(x.kind==='goal'?500:4000),'正文无效或未变化');
        const claim=x.claim===x.body?body:x.claim;
        if(claim!==x.claim)checkClaim(s,x,claim);
        item=s.update(id,version,{body,claim,source:'reviewer'},'manual-edit');
      }
    }
    s.log('manual-'+action,id,{version,result:ref(item)});
    s.event(item.kind==='core'?'brain':'memory','manual-'+action,item,{before:ref(x)});
    return {item,undoable:action!=='undo'};
  });
}
